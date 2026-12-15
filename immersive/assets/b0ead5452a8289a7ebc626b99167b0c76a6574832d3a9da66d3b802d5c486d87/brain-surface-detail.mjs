// Display geometry only. Original point IDs, positions and route topology stay intact.
// Derived brain geometry remains CC BY-SA 3.0; see THIRD_PARTY.md.
const STRIDE = 9;
const MAX_POINTS = 16384; // Four corners per point must fit Uint16 indices.
const MAX_EDGE_INDICES = 80000;
const MAX_NEIGHBOURS = 8;
const MIN_NEIGHBOURS = 3;
const MAX_DISTANCE = .115;
const MIN_RADIUS = .012;
const MAX_RADIUS = .055;
const BUCKET_LIMIT = 128;
const QUERY_LIMIT = 512;
const CORNERS = [[-1,-1], [1,-1], [1,1], [-1,1]];
const sequence = value => Array.isArray(value) || ArrayBuffer.isView(value) && !(value instanceof DataView);
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

/**
 * Prepare indexed tangent discs and the original indexed surface vertices.
 * Every vertex has [position.xyz, normal.xyz, uv.xy, cavity] (9 floats).
 * Cavity is signed normal displacement / neighbour distance: concave is positive.
 * The surfel shader must discard fragments outside dot(uv, uv) <= 1.
 * Output buffers use exactly 192 bytes per source point, at most 3 MiB.
 */
export function prepareSurfaceDetail(mesh, topology) {
    const positions = mesh?.positions;
    const sourceNormals = mesh?.normals;
    const groups = mesh?.groups;
    if (!sequence(positions) || positions.length % 3) throw new TypeError('Expected position triples');
    const count = positions.length / 3;
    if (!count || count > MAX_POINTS) throw new RangeError('Surface detail requires 1 to 16384 points');
    if (!sequence(sourceNormals) || sourceNormals.length !== positions.length ||
        !sequence(groups) || groups.length !== count) throw new TypeError('Expected aligned normals and groups');
    if (topology?.version !== 1 || topology.pointCount !== count) throw new TypeError('Surface topology does not match the point cloud');
    const edges = topology.edges;
    if (!sequence(edges) || edges.length % 2 || edges.length > MAX_EDGE_INDICES)
        throw new RangeError('Surface edge indices exceed the bounded topology');

    const normals = new Float64Array(positions.length);
    for (let i = 0; i < count; i++) {
        const at = i * 3;
        if (!Number.isInteger(groups[i]) || groups[i] < 0) throw new TypeError('Expected anatomical group IDs');
        for (let axis = 0; axis < 3; axis++) {
            if (!Number.isFinite(positions[at + axis]) || Math.abs(positions[at + axis]) > 2 ||
                !Number.isFinite(sourceNormals[at + axis])) throw new RangeError('Non-finite or out-of-bounds surface geometry');
        }
        const length = Math.hypot(sourceNormals[at], sourceNormals[at + 1], sourceNormals[at + 2]);
        if (!Number.isFinite(length) || length < 1e-8) throw new RangeError('Surface normal has no direction');
        for (let axis = 0; axis < 3; axis++) normals[at + axis] = sourceNormals[at + axis] / length;
    }
    for (const id of edges) {
        if (!Number.isInteger(id) || id < 0 || id >= count) throw new RangeError('Invalid surface edge index');
    }

    const neighbours = Array.from({length:count}, () => []);
    function candidate(a, b) {
        if (a === b || groups[a] !== groups[b]) return null;
        const ai = a * 3, bi = b * 3;
        const x = positions[bi] - positions[ai];
        const y = positions[bi + 1] - positions[ai + 1];
        const z = positions[bi + 2] - positions[ai + 2];
        const squared = x * x + y * y + z * z;
        if (squared <= 1e-12 || squared > MAX_DISTANCE * MAX_DISTANCE) return null;
        const agreement = normals[ai] * normals[bi] + normals[ai + 1] * normals[bi + 1] + normals[ai + 2] * normals[bi + 2];
        if (agreement < .25) return null;
        const distance = Math.sqrt(squared);
        const first = (x * normals[ai] + y * normals[ai + 1] + z * normals[ai + 2]) / distance;
        const second = (x * normals[bi] + y * normals[bi + 1] + z * normals[bi + 2]) / distance;
        if (Math.max(Math.abs(first), Math.abs(second)) > .72) return null;
        return {distance, first, second};
    }
    function insert(a, b, distance, displacement) {
        const list = neighbours[a];
        if (list.some(item => item.id === b)) return;
        let at = 0;
        while (at < list.length && (list[at].distance < distance || list[at].distance === distance && list[at].id < b)) at++;
        if (at >= MAX_NEIGHBOURS) return;
        list.splice(at, 0, {id:b, distance, displacement});
        if (list.length > MAX_NEIGHBOURS) list.pop();
    }
    for (let i = 0; i < edges.length; i += 2) {
        const a = edges[i], b = edges[i + 1];
        const pair = candidate(a, b);
        if (!pair) continue;
        insert(a, b, pair.distance, pair.first);
        insert(b, a, pair.distance, -pair.second);
    }

    // Only sparse points need a search. Both its physical extent and work are
    // bounded; an overfull cell or exhausted budget leaves a minimum-size disc.
    let grid;
    const cellKey = (group, x, y, z) => group + ':' + x + ',' + y + ',' + z;
    function prepareGrid() {
        grid = new Map();
        for (let i = 0; i < count; i++) {
            const at = i * 3;
            const x = Math.floor(positions[at] / MAX_DISTANCE);
            const y = Math.floor(positions[at + 1] / MAX_DISTANCE);
            const z = Math.floor(positions[at + 2] / MAX_DISTANCE);
            const key = cellKey(groups[i], x, y, z);
            let bucket = grid.get(key);
            if (!bucket) grid.set(key, bucket = {ids:[], overflow:false});
            if (bucket.ids.length < BUCKET_LIMIT) bucket.ids.push(i);
            else bucket.overflow = true;
        }
    }
    function completeNeighbours(id) {
        if (!grid) prepareGrid();
        const at = id * 3;
        const point = [positions[at], positions[at + 1], positions[at + 2]];
        const origin = point.map(value => Math.floor(value / MAX_DISTANCE));
        const cells = [];
        for (let x = origin[0] - 1; x <= origin[0] + 1; x++) {
            for (let y = origin[1] - 1; y <= origin[1] + 1; y++) {
                for (let z = origin[2] - 1; z <= origin[2] + 1; z++) {
                    const bucket = grid.get(cellKey(groups[id], x, y, z));
                    if (!bucket) continue;
                    const cell = [x, y, z];
                    let squared = 0;
                    for (let axis = 0; axis < 3; axis++) {
                        const gap = Math.max(cell[axis] * MAX_DISTANCE - point[axis], 0,
                            point[axis] - (cell[axis] + 1) * MAX_DISTANCE);
                        squared += gap * gap;
                    }
                    if (squared <= MAX_DISTANCE * MAX_DISTANCE) cells.push({bucket, squared, x, y, z});
                }
            }
        }
        cells.sort((a, b) => a.squared - b.squared || a.x - b.x || a.y - b.y || a.z - b.z);
        let complete = true, checked = 0;
        const list = neighbours[id];
        for (const {bucket, squared} of cells) {
            if (list.length === MAX_NEIGHBOURS && squared > list.at(-1).distance ** 2) break;
            if (bucket.overflow) complete = false;
            for (const other of bucket.ids) {
                if (checked++ === QUERY_LIMIT) return false;
                const pair = candidate(id, other);
                if (pair) insert(id, other, pair.distance, pair.first);
            }
        }
        return complete;
    }

    const triangleVertices = new Float32Array(count * STRIDE);
    const surfelVertices = new Float32Array(count * 4 * STRIDE);
    const surfelIndices = new Uint16Array(count * 6);
    function put(buffer, at, x, y, z, nx, ny, nz, u, v, cavity) {
        buffer[at] = x; buffer[at + 1] = y; buffer[at + 2] = z;
        buffer[at + 3] = nx; buffer[at + 4] = ny; buffer[at + 5] = nz;
        buffer[at + 6] = u; buffer[at + 7] = v; buffer[at + 8] = cavity;
    }
    for (let i = 0; i < count; i++) {
        const list = neighbours[i];
        const complete = list.length >= MIN_NEIGHBOURS || completeNeighbours(i);
        let radius = MIN_RADIUS, cavity = 0;
        if (complete && list.length >= MIN_NEIGHBOURS) {
            const middle = Math.floor(list.length / 2);
            const spacing = list.length % 2 ? list[middle].distance : (list[middle - 1].distance + list[middle].distance) / 2;
            radius = clamp(spacing * .75, MIN_RADIUS, MAX_RADIUS);
            cavity = clamp(list.reduce((value, item) => value + item.displacement, 0) / list.length, -1, 1);
        }
        const at = i * 3;
        const x = positions[at], y = positions[at + 1], z = positions[at + 2];
        const nx = normals[at], ny = normals[at + 1], nz = normals[at + 2];
        // Cross with a non-parallel axis, then n × tangent. The resulting
        // counter-clockwise quad has the same outward normal as its source.
        let tx = Math.abs(ny) < .88 ? -nz : 0;
        let ty = Math.abs(ny) < .88 ? 0 : nz;
        let tz = Math.abs(ny) < .88 ? nx : -ny;
        const norm = Math.hypot(tx, ty, tz);
        tx /= norm; ty /= norm; tz /= norm;
        const bx = ny * tz - nz * ty;
        const by = nz * tx - nx * tz;
        const bz = nx * ty - ny * tx;
        put(triangleVertices, i * STRIDE, x, y, z, nx, ny, nz, 0, 0, cavity);
        for (let corner = 0; corner < 4; corner++) {
            const [u, v] = CORNERS[corner];
            put(surfelVertices, (i * 4 + corner) * STRIDE,
                x + radius * (tx * u + bx * v), y + radius * (ty * u + by * v), z + radius * (tz * u + bz * v),
                nx, ny, nz, u, v, cavity);
        }
        const first = i * 4;
        surfelIndices.set([first, first + 1, first + 2, first, first + 2, first + 3], i * 6);
    }
    return {pointCount:count, stride:STRIDE, triangleVertices, surfelVertices, surfelIndices};
}

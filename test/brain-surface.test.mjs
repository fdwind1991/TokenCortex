import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const sourceBytes = readFileSync(new URL('../public/brain.points.json', import.meta.url));
const source = JSON.parse(sourceBytes);
const surface = JSON.parse(readFileSync(new URL('../public/brain.surface.json', import.meta.url), 'utf8'));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const baseline = 'a25b5599d59890b38cda38acf14e20cdb2ad9fbe917efbd1ad456749dfd6e214';
// Exact indices from the immersive prototype at the provenance commit below.
const prototypeTopology = 'b84ca3b111dd66e0306e1ffacefffd961907cc8e8e5ce7ee467478d653ee9d83';
const epsilon = 1e-12;
const vector = (values, index) => values.slice(index * 3, index * 3 + 3);
const subtract = (a, b) => a.map((value, index) => value - b[index]);
const dot = (a, b) => a.reduce((total, value, index) => total + value * b[index], 0);
const length = vector => Math.hypot(...vector);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

test('surface topology is bound to the unchanged point cloud and exact prototype indices', () => {
    assert.equal(sha256(sourceBytes), baseline, 'Existing pulse vertices and their order must remain unchanged');
    assert.equal(surface.sourceSha256, baseline);
    assert.equal(surface.version, 1);
    assert.equal(surface.pointCount, 9800);
    assert.equal(surface.pointCount, source.count);
    assert.equal(source.positions.length, surface.pointCount * 3);
    assert.equal(source.normals.length, surface.pointCount * 3);
    assert.equal(source.groups.length, surface.pointCount);
    assert.ok(source.positions.every(Number.isFinite));
    assert.ok(source.normals.every(Number.isFinite));
    assert.equal(surface.edges.length, 36302);
    assert.equal(surface.triangles.length, 34986);
    assert.equal(sha256(JSON.stringify({edges: surface.edges, triangles: surface.triangles})), prototypeTopology);
    assert.equal(surface.provenanceCommit, '2137061454d50e845c394f36ca13057e32e4d429');
    assert.deepEqual(Object.keys(surface).sort(), [
        'version', 'pointCount', 'sourceSha256', 'edges', 'triangles', 'attribution', 'provenanceCommit',
    ].sort(), 'The surface asset must not contain project regions, routes or synthetic activity');
    for (const field of ['author', 'source', 'license', 'license_url']) {
        assert.equal(surface.attribution[field], source.attribution[field]);
    }
    assert.equal(surface.attribution.license, 'CC BY-SA 3.0');
});

test('surface links stay local, tangential and within their original anatomical groups', () => {
    const visited = new Set();
    let previous = -1;
    for (let index = 0; index < surface.edges.length; index += 2) {
        const [a, b] = surface.edges.slice(index, index + 2);
        assert.ok(Number.isInteger(a) && Number.isInteger(b));
        assert.ok(a >= 0 && a < b && b < surface.pointCount, `Invalid edge at ${index / 2}`);
        const key = a * surface.pointCount + b;
        assert.ok(key > previous, 'Edges must be unique and canonically ordered');
        previous = key;
        assert.equal(source.groups[a], source.groups[b], `Edge ${a},${b} crosses anatomical groups`);
        const delta = subtract(vector(source.positions, b), vector(source.positions, a));
        const distance = length(delta);
        assert.ok(distance > 0 && distance <= 0.09 + epsilon, `Edge ${a},${b} spans ${distance}`);
        const normalA = vector(source.normals, a);
        const normalB = vector(source.normals, b);
        assert.ok(dot(normalA, normalB) >= 0.1 - epsilon, 'Links must not bridge opposite-facing surfaces');
        assert.ok(Math.max(Math.abs(dot(delta, normalA)), Math.abs(dot(delta, normalB))) / distance <= 0.82 + epsilon,
            'Links must follow the surface instead of cutting through it');
        visited.add(a);
        visited.add(b);
    }
    assert.ok(visited.size > 9000, 'Surface links must retain broad coverage of the original point cloud');
});

test('surface triangles have valid winding, bounded size and at most two faces per edge', () => {
    const seen = new Set();
    const incidence = new Map();
    for (let index = 0; index < surface.triangles.length; index += 3) {
        const ids = surface.triangles.slice(index, index + 3);
        assert.ok(ids.every(id => Number.isInteger(id) && id >= 0 && id < surface.pointCount));
        assert.equal(new Set(ids).size, 3, 'A face must use three different vertices');
        const canonical = [...ids].sort((a, b) => a - b).join(',');
        assert.ok(!seen.has(canonical), `Duplicate face ${canonical}`);
        seen.add(canonical);
        const [a, b, c] = ids;
        assert.equal(source.groups[a], source.groups[b], `Face ${canonical} crosses anatomical groups`);
        assert.equal(source.groups[a], source.groups[c], `Face ${canonical} crosses anatomical groups`);

        const [pa, pb, pc] = ids.map(id => vector(source.positions, id));
        const [na, nb, nc] = ids.map(id => vector(source.normals, id));
        const ab = subtract(pb, pa);
        const ac = subtract(pc, pa);
        const bc = subtract(pc, pb);
        const lengths = [length(ab), length(ac), length(bc)];
        assert.ok(Math.min(...lengths) >= 0.006 - epsilon && Math.max(...lengths) <= 0.115 + epsilon,
            `Face ${canonical} has an oversized or collapsed edge`);
        assert.ok(Math.min(dot(na, nb), dot(na, nc), dot(nb, nc)) >= 0.18 - epsilon);
        const faceNormal = cross(ab, ac);
        const twiceArea = length(faceNormal);
        assert.ok(twiceArea >= 0.00006 - epsilon, `Degenerate face ${canonical}`);
        const meanNormal = na.map((value, axis) => value + nb[axis] + nc[axis]);
        const alignment = dot(faceNormal, meanNormal) / (twiceArea * length(meanNormal));
        assert.ok(alignment >= 0.72 - epsilon, `Face ${canonical} has incorrect winding or cuts across a fold`);
        const quality = 2 * Math.sqrt(3) * twiceArea / lengths.reduce((total, value) => total + value ** 2, 0);
        assert.ok(quality >= 0.24 - epsilon, `Face ${canonical} is too narrow`);

        for (const [first, second] of [[a, b], [a, c], [b, c]]) {
            const edge = Math.min(first, second) * surface.pointCount + Math.max(first, second);
            const count = (incidence.get(edge) ?? 0) + 1;
            assert.ok(count <= 2, 'More than two faces share an edge');
            incidence.set(edge, count);
        }
    }
});

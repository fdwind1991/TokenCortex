import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { prepareSurfaceDetail } from '../public/brain-surface-detail.mjs';

const vector = (buffer, at) => Array.from(buffer.slice(at, at + 3));
const subtract = (a, b) => a.map((value, i) => value - b[i]);
const dot = (a, b) => a.reduce((total, value, i) => total + value * b[i], 0);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const close = (actual, expected, tolerance = 2e-7) => assert.ok(Math.abs(actual - expected) <= tolerance,
    `${actual} differs from ${expected}`);
const radiusAt = (detail, id = 0) => Math.hypot(...subtract(
    vector(detail.surfelVertices, (id * 4 + 1) * 9), vector(detail.surfelVertices, id * 4 * 9))) / 2;

function fixture(points, edges = [], groups = points.map(() => 0), normals = points.map(() => [0,0,1])) {
    return {
        mesh:{positions:points.flat(), normals:normals.flat(), groups},
        topology:{version:1, pointCount:points.length, edges},
    };
}
const prepare = ({mesh, topology}) => prepareSurfaceDetail(mesh, topology);

test('the real surface yields bounded deterministic buffers without moving any source vertex', () => {
    const mesh = JSON.parse(readFileSync(new URL('../public/brain.points.json', import.meta.url), 'utf8'));
    const topology = JSON.parse(readFileSync(new URL('../public/brain.surface.json', import.meta.url), 'utf8'));
    const before = JSON.stringify({mesh, topology});
    for (const array of [mesh.positions, mesh.normals, mesh.groups, topology.edges, topology.triangles]) Object.freeze(array);
    const detail = prepareSurfaceDetail(mesh, topology);
    assert.equal(JSON.stringify({mesh, topology}), before);
    assert.deepEqual(prepareSurfaceDetail(mesh, topology), detail, 'Preparation must be byte-deterministic');
    const {triangleVertices, surfelVertices, surfelIndices} = detail;
    assert.equal(detail.pointCount, 9800);
    assert.equal(detail.stride, 9);
    assert.ok(triangleVertices instanceof Float32Array && surfelVertices instanceof Float32Array);
    assert.ok(surfelIndices instanceof Uint16Array);
    assert.equal(triangleVertices.length, 88200);
    assert.equal(surfelVertices.length, 352800);
    assert.equal(surfelIndices.length, 58800);
    assert.equal(triangleVertices.byteLength + surfelVertices.byteLength + surfelIndices.byteLength, 1881600);
    assert.ok(triangleVertices.every(Number.isFinite) && surfelVertices.every(Number.isFinite));

    const uv = [[-1,-1], [1,-1], [1,1], [-1,1]];
    for (let id = 0; id < detail.pointCount; id++) {
        const centre = mesh.positions.slice(id * 3, id * 3 + 3);
        const normal = vector(triangleVertices, id * 9 + 3);
        close(Math.hypot(...normal), 1);
        assert.deepEqual(vector(triangleVertices, id * 9), centre.map(Math.fround));
        assert.equal(triangleVertices[id * 9 + 6], 0);
        assert.equal(triangleVertices[id * 9 + 7], 0);
        assert.ok(Math.abs(triangleVertices[id * 9 + 8]) <= 1);
        const corners = [];
        for (let corner = 0; corner < 4; corner++) {
            const at = (id * 4 + corner) * 9;
            const position = vector(surfelVertices, at);
            corners.push(position);
            close(dot(subtract(position, centre), normal), 0);
            assert.deepEqual(vector(surfelVertices, at + 3), normal);
            assert.deepEqual(Array.from(surfelVertices.slice(at + 6, at + 8)), uv[corner]);
            assert.equal(surfelVertices[at + 8], triangleVertices[id * 9 + 8]);
        }
        for (let axis = 0; axis < 3; axis++) close(corners.reduce((sum, p) => sum + p[axis], 0) / 4, centre[axis]);
        const radius = radiusAt(detail, id);
        assert.ok(radius >= .012 - 2e-7 && radius <= .055 + 2e-7);
        const right = subtract(corners[1], corners[0]), up = subtract(corners[3], corners[0]);
        close(dot(right, up), 0);
        close(Math.hypot(...right), Math.hypot(...up));
        assert.ok(dot(cross(right, up), normal) > 0, 'Quad winding must face the original normal');
        const first = id * 4;
        assert.deepEqual(Array.from(surfelIndices.slice(id * 6, id * 6 + 6)),
            [first, first + 1, first + 2, first, first + 2, first + 3]);
    }
    assert.ok(surfelIndices.every(id => id >= 0 && id < detail.pointCount * 4));
});

test('radius follows median local spacing, rejects outliers and stays within conservative limits', () => {
    const local = fixture([[0,0,0], [.04,0,0], [-.04,0,0], [0,.04,0], [0,-.1,0]], [0,1, 0,2, 0,3, 0,4]);
    close(radiusAt(prepare(local)), .03);
    const reordered = {...local, topology:{...local.topology, edges:[4,0, 3,0, 1,0, 2,0, 0,1, 0,0]}};
    assert.deepEqual(prepare(local), prepare(reordered), 'Edge order, duplicates and self-links must not alter the local estimate');
    for (const [spacing, expected] of [[.008,.012], [.09,.055]]) {
        const data = fixture([[0,0,0], [spacing,0,0], [-spacing,0,0], [0,spacing,0]], [0,1, 0,2, 0,3]);
        close(radiusAt(prepare(data)), expected);
    }
    const isolated = prepare(fixture([[0,0,0], [.2,0,0], [-.2,0,0], [0,.2,0]]));
    close(radiusAt(isolated), .012);
    assert.equal(isolated.triangleVertices[8], 0);
});

test('sparse fallback follows the same group and tangent surface instead of filling across a fissure', () => {
    const points = [[0,0,0], [.04,0,0], [-.04,0,0], [0,.04,0],
        [.005,0,0], [-.005,0,0], [0,.005,0], [0,0,.005], [.006,.006,0]];
    const normals = points.map(() => [0,0,3]);
    normals[8] = [0,0,-1];
    const data = fixture(points, [0,4, 0,7, 0,8], [0,0,0,0,1,1,1,0,0], normals);
    const detail = prepare(data);
    close(radiusAt(detail), .03);
    assert.equal(detail.triangleVertices[8], 0);
    assert.deepEqual(vector(detail.triangleVertices, 3), [0,0,1]);
    assert.deepEqual(data.mesh.normals.slice(0,3), [0,0,3], 'Normalizing the buffer must not change its source');
});

test('cavity keeps the sign of a local fold and is independent of uniform spatial scale', () => {
    function fold(height, scale = 1) {
        return fixture([[0,0,0], [.04,0,height], [-.04,0,height], [0,.04,height], [0,-.04,height]]
            .map(point => point.map(value => value * scale)), [0,1, 0,2, 0,3, 0,4]);
    }
    const concave = prepare(fold(.006)).triangleVertices[8];
    const convex = prepare(fold(-.006)).triangleVertices[8];
    assert.ok(concave > 0 && convex < 0);
    close(concave, -convex);
    close(prepare(fold(.006, 1.5)).triangleVertices[8], concave);
    assert.equal(prepare(fold(0)).triangleVertices[8], 0);
});

test('oversubscribed spatial cells use a small neutral fallback and invalid inputs cannot overflow indices', () => {
    const crowded = prepare(fixture(Array.from({length:256}, () => [0,0,0])));
    for (let id = 0; id < crowded.pointCount; id++) {
        close(radiusAt(crowded, id), .012);
        assert.equal(crowded.triangleVertices[id * 9 + 8], 0);
    }
    assert.equal(crowded.triangleVertices.byteLength + crowded.surfelVertices.byteLength + crowded.surfelIndices.byteLength,
        crowded.pointCount * 192);
    assert.throws(() => prepareSurfaceDetail({positions:new Float32Array(16385 * 3)}, {}), /16384/);
    assert.throws(() => prepare(fixture([[0,0,0]], [0,1])), /edge index/);
    assert.throws(() => prepare(fixture([[0,0,0]], [], [0], [[0,0,0]])), /normal/);
    assert.throws(() => prepare(fixture([[Infinity,0,0]])), /geometry/);
    assert.throws(() => prepare(fixture([[0,0,0]], new Uint16Array(80002))), /bounded topology/);
    const data = fixture([[0,0,0]]);
    assert.throws(() => prepareSurfaceDetail(data.mesh, {...data.topology, pointCount:2}), /does not match/);
});

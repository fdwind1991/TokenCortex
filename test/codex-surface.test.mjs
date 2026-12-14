import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../public/codex-usage.js', import.meta.url), 'utf8');
const helper = source.match(/^    function cortexSurface\([\s\S]*?^    }/m);
assert.ok(helper, 'Missing cortexSurface');
const cortexSurface = new Function(helper[0]+'\nreturn cortexSurface;')();

const positions = Array.from({length: 16}, (_,id) => [id,0,0]);
const points = new Map(positions.map((point,id) => [point,id]));
const faces = [0,1,6, 2,3,7, 0,3,8, 0,5,9, 3,4,5, 5,10,11].map(id => positions[id]);
const route = (...ids) => ({active: new Set(ids)});
const project = models => ({routes: new Map(models)});
const layout = {
    physical: {
        anchors: new Map([
            ['p01',project([['modelA',route(0,1)],['modelB',route(5)]])],
            ['p02',project([['modelA',route(2,3,4)]])],
        ]),
    },
    graph: new Map([[1,{a:0,b:1}],[2,{a:2,b:3}],[3,{a:3,b:4}]]),
    focus: 0,
};
const blue = [.2,.4,.8,.96], orange = [.9,.45,.2,.96], pink = [.9,.2,.4,.96];

test('surface reflection is local to one measured route in either focus', () => {
    const projectColors = new Map([['p01',blue],['p02',orange]]);
    const projects = cortexSurface(faces,points,layout,projectColors);
    const models = cortexSurface(faces,points,{...layout,focus:1},new Map([['modelA',pink],['modelB',orange]]));
    const pigment = scene => new Map([...scene.faces].map(([id,{color}]) => [id,color]));
    assert.deepEqual(pigment(projects), new Map([[0,blue],[1,blue],[3,orange],[4,orange],[12,orange],[13,orange],[15,blue]]));
    assert.deepEqual(pigment(models), new Map([[0,pink],[1,pink],[3,pink],[4,pink],[12,pink],[13,pink],[15,orange]]));
    assert.equal(projects.faces.get(0).strength,1);
    assert.ok(projects.faces.get(15).strength < .5);
    assert.deepEqual([...projects.faces].map(([id,{strength}])=>[id,strength]),
        [...models.faces].map(([id,{strength}])=>[id,strength]));
    assert.equal(projects.density,models.density);
    assert.deepEqual([...layout.graph.keys()],[1,2,3]);
});

test('quiet faces stay neutral and active effort tint stays on its own point', () => {
    const faded = [...orange.slice(0,3),.055];
    const colors = new Map([['p01',blue],['p02',faded]]);
    const result = cortexSurface(faces,points,layout,colors,new Map([[0,pink]]));
    assert.ok(result.faces.size<7);
    assert.ok(!result.faces.has(3), 'a dimmed route must not reflect');
    const sparse = new Map([...points,...Array.from({length: 30}, (_,id) => [[id,1,0],id+16])]);
    assert.equal(cortexSurface(faces,sparse,layout,colors),null);
    colors.set('p02',orange);
    const active = cortexSurface(faces,points,layout,colors,new Map([[0,pink]]));
    assert.equal(active.faces.get(0).color,pink);
    assert.equal(active.faces.get(1).color,blue);
    assert.equal(active.faces.size,7);
    assert.equal(cortexSurface(faces,points,{...layout,graph:new Map()},colors),null);
});

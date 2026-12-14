import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../public/codex-usage.js', import.meta.url), 'utf8');
const meshSource = ['projectProfile', 'modelPlan', 'cortexMesh', 'cortexTargets', 'routeScale', 'cortexContacts'].map(name => {
    const match = source.match(new RegExp('^    function '+name+'\\([\\s\\S]*?^    }', 'm'));
    assert.ok(match, 'Missing '+name);
    return match[0];
}).join('\n');
const { cortexMesh, modelPlan, projectProfile, cortexContacts } = new Function(
    meshSource+'\nreturn { cortexMesh, modelPlan, projectProfile, cortexContacts };',
)();

const positions = [];
for (let z=0;z<2;z++) for (let y=0;y<8;y++) for (let x=0;x<8;x++) positions.push(x*.112,y*.112,z*.112);
const readings = tuples => tuples.map(([project, model, value]) => ({ keys: [project, model], value }));
const records = readings([
    ['p01', 'mA', 110], ['p02', 'mA', 90], ['p01', 'mB', 65], ['p02', 'mTiny', 1], ['p03', 'mC', 40],
]);
const profile = projectProfile([{ records }]);

function scene(focus, { mesh = cortexMesh(positions), rows = records, model = null, subset = null, physical, efforts } = {}) {
    const active = (subset ?? rows).filter(({ keys }) => model === null || keys[1] === model);
    const nodes = dimension => {
        const totals = new Map();
        for (const { keys, value } of active) {
            const key = keys[dimension];
            totals.set(key, (totals.get(key) ?? 0)+value);
        }
        return [...totals].sort(([a],[b]) => a.localeCompare(b)).map(([key,value]) => ({ key, value }));
    };
    const plan = modelPlan(rows, model, 0, subset, profile.pairs, profile.pairPeaks);
    plan.nodes = nodes(0);
    plan.focus = focus;
    if (efforts) plan.efforts = efforts;
    const unit = mesh.projectUnit(profile.weights, profile.peaks, 10, plan);
    const total = active.reduce((sum,{ value }) => sum+value, 0);
    return { unit, ...mesh.partition(nodes(focus), total, unit, profile.weights, plan, physical) };
}

const pair = (layout, primary, secondary) => layout.anchors.get(primary).routes.get(secondary).active;
const points = layout => new Set([...layout.anchors.values()].flatMap(({ active }) => [...active]));
const edges = layout => new Map([...layout.graph].map(([id, { a, b }]) => [id, [a,b]]));

function assertTranspose(projects, models) {
    assert.equal(projects.unit, models.unit);
    assert.deepEqual(points(models), points(projects));
    assert.deepEqual(edges(models), edges(projects));
    const owners = new Map();
    for (const [project, anchor] of projects.anchors) for (const [model, { active }] of anchor.routes) {
        assert.deepEqual(pair(models, model, project), active);
        const owner = { project, model };
        for (const point of active) {
            assert.ok(!owners.has(point), 'fixture needs disjoint routes');
            owners.set(point, owner);
        }
    }
    const modelCounts = new Map([...models.anchors].map(([model]) => [model, 0]));
    for (const [id, edge] of projects.graph) {
        const owner = owners.get(edge.a);
        assert.ok(owner);
        assert.equal(owners.get(edge.b), owner);
        assert.equal(edge.key, owner.project);
        assert.equal(models.graph.get(id).key, owner.model);
        modelCounts.set(owner.model, modelCounts.get(owner.model)+1);
    }
    assert.deepEqual(models.counts, modelCounts);
}

test('project and model focus share exact route geometry across reuse and independent builds', () => {
    const mesh = cortexMesh(positions);
    const projects = scene(0, { mesh });
    const reused = scene(1, { mesh, physical: projects.physical });
    const rebuilt = scene(1, { rows: [...records].reverse() });
    assert.ok(projects.physical);
    assert.equal(reused.physical, projects.physical);
    assert.notEqual(rebuilt.physical, projects.physical);
    assertTranspose(projects, reused);
    assertTranspose(projects, rebuilt);
    assert.equal(reused.counts.get('mA'), Math.round(110/reused.unit)+Math.round(90/reused.unit));
    assert.equal(reused.counts.get('mTiny'), 0);
    assert.equal(pair(reused, 'mTiny', 'p02').size, 1);
});

test('filter and token subselect keep the same physical pair even without reuse', () => {
    const full = scene(0);
    const filtered = scene(0, { model: 'mA' });
    const filteredModels = scene(1, { model: 'mA' });
    assertTranspose(filtered, filteredModels);
    assert.deepEqual([...filtered.anchors.keys()], ['p01', 'p02']);
    assert.deepEqual([...filteredModels.anchors.keys()], ['mA']);
    for (const project of filtered.anchors.keys()) {
        assert.deepEqual(pair(filteredModels, 'mA', project), pair(full, project, 'mA'));
    }

    const subset = readings([['p01', 'mA', 30], ['p02', 'mA', 15], ['p01', 'mB', 40]]);
    const projects = scene(0, { model: 'mA', subset });
    const models = scene(1, { model: 'mA', subset });
    assertTranspose(projects, models);
    assert.deepEqual([...models.anchors.keys()], ['mA']);
    assert.equal(models.counts.get('mA'), Math.round(30/models.unit)+Math.round(15/models.unit));
    for (const [id, endpoints] of edges(models)) assert.deepEqual(endpoints, edges(filteredModels).get(id));
    for (const [project, { active }] of models.anchors.get('mA').routes) {
        const original = pair(filteredModels, 'mA', project);
        assert.ok(active.size>1 && active.size<original.size);
        for (const id of active) assert.ok(original.has(id));
    }
});

test('effort partitions measured points without moving lines or sharing points between levels or projects', () => {
    const subset = readings([['p01', 'mA', 65], ['p02', 'mA', 35], ['p01', 'mB', 4]]);
    const efforts = new Map([
        ['mA', new Map([
            ['p01', new Map([['high', 45], ['unknown', 20]])],
            ['p02', new Map([['low', 15], ['unknown', 20]])],
        ])],
        ['mB', new Map([['p01', new Map([['unknown', 1], ['high', 3]])]])],
    ]);

    const baseline = scene(0, { subset });
    const projects = scene(0, { subset, efforts });
    const models = scene(1, { subset, efforts });
    assertTranspose(projects, models);
    assert.deepEqual(points(projects), points(baseline));
    assert.deepEqual(edges(projects), edges(baseline));

    const seen = new Set();
    for (const [model, byProject] of efforts) for (const [project, levels] of byProject) {
        const route = projects.anchors.get(project).routes.get(model);
        const modelRoute = models.anchors.get(model).routes.get(project);
        assert.deepEqual(route.active, pair(baseline, project, model));
        assert.deepEqual(modelRoute.efforts, route.efforts);
        const expected = model === 'mB' ? new Map([['high', 3]]) : levels;
        assert.deepEqual(new Map([...route.efforts].map(([level, { value }]) => [level, value])), expected);

        const assigned = new Set();
        for (const { active } of route.efforts.values()) {
            assert.ok(active.size > 0);
            for (const id of active) {
                assert.ok(route.active.has(id));
                assert.ok(!seen.has(id), 'point assigned to multiple effort levels or routes');
                assigned.add(id);
                seen.add(id);
            }
        }
        assert.deepEqual(assigned, route.active);
    }
    assert.equal(pair(models, 'mB', 'p01').size, 1);
    assert.equal(models.counts.get('mB'), 0);
});

test('reasoning detail stays inside its parent and each level uses its own vertices at both ports', () => {
    const mesh=cortexMesh(positions);
    const rows=readings([['project','model',1000]]);
    const subset=readings([['project','model',200]]);
    const profile=projectProfile([{records:rows}]);
    const levels=new Map([['low',40],['medium',80],['high',60],['unknown',20]]);
    const plan=modelPlan(rows,null,0,subset,profile.pairs,profile.pairPeaks);
    plan.efforts=new Map([['model',new Map([['project',levels]])]]);
    plan.nodes=[{key:'project',value:200}];
    const base=mesh.projectUnit(profile.weights,profile.peaks,20,plan);
    plan.effortScale=.25;
    const unit=mesh.projectUnit(profile.weights,profile.peaks,20,plan);
    assert.equal(unit,base*.25);
    const parent=mesh.partition([{key:'project',value:1000}],1000,base,profile.weights,
        modelPlan(rows,null,0,null,profile.pairs,profile.pairPeaks));
    const input={dim:0,key:'project'}, output={dim:1,key:'model'};
    const ports=Array.from(levels,([effort,n])=>({dim:1,key:'model',effort,weights:new Map([['project',n]])}));
    const tours=[];
    for (const focus of [0,1]) {
        const nodes=[{key:focus ? 'model' : 'project',value:200}];
        const layout=mesh.partition(nodes,200,unit,profile.weights,{...plan,focus});
        assert.equal(layout.graph.size,Math.round(200/unit));
        for (const id of layout.graph.keys()) assert.ok(parent.graph.has(id));
        const route=layout.physical.anchors.get('project').routes.get('model');
        const {ids,paths}=cortexContacts(mesh.points,layout.anchors,[input,output,...ports],subset,focus,true,1000);
        assert.deepEqual(ids.get(input),ids.get(output));
        const all=new Set();
        for (const port of ports) {
            assert.equal(ids.get(port).size,1);
            const seed=[...ids.get(port)][0];
            assert.ok(ids.get(input).has(seed));
            assert.equal(paths.get(seed).level,port.effort);
        }
        for (const {level,tour} of paths.values()) for (const id of tour) {
            assert.ok(route.efforts.get(level).active.has(id));
            assert.ok(!all.has(id));
            all.add(id);
        }
        assert.deepEqual(all,route.active);
        tours.push([...paths].map(([id,path])=>[id,path.level,path.tour]));
    }
    assert.deepEqual(tours[0],tours[1]);
});

test('a scarce effort colour can displace a stronger one to another measured contact', () => {
    const subset = readings([['p01', 'mA', 4], ['p02', 'mA', 65]]);
    const effortLevels = new Map([
        ['p01', new Map([['high', 3], ['medium', 1]])],
        ['p02', new Map([['high', 2], ['low', 20], ['ultra', 22], ['unknown', 21]])],
    ]);
    const efforts = new Map([['mA', effortLevels]]);
    const baseline = scene(0, { subset });
    const projects = scene(0, { subset, efforts });
    const models = scene(1, { subset, efforts, rows: [...records].reverse() });
    assertTranspose(projects, models);
    assert.deepEqual(points(projects), points(baseline));
    assert.deepEqual(edges(projects), edges(baseline));
    assert.equal(pair(baseline, 'p01', 'mA').size, 1);
    const allLevels = new Set();
    for (const [project, route] of models.anchors.get('mA').routes) {
        const used = new Set();
        assert.deepEqual(route.efforts, projects.anchors.get(project).routes.get('mA').efforts);
        for (const [level, part] of route.efforts) {
            assert.equal(part.value, effortLevels.get(project).get(level));
            assert.ok(part.active.size);
            for (const id of part.active) {
                assert.ok(route.active.has(id));
                assert.ok(!used.has(id));
                used.add(id);
            }
            allLevels.add(level);
        }
        assert.deepEqual(used, route.active);
    }
    assert.deepEqual(new Set(models.anchors.get('mA').routes.get('p01').efforts.keys()), new Set(['medium']));
    assert.deepEqual(allLevels, new Set(['low', 'medium', 'high', 'ultra', 'unknown']));
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { demoUsage } from '../lib/demo.mjs';

const source = readFileSync(new URL('../public/codex-usage.js', import.meta.url), 'utf8');
const atlasSource = ['projectProfile','modelPlan','cortexMesh'].map(name=>{
    const match = source.match(new RegExp('^    function '+name+'\\([\\s\\S]*?^    }','m'));
    assert.ok(match,'Missing '+name);
    return match[0];
}).join('\n');
const {cortexMesh,modelPlan,projectProfile} = new Function(
    atlasSource+'\nreturn {cortexMesh,modelPlan,projectProfile};',
)();
const positions = [];
for (let z=0;z<2;z++) for (let y=0;y<8;y++) for (let x=0;x<8;x++) positions.push(x*.112,y*.112,z*.112);

function records(primary, tuples) {
    return tuples.map(([first,second,value])=>({keys:primary ? [second,first] : [first,second],value}));
}
function pair(layout,key,id) {
    return layout.anchors.get(key).routes.get(id).active;
}
function isSubset(a,b) {
    return [...a].every(value=>b.has(value));
}
function scene(mesh, profile, primary, readings, selected=null, subset=null, peakPairs=profile.pairPeaks) {
    const active = new Map();
    const matches = selected == null ? () => true : id => [selected].flat().includes(id);
    for (const {keys,value} of subset ?? readings) if (matches(keys[1-primary])) {
        const key = keys[primary];
        active.set(key,(active.get(key) ?? 0)+value);
    }
    const nodes = [...active].map(([key,value])=>({key,value}));
    const plan = modelPlan(readings,selected,primary,subset,profile.pairs,peakPairs);
    const unit = mesh.projectUnit(profile.weights,profile.peaks,5,plan);
    return {unit,...mesh.partition(nodes,nodes.reduce((sum,node)=>sum+node.value,0),unit,profile.weights,plan)};
}

test('historical pairs keep their points when daily rankings flip or the period grows in either orientation',()=>{
    for (const primary of [0,1]) {
        const mesh = cortexMesh(positions);
        const dayA = records(primary,[['root','one',120],['root','two',30],['other','one',20]]);
        const dayB = records(primary,[['root','one',30],['root','two',120],['other','one',20]]);
        const doubled = records(primary,[['root','one',240],['root','two',60],['other','one',40]]);
        const profile = projectProfile([dayA,dayB,doubled].map(records=>({records})),undefined,primary);
        const a = scene(mesh,profile,primary,dayA);
        const b = scene(mesh,profile,primary,dayB);
        const c = scene(mesh,profile,primary,doubled);
        for (const [smaller,larger,id] of [[a,b,'two'],[b,a,'one'],[a,c,'one'],[a,c,'two']]) {
            const from = pair(smaller,'root',id), to = pair(larger,'root',id);
            assert.ok(to.size>from.size,'test pair must genuinely grow');
            assert.ok(isSubset(from,to),id+' was relocated during growth');
        }
        assert.ok([...pair(a,'root','one')].every(id=>!pair(b,'root','two').has(id)));
        const period = [...dayA,...dayB,...doubled];
        const periodPeaks = projectProfile([{records:period}],undefined,primary).pairPeaks;
        const whole = scene(mesh,profile,primary,period,null,null,periodPeaks);
        const again = scene(mesh,profile,primary,[...period].reverse(),null,null,periodPeaks);
        for (const id of ['one','two']) {
            assert.deepEqual(pair(whole,'root',id),pair(again,'root',id));
            const stable = pair(whole,'root',id);
            assert.ok(stable.size>1&&isSubset(pair(a,'root',id),stable));
        }
    }
});

test('equal recorded volumes have equal budgets and selections retain only their own original edges',()=>{
    for (const primary of [0,1]) {
        const mesh = cortexMesh(positions);
        const complete = records(primary,[['root','one',110],['root','two',110]]);
        const profile = projectProfile([{records:complete}],undefined,primary);
        const full = scene(mesh,profile,primary,complete);
        const one = scene(mesh,profile,primary,complete,'one');
        const two = scene(mesh,profile,primary,complete,'two');
        const narrow = scene(mesh,profile,primary,complete,['one','two'],records(primary,[['root','one',30],['root','two',15]]));
        assert.equal(one.unit,two.unit);
        assert.equal(one.unit,narrow.unit);
        assert.equal(one.graph.size,Math.round(110/one.unit));
        assert.equal(two.graph.size,one.graph.size);
        assert.equal(full.graph.size,one.graph.size+two.graph.size);
        assert.equal(narrow.graph.size,Math.round(30/narrow.unit)+Math.round(15/narrow.unit));
        for (const focused of [one,two,narrow]) for (const [id,edge] of focused.graph) {
            assert.equal(edge,full.graph.get(id));
        }
        for (const id of ['one','two']) assert.ok(isSubset(pair(narrow,'root',id),pair(full,'root',id)));
        const routes = [...full.anchors.get('root').routes.values()];
        assert.ok([...full.graph.values()].every(edge=>routes.some(({active})=>active.has(edge.a)&&active.has(edge.b))));
    }
});

test('low-volume pairs keep real contacts under both dominant and overloaded territories',()=>{
    for (const primary of [0,1]) {
        const mesh = cortexMesh(positions);
        const complete = records(primary,Array.from({length:mesh.points.length+3},(_,i)=>['root','pair'+i,i===0 ? 10000 : 1]));
        const profile = projectProfile([{records:complete}],undefined,primary);
        const full = scene(mesh,profile,primary,complete);
        assert.equal(full.anchors.get('root').routes.size,complete.length);
        assert.ok(full.anchors.get('root').active.size<=mesh.points.length);
        const chosen = scene(mesh,profile,primary,complete,'pair1');
        assert.equal(pair(chosen,'root','pair1').size,1);
        assert.deepEqual(pair(chosen,'root','pair1'),pair(full,'root','pair1'));
        assert.equal(chosen.graph.size,0);

        const few = records(primary,[['root','large',200],['root','tiny',1]]);
        const isolated=projectProfile([{records:few}],undefined,primary);
        const dominant = scene(mesh,isolated,primary,few);
        assert.ok(pair(dominant,'root','large').size>20);
        assert.equal(pair(dominant,'root','tiny').size,1);
        assert.equal(dominant.graph.size,Math.round(200/dominant.unit));
    }
});

test('the demo mesh grows each pair locally without crossing into another territory',()=>{
    const {positions}=JSON.parse(readFileSync(new URL('../public/brain.points.json',import.meta.url)));
    const mesh=cortexMesh(positions);
    const days=Object.values(demoUsage().days).map(row=>({
        records:Object.entries(row.projects).flatMap(([project,models])=>Object.entries(models)
            .map(([model,parts])=>({keys:[project,model],value:parts.reduce((s,n)=>s+n,0)}))),
    }));
    for (const primary of [0,1]) {
        const profile=projectProfile(days,undefined,primary);
        const series=new Map();
        for (const {records} of days) {
            if (!records.length) continue;
            const layout=scene(mesh,profile,primary,records);
            const owners=new Map();
            for (const {keys,value} of records) {
                const route=pair(layout,keys[primary],keys[1-primary]);
                const key=keys.join('/');
                assert.ok(route.size);
                if (!series.has(key)) series.set(key,[]);
                series.get(key).push({value,route});
                for (const id of route) {
                    assert.ok(!owners.has(id),'two measured pairs share a point despite available space');
                    owners.set(id,key);
                }
            }
            for (const {a,b} of layout.graph.values()) {
                assert.equal(owners.get(a),owners.get(b));
                const length=Math.hypot(...mesh.points[a].map((x,i)=>x-mesh.points[b][i]));
                assert.ok(length<=.32,'measured link jumped outside the mesh neighbourhood: '+length);
            }
        }
        for (const values of series.values()) {
            values.sort((a,b)=>a.value-b.value);
            values.slice(1).forEach(({route},i)=>assert.ok(isSubset(values[i].route,route)));
        }
    }
});

test('sustained annual activity keeps most of the available line budget despite staggered peaks',()=>{
    const {positions}=JSON.parse(readFileSync(new URL('../public/brain.points.json',import.meta.url)));
    const mesh=cortexMesh(positions);
    const data=demoUsage();
    const days=Object.values(data.days).map(day=>({
        records:Object.entries(day.projects).flatMap(([project,models])=>Object.entries(models)
            .map(([model,parts])=>({keys:[project,model],value:parts.reduce((s,n)=>s+n,0)}))),
    }));
    const history=projectProfile(days);
    const records=days.flatMap(day=>day.records);
    const whole=projectProfile([{records}]);
    const plan=modelPlan(records,null,0,null,history.pairs,whole.pairPeaks);
    const nodes=Array.from(whole.peaks,([key,value])=>({key,value}));
    const budgetUnit=200000000;
    const unit=mesh.projectUnit(history.weights,whole.peaks,budgetUnit,plan);
    const layout=mesh.partition(nodes,data.tokens,unit,history.weights,plan);
    assert.ok(layout.graph.size>data.tokens/budgetUnit*.7,'a crowded route suppressed the annual network');
    assert.ok(layout.graph.size<=Math.ceil(data.tokens/unit));
    for (const [project,models] of whole.pairPeaks) for (const [model,value] of models) {
        const route=pair(layout,project,model);
        assert.ok(route.size && route.size<=Math.round(value/unit)+1);
    }
});

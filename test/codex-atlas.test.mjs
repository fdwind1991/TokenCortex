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

test('December 7 keeps measured routes visible at the compact budget and preserves them through filtering',t=>{
    const {positions}=JSON.parse(readFileSync(new URL('../public/brain.points.json',import.meta.url)));
    const data=demoUsage(), mesh=cortexMesh(positions);
    const days=Object.entries(data.days).map(([stamp,row])=>({
        stamp,row,
        records:Object.entries(row.projects).flatMap(([project,models])=>Object.entries(models)
            .map(([model,parts])=>({keys:[project,model],value:parts.reduce((s,n)=>s+n,0)}))),
    }));
    const atlas=projectProfile(days);
    const merge=(target,additional)=>{
        for (const [key,value] of additional) target.set(key,Math.max(target.get(key) ?? 0,value));
    };
    for (const [metric,index] of [['hours',3],['turns',4]]) {
        const work=projectProfile(days,({row})=>Number.isFinite(row[metric]) ?
            (row.work ?? []).filter(tuple=>tuple[index]>0).map(tuple=>({keys:tuple.slice(0,2),value:tuple[index]})) : []);
        merge(atlas.weights,work.weights);
        for (const [key,weights] of work.pairs) {
            if (!atlas.pairs.has(key)) atlas.pairs.set(key,new Map());
            merge(atlas.pairs.get(key),weights);
        }
    }
    const pathUnitSource=source.match(/^    function pathUnit\([\s\S]*?^    }/m)?.[0];
    assert.ok(pathUnitSource,'Missing path budget scale');
    const pathUnit=new Function(pathUnitSource+'\nreturn pathUnit;')();
    const day=days.find(({stamp})=>stamp==='2026-12-07');
    assert.ok(day?.records.length);
    const strongest=day.records.reduce((a,b)=>a.value>b.value?a:b);
    const [project,model]=strongest.keys;
    const nodesFor=(readings,dim)=>[...projectProfile([{records:readings}],undefined,dim).peaks]
        .map(([key,value])=>({key,value})).sort((a,b)=>a.key.localeCompare(b.key));
    const graphIds=layout=>new Set(layout.graph.keys());
    const vertices=layout=>new Set([...layout.anchors.values()].flatMap(({active})=>[...active]));
    for (const period of [days,days.slice(-30)]) {
        const {peaks,pairPeaks}=projectProfile(period);
        const ceiling=Math.max(...period.map(({row})=>row.tokens ?? 0));
        for (const budget of [990,1900]) {
            function layout(focus,filtered=false) {
                const visible=filtered ? [strongest] : day.records;
                const plan=modelPlan(day.records,filtered?model:null,0,null,atlas.pairs,pairPeaks);
                plan.nodes=nodesFor(visible,0);
                plan.focus=focus;
                const nominal=pathUnit(ceiling,true,budget);
                const unit=mesh.projectUnit(atlas.weights,peaks,nominal,plan);
                assert.equal(unit,nominal);
                return mesh.partition(nodesFor(visible,focus),filtered?strongest.value:day.row.tokens,unit,atlas.weights,plan);
            }
            const full=layout(0), transposed=layout(1), narrow=layout(0,true);
            const points=vertices(full);
            assert.ok(full.graph.size>=500,`Only ${full.graph.size} measured links at budget ${budget}`);
            assert.ok(points.size>=450,`Only ${points.size} real vertices at budget ${budget}`);
            assert.deepEqual(graphIds(transposed),graphIds(full));
            assert.deepEqual(vertices(transposed),points);
            assert.deepEqual(vertices(narrow),pair(full,project,model));
            assert.deepEqual(vertices(layout(1,true)),vertices(narrow));
            assert.ok(narrow.graph.size>0 && isSubset(graphIds(narrow),graphIds(full)));
            t.diagnostic(`${period.length} days, budget ${budget}: ${full.graph.size} measured links, ${points.size} vertices`);
        }
    }
});

test('a crowded pair reserves its peak capacity without changing any unrelated route',()=>{
    const mesh=cortexMesh(positions);
    const daily=records(0,[['steady','model-a',160],['crowded','model-b',160]]);
    const peak=records(0,[['steady','model-a',160],['crowded','model-b',16000]]);
    const atlas=projectProfile([{records:daily}]);
    function render(reference) {
        const {peaks,pairPeaks}=projectProfile([{records:reference}]);
        const plan=modelPlan(daily,null,0,null,atlas.pairs,pairPeaks);
        const nodes=[...plan.projects].map(([key,{total:value}])=>({key,value}));
        const unit=mesh.projectUnit(atlas.weights,peaks,5,plan);
        return {unit,...mesh.partition(nodes,320,unit,atlas.weights,plan)};
    }
    const ordinary=render(daily), busy=render(peak);
    assert.equal(busy.unit,ordinary.unit);
    assert.ok(busy.counts.get('crowded')<ordinary.counts.get('crowded'));
    assert.equal(busy.counts.get('steady'),32);
    assert.equal(ordinary.counts.get('steady'),32);
    assert.deepEqual(pair(busy,'steady','model-a'),pair(ordinary,'steady','model-a'));
    const edges=layout=>[...layout.graph].filter(([,edge])=>edge.key==='steady');
    assert.deepEqual(edges(busy),edges(ordinary));
});

test('a gap in a pair territory keeps fragments disconnected without drawing a long measured link',()=>{
    const mesh=cortexMesh([0,.112,.224,1.008,1.12,1.232].flatMap(x=>[x,0,0]));
    const daily=records(0,[['p','m',100]]);
    const atlas=projectProfile([{records:daily}]);
    const layout=scene(mesh,atlas,0,daily);
    const active=pair(layout,'p','m');
    assert.equal(active.size,3);
    assert.ok(layout.graph.size>=2);
    for (const {a,b} of layout.graph.values()) {
        assert.ok(active.has(a)&&active.has(b));
        assert.ok(Math.abs(mesh.points[a][0]-mesh.points[b][0])<.32);
    }
});

test('a half-line tie has the same edge prefix before and after the reasoning scale changes',()=>{
    const mesh=cortexMesh(Array.from({length:8},(_,i)=>[-.7+i*.2,0,0]).flat());
    const day=records(0,[['p','m',14],['p','m',4]]);
    const peak=records(0,[['p','m',36]]);
    const atlas=projectProfile([{records:day},{records:peak}]);
    function layout(detail) {
        const plan=modelPlan(day,null,0,detail ? day.slice(1) : null,atlas.pairs,atlas.pairPeaks);
        if (detail) plan.effortScale=4/18;
        const unit=mesh.projectUnit(atlas.weights,atlas.peaks,1,plan);
        const value=detail ? 4 : 18;
        return mesh.partition([{key:'p',value}],value,unit,atlas.weights,plan);
    }
    const parent=layout(false), detail=layout(true);
    assert.equal(parent.graph.size,4);
    assert.deepEqual([...detail.graph.keys()],[...parent.graph.keys()]);
    assert.deepEqual(pair(detail,'p','m'),pair(parent,'p','m'));
});

test('the integer budget of the selected parent caps reasoning even at large token counts',()=>{
    const grid=[];
    for (let z=0;z<10;z++) for (let y=0;y<10;y++) for (let x=0;x<10;x++) grid.push(x*.112,y*.112,z*.112);
    const mesh=cortexMesh(grid);
    const volume=2537715793796, reasoning=570164319965, peak=2913065736561;
    const rows=value=>records(0,[['p','m',value]]);
    const atlas=projectProfile([{records:rows(peak)}]);
    function layout(detail,role) {
        const value=detail ? reasoning : volume;
        const plan=modelPlan(rows(role ? peak : volume),null,0,rows(value),atlas.pairs,atlas.pairPeaks);
        if (detail) {
            plan.effortScale=reasoning/volume;
            if (role) plan.parents=modelPlan(rows(volume),null);
        }
        const unit=mesh.projectUnit(atlas.weights,atlas.peaks,2e9,plan);
        return mesh.partition([{key:'p',value}],value,unit,atlas.weights,plan);
    }
    for (const role of [false,true]) {
        const parent=layout(false,role), detail=layout(true,role);
        assert.equal(parent.graph.size,1159);
        assert.deepEqual([...detail.graph.keys()],[...parent.graph.keys()]);
        assert.deepEqual(pair(detail,'p','m'),pair(parent,'p','m'));
    }
});

test('Details reports the scoped average per visible line for tokens, hours and tasks',()=>{
    const fn=source.match(/^        function updateLegend\([\s\S]*?^        }/m)[0];
    const label=new Function('projection','counts',`
        const number=new Intl.NumberFormat('en-US'), locale='en-US';
        const copy=key=>key==='volumeKey'?'Light paths':'per line';
        const sum=values=>values.reduce((s,n)=>s+n,0), get=()=>null, titleFor=key=>key;
        let result;
        const text=(_,value)=>{result=value};
        ${fn}
        updateLegend(counts);
        return result;
    `);
    for (const mode of ['tokens','hours','turns']) {
        const plan={nodes:[{value:30},{value:50}]};
        const projection={mode,options:{unit:1,plan}};
        if (mode==='tokens') projection.spatial=plan.nodes;
        else projection.work={total:80};
        assert.equal(label(projection,new Map([['A',3],['B',7]])),'10 light paths · ≈ 8 '+mode+' per line');
        assert.equal(label(projection,new Map()),'0 light paths');
    }
});

test('Home colors the same full annual tissue in both focusses without changing measured anatomy',t=>{
    const {positions}=JSON.parse(readFileSync(new URL('../public/brain.points.json',import.meta.url)));
    const mesh=cortexMesh(positions);
    const days=Object.values(demoUsage().days).map(row=>({
        row,
        records:Object.entries(row.projects).flatMap(([project,models])=>Object.entries(models)
            .map(([model,parts])=>({keys:[project,model],value:parts.reduce((sum,n)=>sum+n,0)}))),
    }));
    const atlas=projectProfile(days);
    const merge=(target,additional)=>{
        for (const [key,value] of additional) target.set(key,Math.max(target.get(key) ?? 0,value));
    };
    for (const [metric,index] of [['hours',3],['turns',4]]) {
        const work=projectProfile(days,({row})=>Number.isFinite(row[metric]) ?
            (row.work ?? []).filter(tuple=>tuple[index]>0).map(tuple=>({keys:tuple.slice(0,2),value:tuple[index]})) : []);
        merge(atlas.weights,work.weights);
        for (const [project,weights] of work.pairs) {
            if (!atlas.pairs.has(project)) atlas.pairs.set(project,new Map());
            merge(atlas.pairs.get(project),weights);
        }
    }

    const keyOf=({project,model})=>JSON.stringify([project,model]);
    const render=(span,focus,overview)=>{
        const readings=span.flatMap(day=>day.records);
        const profile=projectProfile([{records:readings}]);
        const nodes=dim=>[...projectProfile([{records:readings}],undefined,dim).peaks]
            .map(([key,value])=>({key,value})).sort((a,b)=>a.key.localeCompare(b.key));
        const plan=modelPlan(readings,null,0,null,atlas.pairs,profile.pairPeaks);
        plan.nodes=nodes(0);
        plan.focus=focus;
        if (overview) plan.overview=true;
        const unit=mesh.projectUnit(atlas.weights,profile.peaks,2e8,plan);
        const layout=mesh.partition(nodes(focus),readings.reduce((sum,item)=>sum+item.value,0),unit,atlas.weights,plan);
        return {layout,positive:new Set(readings.filter(({value})=>value>0).map(({keys})=>JSON.stringify(keys)))};
    };

    let annual;
    for (const scope of [days,days.slice(-30)]) {
        const projectHome=render(scope,0,true), modelHome=render(scope,1,true);
        const coverage=projectHome.layout.physical.coverage;
        assert.ok(coverage instanceof Map);
        assert.deepEqual(modelHome.layout.physical.coverage,coverage);
        assert.deepEqual(new Set([...coverage.values()].map(keyOf)),projectHome.positive);
        if (scope===days) {
            assert.equal(coverage.size,2129);
            assert.ok(mesh.points.every(point=>coverage.has(point)));
            annual=coverage;
        } else {
            const expected=new Map([...annual].filter(([,owner])=>projectHome.positive.has(keyOf(owner))));
            assert.ok(expected.size<annual.size,'the restricted period must have inactive territories');
            assert.deepEqual(coverage,expected);
        }
        for (const [focus,home] of [[0,projectHome],[1,modelHome]]) {
            const {layout}=home, ordinary=render(scope,focus,false).layout;
            assert.equal(ordinary.physical.coverage,undefined);
            for (const key of ['graph','regions','anchors','counts']) assert.deepEqual(layout[key],ordinary[key]);
            assert.deepEqual(layout.physical.landmarks,ordinary.physical.landmarks);
            for (const [project,anchor] of layout.physical.anchors) for (const [model,{active}] of anchor.routes) {
                for (const vertex of active) assert.deepEqual(coverage.get(mesh.points[vertex]),{project,model});
            }
        }
        t.diagnostic(`${scope.length} days: ${coverage.size} colored tissue points, ${projectHome.layout.graph.size} measured links`);
    }
});

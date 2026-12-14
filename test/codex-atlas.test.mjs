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
            if (role) plan.limits=[modelPlan(rows(volume),null,0,null,null,atlas.pairPeaks)];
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

test('paired views color exactly the measured territories at every scope and retain measured anatomy',t=>{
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
    const render=(span,focus,{projects,models,role,mix,paired=true}={})=>{
        const readings=span.flatMap(day=>day.records);
        const included=({keys:[project,model]})=>(!projects || projects.includes(project)) &&
            (!models || models.includes(model));
        const selectParts=(agent,component)=>span.flatMap(({row,records})=>records.filter(included).flatMap(({keys})=>{
            const [project,model]=keys;
            const parts=agent ? row.agents?.[project]?.[model]?.[agent] : row.projects[project][model];
            const value=parts ? component==null ? parts.reduce((sum,n)=>sum+n,0) : parts[component] : 0;
            return value>0 ? [{keys,value}] : [];
        }));
        const slice=role || mix!=null ? selectParts(role,mix) : null;
        const visible=slice ?? readings.filter(included);
        const profile=projectProfile([{records:readings}]);
        const nodes=dim=>[...projectProfile([{records:visible}],undefined,dim).peaks]
            .map(([key,value])=>({key,value})).sort((a,b)=>a.key.localeCompare(b.key));
        const plan=modelPlan(readings,models ?? null,0,slice,atlas.pairs,profile.pairPeaks);
        if (slice) plan.slicePeaks=projectProfile([{records:visible}]).pairPeaks;
        if (role && mix!=null) {
            plan.limits=[[null,mix],[role,null]].map(([agent,component])=>{
                const parent=selectParts(agent,component);
                return modelPlan(parent,null,0,null,null,projectProfile([{records:parent}]).pairPeaks);
            });
        }
        if (paired) {
            plan.nodes=nodes(0);
            plan.focus=focus;
        }
        const unit=mesh.projectUnit(atlas.weights,profile.peaks,1,plan);
        assert.equal(unit,1);
        const layout=mesh.partition(nodes(focus),visible.reduce((sum,item)=>sum+item.value,0),unit,atlas.weights,plan);
        return {layout,positive:new Set(visible.filter(({value})=>value>0).map(({keys})=>JSON.stringify(keys)))};
    };

    const vertices=layout=>new Set([...layout.anchors.values()].flatMap(({active})=>[...active]));
    const pairedFilters={projects:['p001','p002'],models:['gpt-6.1-sol','codex-auto-review']};
    let annual, annualLayout, selected;
    for (const [label,scope,filters] of [
        ['Year',days,{}],
        ['30 days',days.slice(-30),{}],
        ['Projects and models',days,pairedFilters],
        ['Projects, models and role',days,{...pairedFilters,role:'main'}],
        ['Projects, models, role and mix',days,{...pairedFilters,role:'main',mix:3}],
    ]) {
        const projects=render(scope,0,filters), models=render(scope,1,filters);
        const {layout}=projects, coverage=layout.physical.coverage;
        assert.ok(coverage instanceof Map);
        assert.deepEqual(models.layout.physical.coverage,coverage);
        assert.deepEqual(new Set([...coverage.values()].map(keyOf)),projects.positive);
        if (!annual) {
            assert.equal(coverage.size,2129);
            assert.ok(mesh.points.every(point=>coverage.has(point)));
            annual=coverage;
            annualLayout=layout;
        } else {
            const expected=new Map([...annual].filter(([,owner])=>projects.positive.has(keyOf(owner))));
            assert.ok(expected.size>0 && expected.size<annual.size);
            assert.ok([...expected.keys()].every(point=>coverage.has(point)));
            assert.deepEqual(coverage,expected);
            assert.ok(isSubset(vertices(layout),vertices(annualLayout)));
            assert.ok(isSubset(new Set(layout.graph.keys()),new Set(annualLayout.graph.keys())));
        }
        if (filters===pairedFilters) selected=projects;
        if (filters.role) {
            if (filters.mix!=null) assert.ok(projects.positive.size<selected.positive.size,'the mix must remove a pair');
            const eligible=vertex=>coverage.has(mesh.points[vertex]);
            const expectedEdges=new Set([...selected.layout.graph].filter(([,edge])=>eligible(edge.a)&&eligible(edge.b)).map(([id])=>id));
            const expectedVertices=new Set([...vertices(selected.layout)].filter(eligible));
            assert.deepEqual(new Set(layout.graph.keys()),expectedEdges);
            assert.deepEqual(vertices(layout),expectedVertices);
        }
        const ordinary=render(scope,0,{...filters,paired:false}).layout;
        assert.equal(ordinary.coverage,undefined);
        assert.equal(ordinary.physical,undefined);
        for (const key of ['graph','regions','anchors','counts']) assert.deepEqual(layout.physical[key],ordinary[key]);
        assert.deepEqual(models.layout.physical.landmarks,layout.physical.landmarks);
        assert.deepEqual(new Set(models.layout.graph.keys()),new Set(layout.graph.keys()));
        assert.deepEqual(vertices(models.layout),vertices(layout));
        for (const [project,anchor] of layout.anchors) for (const [model,{active}] of anchor.routes) {
            for (const vertex of active) assert.deepEqual(coverage.get(mesh.points[vertex]),{project,model});
        }
        t.diagnostic(`${label}: ${coverage.size} colored points, ${vertices(layout).size} measured active points, ${layout.graph.size} measured links`);
    }
});

test('route planning fits each filtered reading to its own peak and both parent territories',t=>{
    const getFunction=(name,indent=4)=>{
        const pad=' '.repeat(indent);
        const match=source.match(new RegExp('^'+pad+'function '+name+'\\([\\s\\S]*?^'+pad+'}','m'));
        assert.ok(match,'Missing '+name);
        return match[0];
    };
    const {usageIndex,workIndex,matchesFilter}=new Function(`
        const mixKeys=['freshInput','cacheRead','output','reasoning','cacheWrite','uncategorized'];
        const valid=n=>Number.isFinite(n)&&n>=0;
        const epoch=date=>Date.parse(date+'T00:00:00Z');
        ${['matchesFilter','usageIndex','workIndex'].map(name=>getFunction(name)).join('\n')}
        return {usageIndex,workIndex,matchesFilter};
    `)();
    const sums=values=>values.reduce((sum,value)=>sum+value,0);
    function reading(tokenRows,work) {
        const row={tokens:0,hours:sums(work.map(entry=>entry[3]))/3600000,turns:sums(work.map(entry=>entry[4])),
            projects:{},agents:{},work};
        for (const [project,model,role,input,output] of tokenRows) {
            ((row.agents[project] ??= {})[model] ??= {})[role]=[input,0,output,0,0,0];
            const cells=(row.projects[project] ??= {})[model] ??= [0,0,0,0,0,0];
            cells[0]+=input;
            cells[2]+=output;
            row.tokens+=input+output;
        }
        return row;
    }
    const rows=[
        reading([['p','m','main',100,180],['p','m','developer',580,20],['p','n','main',300,50],['q','m','main',280,40]],
            [['p','m','main',80000,80],['p','m','developer',150000,150],['p','n','main',120000,120],['q','m','main',140000,140]]),
        reading([['p','m','main',500,30],['p','m','developer',100,980],['p','n','main',330,50],['q','m','main',300,70]],
            [['p','m','main',100000,100],['p','m','developer',155000,155],['p','n','main',125000,125],['q','m','main',115000,115]]),
        reading([['p','m','main',0,2],['p','n','main',300,100],['q','m','main',280,70]],
            [['p','m','main',1,1],['p','n','main',130000,130],['q','m','main',145000,145]]),
        reading([['p','m','main',0,160],['p','m','developer',300,450],['p','n','main',300,100],['q','m','main',280,70]],
            [['p','m','main',75000,75],['p','m','developer',130000,130],['p','n','main',130000,130],['q','m','main',145000,145]]),
    ];
    const {days,aggregate}=usageIndex({days:Object.fromEntries(rows.map((row,i)=>['2026-03-1'+i,row]))});
    const mesh=cortexMesh(positions);
    const atlas=projectProfile(days);
    const work=workIndex(days);
    const route=new Function('projectProfile','modelPlan','matchesFilter','period','work','atlasProfile',`
        const periodProfiles={
            tokens:projectProfile(period),
            hours:projectProfile(period,day=>work.records(day,'hours')),
            turns:projectProfile(period,day=>work.records(day,'turns')),
        };
        const sliceProfiles=new Map();
        let filters,whole,primary;
        ${getFunction('filterProfile',8)}
        ${getFunction('routePlan',8)}
        return (source,scope,mode,span,state)=>{
            ({filters,whole,primary}=state);
            return routePlan(source,scope,mode,span);
        };
    `)(projectProfile,modelPlan,matchesFilter,days,work,atlas);

    const none=[null,null,null,null], parentFilter=['p','m',null,null];
    const roleFilter=['p','m',null,'main'], mixFilter=['p','m','output',null], joint=['p','m','output','main'];
    function draw(span,filters,{whole=false,mode='tokens',focus=0}={}) {
        const select=selection=>mode==='tokens'?aggregate(span,selection):work.select(span,mode,selection);
        const ref=select(none), scope=select(filters);
        const {plan,peaks,unit}=route(ref,scope,mode,span,{filters,whole,primary:focus});
        assert.equal(unit,mode==='hours'?1/3600000:1);
        const nodes=[...scope.groups[focus]].map(([key,value])=>({key,value})).sort((a,b)=>a.key.localeCompare(b.key));
        const count=mode==='tokens'?scope.tokens:scope.total;
        const layout=mesh.partition(nodes,count,mesh.projectUnit(atlas.weights,peaks,unit,plan),atlas.weights,plan);
        return {plan,layout,count};
    }
    const visible=layout=>new Set([...layout.graph.keys()]);
    const whole=draw(days,parentFilter,{whole:true});
    const full=whole.layout.physical.coverage;
    const annualRecords=aggregate(days,none).records;
    const saturated=modelPlan(annualRecords,'m',0,null,atlas.pairs);
    const saturatedMesh=mesh.partition([{key:'p',value:whole.count}],whole.count,1,atlas.weights,saturated);
    const capacity=saturatedMesh.graph.size;
    assert.ok(capacity>20);
    assert.deepEqual(visible(whole.layout),visible(saturatedMesh));
    const yearJoint=draw(days,joint,{whole:true});
    assert.deepEqual(yearJoint.layout.physical.coverage,full);
    assert.deepEqual(visible(yearJoint.layout),visible(whole.layout));

    const quota=(amount,peak)=>Math.round(amount/Math.max(1,peak/capacity));
    const expectedDaily=[[0,quota(200,1010)],[1,quota(30,180)],[3,quota(160,530)]];
    for (const [index,expected] of expectedDaily) {
        const span=[days[index]];
        const filtered=draw(span,joint);
        const parents=[parentFilter,mixFilter,roleFilter].map(selection=>draw(span,selection));
        assert.equal(filtered.plan.slicePeaks.get('p').get('m'),180);
        assert.equal(filtered.plan.limits[0].pairPeaks.get('p').get('m'),1010);
        assert.equal(filtered.plan.limits[1].pairPeaks.get('p').get('m'),530);
        assert.equal(filtered.layout.graph.size,expected);
        assert.ok(expected>0&&expected<capacity);
        for (const {layout} of parents) {
            assert.ok(isSubset(visible(filtered.layout),visible(layout)));
            assert.ok(isSubset(pair(filtered.layout,'p','m'),pair(layout,'p','m')));
        }
        assert.deepEqual(filtered.layout.physical.coverage,full);
        const modelView=draw(span,joint,{focus:1}).layout;
        assert.deepEqual(modelView.physical.coverage,full);
        assert.deepEqual(visible(modelView),visible(filtered.layout));
    }

    for (const mode of ['turns','hours']) {
        const workYear=draw(days,roleFilter,{whole:true,mode});
        assert.deepEqual(workYear.layout.physical.coverage,full);
        assert.equal(workYear.layout.graph.size,capacity);
        const ordinary=draw([days[0]],parentFilter,{mode});
        const narrowed=draw([days[0]],roleFilter,{mode});
        assert.ok(narrowed.layout.graph.size>0&&narrowed.layout.graph.size<capacity);
        assert.ok(isSubset(visible(narrowed.layout),visible(ordinary.layout)));
        assert.deepEqual(narrowed.layout.physical.coverage,full);
        assert.equal(draw([days[2]],roleFilter,{whole:true,mode}).layout.graph.size,1);
    }
    assert.equal(draw([days[2]],joint,{whole:true}).layout.graph.size,2);
    t.diagnostic(`paired capacity ${capacity}; daily joint ${expectedDaily.map(([,count])=>count).join('/')} links; tiny tokens/tasks/hours 2/1/1 links`);
});

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../public/codex-usage.js', import.meta.url), 'utf8');
const analytics = source.match(/^    function networkStats\([\s\S]*?^    \/\/ end network analytics/m)?.[0];
assert.ok(analytics, 'Network analytics functions must be present in the dashboard');

function existing(name) {
    const fn = source.match(new RegExp('^    function ' + name + '\\([\\s\\S]*?^    }', 'm'));
    assert.ok(fn, 'Missing dashboard function ' + name);
    return fn[0];
}

function setup(pricing) {
    const window = {};
    if (pricing) {
        window.codexApiEstimate = pricing;
    } else {
        runInNewContext(readFileSync(new URL('../public/codex-pricing.js', import.meta.url), 'utf8'), {window});
    }
    const factory = new Function('window', `
        const mixKeys = ['freshInput','cacheRead','output','reasoning','cacheWrite','uncategorized'];
        const valid = value => Number.isFinite(value) && value >= 0;
        const epoch = date => Date.parse(date + 'T00:00:00Z');
        const sum = values => values.reduce((total, value) => total + value, 0);
        ${existing('estimate')}
        ${existing('usageIndex')}
        ${analytics}
        return {usageIndex, networkStats, networkDelta};
    `);
    return factory(window);
}

function reading(h, t, entries) {
    const projects = {};
    const agents = {};
    const models = {};
    let tokens = 0;
    for (const [project, model, role, parts] of entries) {
        projects[project] ??= {};
        projects[project][model] = parts;
        agents[project] ??= {};
        agents[project][model] = {[role]:parts};
        models[model] ??= [0,0,0,0,0,0];
        parts.forEach((value, index) => {
            tokens += value;
            models[model][index] += value;
        });
    }
    return {tokens, hours:h, turns:t, projects, models, agents};
}

const NONE = [null,null,null,null];
const ZERO = {tokens:0,hours:0,turns:0,projects:{},models:{},agents:{}};
const MISSING = {tokens:null,hours:null,turns:null,projects:{},models:{},agents:{}};
const PRICE_FIXTURE = {
    '2026-12-01':reading(4, 2, [['p01', 'gpt-6.2-sol', 'main', [1e6,1e6,0,0,0,0]]]),
    '2026-12-02':reading(8, 4, [
        ['p02', 'gpt-5.4', 'default', [1e6,0,1e5,0,0,0]],
        ['p03', 'other', 'main', [0,1e6,0,0,0,0]],
    ]),
};

test('calendar morph reaches every day in both layouts without reordering cortex vertices', () => {
    const slots=runInNewContext(existing('calendarSlots')+'\ncalendarSlots');
    const vertices=Array.from({length:1579},(_,i)=>[i%31,Math.sin(i),i]);
    const original=vertices.slice();
    for (let weekday=0;weekday<7;weekday++) {
        for (const wrap of [27,53]) {
            const mapping=slots(vertices,wrap,weekday);
            assert.deepEqual(vertices,original);
            assert.equal(mapping.size,vertices.length);
            const counts=Array(365).fill(0);
            const bands=[[],[]];
            for (const p of vertices) {
                const day=mapping.get(p);
                assert.ok(Number.isInteger(day) && day>=0 && day<365);
                counts[day]++;
                bands[Math.floor((day+weekday)/(wrap*7))].push(p[1]);
            }
            assert.equal(Math.max(...counts)-Math.min(...counts),1);
            assert.ok(Math.min(...bands[0])>=Math.max(...bands[1]));
            assert.deepEqual([...slots(vertices,wrap,weekday).values()],[...mapping.values()]);
        }
    }
});

test('uses measured token volume, cached reads and real catalog prices', () => {
    const {usageIndex, networkStats} = setup();
    const {days, aggregate} = usageIndex({days:PRICE_FIXTURE});
    const result = networkStats(days, aggregate(days, NONE), 0);
    assert.deepEqual(result.metrics, {
        tokens:4.1e6, cache:2e6/4.1e6, cost:6.1, hours:12, turns:6,
        efficiency:4.1e6/6, costPerTask:null, hoursPerTask:2,
    });
    assert.deepEqual(result.coverage, {tokens:2,hours:2,turns:2,cost:2});
    assert.equal(result.pricedShare, 3.1e6/4.1e6);
    assert.deepEqual(result.groups.cache, new Map([['p01',1e6],['p02',0],['p03',1e6]]));
    assert.deepEqual(result.groups.cost, new Map([['p01',2.1],['p02',4],['p03',null]]));
    assert.equal([...result.groups.cost.values()].filter(Number.isFinite).reduce((a,b) => a+b, 0),
        result.metrics.cost);
    const mix = networkStats(days, aggregate(days, NONE), 2);
    assert.equal(mix.groups.cost.get('cacheRead'), .1);
    assert.equal(mix.groups.cache.get('cacheRead'), 2e6);
    const roles = networkStats(days, aggregate(days, NONE), 3);
    assert.equal(roles.groups.cost.get('main'), 2.1);
    assert.equal(roles.groups.cost.get('default'), 4);
});

test('scoped token filters leave global hours and tasks visible and suppress cross-scope ratios', () => {
    const {usageIndex, networkStats} = setup();
    const {days, aggregate} = usageIndex({days:PRICE_FIXTURE});
    const scoped = networkStats(days, aggregate(days, ['p02',null,null,null]), 0, true);
    assert.deepEqual(scoped.metrics, {
        tokens:1.1e6,cache:0,cost:4,hours:12,turns:6,efficiency:null,costPerTask:null,hoursPerTask:null,
    });
    assert.deepEqual(scoped.coverage, {tokens:2,hours:2,turns:2,cost:2});
    assert.equal(scoped.pricedShare, 1);
    const unpriced = networkStats(days, aggregate(days, ['p03',null,null,null]), 0, true);
    assert.equal(unpriced.metrics.cost, null);
    assert.equal(unpriced.pricedShare, 0);
    assert.equal(unpriced.coverage.cost, 1);
});

test('compares only fully measured, compatible scopes and complete task pricing', () => {
    const {usageIndex, networkStats} = setup();
    const input = {
        '2026-12-01':reading(4, 2, [['p01','gpt-6.2-sol','main',[1e6,1e6,0,0,0,0]]]),
        '2026-12-02':reading(8, null, [['p01','gpt-6.2-sol','main',[1e6,0,0,0,0,0]]]),
        '2026-12-03':{...MISSING,hours:3,turns:1},
    };
    const {days, aggregate} = usageIndex({days:input});
    const full = networkStats(days.slice(0,1), aggregate(days.slice(0,1), NONE), 0);
    assert.equal(full.metrics.efficiency, 1e6);
    assert.equal(full.metrics.costPerTask, 1.05);
    assert.equal(full.metrics.hoursPerTask, 2);
    const partial = networkStats(days, aggregate(days, NONE), 0);
    assert.equal(partial.metrics.tokens, 3e6);
    assert.equal(partial.metrics.hours, 15);
    assert.equal(partial.metrics.turns, 3);
    assert.equal(partial.metrics.efficiency, null);
    assert.equal(partial.metrics.costPerTask, null);
    assert.equal(partial.metrics.hoursPerTask, null);
    const zeroTurns = usageIndex({days:{'2026-12-01':{...input['2026-12-01'],turns:0}}});
    const noTasks = networkStats(zeroTurns.days, zeroTurns.aggregate(zeroTurns.days,NONE), 1);
    for (const key of ['efficiency','costPerTask','hoursPerTask']) assert.equal(noTasks.metrics[key], null);
});

test('distinguishes measured zero from missing data or an empty range', () => {
    const {usageIndex, networkStats} = setup();
    const {days, aggregate} = usageIndex({days:{'2026-12-01':ZERO,'2026-12-02':MISSING}});
    const measured = aggregate(days.slice(0,1), NONE);
    measured.groups[0].set('p01', 0);
    const zero = networkStats(days.slice(0,1), measured, 0);
    assert.deepEqual(zero.metrics, {tokens:0,cache:null,cost:0,hours:0,turns:0,
        efficiency:null,costPerTask:null,hoursPerTask:null});
    for (const group of Object.values(zero.groups)) assert.equal(group.get('p01'), 0);
    assert.deepEqual(zero.coverage, {tokens:1,hours:1,turns:1,cost:1});
    for (const span of [[],days.slice(1)]) {
        const missing = networkStats(span, aggregate(span, NONE), 0);
        assert.equal(missing.days, span.length);
        assert.ok(Object.values(missing.metrics).every(value => value === null));
        assert.deepEqual(missing.coverage, {tokens:0,hours:0,turns:0,cost:0});
        assert.equal(missing.groups.cost.size, 0);
    }
});

test('evaluates a future pricing threshold on the full vector in each group and model', () => {
    const {usageIndex, networkStats} = setup((_,parts) => {
        const tokens = parts.reduce((total, value) => total + value, 0);
        return {usd:tokens * (tokens >= 10 ? 2 : 1), pricedTokens:tokens};
    });
    const data = {
        '2026-12-01':reading(1,1,[['p01','gpt-6.2-sol','main',[5,0,0,0,0,0]]]),
        '2026-12-02':reading(1,1,[
            ['p01','gpt-6.2-sol','main',[0,5,0,0,0,0]],
            ['p02','gpt-6.2-sol','default',[8,0,0,0,0,0]],
        ]),
    };
    const {days, aggregate} = usageIndex({days:data});
    const result = networkStats(days,aggregate(days,NONE),0);
    assert.equal(result.metrics.cost, 36);
    assert.deepEqual(result.groups.cost, new Map([['p01',20],['p02',8]]));
});

test('returns signed differences without fabricating relative values for zero or missing baselines', () => {
    const {networkDelta} = setup();
    assert.deepEqual(networkDelta(6,4), {absolute:2,relative:.5,status:'up'});
    assert.deepEqual(networkDelta(2,4), {absolute:-2,relative:-.5,status:'down'});
    assert.deepEqual(networkDelta(0,4), {absolute:-4,relative:-1,status:'down'});
    assert.deepEqual(networkDelta(4,0), {absolute:4,relative:null,status:'new'});
    assert.deepEqual(networkDelta(0,0), {absolute:0,relative:null,status:'same'});
    assert.deepEqual(networkDelta(4,4), {absolute:0,relative:0,status:'same'});
    assert.deepEqual(networkDelta(null,0), {absolute:null,relative:null,status:'missing'});
    assert.deepEqual(networkDelta(4,undefined), {absolute:null,relative:null,status:'missing'});
});

test('zoom out restores the inspected model instead of the first matching filter', () => {
    const zoom = source.match(/^        function zoom\(s\) \{[\s\S]*?^        }/m)?.[0];
    assert.ok(zoom);
    const step = new Function(`
        let layer=1, zoomLevel=1, parentLayer=null;
        const metric='tokens', baseline=null, filters=['p01','gpt-6.2-sol',null,null];
        const filtered={groups:filters.map(()=>new Map([['sample',10]]))};
        const stop=()=>{}, paint=()=>{}, updateRibbon=()=>{};
        ${zoom}
        return dir=>{zoom(dir);return [zoomLevel,layer,...filters]};
    `)();
    assert.deepEqual(step(1),[2,3,'p01','gpt-6.2-sol',null,null]);
    assert.deepEqual(step(-1),[1,1,'p01','gpt-6.2-sol',null,null]);
});

test('compares periods by daily rate only when needed and requires complete coverage', () => {
    const compare=source.slice(source.indexOf('        function comparable('),source.indexOf('        function signed('));
    const delta=new Function('current','baseline','networkDelta',`
        const valid=v=>Number.isFinite(v) && v>=0;
        ${compare}
        return change;
    `);
    const {networkDelta}=setup();
    const datum=(days,tokens,cache)=>({days,metrics:{tokens,cache,cost:10},coverage:{tokens:days,cost:days},pricedShare:1});
    const a=datum(2,240,.6), b=datum(1,100,.5);
    assert.equal(delta(a,b,networkDelta)('tokens').absolute,20);
    assert.equal(Math.round(delta(a,b,networkDelta)('cache').relative*100),20);
    assert.equal(delta(a,datum(2,100,.5),networkDelta)('tokens').absolute,140);
    b.pricedShare=.92;
    assert.equal(delta(a,b,networkDelta)('cost').status,'missing');
    a.coverage.tokens=1;
    assert.equal(delta(a,b,networkDelta)('tokens').status,'missing');
    assert.equal(delta(a,b,networkDelta)('cache').status,'missing');
});

test('role history keeps measured zero separate from missing and partial attribution', () => {
    const {usageIndex,networkStats}=setup();
    const attributed=reading(1,2,[['p01','gpt-6.2-sol','main',[30,70,0,0,0,0]]]);
    const legacy={...attributed,agents:undefined};
    const {days,aggregate}=usageIndex({days:{'2026-11-28':legacy,'2026-11-29':attributed,'2026-11-30':ZERO}});
    const main=['p01',null,null,'main'];
    const first=aggregate([days[0]],main);
    assert.equal(first.measured,0);
    assert.equal(first.tokens,null);
    assert.equal(aggregate([days[2]],main).tokens,0);
    assert.equal(aggregate([days[0]],['p02',null,null,'main']).tokens,0);
    assert.equal(aggregate([days[0]],NONE).tokens,100);
    const partial=aggregate(days,main);
    assert.equal(partial.tokens,100);
    assert.equal(partial.measured,2);
    const scope=networkStats(days,partial,0,true);
    assert.equal(scope.metrics.tokens,100);
    assert.equal(scope.metrics.cache,null);
    assert.equal(scope.pricedShare,null);
    const amount=source.match(/^        function scopedAmount\([\s\S]*?^        }/m)[0];
    const label=new Function('filtered','format','valid',amount+';return scopedAmount;')(partial,String,Number.isFinite);
    assert.equal(label(100),'≥ 100');
    assert.equal(label(0.75,'cost'),'≥ 0.75');
    assert.equal(label(2,'hours'),'2');
    assert.equal(scope.coverage.tokens,2);
    assert.equal(scope.coverage.cost,2);
    assert.equal(scope.coverage.hours,3);
    const {networkDelta}=setup();
    const compare=source.slice(source.indexOf('        function comparable('),source.indexOf('        function signed('));
    const delta=new Function('current','baseline','networkDelta','const valid=Number.isFinite;'+compare+';return change;');
    assert.equal(delta(scope,scope,networkDelta)('tokens').status,'missing');
});

test('moving the camera across two levels never creates an implicit filter', () => {
    const zoom=source.match(/^        function zoom\(s\) \{[\s\S]*?^        }/m)[0];
    const step=new Function(`
        "use strict";
        let layer=0, zoomLevel=0, parentLayer=null, keepPivot=false;
        const stop=()=>{},paint=()=>{},updateRibbon=()=>{},metric="tokens",baseline=null,filters=[null,null,null,null];
        const document={activeElement:null}, get=()=>({});
        const filtered={groups:filters.map(()=>new Map([['sample',10]]))};
        ${zoom}
        return dir=>{zoom(dir);return [zoomLevel,layer,...filters]};
    `)();
    for (const [direction,level,layer] of [[1,1,0],[1,2,1],[-1,1,0],[-1,0,0]]) {
        assert.deepEqual(step(direction),[level,layer,...NONE]);
    }
});

test('an explicit day moves the range minimally while a fixed range waits for confirmation', () => {
    const funcs=['shiftedWindow','selectDay'].map(name=>source.match(new RegExp('^        function '+name+'\\([\\s\\S]*?^        }','m'))[0]).join('\n');
    const start=new Function('windowPreset',`
        const first=1,end=60,dayMs=1,stop=()=>{},paint=()=>{},showWindowNotice=()=>{},copy=()=>'',shortDate={format:String};
        let selected=43,windowStart=30,windowEnd=43,whole=true,request=null;
        const setPreset=(_,a,b)=>{windowStart=a;windowEnd=b};
        const showWindowRequest=stamp=>{request=stamp};
        ${funcs}
        return (value,move=false)=>[selectDay(value,true,move),selected,whole,windowStart,windowEnd,request];
    `);
    const custom=start('custom');
    assert.deepEqual(custom(29),[false,43,true,30,43,29]);
    assert.deepEqual(custom(29,true),[true,29,false,29,42,29]);
    assert.deepEqual(start('14')(29),[true,29,false,29,42,null]);
    assert.deepEqual(start('14')(45),[true,45,false,32,45,null]);
});

test('overview and selection frame the full rotated brain before explicit detail zoom', () => {
    const frame = runInNewContext(existing('frameCortex')+'\nframeCortex');
    const {positions} = JSON.parse(readFileSync(new URL('../public/brain.points.json', import.meta.url)));
    const points = [];
    for (let i=0; i<positions.length; i+=3) points.push(positions.slice(i,i+3));
    for (const [w,h] of [[1229,790],[358,232],[490,170],[300,148],[768,924]]) {
        const size=Math.min(w*.95,h*1.13), fit=[size/w,size/h];
        for (const [yaw,pitch] of [[-.29,-.18],[1.28,-1.2],[-2.8,.92],[0,0]]) {
            const [dx,dy,k]=frame(points,yaw,pitch,fit,[.72,-.58,1.17]);
            assert.ok(k>.45 && k<=1.17);
            let extent=0;
            for (const [x,y,z] of points) {
                const rx=x*Math.cos(yaw)-z*Math.sin(yaw);
                const rz=x*Math.sin(yaw)+z*Math.cos(yaw);
                const ry=y*Math.cos(pitch)-rz*Math.sin(pitch);
                const scale=k*(1+.09*(y*Math.sin(pitch)+rz*Math.cos(pitch)));
                extent=Math.max(extent,Math.abs(dx+rx*scale*fit[0]),Math.abs(dy+ry*scale*fit[1]));
            }
            assert.ok(extent<=.94001,String(extent));
        }
    }
});

test('a range uses a bounded path scale with no fractional tokens or tasks', () => {
    const unit=runInNewContext(existing('pathUnit')+'\npathUnit');
    for (const volume of [0,1,17,240,1900,1901,4910,5239,1e6,486870000,7.35e9,221e9]) {
        const step=unit(volume,true);
        assert.ok(Number.isInteger(step)&&step>=1);
        assert.ok(Math.round(volume/step)<=1900);
        if (volume) assert.ok(Math.round(volume/step)>0);
    }
    assert.ok(unit(1,false)>0 && unit(1,false)<.01);
});

test('local labels follow project identity across days, disambiguate repeats and respect the host', () => {
    const describe = new Function(existing('describeProjects')+';return describeProjects;')();
    const context = {
        p04:{kind:'folder', name:'Orchid'},
        p02:{kind:'repository', name:'Atlas'},
        p01:{kind:'repository', name:'Orchid'},
    };
    const local = describe(context,new Map(),key=>key,true);
    assert.equal(local.get('p01').name,'Orchid A');
    assert.equal(local.get('p04').name,'Orchid B');
    assert.equal(local.get('p02').name,'Atlas');
    const hosted = describe(context,new Map(),key=>key);
    assert.ok([...hosted.values()].every(item=>!/(Orchid|Atlas)/.test(item.name)));
});

test('current width and packet frequency use the same increasing volume scale', () => {
    const scale=runInNewContext(existing('routeScale')+'\nrouteScale');
    assert.equal(scale(0,100),0);
    assert.equal(scale(null,100),0);
    assert.equal(scale(1,0),0);
    assert.equal(scale(25,100),.5);
    assert.equal(scale(110,100),1);
    assert.ok(scale(5410,8000)>scale(220,8000)*4);
});

test('a fan reaches only coloured vertices in measured regions and keeps its IDs while rotating', () => {
    const frame=runInNewContext(existing('frameCortex')+'\nframeCortex');
    const targets=runInNewContext(existing('cortexTargets')+'\ncortexTargets');
    const weights=runInNewContext(existing('currentWeights')+'\ncurrentWeights');
    const {positions}=JSON.parse(readFileSync(new URL('../public/brain.points.json',import.meta.url)));
    const mesh=runInNewContext(existing('cortexMesh')+'\ncortexMesh');
    const {points,partition}=mesh(positions);
    const xy=new Float32Array(points.length*2);
    const nodes=[{key:'alpha',value:630},{key:'beta',value:240},{key:'gamma',value:130}];
    const {graph,anchors,regions}=partition(nodes,1000,1);
    const records=[{keys:['alpha','model-A'],value:630},{keys:['beta','model-A'],value:240},
        {keys:['gamma','model-B'],value:130}];
    const observed=weights(1,'model-A',0,records);
    assert.deepEqual(Array.from(observed, pair=>[...pair]),[['alpha',630],['beta',240]]);
    const active=new Set([...graph.values()].flatMap(edge=>[edge.a,edge.b]));
    for (const [w,h,vertical] of [[900,450,false],[328,295,true]]) {
        const size=Math.min(w*.95,h*1.13);
        const fan=power=>targets(points,anchors,observed,vertical,true,.125,power);
        const strong=fan(.9), small=fan(.1);
        assert.equal(fan(0).length,0);
        assert.equal(targets(points,anchors,new Map(),vertical,true,.5,1).length,0);
        assert.ok(strong.length>small.length);
        assert.equal(strong.length,new Set(strong).size);
        assert.ok(strong.every(id=>active.has(id) && observed.has(nodes[regions[id]].key)));
        assert.ok(strong.some(id=>regions[id]===1));
        assert.ok(strong.filter(id=>regions[id]===0).length>strong.length/2);
        for (const yaw of [-2.4,-.29,1.3,2.7]) {
            frame(points,yaw,-.18,[size/w,size/h],[0,0,1],xy);
            assert.deepEqual(fan(.9),strong);
            assert.ok(strong.every(id=>Number.isFinite(xy[id*2])&&Number.isFinite(xy[id*2+1])));
        }
    }
});

test('a sub-line group only receives its own single activity point', () => {
    const targets=runInNewContext(existing('cortexTargets')+'\ncortexTargets');
    const {positions}=JSON.parse(readFileSync(new URL('../public/brain.points.json',import.meta.url)));
    const mesh=runInNewContext(existing('cortexMesh')+'\ncortexMesh');
    const {points,partition}=mesh(positions);
    const {anchors,regions}=partition([{key:'x',value:1},{key:'y',value:999}],1000,20);
    const ids=targets(points,anchors,new Map([['x',1]]),false,false,.5,.5);
    assert.equal(ids.length,1);
    assert.equal(regions[ids[0]],0);
});

test('energy travels in graph order, never across missing fibres, and rests at the loop boundary', () => {
    const fronts=runInNewContext(existing('waveFronts')+'\nwaveFronts');
    const level=runInNewContext(existing('waveLevel')+'\nwaveLevel');
    const links=new Map([[1,[2]],[2,[1,3]],[3,[2,4]],[4,[3]],[9,[10]],[10,[9]]]);
    assert.deepEqual(Array.from(fronts(links,[1,1]),ids=>[...ids]),[[1],[2],[3],[4]]);
    assert.deepEqual(Array.from(fronts(links,[1,4]),ids=>[...ids]),[[1,4],[2,3]]);
    for (const at of [.067,.272,.502,.694,.899]) {
        assert.equal(level(at,at),1);
        assert.equal(level(0,at),0);
        assert.equal(level(1,at),0);
        assert.ok(level(at-.036,at)<level(at+.036,at));
    }
});

test('5.41B vs 220M produces distinct strokes, wave energy and fan sizes across the same range', () => {
    const scale=runInNewContext(existing('routeScale')+'\nrouteScale');
    const profile=runInNewContext(existing('flowProfile')+'\nflowProfile');
    const targets=runInNewContext(existing('cortexTargets')+'\ncortexTargets');
    const strong=scale(5410,7350), weak=scale(220,7350);
    const a=profile(strong), b=profile(weak);
    assert.ok(a.width>6*b.width && b.width>.5);
    assert.ok(a.pulse>12*b.pulse && b.pulse>0);
    assert.ok(a.rate>4*b.rate && a.density>3*b.density);
    assert.equal(profile(0).pulse,0);
    const points=Array.from({length:20},(_,i)=>[i/20,i/20,i/20]);
    const anchors=new Map([['x',{active:new Set(points.keys())}]]);
    for (const vertical of [false,true]) for (const outward of [false,true]) {
        const fan=p=>targets(points,anchors,new Map([['x',1]]),vertical,outward,.5,p);
        assert.ok(fan(strong).length>=4*fan(weak).length);
        assert.ok(fan(1).length<=13);
    }
});

test('visual bridges form the shortest tree between islands in each measured group', () => {
    const bridge=runInNewContext(existing('cortexBridges')+'\ncortexBridges');
    const points=Array.from({length:10},(_,i)=>Object.freeze([[0,0],[1,0],[9,0],[10,0],[3,0],[7,0],
        [2,0],[2,1],[9,2],[9,1]][i].concat(0)));
    const anchors=new Map([
        ['alpha',{active:new Set([0,1,2,3,4,5])}],
        ['beta',{active:new Set([6,7,8])}],
        ['gamma',{active:new Set([9])}],
        ['empty',{active:new Set()}]
    ]);
    const graph=new Map([
        [1,Object.freeze({a:0,b:1,key:'alpha'})],
        [2,Object.freeze({a:2,b:3,key:'alpha'})],
        [3,Object.freeze({a:6,b:7,key:'beta'})],
        [4,Object.freeze({a:4,b:6,key:'alpha'})], // A foreign endpoint is ineligible.
        [5,Object.freeze({a:6,b:8,key:'alpha'})] // A foreign group is ineligible.
    ]);
    const originalAnchors=Array.from(anchors,([key,{active}])=>[key,[...active]]);
    const originalGraph=[...graph];
    const result=bridge(points,anchors,graph);
    assert.deepEqual(Array.from(result,({a,b,key})=>({a,b,key})),[
        {a:1,b:4,key:'alpha'},{a:4,b:5,key:'alpha'},{a:2,b:5,key:'alpha'},{a:7,b:8,key:'beta'}
    ]);
    assert.deepEqual(Array.from(anchors,([key,{active}])=>[key,[...active]]),originalAnchors);
    assert.deepEqual([...graph],originalGraph);
    assert.equal(bridge([],new Map(),new Map()).length,0);
});

test('equal distances choose stable bridge endpoints despite input order', () => {
    const bridge=runInNewContext(existing('cortexBridges')+'\ncortexBridges');
    const points=[[0,0,0],[1,0,0],[0,1,0],[1,1,0]];
    const graph=new Map();
    const forward=bridge(points,new Map([['alpha',{active:new Set([0,1,2,3])}]]),graph);
    const reverse=bridge(points,new Map([['alpha',{active:new Set([3,2,1,0])}]]),graph);
    const pairs=links=>Array.from(links,({a,b})=>[a,b]);
    assert.deepEqual(pairs(forward),[[0,1],[0,2],[1,3]]);
    assert.deepEqual(pairs(reverse),pairs(forward));
});

test('visual bridges connect the existing cortex points without changing measured lines', () => {
    const bridge=runInNewContext(existing('cortexBridges')+'\ncortexBridges');
    const mesh=runInNewContext(existing('cortexMesh')+'\ncortexMesh');
    const {positions}=JSON.parse(readFileSync(new URL('../public/brain.points.json',import.meta.url)));
    const {points,partition}=mesh(positions);
    const {graph,anchors,counts}=partition([{key:'alpha',value:1250},{key:'beta',value:490},{key:'gamma',value:160}],1900,1);
    const graphSize=graph.size;
    const measured=[...counts];
    const links=bridge(points,anchors,graph);
    const neighbours=new Map();
    function connect(a,b) {
        if (!neighbours.has(a)) neighbours.set(a,[]);
        if (!neighbours.has(b)) neighbours.set(b,[]);
        neighbours.get(a).push(b);
        neighbours.get(b).push(a);
    }
    function visit(start) {
        const visited=new Set([start]);
        for (const id of visited) for (const n of neighbours.get(id) ?? []) visited.add(n);
        return visited;
    }
    for (const {a,b} of graph.values()) connect(a,b);
    let islandCount=0;
    for (const {active} of anchors.values()) {
        const unseen=new Set(active);
        let components=0;
        while (unseen.size) {
            for (const id of visit(unseen.values().next().value)) unseen.delete(id);
            components++;
        }
        islandCount+=Math.max(0,components-1);
    }
    assert.ok(links.length>0);
    assert.equal(links.length,islandCount);
    for (const {a,b,key} of links) {
        assert.ok(anchors.get(key).active.has(a) && anchors.get(key).active.has(b));
        connect(a,b);
    }
    for (const {active} of anchors.values()) {
        if (active.size) assert.equal(visit(active.values().next().value).size,active.size);
    }
    assert.equal(graph.size,graphSize);
    assert.deepEqual([...counts],measured);
});

test('both sides resolve to the same active points for each recorded provider pair, including overflow', () => {
    const build = runInNewContext(['routeScale','cortexTargets','cortexContacts'].map(existing).join('\n')+'\ncortexContacts');
    const points=Array.from({length:64},(_,i)=>[i/32-1,Math.cos(i)*.65,Math.sin(i)*.32]);
    const anchors=new Map(['a','b','c','d'].map((key,i)=>[key,{active:new Set(Array.from({length:16},(_,j)=>i*16+j))}]));
    const ports=['a','b',null,'x','y','z','q'].map((key,i)=>({key,dim:i<3 ? 0 : 1,slot:i/7}));
    const samples=[['a','x',20],['a','y',10],['b','z',2],['c','x',7],['d','q',2],['b','x',0]]
        .map(([project,model,value])=>({keys:[project,model],value}));
    for (const vertical of [false,true]) {
        const {ids,contacts}=build(points,anchors,ports,samples,0,vertical,41);
        assert.equal(contacts.size,4);
        for (const {keys:[key,model],value} of samples) {
            const inlet=ids.get(ports.find(port=>port.key===key)??ports[2]);
            const outlet=ids.get(ports.find(port=>port.key===model));
            assert.equal([...inlet].some(id=>outlet.has(id)&&anchors.get(key).active.has(id)),value>0);
        }
        const all=dim=>new Set(ports.filter(port=>port.dim===dim).flatMap(port=>[...ids.get(port)]));
        assert.deepEqual(all(0),all(1));
    }
});

test('pulses also reach the last point on fibres over twelve hops long', () => {
    const walk=runInNewContext(existing('waveFronts')+'\nwaveFronts');
    const chain=new Map(Array.from({length:40},(_,id)=>[id,[id-1,id+1].filter(n=>n>=0&&n<40)]));
    assert.deepEqual([...walk(chain,[0]).at(-1)],[39]);
    assert.deepEqual([...walk(chain,[39]).at(-1)],[0]);
});

test('each charge tour touches every mapped vertex directly from both sides with no skipped tails', () => {
    const build=runInNewContext(['routeScale','cortexTargets','cortexContacts'].map(existing).join('\n')+'\ncortexContacts');
    const mesh=runInNewContext(existing('cortexMesh')+'\ncortexMesh');
    const {positions}=JSON.parse(readFileSync(new URL('../public/brain.points.json',import.meta.url)));
    const {points,partition}=mesh(positions);
    const rows=[['a','alpha',980],['a','beta',400],['b','beta',382],['c','gamma',137],['d','delta',1]];
    const records=rows.map(([project,model,value])=>({keys:[project,model],value}));
    const ports=['a','b',null,'alpha','beta','gamma','delta'].map((key,i)=>({key,dim:i<3 ? 0 : 1,slot:i/7}));
    for (const layer of [0,1]) for (const vertical of [false,true]) {
        const totals=new Map();
        for (const {keys,value} of records) totals.set(keys[layer],(totals.get(keys[layer])||0)+value);
        const {anchors}=partition([...totals].map(([key,value])=>({key,value})),1900,1);
        const {contacts:starts,ids:portsBySeed,paths}=build(points,anchors,ports,records,layer,vertical,1900);
        // Inspect the nth landing of each independent stream. No two streams
        // have to land at the same instant to cover the same set of points.
        const run=cycle=>{
            const landing=seed=>{
                const {tour}=paths.get(seed);
                assert.equal(tour[0],seed);
                return tour[cycle%tour.length];
            };
            const ids=new Map([...portsBySeed].map(([port,seeds])=>[port,new Set([...seeds].map(landing))]));
            const contacts=new Map([...starts].map(([key,seeds])=>[key,seeds.map(landing)]));
            return {ids,contacts};
        };
        const vertices=[...paths.values()].flatMap(({tour})=>[...tour]);
        assert.equal(new Set(vertices).size,vertices.length,'independent streams must never steal a point');
        const first=run(0).contacts, touched=new Map();
        let rounds=0;
        for (const [region,{active}] of anchors) {
            assert.ok(active.size && first.get(region).length);
            touched.set(region,new Set());
            rounds=Math.max(rounds,Math.ceil(active.size/first.get(region).length));
        }
        assert.ok(rounds>1);
        for (let cycle=0;cycle<rounds;cycle++) {
            const {ids,contacts}=run(cycle);
            const fan=dim=>new Set(ports.filter(port=>port.dim===dim).flatMap(port=>[...ids.get(port)]));
            const input=fan(0), output=fan(1);
            assert.deepEqual(input,output);
            for (const [region,landings] of contacts) {
                const seen=touched.get(region), active=anchors.get(region).active;
                assert.equal(landings.length,first.get(region).length);
                for (const id of landings) {
                    assert.ok(active.has(id) && input.has(id));
                    if (seen.size<active.size) assert.ok(!seen.has(id),'repeated before exhausting region');
                    seen.add(id);
                }
            }
        }
        for (const [region,seen] of touched) assert.deepEqual([...seen].sort(),[...anchors.get(region).active].sort());
        assert.deepEqual(run(0).contacts,first);
    }
});

test('pulse timing is independent of frame rate, other tips and cycle boundaries', () => {
    const pulse=runInNewContext(existing('cortexPulse')+'\ncortexPulse');
    const level=runInNewContext(existing('waveLevel')+'\nwaveLevel');
    const make=i=>pulse({tour:[i,i+20,i+40],power:.8},i);
    const lanes=Array.from({length:16},(_,i)=>make(i));
    const times=lanes.map(()=>[]), seen=lanes.map(()=>new Set());
    const opacity=(lane,id)=>(lane.id===id?lane.mix:0)+(lane.previous===id?1-lane.mix:0);
    let peak=0, overlaps=0;
    for (let frame=0;frame<=60*24;frame++) {
        let changed=0;
        lanes.forEach((lane,i)=>{
            const last=lane.id, prior=opacity(lane,last);
            lane.step(frame/60);
            if (frame && last!==lane.id) {
                assert.equal(lane.previous,last);
                assert.ok(prior>.99 && lane.mix<.02,'tips crossfade instead of jumping');
                times[i].push(frame);
                changed++;
            }
            if (lane.mix<1) {
                assert.equal(level(lane.clock,.067),0,'never retarget a live surge');
                assert.equal(level(lane.clock,.899),0);
                overlaps++;
            }
            if (lane.mix===1) seen[i].add(lane.id);
            if (frame%60===0) {
                const sampled=make(i);
                sampled.step(frame/60);
                assert.deepEqual([sampled.id,sampled.mix,sampled.clock],[lane.id,lane.mix,lane.clock]);
            }
        });
        peak=Math.max(peak,changed);
    }
    assert.ok(peak<=3 && overlaps>0);
    assert.ok(times.every(changes=>changes.length>=4 && new Set(changes.slice(1).map((t,j)=>t-changes[j])).size>1));
    assert.ok(seen.every((ids,i)=>ids.size===3 && [...ids].every(id=>id%20===i)));
    const single=pulse({tour:[7],power:.1},0);
    for (let frame=0;frame<1000;frame++) {
        single.step(frame/30);
        assert.equal(single.id,7);
        assert.equal(single.mix,1);
    }
});


test('successive charges visit new mapped tips even on a single busy route', () => {
    const pulse=runInNewContext(existing('cortexPulse')+'\ncortexPulse');
    const tour=[11,2,7,9,10,5,8,1,6];
    for (const hz of [30,60]) {
        const lane=pulse({tour,power:1},0);
        const visits=[];
        for (let frame=0;frame<=hz*16;frame++) {
            lane.step(frame/hz);
            if (lane.mix<1 || lane.id===visits.at(-1)?.id) continue;
            visits.push({id:lane.id,time:frame/hz});
        }
        assert.ok(visits.length>=11);
        assert.deepEqual(visits.slice(0,tour.length).map(v=>v.id),tour);
        for (let i=1;i<visits.length;i++) {
            assert.ok(visits[i].time-visits[i-1].time<1.6);
        }
        const next=pulse({tour:[11,10,9,8,7,6,5,2,1],power:.2},1,lane,16);
        next.step(16);
        assert.equal(next.id,lane.id);
        assert.equal(next.clock,lane.clock);
    }
});

test('fine packets drift apart and a new reading preserves the active pulse clock', () => {
    const pulse=runInNewContext(existing('cortexPulse')+'\ncortexPulse');
    const first=pulse({tour:[37,4,91],power:.23},0);
    const second=pulse({tour:[21,5,72],power:.23},1);
    const distance=(a,b)=>Math.abs(a-b-Math.round(a-b));
    const phases=new Set();
    for (let frame=0;frame<600;frame++) {
        const t=frame/60;
        first.step(t);
        second.step(t);
        const turns=t*1.82;
        const a=first.packet(turns), b=second.packet(turns);
        assert.ok(a>=0 && a<1 && b>=0 && b<1);
        phases.add(Math.round(distance(a,b)*100));
        if (frame) assert.ok(distance(a,first.packet(turns-1.82/60))<.04,'wrapping a shared trunk cannot restart a branch');
    }
    assert.ok(phases.size>30,'branches on one trunk have different speeds');
    first.step(7212);
    const next=pulse({tour:[37,4,91],power:1},8,first,7212);
    next.step(7212);
    assert.deepEqual([next.id,next.clock,next.mix,next.packet(1000)],[first.id,first.clock,first.mix,first.packet(1000)]);
    next.step(7212.03);
    assert.ok(next.travel>first.travel && next.travel-first.travel<.012);
});

test('reported inputs and outputs exclude uncategorized tokens and include reasoning in output', () => {
    const split=runInNewContext(existing('recordedSplit')+'\nrecordedSplit');
    const parts=new Map([['freshInput',520],['cacheRead',423],['cacheWrite',1],['output',136],['reasoning',20],['uncategorized',300]]);
    assert.deepEqual({...split(parts)},{input:944,output:156,unclassified:300});
    assert.deepEqual({...split(new Map([['uncategorized',300]]))},{input:null,output:null,unclassified:300});
    assert.deepEqual({...split(new Map())},{input:0,output:0,unclassified:0});
});

test('tool regions, daily cursor and period share use only confirmed counts in the same source', () => {
    const activity=new Function(existing('toolActivity')+';return toolActivity;')();
    const days=[undefined, {Terminal:8,Read:2}, {Terminal:12}, {Read:0}, {Read:1.5}, {Read:'3'}, {Read:5}];
    const all=activity(days);
    assert.deepEqual(all.values,[null,10,12,null,null,null,5]);
    assert.deepEqual([...all.sums],[['Terminal',20],['Read',7]]);
    assert.equal(all.count,27);
    const read=activity(days,'Read');
    assert.deepEqual(read.values,[null,2,null,null,null,null,5]);
    assert.equal(read.peak,12, 'consistent brightness reference across tools');
    assert.equal(read.count,7);
    assert.equal(read.total,27);
    assert.deepEqual(read.sums,all.sums);
    assert.deepEqual(activity(days,'Missing').values,days.map(()=>null));
});


test('zoom previews a recorded branch instead of connecting unrelated global leaders', () => {
    const branch=new Function(existing('strongestKey')+existing('networkBranch')+';return networkBranch;')();
    const records=[{keys:['a','x'],value:5},{keys:['a','z'],value:1},{keys:['b','y'],value:4},
        {keys:['c','y'],value:4},{keys:['a','z'],value:3}];
    const groups=[new Map([['a',9],['b',4],['c',4]]),new Map([['y',8],['x',5],['z',4]])];
    const scope={records,groups};
    assert.deepEqual(branch(scope,NONE,null,0),[[0,'a']]);
    assert.deepEqual(branch(scope,NONE,0,1),[[0,'a'],[1,'x']]);
    assert.deepEqual(branch(scope,NONE,1,0),[[1,'y'],[0,'b']]);
    assert.deepEqual(branch({records:[],groups:[new Map(),new Map()]},NONE,0,1),[]);
});


test('dense streams keep bounded junctions without flattening volume differences', () => {
    const {ink,profile}=new Function(existing('streamInk')+existing('flowProfile')+
        ';return {ink:streamInk,profile:flowProfile};')();
    for (const device of [.78,1,1.35]) {
        const demand=volume=>profile(Math.sqrt(volume/7350)).width;
        const strong=ink(demand(5410),10,device,false);
        const weak=ink(demand(220),1,device,false);
        assert.ok(strong.width>4.5*weak.width && weak.width>=.3);
        let last=0;
        for (let i=0;i<=100;i++) {
            const {width}=ink(demand(i*73.5),12,device,false);
            assert.ok(width>=last && width<2.22);
            last=width;
        }
        for (const count of [1,2.4,8,47,300]) {
            const normal=ink(demand(7350),count,device,false);
            const hub=ink(demand(7350),count,device,true);
            assert.ok(hub.width<1.07 && hub.width<normal.width);
            for (const signal of [hub,normal]) {
                assert.ok(signal.strand<=.91 && signal.strand>0);
                assert.ok(signal.base>0 && signal.base<=signal.crest && signal.crest<=1);
                assert.ok(signal.joint*count<=1.00001);
            }
            assert.ok(hub.base*count<1.26);
            assert.ok(normal.base*count<7);
        }
    }
});


test('reflected light follows measured vertices, selection and missing days', () => {
    const lights=new Function(existing('cortexLights')+';return cortexLights;')();
    const points=[[-.8,0,.4],[0,.4,.2],[.6,0,-.8],[.9,.8,.7]];
    const anchors=new Map([['a',{active:new Set([0,1])}],['b',{active:new Set([2])}]]);
    const nodes=[{key:'a',value:75,color:[1,0,0]},{key:'b',value:25,color:[0,1,0]}];
    const scene=lights(nodes,anchors,points,100,null);
    assert.equal(scene.length,2);
    assert.deepEqual(scene[0].centre,[-.4,.2,(.4+.2)/2]);
    assert.ok(scene[0].radius>scene[1].radius);
    assert.deepEqual(scene[1].centre,points[2]);
    assert.deepEqual(lights(nodes,anchors,points,100,'b'),[scene[1]]);
    assert.deepEqual(lights(nodes,anchors,points,100,'missing'),[]);
    assert.deepEqual(lights(nodes,anchors,points,0,null),[]);
    assert.deepEqual(lights(nodes,new Map(),points,100,null),[]);
    const crowd=Array.from({length:20},(_,i)=>({key:i,value:10}));
    const mapped=new Map(crowd.map(({key})=>[key,{active:new Set([0])}]));
    assert.equal(lights(crowd,mapped,points,200,null).length,4);
});

test('a project expands from the same nucleus as neighbours change rank, enter and leave', () => {
    const mesh=runInNewContext(existing('cortexMesh')+'\ncortexMesh');
    const weights=runInNewContext(existing('projectProfile')+'\nprojectProfile');
    const {positions}=JSON.parse(readFileSync(new URL('../public/brain.points.json',import.meta.url)));
    const {partition,points}=mesh(positions);
    const keys=['codex:p01','codex:p02','claude:p01','ollama:unknown'];
    const days=[[550.36,9080,36],[655.09,844,6.93,.92],[8000,400,0,500],[],[550.36,0,100]]
        .map(row=>({records:row.map((n,i)=>({keys:[keys[i]],value:n*1e6})).filter(r=>r.value)}));
    const atlas=weights(days).weights;
    const read=(day,unit,map=atlas)=>{
        const nodes=day.records.map(({keys:[key],value})=>({key,value})).reverse();
        const layout=partition(nodes,nodes.reduce((s,n)=>s+n.value,0),unit,map);
        for (const [key,{active,core}] of layout.anchors) {
            assert.ok(active.has(core));
            const reached=new Set([core]);
            for (const edge of layout.graph.values()) if (edge.key===key) {
                assert.ok(reached.has(edge.a)||reached.has(edge.b));
                reached.add(edge.a);
                reached.add(edge.b);
            }
            assert.equal(active.size,reached.size);
            for (const id of active) assert.equal(nodes[layout.regions[id]].key,key);
        }
        return layout;
    };
    for (const unit of [10e6,20e6]) {
        const [small,mid,large,gap,returning]=days.map(day=>read(day,unit));
        const get=layout=>layout.anchors.get(keys[0]);
        const ids=layout=>[...get(layout).active];
        const radius=layout=>Math.max(...ids(layout).map(i=>Math.hypot(...points[i].map((x,j)=>x-points[get(layout).core][j]))));
        assert.notEqual(get(mid).core,mid.anchors.get('claude:p01').core);
        assert.equal(get(small).core,get(large).core);
        assert.equal(gap.anchors.size,0);
        assert.ok(gap.regions.every(id=>id===-1));
        assert.deepEqual(ids(small),ids(returning));
        assert.deepEqual(ids(mid),ids(read(days[1],unit,weights(days.slice().reverse()).weights)));
        for (const [a,b] of [[small,mid],[mid,large]]) {
            assert.ok(ids(b).length>ids(a).length);
            assert.deepEqual(ids(b).slice(0,ids(a).length),ids(a));
            assert.ok(radius(b)>radius(a));
            for (const [id,edge] of a.graph) if (edge.key===keys[0]) assert.equal(b.graph.get(id).key,keys[0]);
        }
        const subset=read({records:[days[1].records[0]]},unit);
        assert.deepEqual(ids(subset),ids(mid));
        const tiny=read({records:[{keys:[keys[0]],value:1}]},unit);
        assert.deepEqual(ids(tiny),[get(large).core]);
        assert.equal(tiny.graph.size,0);
        assert.equal(large.counts.get(keys[0]),8000e6/unit);
    }
});

test('project growth preserves the exact measured contact paths, including small readings', () => {
    const mesh=runInNewContext(existing('cortexMesh')+'\ncortexMesh');
    const contacts=runInNewContext(['routeScale','cortexTargets','cortexContacts'].map(existing).join('\n')+'\ncortexContacts');
    const {positions}=JSON.parse(readFileSync(new URL('../public/brain.points.json',import.meta.url)));
    const {partition,points}=mesh(positions);
    const weights=new Map([['a',1],['b',.6]]);
    for (const value of [1,100,800]) {
        const nodes=[{key:'a',value},{key:'b',value:400}];
        const {anchors,regions}=partition(nodes,400+value,10,weights);
        const inlet={key:'a',dim:0,slot:.25}, outlet={key:'model',dim:1,slot:.5};
        const {ids,paths}=contacts(points,anchors,[inlet,outlet],[{keys:['a','model'],value}],0,false,1000);
        assert.deepEqual([...ids.get(inlet)],[...ids.get(outlet)]);
        const all=[...paths.values()].flatMap(p=>p.tour);
        assert.equal(new Set(all).size,anchors.get('a').active.size);
        assert.ok(all.every(i=>regions[i]===0));
        assert.ok(all.includes(anchors.get('a').core));
    }
});

test('one project scale reserves growth up to staggered peaks in a busy history', () => {
    const mesh=runInNewContext(existing('cortexMesh')+'\ncortexMesh');
    const profile=runInNewContext(existing('projectProfile')+'\nprojectProfile');
    const pathUnit=runInNewContext(existing('pathUnit')+'\npathUnit');
    const {positions}=JSON.parse(readFileSync(new URL('../public/brain.points.json',import.meta.url)));
    const {partition,projectUnit}=mesh(positions);
    for (const n of [10,50,102]) {
        const days=Array.from({length:n},(_,i)=>({records:[{keys:['project-'+i],value:1e9}]}));
        const {weights,peaks}=profile(days);
        const unit=projectUnit(weights,peaks,pathUnit(1e9,true));
        assert.ok(unit>=pathUnit(1e9,true));
        const keys=new Set();
        for (const key of peaks.keys()) {
            let previous=0;
            for (const value of [1e8,4e8,1e9]) {
                const {counts,anchors}=partition([{key,value}],value,unit,weights);
                const {core,active}=anchors.get(key);
                keys.add(core);
                assert.equal(counts.get(key),Math.round(value/unit));
                assert.ok(active.size>previous);
                previous=active.size;
            }
        }
        assert.equal(keys.size,n);
    }
});

test('model reasoning uses generated output, scoped effort levels and measured days only', () => {
    const details = new Function(existing('recordedSplit')+existing('modelReasoning')+'return modelReasoning')();
    const model = 'gpt-5.3-codex';
    const high = [200,300,75,25,0,0], low = [100,10,5,5,0,0];
    const day = reading(2, 1, [['p01',model,'main',high],['p02',model,'review',low]]);
    day.efforts = {p01:{[model]:{main:{high:25}}},p02:{[model]:{review:{low:5}}}};
    const next = reading(1, 1, [['p01',model,'review',low]]);
    next.efforts = {p01:{[model]:{review:{low:5}}}};
    const {days,aggregate} = setup().usageIndex({days:{'2026-03-01':day,'2026-03-02':next,'2026-03-03':MISSING}});
    function result(span,project,role) {
        const scope = [project,model,null,role];
        return details(span,scope,aggregate(span,scope),'codex');
    }
    assert.deepEqual(result(days,'p01','main'),{count:25,share:.25,partial:false,entries:[['high',25]]});
    assert.deepEqual(result(days,'p01',null).entries,[['low',5],['high',25]]);
    assert.equal(result(days.slice(0,1),null,null).count,30);
    assert.deepEqual(result(days,null,'review').entries,[['low',10]]);
    assert.deepEqual(result(days.slice(-1),null,null),{count:null,share:null,partial:false,entries:[]});
});

test('combined reasoning separates providers and never assigns a missing effort or missing measurement', () => {
    const details = new Function(existing('recordedSplit')+existing('modelReasoning')+'return modelReasoning')();
    const codex = [10,0,10,3,0,0], plain = [10,0,10,0,0,0], incomplete = [0,0,0,0,0,20];
    const row = {tokens:83,projects:{'codex:p01':{'codex:a':codex,'codex:b':plain,'codex:d':incomplete},
        'claude:p01':{'claude:a':plain}},efforts:{'codex:p01':{'codex:a':{main:{xhigh:3}}}}};
    const {days,aggregate} = setup().usageIndex({days:{'2026-03-01':row}});
    function result(model) {
        const scope = [null,model,null];
        return details(days,scope,aggregate(days,scope),'all');
    }
    assert.deepEqual(result('codex:a'),{count:3,share:3/13,partial:false,entries:[['xhigh',3]]});
    assert.deepEqual(result('codex:b'),{count:0,share:0,partial:false,entries:[]});
    assert.equal(result('codex:d').count,null);
    assert.equal(result('claude:a').count,null);
    delete row.efforts;
    assert.deepEqual(result('codex:a').entries,[]);
});

test('small currents keep a moving cue while dense fans narrow inside the trunk', () => {
    const {profile,ink,scale} = new Function(existing('flowProfile')+existing('streamInk')+existing('routeScale')+
        ';return {profile:flowProfile,ink:streamInk,scale:routeScale};')();
    const demand = n=>profile(scale(n,12.66e9));
    const tiny = demand(607860), medium = demand(774.82e6), busy = demand(11.89e9);
    assert.equal(demand(0).carrier,0);
    assert.ok(tiny.carrier>.85 && tiny.rate>.5 && tiny.density>.7);
    assert.ok(busy.pulse>medium.pulse && medium.pulse>tiny.pulse && tiny.pulse<.001);
    for (const device of [.78,1,1.35]) {
        const small = ink(tiny.width,1,device,false);
        const mid = ink(medium.width,2,device,false);
        const large = ink(busy.width,12,device,false);
        assert.ok(large.width>mid.width && mid.width>small.width);
        assert.ok(large.neck<.75*large.width && large.width<2.22);
        for (const hub of [false,true]) for (const lanes of [.05,1,1.5,2,5,12,100]) {
            const stream = ink(busy.width,lanes,device,hub);
            assert.ok(stream.neck<=stream.width && stream.spread>=0);
            assert.ok(stream.spread+stream.strand<=stream.neck+1e-10);
        }
    }
});

test('project rankings retain scoped token shares and distinguish unknown roles', () => {
    const {usageIndex} = setup();
    const breakdown = new Function('mixKeys', existing('projectBreakdown')+';return projectBreakdown;')(
        ['freshInput','cacheRead','output','reasoning','cacheWrite','uncategorized']);
    const first = reading(null,null,[
        ['p01','gpt-5.3-codex','main',[20,0,10,0,0,0]],
        ['p01','gpt-5.4','explorer',[15,0,0,0,0,0]],
        ['p02','gpt-5.5','other',[18,0,0,0,0,0]]
    ]);
    const second = reading(null,null,[
        ['p01','gpt-5.3-codex','main',[35,0,0,0,0,0]],
        ['p01','gpt-5.5','main',[25,0,0,0,0,0]]
    ]);
    delete second.agents;
    const {days} = usageIndex({days:{'2026-03-19':first,'2026-03-20':second,'2026-03-21':MISSING}});
    const roles = new Set(['main','explorer']);
    const summaries = breakdown(days,['p01',null,null,null],'codex',roles);
    assert.deepEqual(summaries.get('p01'),{
        tokens:105, models:[['gpt-5.3-codex',65],['gpt-5.5',25]],
        roles:[['main',30],['explorer',15]], unattributed:60,
    });
    assert.deepEqual(summaries.get('p02'),{
        tokens:18, models:[['gpt-5.5',18]], roles:[], unattributed:18,
    });
    const filtered = breakdown(days,[null,'gpt-5.3-codex','freshInput','main'],'codex',roles);
    assert.deepEqual(filtered.get('p01'),{
        tokens:20, models:[['gpt-5.3-codex',20]], roles:[['main',20]], unattributed:0,
    });
    assert.equal(filtered.has('p02'),false);
    assert.equal(breakdown(days.slice(-1),[],'codex',roles).size,0);
});

test('combined project rankings only attribute matching Codex buckets and reject over-allocation', () => {
    const manifest = ['freshInput','cacheRead','output','reasoning','cacheWrite','uncategorized'];
    const breakdown = new Function('mixKeys', existing('projectBreakdown')+';return projectBreakdown;')(manifest);
    const {usageIndex} = setup();
    const vector = (input,output=0) => [input,0,output,0,0,0];
    const record = reading(null,null,[
        ['codex:p01','codex:gpt-5.4','main',vector(40,20)],
        ['codex:p01','codex:gpt-5.5','main',vector(10)],
        ['claude:p01','claude:opus','main',vector(60)]
    ]);
    delete record.agents;
    record.codexAgents = {
        'codex:p01':{
            'codex:gpt-5.4':{main:vector(25,11),worker:vector(10,12)},
            'codex:gpt-5.5':{architect:vector(9)}
        },
        'claude:p01':{'claude:opus':{main:vector(60)}}
    };
    const {days} = usageIndex({days:{'2026-03-20':record}});
    const roles = new Set(['main','worker','architect']);
    const summary = breakdown(days,[null,null,null,null],'all',roles);
    assert.deepEqual(summary.get('codex:p01'),{
        tokens:70, models:[['codex:gpt-5.4',60],['codex:gpt-5.5',10]],
        roles:[['main',25],['worker',10]], unattributed:26,
    });
    assert.deepEqual(summary.get('claude:p01'),{
        tokens:60, models:[['claude:opus',60]], roles:[], unattributed:60,
    });
    assert.deepEqual(breakdown(days,[null,'codex:gpt-5.4','freshInput','worker'],'all',roles).get('codex:p01'),{
        tokens:10, models:[['codex:gpt-5.4',10]], roles:[['worker',10]], unattributed:0,
    });
});

test('model focus reuses the exact project vertices, edges and pulse tours even when ports reorder', () => {
    const {mesh,plan,contacts}=runInNewContext(
        ['cortexMesh','modelPlan','routeScale','cortexTargets','cortexContacts'].map(existing).join('\n')+
        '\n({mesh:cortexMesh,plan:modelPlan,contacts:cortexContacts})');
    const {positions}=JSON.parse(readFileSync(new URL('../public/brain.points.json',import.meta.url)));
    const {points,partition}=mesh(positions);
    const weights=new Map([['p1',1],['p2',.6],['p3',.01]]);
    const records=[['p1','a',320],['p1','b',119],['p1','a',11],['p2','a',128],
        ['p2','c',218],['p3','b',1],['p3','c',1]].map(([p,m,value])=>({keys:[p,m],value}));
    function plot(vertical,model=null) {
        const scope=records.filter(({keys})=>!model||keys[1]===model);
        const nodes=[...weights.keys()].map(key=>({key,
            value:scope.reduce((n,r)=>n+(r.keys[0]===key?r.value:0),0)})).filter(node=>node.value);
        const layout=partition(nodes,1000,4,weights,plan(model?[...records].reverse():records,model));
        const ports=[...nodes.map(({key},i)=>({key:key==='p3'&&!model?null:key,slot:model ? .85 : i/4,dim:0})),
            ...(model?[model]:['a','b','c']).map((key,i)=>({key,slot:model ? .2 : i/3,dim:1}))];
        const {paths,ids}=contacts(points,layout.anchors,ports,scope,0,vertical,1000);
        const tours=key=>[...ids.get(ports.find(port=>port.dim===1 && port.key===key))]
            .map(id=>[...paths.get(id).tour]).sort(([a],[b])=>a-b);
        return {...layout,tours};
    }
    for (const vertical of [true,false]) {
        const overview=plot(vertical);
        for (const model of ['a','b','c']) {
            const focus=plot(vertical,model);
            assert.deepEqual(focus.tours(model),overview.tours(model));
            assert.ok(focus.tours(model).length);
            const ids=new Set(focus.tours(model).flat());
            for (const [key,anchor] of focus.anchors) {
                assert.ok(anchor.active.has(anchor.core));
                assert.deepEqual([...anchor.active].sort(),[...overview.anchors.get(key).routes.get(model).active].sort());
                for (const id of anchor.active) {
                    assert.ok(overview.anchors.get(key).active.has(id));
                    assert.ok(ids.delete(id));
                }
            }
            assert.equal(ids.size,0);
            for (const id of focus.graph.keys()) assert.ok(overview.graph.has(id));
        }
    }
});

test('hours and tasks weight shared project-model routes by completions, independently of tokens', () => {
    const workIndex = new Function('valid',existing('workIndex')+';return workIndex')(n=>Number.isFinite(n)&&n>=0);
    const {days}=setup().usageIndex({days:{
        '2026-12-01':{...MISSING,hours:3,turns:9,work:[
            ['p01','a','main',7200000,1],['p01','b','main',3600000,2],['p02','b','review',0,6]
        ]},
        '2026-12-02':{...MISSING,hours:null,turns:2,work:[
            ['p02','a','review',null,1],['p01','b','main',3600000,1]
        ]},
        '2026-12-03':ZERO,
        '2026-12-04':MISSING,
        '2026-12-05':PRICE_FIXTURE['2026-12-01']
    }});
    const work=workIndex(days);
    const period=days.slice(0,4);
    const hours=work.select(period,'hours',NONE);
    const tasks=work.select(period,'turns',NONE);
    assert.deepEqual([...hours.groups[0]],[['p01',3]]);
    assert.deepEqual([...hours.groups[1]],[['a',2],['b',1]]);
    assert.deepEqual([...tasks.groups[0]],[['p01',4],['p02',7]]);
    assert.deepEqual([...tasks.groups[1]],[['a',2],['b',9]]);
    assert.deepEqual([...tasks.groups[3]],[['main',4],['review',7]]);
    assert.equal(hours.measured,2);
    assert.equal(tasks.measured,3);
    assert.equal(work.select([days[1]],'hours',NONE).records.length,0);
    assert.equal(work.select([days[2]],'hours',NONE).measured,1);
    assert.equal(work.select([days[3]],'hours',NONE).measured,0);
    assert.equal(work.select(days,'hours',NONE),null,'legacy totals cannot imply a route');
    const filters=['p01','a','cacheRead','main'];
    assert.equal(work.select(period,'turns',filters).total,1);
    assert.equal(work.select(period,'turns',filters,1).total,4);
    assert.equal(work.select(period,'hours',filters).total,2);
    const modelPlan=new Function(existing('modelPlan')+';return modelPlan')();
    assert.deepEqual([...modelPlan(tasks.records,null).projects.get('p02').volumes],[['b',6],['a',1]]);
});

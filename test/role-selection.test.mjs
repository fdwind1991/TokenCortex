import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../public/codex-usage.js', import.meta.url), 'utf8');
function existing(name, indent = 4) {
    const pad = ' '.repeat(indent);
    const match = source.match(new RegExp('^'+pad+'function '+name+'\\([\\s\\S]*?^'+pad+'}','m'));
    assert.ok(match,'Missing '+name);
    return match[0];
}
const functions = ['matchesFilter','usageIndex','workIndex','projectBreakdown','projectReport','recordedSplit','modelReasoning'];
const effortVocabulary = source.match(/^    const effortNames=.*;$/m)?.[0];
assert.ok(effortVocabulary);
const {usageIndex,workIndex,projectReport,modelReasoning} = new Function(`
    const mixKeys=['freshInput','cacheRead','output','reasoning','cacheWrite','uncategorized'];
    const epoch=date=>Date.parse(date+'T00:00:00Z');
    const valid=value=>Number.isFinite(value)&&value>=0;
    ${effortVocabulary}
    ${functions.map(name=>existing(name)).join('\n')}
    return {usageIndex,workIndex,projectReport,modelReasoning};
`)();

test('selected roles are a union intersected with project, model and token type',()=>{
    const main=[10,0,1,2,0,0], developer=[20,0,2,3,0,0], worker=[40,0,4,5,0,0];
    const m=[70,0,7,10,0,0];
    const input={days:{'2026-03-19':{
        tokens:125,hours:6,turns:10,
        projects:{p01:{m,n:main},p02:{m:developer}},
        agents:{p01:{m:{main,developer,worker},n:{main}},p02:{m:{developer}}},
        work:[['p01','m','main',3600000,2],['p01','m','developer',7200000,3],
            ['p01','m','worker',3600000,1],['p01','n','main',3600000,3],['p02','m','developer',3600000,1]],
        efforts:{p01:{m:{main:{low:2},developer:{high:3},worker:{ultra:5}}}},
        effortSettings:{p01:{m:{developer:['none'],worker:['xhigh']}}},
    },'2026-03-20':{
        tokens:13,hours:null,turns:null,projects:{p01:{m:main}},
    }}};
    const {days,aggregate} = usageIndex(input);
    const roles = ['developer','main'];
    const filters = ['p01','m',null,roles];
    const selected = aggregate(days.slice(0,1),filters);
    assert.equal(selected.tokens,38);
    assert.deepEqual([...selected.groups[3]],[['main',13],['developer',25]]);
    assert.equal(aggregate(days.slice(0,1),['p01','m','reasoning',roles]).tokens,5);
    const partial = aggregate(days,filters);
    assert.equal(partial.tokens,38);
    assert.equal(partial.roleGaps.size,1);
    assert.equal(partial.measured,1);

    const work = workIndex(days);
    assert.equal(work.select(days,'turns',filters).total,5);
    assert.equal(work.select(days,'hours',filters).total,3);
    assert.equal(work.select(days,'turns',filters,3).groups[3].get('worker'),1);
    const report = projectReport(days,filters,'codex',new Set(['main','developer','worker']));
    assert.equal(report.tokens,38);
    assert.equal(report.turns,5);
    assert.equal(report.hours,3);
    assert.deepEqual(report.roles,[['developer',25],['main',13]]);

    const weights=new Map();
    const effort=modelReasoning(days,filters,partial,'codex',weights);
    assert.equal(effort.count,5);
    assert.equal(effort.partial,true);
    assert.deepEqual(effort.entries,[['none',null],['low',2],['high',3]]);
    assert.deepEqual([...weights],[['low',new Map([['p01',2]])],['high',new Map([['p01',3]])]]);
});

test('standalone Shift selection and individual removal leave other role filters intact',()=>{
    const chooser = new Function('standalone','chart',`
        const filters=['p01',null,null,null];
        const selectionKeys=v=>v==null?[]:Array.isArray(v)?v:[v];
        let layer=chart?3:0, view='brain', zoomLevel=0, parentLayer=null, keepPivot, focusScroll, chartOrigin;
        const pins=[null,null,null,new Map()];
        const stop=()=>{}, clearRolePreview=()=>{}, refresh=()=>{}, refreshAfterRemoval=()=>{}, usable=()=>false;
        let opens=0;
        const panel=()=>{opens++;};
        ${existing('matchesFilter')}
        ${existing('removeFilter',8)}
        ${existing('choose',8)}
        return {filters,choose,removeFilter,reports:()=>opens};
    `);
    const app = chooser(true,true);
    app.choose(3,'main',true);
    app.choose(3,'developer',true);
    assert.deepEqual(app.filters,['p01',null,null,['main','developer']]);
    assert.equal(app.reports(),0);
    app.choose(3,'main',true);
    assert.equal(app.filters[3],'developer');
    app.choose(3,'worker',true);
    app.removeFilter(3,'developer');
    assert.equal(app.filters[3],'worker');
    app.removeFilter(3,'worker');
    assert.deepEqual(app.filters,['p01',null,null,null]);
    app.choose(3,'main');
    assert.equal(app.reports(),1);

    const site = chooser(false,false);
    site.choose(3,'main',true);
    site.choose(3,'developer',true);
    assert.equal(site.filters[3],'developer');
});

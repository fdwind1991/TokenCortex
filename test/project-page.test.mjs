import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../public/codex-usage.js', import.meta.url), 'utf8');
const helper = name => {
    const body = source.match(new RegExp('^    function ' + name + '\\([\\s\\S]*?^    }', 'm'));
    assert.ok(body, 'Missing dashboard function ' + name);
    return body[0];
};
const effortVocabulary = source.match(/^    const effortNames=.*;$/m)?.[0];
assert.ok(effortVocabulary);
const {projectReport,projectBreakdown,usageIndex,workIndex,modelReasoning} = new Function(`
    const mixKeys = ['freshInput','cacheRead','output','reasoning','cacheWrite','uncategorized'];
    const valid = value => Number.isFinite(value) && value >= 0;
    const epoch = date => Date.parse(date + 'T00:00:00Z');
    ${effortVocabulary}
    ${['matchesFilter','projectBreakdown','projectReport','usageIndex','workIndex','recordedSplit','modelReasoning'].map(helper).join('\n')}
    return {projectReport,projectBreakdown,usageIndex,workIndex,modelReasoning};
`)();
const knownRoles = new Set(['main','developer','explorer']);
const record = (project, model, mix, role, value) => ({keys:[project,model,mix,role],value});
const ms = hours => hours * 3600000;

test('reports all token ranks and only explicitly measured work for the selected project', () => {
    const days = [
        {
            row:{hours:100,turns:100,work:[
                ['p01','gpt-6.2-sol','main',ms(1),2],
                ['p01','gpt-5.5','developer',null,1],
                ['p02','gpt-5.5','developer',ms(9),12],
            ]},
            records:[
                record('p01','gpt-6.2-sol','output','main',30),
                record('p01','gpt-5.5','cacheRead','developer',20),
                record('p01','gpt-5.3-codex','output','explorer',10),
                record('p01','gpt-5.3-codex','output',null,5),
                record('p02','gpt-5.5','output','main',100),
            ],
        },
        {row:{work:[['p01','gpt-6.2-sol','main',ms(.5),1],['p01','gpt-5.3-codex','explorer',0,1]]},records:[]},
    ];
    const filters = ['p01',null,null,null];
    const result = projectReport(days,filters,'codex',knownRoles);
    assert.deepEqual(result, {
        tokens:65,
        projects:[['p01',65]],
        models:[['gpt-6.2-sol',30],['gpt-5.5',20],['gpt-5.3-codex',15]],
        roles:[['main',30],['developer',20],['explorer',10]],
        unattributed:5,
        turns:5,
        hours:1.5,
        partialHours:true,
        workProjects:new Map([['p01',{turns:5,hours:1.5,partialHours:true}]]),
        workModels:new Map([
            ['gpt-6.2-sol',{turns:3,hours:1.5,partialHours:false}],
            ['gpt-5.5',{turns:1,hours:null,partialHours:true}],
            ['gpt-5.3-codex',{turns:1,hours:0,partialHours:false}],
        ]),
        workRoles:new Map([
            ['main',{turns:3,hours:1.5,partialHours:false}],
            ['developer',{turns:1,hours:null,partialHours:true}],
            ['explorer',{turns:1,hours:0,partialHours:false}],
        ]),
    });
    const breakdown = projectBreakdown(days,filters,'codex',knownRoles).get('p01');
    assert.deepEqual(breakdown.models,result.models.slice(0,2));
    assert.deepEqual(breakdown.roles,result.roles.slice(0,2));
});

test('applies model and role to work and reserves token-type filtering for tokens', () => {
    const days = [
        {
            row:{work:[
                ['p01','gpt-5.5','developer',ms(.25),1],
                ['p01','gpt-5.5','main',ms(.75),2],
                ['p01','gpt-6.2-sol','developer',ms(2),3],
                ['p03','gpt-6.2-sol','main',0,1],
            ]},
            records:[
                record('p01','gpt-5.5','output','developer',120),
                record('p01','gpt-5.5','cacheRead','main',20),
                record('p01','gpt-6.2-sol','cacheRead','developer',20),
            ],
        },
        {row:{turns:40,hours:70},records:[]},
    ];
    const result = projectReport(days,['p01','gpt-5.5','cacheRead','developer'],'codex',knownRoles);
    assert.equal(result.tokens,0);
    assert.equal(result.turns,1);
    assert.equal(result.hours,.25);
    assert.equal(result.partialHours,false);
    assert.deepEqual([...result.workModels.keys()],['gpt-5.5']);
    assert.deepEqual([...result.workRoles.keys()],['developer']);

    const workOnly = projectReport(days,['p03',null,null,null],'codex',knownRoles);
    assert.equal(workOnly.tokens,null);
    assert.equal(workOnly.turns,1);
    assert.equal(workOnly.hours,0);
    const absent = projectReport(days,['p04',null,null,null],'codex',knownRoles);
    assert.equal(absent.tokens,null);
    assert.equal(absent.turns,null);
    assert.equal(absent.hours,null);
    assert.equal(absent.partialHours,false);
});

test('uses the Codex-only attribution in combined readings', () => {
    const project = 'codex:p01', model = 'codex:gpt-5.5';
    const days = [{
        row:{
            work:[[project,model,'main',ms(100),100]],
            codexWork:[[project,model,'main',ms(.5),2],['claude:p01','claude:other','main',ms(9),9]],
            codexHours:20,
            codexAgents:{[project]:{[model]:{main:[0,0,9,0,0,0]}}},
        },
        records:[record(project,model,'output',null,10),record('claude:p01','claude:other','output',null,30)],
    }];
    const result = projectReport(days,[project,model,null,'main'],'all',knownRoles);
    assert.equal(result.tokens,9);
    assert.deepEqual(result.roles,[['main',9]]);
    assert.equal(result.hours,.5);
    assert.equal(result.turns,2);
    const claude = projectReport(days,['claude:p01',null,null,null],'all',knownRoles);
    assert.equal(claude.tokens,30);
    assert.equal(claude.unattributed,30);
    assert.equal(claude.turns,null);
    assert.equal(claude.hours,null);
});

test('rolls one model up across measured projects and respects a narrowed project', () => {
    const model = 'gpt-6.2-sol';
    const days = [
        {
            row:{work:[
                ['p09',model,'main',ms(.5),1],
                ['p02',model,'main',ms(1),5],
                ['p02','gpt-5.5','main',ms(7),6],
            ]},
            records:[
                record('p09',model,'output','main',50),
                record('p02',model,'output','main',25),
                record('p02','gpt-5.5','output','main',100),
                record('p09',model,'output',null,5),
            ],
        },
        {
            row:{work:[['p02',model,'developer',null,1],['p03',model,'main',0,2]]},
            records:[record('p02',model,'output','developer',10)],
        },
    ];
    const allProjects = projectReport(days,[null,model,null,null],'codex',knownRoles,1);
    assert.equal(allProjects.tokens,90);
    assert.deepEqual(allProjects.projects,[['p09',55],['p02',35]]);
    assert.deepEqual(allProjects.models,[[model,90]]);
    assert.deepEqual(allProjects.roles,[['main',75],['developer',10]]);
    assert.equal(allProjects.unattributed,5);
    assert.equal(allProjects.turns,9);
    assert.equal(allProjects.hours,1.5);
    assert.equal(allProjects.partialHours,true);
    assert.deepEqual([...allProjects.workProjects],[
        ['p02',{turns:6,hours:1,partialHours:true}],
        ['p03',{turns:2,hours:0,partialHours:false}],
        ['p09',{turns:1,hours:.5,partialHours:false}],
    ]);

    const narrow = projectReport(days,['p02',model,'output','main'],'codex',knownRoles,1);
    assert.equal(narrow.tokens,25);
    assert.equal(narrow.turns,5);
    assert.equal(narrow.hours,1);
    assert.equal(narrow.partialHours,false);
    assert.deepEqual(narrow.projects,[['p02',25]]);
    assert.deepEqual([...narrow.workProjects.keys()],['p02']);

    const quietMix = projectReport(days,[null,model,'cacheRead',null],'codex',knownRoles,1);
    assert.equal(quietMix.tokens,0);
    assert.equal(quietMix.turns,9);
    assert.deepEqual(quietMix.projects,[]);
    const missingModel = projectReport(days,['p02',null,null,null],'codex',knownRoles,1);
    assert.equal(missingModel.tokens,null);
    assert.equal(missingModel.turns,null);
});

test('combines multiple projects and models with OR within each dimension and AND across them', () => {
    const p01 = 'p01', p02 = 'p02', p03 = 'p03';
    const a = 'gpt-6.2-sol', b = 'gpt-5.5', c = 'gpt-5.4';
    const parts = (input,cache=0) => [input,cache,0,0,0,0];
    const {days,aggregate} = usageIndex({days:{
        '2026-03-19':{
            tokens:54,hours:15,turns:20,
            projects:{[p01]:{[a]:parts(5),[b]:parts(7,1)},[p02]:{[a]:parts(11),[b]:parts(13),[c]:parts(17)}},
            agents:{
                [p01]:{[a]:{main:parts(5)},[b]:{main:parts(7,1)}},
                [p02]:{[a]:{main:parts(11)},[c]:{main:parts(17)}},
            },
            work:[
                [p01,a,'main',ms(1),2],[p01,b,'main',ms(2),3],[p02,a,'main',ms(3),4],
                [p02,b,'developer',ms(4),5],[p02,c,'main',ms(5),6],
            ],
        },
        '2026-03-20':{
            tokens:19,hours:5,turns:7,projects:{[p03]:{[a]:parts(19)}},
            work:[[p03,a,'main',ms(5),7]],
        },
    }});
    const projectKeys = Object.freeze([p01,p02]), modelKeys = Object.freeze([a,b]);
    const filters = [projectKeys,modelKeys,'freshInput',null];
    const stats = aggregate(days,filters);
    assert.equal(stats.tokens,36);
    assert.deepEqual([...stats.groups[0]],[[p01,12],[p02,24]]);
    assert.deepEqual([...stats.groups[1]],[[a,16],[b,20]]);
    const byRole = aggregate(days,[projectKeys,modelKeys,'freshInput','main']);
    assert.equal(byRole.tokens,23);
    assert.deepEqual([...byRole.roleGaps],[days[0].row]);

    const work = workIndex(days);
    assert.equal(work.select(days,'hours',filters).total,10);
    assert.equal(work.select(days,'turns',filters).total,14);
    assert.equal(work.select(days,'turns',filters,0).total,21);
    assert.equal(work.select(days,'turns',filters,1).total,20);

    const project = projectReport(days,[p01,modelKeys,'freshInput',null],'codex',knownRoles);
    assert.equal(project.tokens,12);
    assert.deepEqual(project.models,[[b,7],[a,5]]);
    assert.equal(project.hours,3);
    assert.equal(project.turns,5);
    const model = projectReport(days,[projectKeys,a,'freshInput',null],'codex',knownRoles,1);
    assert.equal(model.tokens,16);
    assert.deepEqual(model.projects,[[p02,11],[p01,5]]);
    assert.equal(model.hours,4);
    assert.equal(model.turns,6);
});

test('rolls reasoning effort and weighted residuals up across the selected projects only', () => {
    const model = 'gpt-6.2-sol', projectKeys = Object.freeze(['p01','p02']);
    const span = [{row:{
        efforts:{
            p01:{[model]:{main:{high:5,low:9}},other:{main:{high:99}}},
            p02:{[model]:{main:{high:12,xhigh:10},developer:{high:99}}},
            p03:{[model]:{main:{high:99}}},
        },
        effortSettings:{
            p01:{[model]:{main:['none']}},
            p02:{[model]:{main:['medium']}},
            p03:{[model]:{main:['ultra']}},
        },
    }}];
    const weights = new Map([['stale',new Map()]]);
    const groups = [null,null,new Map([['reasoning',100],['output',100]])];
    const scope = {tokens:200,roleGaps:new Set(),groups,records:[
        record('p01',model,'reasoning','main',40),
        record('p02',model,'reasoning','main',60),
        record('p03',model,'reasoning','main',99),
    ]};
    const reasoning = modelReasoning(span,[projectKeys,model,null,'main'],scope,'codex',weights);
    assert.deepEqual(reasoning,{count:100,share:.5,partial:false,
        entries:[['none',null],['low',9],['medium',null],['high',17],['xhigh',10]]});
    assert.deepEqual(weights,new Map([
        ['high',new Map([['p01',5],['p02',12]])],
        ['low',new Map([['p01',9]])],
        ['xhigh',new Map([['p02',10]])],
        ['unknown',new Map([['p01',26],['p02',38]])],
    ]));
});

test('work selection distinguishes unavailable durations, observed zero and partial subtotals', () => {
    const model = 'gpt-5.5';
    const recent = {row:{hours:1,turns:5,work:[
        ['p01',model,'main',null,2],
        ['p02',model,'main',ms(1),2],
        ['p03',model,'main',0,1],
    ]},records:[]};
    const incomplete = {row:{hours:null,turns:2,work:[
        ['p02',model,'main',ms(2),1],['p03',model,'main',null,1],
    ]},records:[]};
    const legacy = {row:{hours:3,turns:9},records:[]};
    const work = workIndex([recent,incomplete,legacy]);
    const select = key => work.select([recent],'hours',[key,model,null,'main']);
    const missing = select('p01'), zero = select('p03'), partial = select(['p01','p02']);
    assert.deepEqual([missing.total,missing.measured,missing.partial],[null,0,true]);
    assert.deepEqual([zero.total,zero.measured,zero.partial],[0,1,false]);
    assert.deepEqual([partial.total,partial.measured,partial.partial],[1,1,true]);
    assert.deepEqual(partial.reading(0,'p01'),{value:null,partial:true});
    assert.deepEqual(partial.reading(0,'p02'),{value:1,partial:false});
    assert.deepEqual(partial.reading(1,model),{value:1,partial:true});
    assert.deepEqual(zero.reading(0,'p03'),{value:0,partial:false});
    assert.deepEqual(partial.records.map(({keys,value})=>[keys[0],value]),[['p02',1]]);
    assert.deepEqual(work.records(recent,'hours').map(({keys,value})=>[keys[0],value]),[['p02',1]]);
    assert.deepEqual(work.records(incomplete,'hours'),[]);
    assert.equal(work.select([recent],'turns',['p01',model,null,'main']).total,2);
    const mixed = work.select([incomplete,recent],'hours',['p02',model,null,'main']);
    assert.deepEqual([mixed.total,mixed.measured,mixed.partial],[1,1,true]);
    assert.deepEqual(mixed.reading(0,'p02'),{value:1,partial:true});
    assert.equal(work.select([legacy,recent],'hours',['p02',model,null,'main']),null);
    assert.equal(work.select([legacy],'hours',['p02',model,null,'main']),null);
});

test('an entity report requires a single anchor in its own dimension', () => {
    const a='gpt-5.5', b='gpt-6.2-sol';
    const days=[{row:{work:[['p01',a,'main',ms(1),2],['p02',b,'main',ms(3),4]]},
        records:[record('p01',a,'output','main',10),record('p02',b,'output','main',15)]}];
    for (const [filters,dimension] of [
        [[['p01','p02'],null,null,null],0],
        [[null,[a,b],null,null],1],
    ]) {
        const report=projectReport(days,filters,'codex',knownRoles,dimension);
        assert.deepEqual([report.tokens,report.hours,report.turns],[null,null,null]);
    }
});

test('reports measured hours for mixed tasks by their original tuple index across both sources', () => {
    for (const combined of [false,true]) {
        const prefix=combined ? 'codex:' : '', field=combined ? 'codexWork' : 'work';
        const project=prefix+'p01', model=prefix+'gpt-5.5', source=combined ? 'all' : 'codex';
        const row = {tokens:0,hours:null,[field]:[
            [prefix+'p02',model,'main',null,4],
            [project,model,'main',null,3],
            [project,model,'developer',ms(.5),1],
        ],[field+'Durations']:[[0,ms(8),2],[1,ms(1),2]]};
        const read = role=>projectReport([{row,records:[]}],[project,model,null,role],source,knownRoles);
        const summary=read(null);
        assert.equal(summary.tokens,0);
        assert.equal(summary.turns,4);
        assert.equal(summary.hours,1.5);
        assert.equal(summary.timedTurns,3);
        assert.equal(summary.partialHours,true);
        assert.equal(summary.workModels.get(model).hours,1.5);
        assert.equal(summary.workRoles.get('main').partialHours,true);
        assert.equal(read('developer').partialHours,false);
        assert.equal(read('main').hours,1);
        row[field+'Durations']=[[1,ms(1),3]];
        assert.equal(read('main').hours,null);
        row[field+'Durations']=[[1,0,1]];
        assert.equal(read('main').hours,0);
        assert.equal(read('main').partialHours,true);
    }
});


test('incomplete measured durations never round a lower bound up or combine incompatible signs',()=>{
    const workAmount=new Function('format','valid',helper('workAmount')+';return workAmount')(
        n=>Number.isFinite(n) ? String(+n.toFixed(2)) : '—',Number.isFinite);
    assert.equal(workAmount(1.239,'hours',true),'≥ 1.23');
    assert.equal(workAmount(.29,'hours',true),'≥ 0.29');
    assert.equal(workAmount(.001,'hours',true),'> 0');
    assert.equal(workAmount(0,'hours',true),'≥ 0');
    assert.equal(workAmount(null,'hours',true),'—');
    assert.equal(workAmount(1.239,'hours',false),'1.24');
});

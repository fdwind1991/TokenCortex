import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { combinedUsage, readUsage } from '../lib/usage.mjs';

const BASE = Date.parse(new Date(2024,0,9,12).toISOString());
const at = (hours = 0) => new Date(BASE + hours * 3600000).toISOString();
const meta = (id, fields = {}) => ({type:'session_meta', timestamp:at(),
    payload:{id, timestamp:at(), cwd:'/fake/private/path',...fields}});
const event = (type,p = {},hour = 0) => ({type:'event_msg',timestamp:at(hour),payload:{type,...p}});
const model = (name, turn_id) => ({type:'turn_context',timestamp:at(),payload:{model:name,turn_id}});
const count = ({total, input, read = 0, output = 0, reasoning = 0, write = 0, hour = 0, turn} = {}) => event('token_count',
    {turn_id:turn, info:{total_token_usage:{total_tokens:total,input_tokens:input,cached_input_tokens:read,output_tokens:output,
        reasoning_output_tokens:reasoning,cache_write_input_tokens:write}}},hour);
const serialize = rows => rows.map(row=>JSON.stringify(row)+'\n').join('');
const DAY = '2024-01-09';
const directoryLinkType = process.platform === 'win32' ? 'junction' : 'dir';

async function fixture(t) {
    const home = await realpath(await mkdtemp(join(tmpdir(),'tokencortex-synthetic-')));
    t.after(()=>rm(home,{recursive:true,force:true}));
    await mkdir(join(home,'sessions'));
    await mkdir(join(home,'archived_sessions'));
    return home;
}
async function logfile(home, file, rows) {
    await writeFile(join(home,file),serialize(rows));
}

test('builds exact role, model, project, time and activity vectors from structured evidence', async t=>{
    const home=await fixture(t);
    const origin='https://invalid.example/private-workspace';
    await mkdir(join(home,'sessions','a','b'),{recursive:true});
    await logfile(home,'sessions/a/b/arbitrary.jsonl',[
        meta('fake A',{source:'cli',git:{repository_url:origin}}),
        event('task_started',{turn_id:'turn A'}),
        model('gpt-6.2-sol','turn A'),
        count({total:110,input:100,read:40,output:10,reasoning:5,write:4,turn:'turn A'}),
        count({total:110,input:100,read:40,output:10,reasoning:5,write:4,turn:'turn A'}),
        event('task_complete',{turn_id:'turn A',last_agent_message:'SECRET TEST MESSAGE'},1),
        event('task_complete',{turn_id:'turn A'},1),
    ]);
    await logfile(home,'archived_sessions/another-id.jsonl',[
        meta('fake B',{source:{subagent:{thread_spawn:{agent_role:'developer'}}},
            cwd:'/private/elsewhere',git:{repository_url:origin},parent_thread_id:'fake A'}),
        model('gpt-6.2-sol'),
        count({total:14,input:10,output:4,read:2}),
        event('task_complete',{turn_id:'turn B',duration_ms:1800000},1),
    ]);
    const result=await readUsage(home);
    assert.equal(result.date,DAY);
    assert.equal(Object.keys(result.days).length,365);
    assert.equal(result.tokens,124);
    assert.equal(result.hours,1.5);
    assert.deepEqual(result.roles,{main:1,developer:1});
    assert.deepEqual(result.projectContext,{p01:{kind:'repository',size:'unmeasured'}});
    assert.deepEqual(result.days[DAY],{
        tokens:124,hours:1.5,turns:2,models:{'gpt-6.2-sol':[64,42,9,5,4,0]},
        projects:{p01:{'gpt-6.2-sol':[64,42,9,5,4,0]}},
        agents:{p01:{'gpt-6.2-sol':{main:[56,40,5,5,4,0],developer:[8,2,4,0,0,0]}}},
        work:[['p01','gpt-6.2-sol','main',3600000,1],['p01','turn_gap','developer',1800000,1]],
    });
    assert.deepEqual(result.days['2024-01-08'],{tokens:null,hours:null,turns:null,models:{},projects:{},agents:{}});
    assert.equal(result.partial,false);
    for(const text of ['SECRET TEST MESSAGE',origin,'fake A','turn A','/fake/private/path']) {
        assert.ok(!JSON.stringify(result).includes(text));
    }
});

test('completed work attributes exact turns and preserves zero and unknown durations',async t=>{
    const home = await fixture(t);
    const start = (turn_id,hour) => event('task_started',{turn_id},hour);
    const finish = (turn_id,hour,duration_ms) => event('task_complete',{turn_id,duration_ms},hour);
    const records = [
        meta('private-work-session',{source:'cli'}),
        start('older',0),
        model('gpt-6.2-sol','older'),
        start('active',0),
        model('gpt-5.5','active'),
        finish('older',1,60000),finish('older',1,60000),
        finish('active',1,0),
        model('gpt-6.2-sol','untimed'),
        finish('untimed',1),
        start('ambiguous',1),
        {...model('gpt-6.2-sol','ambiguous'),timestamp:at(1)},
        {...model('gpt-5.5','ambiguous'),timestamp:at(2)},
        finish('ambiguous',2,120000),
        finish('no-model',2,30000),
        model('fixture-private-model','private-turn'),
        finish('private-turn',13,45000),
        event('task_complete',{turn_id:'cancelled',status:'cancelled',duration_ms:99999},13),
    ];
    await logfile(home,'sessions/work.jsonl',records);
    await logfile(home,'archived_sessions/work-copy.jsonl',records);
    const result = await readUsage(home);
    const next = '2024-01-10';
    const rows = result.days[DAY];
    assert.equal(rows.tokens,null);
    assert.equal(rows.hours,null);
    assert.equal(rows.turns,5);
    assert.deepEqual(rows.work,[
        ['p01','gpt-5.5','main',0,1],
        ['p01','gpt-6.2-sol','main',null,2],
        ['p01','turn_gap','main',150000,2],
    ]);
    assert.equal(result.days[next].hours,45000/3600000);
    assert.deepEqual(result.days[next].work,[['p01','unlisted','main',45000,1]]);
    assert.equal(result.projectContext.p01.kind,'folder');
    assert.ok(!Object.hasOwn(result.days['2024-01-08'],'work'));
    assert.doesNotMatch(JSON.stringify(rows.work),/private-work-session|private-turn|fixture-private-model/);
    const mixed = combinedUsage({codex:result,claude:{date:next,tokens:4,days:{
        [DAY]:{tokens:4,models:{'claude-sonnet-4-5':[4,0,0,0,0,0]}},
    }}});
    assert.equal(mixed.days[DAY].tokens,4);
    assert.equal(mixed.days[DAY].hours,null);
    assert.equal(mixed.days[DAY].turns,null);
    assert.ok(!Object.hasOwn(mixed.days[DAY],'work'));
    assert.deepEqual(mixed.days[DAY].codexWork,[
        ['codex:p01','codex:gpt-5.5','main',0,1],
        ['codex:p01','codex:gpt-6.2-sol','main',null,2],
        ['codex:p01','codex:turn_gap','main',150000,2],
    ]);
    assert.equal(mixed.days[next].tokens,null);
    assert.deepEqual(mixed.days[next].codexWork,[['codex:p01','codex:unlisted','main',45000,1]]);
    assert.ok(!Object.hasOwn(mixed.days['2024-01-08'],'codexWork'));
});

test('combined work ignores other providers and rejects unverified Codex breakdowns', () => {
    const latest = '2024-01-10';
    const tuple = ['unknown','turn_gap','other',null,1];
    const row = {tokens:null,hours:null,turns:1,work:[tuple]};
    const read = days => ({date:DAY,tokens:0,days});
    const others = {date:latest,tokens:0,days:{[DAY]:row,[latest]:row}};
    const result = combinedUsage({codex:read({[latest]:row}),claude:others,ollama:others});
    assert.ok(!Object.hasOwn(result.days[DAY],'codexWork'));
    assert.ok(!Object.hasOwn(result.days[latest],'codexWork'));
    const invalid = [
        {...row,turns:2},
        {...row,hours:0},
        {...row,turns:2,work:[tuple,tuple]},
        {...row,work:[['unknown','turn_gap','private-label',null,1]]},
        {...row,work:[['/fixture/private','turn_gap','other',null,1]]},
        {...row,work:[['unknown','turn_gap','other',-1,1]]},
    ];
    for (const bad of invalid) {
        assert.ok(!Object.hasOwn(combinedUsage({codex:read({[DAY]:bad})}).days[DAY],'codexWork'));
    }
});

test('model attribution is conservative when identical completions have conflicting context timing',async t=>{
    async function readCopies(contextHours) {
        const home = await fixture(t);
        for (const [index,hour] of contextHours.entries()) {
            const dir = index === 0 ? 'sessions' : 'archived_sessions';
            await logfile(home,dir+'/copy-'+index+'.jsonl',[
                meta('private-task-copy',{source:'cli'}),
                event('task_started',{turn_id:'t1'}),
                {...model('gpt-6.2-sol','t1'),timestamp:at(hour)},
                count({total:11,input:11,turn:'t1',hour:1}),
                event('task_complete',{turn_id:'t1',duration_ms:7000},1),
            ]);
        }
        const data = await readUsage(home);
        assert.equal(data.tokens,11);
        assert.equal(data.days[DAY].turns,1);
        assert.equal(data.days[DAY].hours,7000/3600000);
        return {work:data.days[DAY].work,partial:data.partial};
    }
    const unknown = {work:[['p01','turn_gap','main',7000,1]],partial:true};
    assert.deepEqual(await readCopies([0,2,0]),unknown);
    assert.deepEqual(await readCopies([2,0,2]),unknown);
    assert.deepEqual(await readCopies([0,0]),{work:[['p01','gpt-6.2-sol','main',7000,1]],partial:false});
});

test('an aborted turn ignores trailing completions and can finish a verified retry',async t=>{
    const home = await fixture(t);
    await logfile(home,'sessions/retry.jsonl',[
        meta('private-abort-session',{source:'cli'}),
        event('task_started',{turn_id:'retry'}),
        model('gpt-6.2-sol','retry'),
        event('turn_aborted',{turn_id:'retry'},1),
        event('task_complete',{turn_id:'retry',duration_ms:123},1.5),
        event('task_started',{turn_id:'retry'},2),
        {...model('gpt-5.5','retry'),timestamp:at(2)},
        event('task_complete',{turn_id:'retry',started_at:at(),duration_ms:456},2.5),
        event('task_complete',{turn_id:'retry',duration_ms:7000},3),
        event('task_started',{turn_id:'cancelled'},4),
        event('turn_aborted',{turn_id:'cancelled'},5),
        event('task_complete',{turn_id:'cancelled',duration_ms:9999},6),
    ]);
    const data = await readUsage(home);
    assert.equal(data.hours,7000/3600000);
    assert.equal(data.days[DAY].turns,1);
    assert.deepEqual(data.days[DAY].work,[['p01','gpt-5.5','main',7000,1]]);
});

test('a retry keeps recorded usage without inheriting an aborted model or effort', async t => {
    for (const withContext of [false,true]) await t.test(withContext?'fresh pre-start context':'no fresh context',async t=>{
        const home = await fixture(t);
        const turn = 'retry';
        const old = model('gpt-5.3-codex',turn);
        old.payload.effort = 'high';
        const fresh = {...model('gpt-5.4',turn),timestamp:at(1.25)};
        fresh.payload.effort = 'low';
        await logfile(home,'sessions/retry-reasoning.jsonl',[
            meta('synthetic-retry',{source:'cli'}),
            event('task_started',{turn_id:turn}),old,
            count({total:50,input:40,output:10,reasoning:5,turn,hour:.5}),
            event('turn_aborted',{turn_id:turn},1),
            ...(withContext?[fresh]:[]),
            count({total:60,input:48,output:12,reasoning:6,turn,hour:1.5}),
            event('task_started',{turn_id:turn},2),
            {...old,timestamp:at(.75)}, // delayed metadata from before the abort
            count({total:100,input:80,output:20,reasoning:10,turn,hour:2.5}),
            event('task_complete',{turn_id:turn,duration_ms:7000},3),
        ]);
        const data = await readUsage(home);
        const row = data.days[DAY];
        assert.equal(data.tokens,100);
        assert.equal(row.turns,1);
        assert.equal(row.hours,7000/3600000);
        const expected = {'gpt-5.3-codex':[48,0,6,6,0,0],[withContext?'gpt-5.4':'turn_gap']:[32,0,4,4,0,0]};
        assert.deepEqual(row.models,expected);
        assert.deepEqual(row.efforts,{p01:{
            'gpt-5.3-codex':{main:{high:5}},
            ...(withContext?{'gpt-5.4':{main:{low:4}}}:{}),
        }});
        assert.deepEqual(row.work,[['p01',withContext?'gpt-5.4':'turn_gap','main',7000,1]]);
    });
});

test('unbound context can identify a running retry only when it is fresh', async t => {
    const unbound = (name,effort,hour) => ({...model(name),timestamp:hour===null?undefined:at(hour),
        payload:{model:name,effort}});
    const delayed = unbound('gpt-5.3-codex','high',.75);
    const beforeStart = unbound('gpt-5.3-codex','high',1.6);
    const earlier = unbound('gpt-5.3-codex','high',2.1);
    const fresh = unbound('gpt-5.4','low',2.3);
    const tied = unbound('gpt-5.3-codex','high',2.3);
    const untimed = unbound('gpt-5.3-codex','high',null);
    const cases = [
        ['none',[],false],
        ['delayed before abort',[delayed],false],
        ['delayed between abort and retry',[beforeStart],false],
        ['fresh with late old and untimed context',[fresh,delayed,untimed],true],
        ['forward timestamp order',[earlier,fresh],true],
        ['reverse timestamp order',[fresh,earlier],true],
        ['conflicting equal timestamps',[fresh,tied],false],
        ['conflicting equal timestamps reversed',[tied,fresh],false],
    ];
    for (const [label,contexts,freshContext] of cases) await t.test(label,async t=>{
        const home = await fixture(t);
        const turn = 'retry';
        const original = model('gpt-5.3-codex',turn);
        original.payload.effort = 'high';
        await logfile(home,'sessions/retry-unbound.jsonl',[
            meta('synthetic-unbound-retry',{source:'cli'}),
            event('task_started',{turn_id:turn}),original,
            count({total:50,input:40,output:10,reasoning:5,turn,hour:.5}),
            event('turn_aborted',{turn_id:turn},1),
            count({total:60,input:48,output:12,reasoning:6,turn,hour:1.5}),
            event('task_started',{turn_id:turn},2),
            ...contexts,
            count({total:100,input:80,output:20,reasoning:10,turn,hour:2.5}),
            event('task_complete',{turn_id:turn,duration_ms:7000},3),
        ]);
        const data = await readUsage(home);
        const row = data.days[DAY];
        assert.equal(data.tokens,100);
        assert.deepEqual(row.models,{
            'gpt-5.3-codex':[48,0,6,6,0,0],
            [freshContext?'gpt-5.4':'turn_gap']:[32,0,4,4,0,0],
        });
        assert.deepEqual(row.efforts,{p01:{
            'gpt-5.3-codex':{main:{high:5}},
            ...(freshContext?{'gpt-5.4':{main:{low:4}}}:{}),
        }});
        assert.deepEqual(row.work,[['p01','turn_gap','main',7000,1]]);
    });
});

test('deduplicates archive copies by session and duplicated imports by exact evidence', async t=>{
    const home=await fixture(t);
    const evidence=[model('gpt-5.5'), count({total:5,input:5})];
    await logfile(home,'sessions/main.jsonl',[meta('same'),...evidence]);
    await logfile(home,'archived_sessions/same-id-copy.jsonl',[meta('same'),...evidence]);
    await writeFile(join(home,'archived_sessions','imported-copy.jsonl.gz'),gzipSync(serialize([meta('different'),...evidence])));
    const result=await readUsage(home);
    assert.equal(result.tokens,5);
    assert.deepEqual(result.roles,{other:1});
    assert.equal(result.hours,null);
    assert.equal(result.days[DAY].hours,null);
    assert.equal(result.days[DAY].turns,null);
});

test('reads valid exported Codex records when their type follows lengthy metadata',async t=>{
    const home=await fixture(t);
    await logfile(home,'sessions/regular.jsonl',[
        meta('regular',{source:'cli',cwd:'/synthetic/regular'}),model('gpt-5.5'),count({total:100,input:100}),
    ]);
    const records=[
        meta('exported',{source:'cli',cwd:'/synthetic/exported'}),
        event('task_started',{turn_id:'exported-turn'}),
        model('gpt-5.5','exported-turn'),
        count({total:200,input:200,turn:'exported-turn'}),
        event('task_complete',{turn_id:'exported-turn',duration_ms:1000}),
        {type:'response_item',timestamp:at(),payload:{type:'function_call',name:'functions.exec_command',call_id:'exported-call'}},
    ];
    await logfile(home,'sessions/exported.jsonl',records.map(row=>({
        export_metadata:'synthetic metadata '.repeat(60),...row,
    })));
    const result=await readUsage(home);
    assert.equal(result.tokens,300);
    assert.equal(result.partial,false);
    assert.equal(result.days[DAY].tokens,300);
    assert.equal(result.days[DAY].turns,1);
    assert.equal(result.days[DAY].hours,1000/3600000);
    assert.deepEqual(result.tools.totals,{Terminal:1});
});

test('records only measured reasoning with a verified effort tied to that Codex turn', async t=>{
    const home = await fixture(t);
    const context = (turn_id,hour,fields) => ({
        type:'turn_context',timestamp:at(hour),payload:{turn_id,model:'gpt-6.2-sol',...fields},
    });
    const rows = [
        meta('effort-fixture',{source:'cli'}),
        event('task_started',{turn_id:'t1'}),
        context('t1',0,{effort:'low'}),
        count({total:100,input:80,output:20,reasoning:5,turn:'t1',hour:1}),
        event('task_started',{turn_id:'t2'},2),
        context('t2',2,{collaboration_mode:{settings:{reasoning_effort:'xhigh'}}}),
        count({total:130,input:100,output:30,reasoning:9,turn:'t1',hour:3}),
        count({total:160,input:120,output:40,reasoning:16,turn:'t2',hour:4}),
        count({total:165,input:120,output:45,reasoning:18,hour:4.5}),
        event('task_complete',{turn_id:'t2'},5),
        count({total:170,input:120,output:50,reasoning:20,hour:6}),
        event('task_started',{turn_id:'t3'},7),
        context('t3',7,{model_reasoning_effort:'fixture-private-value'}),
        count({total:180,input:120,output:60,reasoning:23,turn:'t3',hour:7}),
        event('task_started',{turn_id:'t4'},8),
        context('t4',8,{model_reasoning_effort:'high'}),
        count({total:190,input:125,output:65,reasoning:23,turn:'t4',hour:8}),
        context('t5',9,{effort:'medium',model_reasoning_effort:'high'}),
        count({total:200,input:125,output:75,reasoning:27,turn:'t5',hour:9}),
        context('t6',11,{effort:'minimal'}),
        count({total:210,input:130,output:80,reasoning:29,turn:'t6',hour:10}),
        event('task_started',{turn_id:'t7'},11),
        context('t7',11,{effort:'medium'}),
        event('turn_aborted',{turn_id:'t7'},11.5),
        count({total:220,input:135,output:85,reasoning:31,hour:11.5}),
    ];
    await logfile(home,'sessions/reasoning.jsonl',rows);
    await logfile(home,'archived_sessions/reasoning-copy.jsonl',rows);
    const result = await readUsage(home);
    const day = result.days[DAY];
    const project = Object.keys(day.projects)[0];
    assert.equal(result.tokens,220);
    assert.deepEqual(day.agents[project]['gpt-6.2-sol'].main,[135,0,54,31,0,0]);
    assert.deepEqual(day.efforts,{[project]:{'gpt-6.2-sol':{main:{low:9,xhigh:7}}}});
    assert.ok(!Object.hasOwn(result.days['2024-01-08'],'efforts'));
    assert.doesNotMatch(JSON.stringify(result),/fixture-private-value/);
});

test('exposes an explicit ultra setting separately from xhigh in Codex and Combined',async t=>{
    const home = await fixture(t);
    const modelName = 'gpt-6.2-sol';
    const xhigh = model(modelName,'t1');
    xhigh.payload.effort = 'xhigh';
    const ultra = model(modelName,'t2');
    ultra.payload.collaboration_mode = {settings:{reasoning_effort:'ultra'}};
    await logfile(home,'sessions/ultra.jsonl',[
        meta('private-effort-fixture',{source:'cli'}),
        xhigh,count({total:100,input:80,output:20,reasoning:5,turn:'t1',hour:1}),
        ultra,count({total:160,input:120,output:40,reasoning:16,turn:'t2',hour:2}),
    ]);
    const data = await readUsage(home);
    const expected = {xhigh:5,ultra:11};
    assert.deepEqual(data.days[DAY].efforts.p01[modelName].main,expected);
    const all = combinedUsage({codex:data});
    assert.deepEqual(all.days[DAY].efforts['codex:p01']['codex:'+modelName].main,expected);
    assert.equal(all.tokens,160);
});

test('preserves verified setting-only levels separately from measured reasoning volumes',async t=>{
    const home = await fixture(t);
    const key = 'gpt-6.2-sol';
    const context = (turn_id,effort,hour) => ({
        type:'turn_context',timestamp:at(hour),payload:{turn_id,model:key,effort},
    });
    const missing = count({total:110,input:82,output:28,reasoning:3,turn:'missing',hour:4});
    delete missing.payload.info.total_token_usage.reasoning_output_tokens;
    await logfile(home,'sessions/settings.jsonl',[
        meta('settings-fixture',{source:'cli'}),
        context('low','low',0),count({total:20,input:15,output:5,turn:'low',hour:1}),
        context('none','none',1),count({total:40,input:30,output:10,turn:'none',hour:2}),
        context('low-repeat','low',2),count({total:60,input:45,output:15,turn:'low-repeat',hour:2.5}),
        context('medium','medium',2.5),count({total:90,input:65,output:25,reasoning:3,turn:'medium',hour:3}),
        context('missing','minimal',3),missing,
        context('unbound','ultra',4),count({total:130,input:100,output:30,reasoning:3,hour:5}),
    ]);
    const data = await readUsage(home);
    assert.deepEqual(data.days[DAY].effortSettings,{p01:{[key]:{main:['none','low']}}});
    assert.deepEqual(data.days[DAY].efforts,{p01:{[key]:{main:{medium:3}}}});
    const other = structuredClone(data);
    other.days[DAY].effortSettings.p01[key].main = ['high'];
    const mixed = combinedUsage({codex:data,claude:other});
    assert.deepEqual(mixed.days[DAY].effortSettings,{'codex:p01':{['codex:'+key]:{main:['none','low']}}});
    assert.deepEqual(mixed.days[DAY].efforts,{'codex:p01':{['codex:'+key]:{main:{medium:3}}}});
    assert.ok(!Object.hasOwn(data.days['2024-01-08'],'effortSettings'));
});

test('setting-only coverage reconciles duplicate snapshots without restoring conflicts',async t=>{
    async function readCopies(levels) {
        const home = await fixture(t);
        for (const [index,effort] of levels.entries()) {
            const first = model('gpt-6.2-sol','t1');
            first.payload.effort = effort;
            const second = model('gpt-6.2-sol','t2');
            second.payload.effort = index === 1 ? undefined : 'low';
            const dir = index === 0 ? 'sessions' : 'archived_sessions';
            await logfile(home,dir+'/copy-'+index+'.jsonl',[
                meta('settings-archive-fixture',{source:'cli'}),
                first,count({total:20,input:10,output:10,turn:'t1',hour:1}),
                second,count({total:30,input:15,output:15,turn:'t2',hour:2}),
            ]);
        }
        const result = await readUsage(home);
        assert.equal(result.tokens,30);
        assert.ok(!Object.hasOwn(result.days[DAY],'efforts'));
        return {levels:result.days[DAY].effortSettings.p01['gpt-6.2-sol'].main,partial:result.partial};
    }
    assert.deepEqual(await readCopies(['none','medium','none']),{levels:['low'],partial:true});
    assert.deepEqual(await readCopies(['medium','none',undefined]),{levels:['low'],partial:true});
    assert.deepEqual(await readCopies([undefined,'none','none']),{levels:['none','low'],partial:false});
});

test('reconciles effort per observation across identical archived and imported copies', async t=>{
    async function readCopies(levels) {
        const home = await fixture(t);
        for (const [index,effort] of levels.entries()) {
            const first = model('gpt-6.2-sol','t1');
            if (effort) first.payload.effort = effort;
            const second = model('gpt-6.2-sol','t2');
            if (index !== 1) second.payload.effort = 'medium';
            const dir = index === 0 ? 'sessions' : 'archived_sessions';
            await logfile(home,dir+'/copy-'+index+'.jsonl',[
                meta(index === 2 ? 'imported-copy' : 'same-session',{source:'cli'}),
                first,count({total:20,input:10,output:10,reasoning:4,turn:'t1',hour:1}),
                second,count({total:30,input:15,output:15,reasoning:7,turn:'t2',hour:2}),
            ]);
        }
        const result = await readUsage(home);
        const day = result.days[DAY];
        const project = Object.keys(day.projects)[0];
        assert.equal(result.tokens,30);
        assert.equal(day.agents[project]['gpt-6.2-sol'].main[3],7);
        return {levels:day.efforts[project]['gpt-6.2-sol'].main,partial:result.partial};
    }
    assert.deepEqual(await readCopies(['high',undefined,'low']),{levels:{medium:3},partial:true});
    assert.deepEqual(await readCopies(['low',undefined,'high']),{levels:{medium:3},partial:true});
    assert.deepEqual(await readCopies(['high','low','high']),{levels:{medium:3},partial:true});
    assert.deepEqual(await readCopies([undefined,'high','high']),{levels:{high:4,medium:3},partial:false});
    assert.deepEqual(await readCopies(['high',undefined,undefined]),{levels:{high:4,medium:3},partial:false});
});

test('conflicting effort fields in any matching copy suppress both forms of attribution',async t=>{
    for (const reasoning of [4,0]) {
        for (const archiveConflict of [false,true]) {
            const kind = reasoning ? 'reasoning' : 'setting only';
            await t.test(kind + (archiveConflict ? ' with conflicting archive' : ' with conflicting active copy'),async t=>{
                const home = await fixture(t);
                for (const archived of [false,true]) {
                    const context = model('gpt-6.2-sol','t1');
                    context.payload.effort = 'high';
                    if (archived === archiveConflict) context.payload.model_reasoning_effort = 'low';
                    const dir = archived ? 'archived_sessions' : 'sessions';
                    await logfile(home,dir+'/copy.jsonl',[
                        meta('conflicting-effort-fixture',{source:'cli'}),
                        context,count({total:20,input:10,output:10,reasoning,turn:'t1',hour:1}),
                    ]);
                }
                const result = await readUsage(home);
                const day = result.days[DAY];
                assert.equal(result.tokens,20);
                assert.equal(day.tokens,20);
                assert.equal(day.agents.p01['gpt-6.2-sol'].main[3],reasoning);
                assert.ok(!Object.hasOwn(day,'efforts'));
                assert.ok(!Object.hasOwn(day,'effortSettings'));
                assert.equal(result.partial,true);
            });
        }
    }
});

test('limits effort to classified last-request reasoning when the cumulative counter jumps further', async t=>{
    const home = await fixture(t);
    const low = model('gpt-6.2-sol','t1');
    low.payload.effort = 'low';
    const high = model('gpt-6.2-sol','t2');
    high.payload.effort = 'high';
    const capped = count({total:160,input:120,output:40,reasoning:15,turn:'t2',hour:2});
    capped.payload.info.last_token_usage = {total_tokens:20,input_tokens:10,cached_input_tokens:0,
        output_tokens:10,reasoning_output_tokens:3,cache_write_input_tokens:0};
    const uncertain = count({total:210,input:150,output:60,reasoning:22,turn:'t2',hour:3});
    uncertain.payload.info.last_token_usage = {total_tokens:20,reasoning_output_tokens:9};
    await logfile(home,'sessions/reasoning.jsonl',[
        meta('effort-request-fixture',{source:'cli'}),
        low,count({total:100,input:80,output:20,reasoning:5,turn:'t1',hour:1}),
        high,capped,uncertain,
    ]);
    const {days} = await readUsage(home);
    const project = Object.keys(days[DAY].projects)[0];
    assert.equal(days[DAY].agents[project]['gpt-6.2-sol'].main[3],22);
    assert.deepEqual(days[DAY].efforts[project]['gpt-6.2-sol'].main,{low:5,high:3});
});

test('does not charge inherited history or count reset replays as fresh local tokens', async t=>{
    const home=await fixture(t);
    await logfile(home,'sessions/fork.jsonl',[
        meta('fork',{forked_from_id:'older'}),
        event('task_started',{turn_id:'old-turn'},-1),
        model('gpt-6.2-sol','old-turn'),
        count({total:100,input:100,turn:'old-turn',hour:-1}),
        event('task_complete',{turn_id:'old-turn'},-.5),
        event('task_started',{turn_id:'own-turn'}),
        model('gpt-6.2-astra','own-turn'),
        count({total:113,input:113,turn:'own-turn'}),
        count({total:3,input:3,turn:'own-turn'}),
        count({total:115,input:115,turn:'own-turn'}),
    ]);
    const result=await readUsage(home);
    assert.equal(result.tokens,15);
    assert.deepEqual(result.days[DAY].models,{'gpt-6.2-astra':[15,0,0,0,0,0]});
    assert.equal(result.days[DAY].turns,null);
    assert.equal(result.partial,true);
});

test('retains measured totals without assigning unknown token splits or model prices', async t=>{
    const home=await fixture(t);
    await logfile(home,'sessions/other.jsonl',[
        meta('unknown'),
        event('task_started',{turn_id:'a'}),
        model('gpt-6.2-sol','a'),
        event('token_count',{turn_id:'a',info:{total_token_usage:{total_tokens:10,input_tokens:9,output_tokens:1}}}),
        count({total:15,input:13,output:2,turn:'unmatched'}),
        event('task_complete',{turn_id:'missing-duration'},1),
    ]);
    await logfile(home,'sessions/guardian.jsonl',[
        meta('guardian',{source:{subagent:{other:'guardian'}},cwd:'/fake/review'}),
        event('token_count',{info:{total_token_usage:{total_tokens:8}}}),
    ]);
    const result=await readUsage(home);
    assert.equal(result.tokens,23);
    assert.deepEqual(result.days[DAY].models,{
        'gpt-6.2-sol':[0,0,0,0,0,10], turn_gap:[0,0,0,0,0,5], guardian_unreported:[0,0,0,0,0,8],
    });
    assert.equal(result.days[DAY].turns,1);
    assert.equal(result.days[DAY].hours,null);
    assert.equal(result.hours,null);
});

test('follows configured top roots but does not follow descendant links', async t=>{
    const fixtureRoot=await fixture(t);
    const actual=join(fixtureRoot,'actual-home');
    const local=join(fixtureRoot,'home-link');
    const sessionRoot=join(fixtureRoot,'moved-sessions');
    const archiveRoot=join(fixtureRoot,'moved-archives');
    for (const dir of [actual,sessionRoot,archiveRoot]) await mkdir(dir);
    await symlink(actual,local,directoryLinkType);
    await symlink(sessionRoot,join(actual,'sessions'),directoryLinkType);
    await symlink(archiveRoot,join(actual,'archived_sessions'),directoryLinkType);
    await logfile(fixtureRoot,'outside.jsonl',[meta('blocked'),count({total:999,input:999})]);
    await symlink(fixtureRoot,join(sessionRoot,'blocked-folder'),directoryLinkType);
    await logfile(sessionRoot,'found.jsonl',[meta('found'),count({total:2,input:2})]);
    await logfile(archiveRoot,'archive.jsonl',[meta('archive'),count({total:3,input:3})]);
    const result=await readUsage(local);
    assert.equal(result.tokens,5);
    await t.test('file links cannot import activity from outside the resolved stores',async t=>{
        try {
            await symlink(join(fixtureRoot,'outside.jsonl'),join(sessionRoot,'blocked.jsonl'),'file');
        } catch (error) {
            if (!['EPERM','EACCES','ENOTSUP'].includes(error.code)) throw error;
            t.skip(`File symlinks unavailable (${error.code}); this file-link boundary check was not verified.`);
            return;
        }
        const linked=await readUsage(local);
        assert.equal(linked.tokens,5);
        assert.deepEqual(linked,result);
    });
});

test('rescans updated or removed files, preserves measured zero, and leaves disk unchanged', async t=>{
    const home=await fixture(t);
    assert.equal(await readUsage(home),null);
    const path=join(home,'sessions','growing.jsonl');
    const start=[meta('growth'),count({total:0,input:0})];
    await writeFile(path,serialize(start));
    assert.equal((await readUsage(home)).days[DAY].tokens,0);
    await appendFile(path,'{"type":"event_msg","payload":{"type":"token_count"');
    let result=await readUsage(home);
    assert.equal(result.tokens,0);
    assert.equal(result.partial,true);
    const whole=serialize([...start,count({total:12,input:12,hour:24})]);
    await writeFile(path,whole);
    result=await readUsage(home);
    assert.equal(result.date,'2024-01-10');
    assert.equal(result.tokens,12);
    assert.equal(result.days[DAY].tokens,0);
    assert.equal(result.partial,false);
    assert.deepEqual(await readUsage(home),result);
    assert.equal(await readFile(path,'utf8'),whole);
    assert.deepEqual(await readdir(home),['archived_sessions','sessions']);
    await rm(path);
    assert.equal(await readUsage(home),null);
});

test('independent projects can have identical counters at the same timestamp', async t=>{
    const home=await fixture(t);
    const events=[count({total:120,input:110,output:10})];
    await logfile(home,'sessions/first.jsonl',[meta('A',{cwd:'/example/alpha'}),...events]);
    await logfile(home,'sessions/second.jsonl',[meta('B',{cwd:'/example/beta'}),...events]);
    const data=await readUsage(home);
    assert.equal(data.tokens,240);
    assert.equal(Object.keys(data.days[DAY].projects).length,2);
});

test('uncertain write corrections cannot become priced input via a request lacking write evidence', async t=>{
    const home=await fixture(t);
    const last = {total_tokens:10,input_tokens:10,cached_input_tokens:0,output_tokens:0,reasoning_output_tokens:0};
    await logfile(home,'sessions/correction.jsonl',[
        meta('correction'), model('gpt-5.5'),
        count({total:11,input:10,output:1,write:3}),
        event('token_count',{info:{
            total_token_usage:{...last,total_tokens:21,input_tokens:20,output_tokens:1,cache_write_input_tokens:0},
            last_token_usage:last
        }}),
        event('token_count',{info:{
            total_token_usage:{total_tokens:31,cache_write_input_tokens:0},
            last_token_usage:last
        }})
    ]);
    const result=await readUsage(home);
    assert.deepEqual(result.days[DAY].models['gpt-5.5'],[7,0,1,0,3,20]);
});

test('one untimed task prevents a partial day from implying a complete hourly ratio', async t=>{
    const home=await fixture(t);
    await logfile(home,'sessions/timed.jsonl',[
        meta('timed'),event('task_complete',{turn_id:'t1',duration_ms:3600000})
    ]);
    await logfile(home,'sessions/untimed.jsonl',[
        meta('untimed'),event('task_complete',{turn_id:'t2'})
    ]);
    const result=await readUsage(home);
    assert.equal(result.days[DAY].turns,2);
    assert.equal(result.days[DAY].hours,null);
    assert.equal(result.partial,true);
});

test('counts distinct observed calls separately from winning token files, replies and tool-only chunks', async t=>{
    const home=await fixture(t);
    const call=(id,name,hour=0)=>({type:'response_item',timestamp:at(hour),
        payload:{type:'function_call',name,call_id:id,arguments:'SENSITIVE_ARGUMENT'}});
    const rows=[meta('tool-parent'),call('a','exec_command'),count({total:120,input:110,output:10})];
    await logfile(home,'sessions/A.jsonl',rows);
    await logfile(home,'archived_sessions/B.jsonl',[...rows,call('b','view_image'),
        {type:'response_item',timestamp:at(),payload:{type:'function_call_output',call_id:'b',output:'SENSITIVE_RESULT'}}]);
    await logfile(home,'sessions/C.jsonl',[meta('different'),call('c','exec_command',-24)]);
    const before=await readUsage(home);
    assert.deepEqual(before.tools.totals,{'Terminal':2,'View image':1});
    assert.deepEqual(before.tools.days[DAY],{'Terminal':1,'View image':1});
    assert.deepEqual(before.tools.days['2024-01-08'],{Terminal:1});
    assert.doesNotMatch(JSON.stringify(before),/SENSITIVE|tool-parent/);
    assert.equal(before.tokens,120);
    assert.deepEqual(await readUsage(home),before);
    await appendFile(join(home,'sessions/C.jsonl'),serialize([call('d','apply_patch')]));
    const after=await readUsage(home);
    assert.equal(after.tools.totals['Apply patch'],1);
    assert.equal(after.tokens,120);
});

test('extends Codex calendar to the last accepted tool day and preserves older totals', async t=>{
    const home=await fixture(t);
    const call=(id,name,hour)=>({type:'response_item',timestamp:at(hour),
        payload:{type:'function_call',name,call_id:id,arguments:'FIXTURE_ONLY'}});
    await logfile(home,'sessions/recent.jsonl',[
        meta('session-measured'),event('task_started',{turn_id:'work'}),
        count({total:120,input:110,output:10}),event('task_complete',{turn_id:'work'},1),
    ]);
    await logfile(home,'sessions/old.jsonl',[
        meta('session-old'),count({total:24,input:24,hour:-364*24}),
        call('old-tool','view_image',-364*24),
    ]);
    await logfile(home,'sessions/tools.jsonl',[meta('session-tools'),call('last-tool','exec_command',48)]);
    const before=await readUsage(home);
    assert.equal(before.date,'2024-01-11');
    assert.equal(Object.keys(before.days).length,365);
    assert.ok(!Object.hasOwn(before.days,'2023-01-10'));
    assert.equal(before.tokens,144);
    assert.equal(before.hours,1);
    assert.equal(before.days[DAY].turns,1);
    assert.deepEqual(before.days[before.date],{tokens:null,hours:null,turns:null,models:{},projects:{},agents:{}});
    assert.deepEqual(before.tools.totals,{Terminal:1,'View image':1});
    assert.deepEqual(before.tools.days,{'2024-01-11':{Terminal:1}});

    await logfile(home,'archived_sessions/replay.jsonl',[meta('session-copy'),call('last-tool','exec_command',72)]);
    await logfile(home,'sessions/conflict.jsonl',[meta('session-conflict'),call('conflict-tool','exec_command',96)]);
    await logfile(home,'archived_sessions/conflict.jsonl',[meta('session-conflict-copy'),call('conflict-tool','apply_patch',120)]);
    const after=await readUsage(home);
    assert.equal(after.date,before.date);
    assert.deepEqual(after.days,before.days);
    assert.deepEqual(after.tools,{...before.tools,partial:true});
});

test('request boundaries apply independently of copy order and effort availability', async t=>{
    for (const withEffort of [0,1]) {
        const home = await fixture(t);
        for (const [i,dir] of ['sessions','archived_sessions'].entries()) {
            const context = model('gpt-6.2-sol','t1');
            const measured = count({total:100,input:60,output:40,reasoning:20,turn:'t1',hour:1});
            if (i===withEffort) context.payload.effort = 'high';
            else measured.payload.info.last_token_usage = {total_tokens:20,input_tokens:10,cached_input_tokens:0,
                output_tokens:10,reasoning_output_tokens:3,cache_write_input_tokens:0};
            await logfile(home,dir+'/copy.jsonl',[meta('copies',{source:'cli'}),context,measured]);
        }
        const {days,tokens} = await readUsage(home);
        const project = Object.keys(days[DAY].projects)[0];
        assert.equal(tokens,100);
        assert.equal(days[DAY].agents[project]['gpt-6.2-sol'].main[3],20);
        assert.deepEqual(days[DAY].efforts[project]['gpt-6.2-sol'].main,{high:3});
    }
});

test('equal totals with conflicting request reasoning do not identify an effort', async t=>{
    const home = await fixture(t);
    const context = model('gpt-6.2-sol','t1');
    context.payload.effort = 'high';
    const measured = count({total:60,input:40,output:20,reasoning:10,turn:'t1',hour:1});
    measured.payload.info.last_token_usage = {total_tokens:60,input_tokens:40,cached_input_tokens:0,
        output_tokens:20,reasoning_output_tokens:3,cache_write_input_tokens:0};
    await logfile(home,'sessions/counter.jsonl',[meta('conflict',{source:'cli'}),context,measured]);
    const {days,tokens} = await readUsage(home);
    assert.equal(tokens,60);
    assert.equal(days[DAY].models['gpt-6.2-sol'][3],10);
    assert.equal(days[DAY].efforts,undefined);
});

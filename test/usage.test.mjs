import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { readUsage } from '../lib/usage.mjs';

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
    });
    assert.deepEqual(result.days['2024-01-08'],{tokens:null,hours:null,turns:null,models:{},projects:{},agents:{}});
    assert.equal(result.partial,false);
    for(const text of ['SECRET TEST MESSAGE',origin,'fake A','turn A','/fake/private/path']) {
        assert.ok(!JSON.stringify(result).includes(text));
    }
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
    await symlink(actual,local,'dir');
    await symlink(sessionRoot,join(actual,'sessions'),'dir');
    await symlink(archiveRoot,join(actual,'archived_sessions'),'dir');
    await logfile(fixtureRoot,'outside.jsonl',[meta('blocked'),count({total:999,input:999})]);
    await symlink(join(fixtureRoot,'outside.jsonl'),join(sessionRoot,'blocked.jsonl'));
    await symlink(fixtureRoot,join(sessionRoot,'blocked-folder'),'dir');
    await logfile(sessionRoot,'found.jsonl',[meta('found'),count({total:2,input:2})]);
    await logfile(archiveRoot,'archive.jsonl',[meta('archive'),count({total:3,input:3})]);
    const result=await readUsage(local);
    assert.equal(result.tokens,5);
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

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '../lib/server.mjs';
import { readSourceSnapshot } from '../lib/usage.mjs';
import { demoUsage } from '../lib/demo.mjs';

const KINDS = new Set(['mixed', 'partial', 'broken', 'empty', 'demo']);
const jsonl = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
const event = (type, timestamp, payload) => ({type, timestamp, payload});
const message = (type, timestamp, payload = {}) => event('event_msg', timestamp, {type, ...payload});
const usage = (input, read, output, reasoning) => ({
    input_tokens:input, cached_input_tokens:read, output_tokens:output,
    reasoning_output_tokens:reasoning, total_tokens:input + output,
});
const tool = (call_id, name, timestamp) => event('response_item', timestamp,
    {type:'function_call', call_id, name, arguments:'{}'});

function codexRecords() {
    const atlasFirst = usage(200,40,40,10);
    const atlasNext = usage(150,30,30,5);
    const beacon = usage(300,60,60,20);
    return {
        atlas:[
            event('session_meta','2026-12-13T12:00:00Z',{
                id:'fixture-codex-atlas',timestamp:'2026-12-13T12:00:00Z',source:'cli',
                cwd:'/synthetic/Fixture Atlas',git:{repository_url:'https://fixture.invalid/examples/Fixture%20Atlas.git'},
            }),
            message('task_started','2026-12-13T12:00:00Z',{turn_id:'fixture-atlas-day-one'}),
            event('turn_context','2026-12-13T12:00:00Z',{
                turn_id:'fixture-atlas-day-one',model:'gpt-5.5',effort:'high',
            }),
            tool('fixture-atlas-terminal','functions.exec_command','2026-12-13T12:00:05Z'),
            message('token_count','2026-12-13T12:00:20Z',{
                turn_id:'fixture-atlas-day-one',info:{total_token_usage:atlasFirst,last_token_usage:atlasFirst},
            }),
            message('task_complete','2026-12-13T12:01:00Z',{
                turn_id:'fixture-atlas-day-one',duration_ms:60000,
            }),
            message('task_started','2026-12-14T12:00:00Z',{turn_id:'fixture-atlas-day-two'}),
            event('turn_context','2026-12-14T12:00:00Z',{
                turn_id:'fixture-atlas-day-two',model:'gpt-5.5',effort:'low',
            }),
            tool('fixture-atlas-github','mcp__codex_apps__github_fetch','2026-12-14T12:00:05Z'),
            tool('fixture-atlas-skill','skills.read','2026-12-14T12:00:10Z'),
            message('token_count','2026-12-14T12:00:20Z',{
                turn_id:'fixture-atlas-day-two',info:{total_token_usage:usage(350,70,70,15),last_token_usage:atlasNext},
            }),
            message('task_complete','2026-12-14T12:01:30Z',{
                turn_id:'fixture-atlas-day-two',duration_ms:90000,
            }),
        ],
        beacon:[
            event('session_meta','2026-12-14T13:00:00Z',{
                id:'fixture-codex-beacon',timestamp:'2026-12-14T13:00:00Z',
                source:{subagent:{thread_spawn:{agent_role:'worker'}}},
                cwd:'/synthetic/Fixture Beacon',git:{repository_url:'https://fixture.invalid/examples/Fixture%20Beacon.git'},
            }),
            message('task_started','2026-12-14T13:00:00Z',{turn_id:'fixture-beacon-turn'}),
            event('turn_context','2026-12-14T13:00:00Z',{
                turn_id:'fixture-beacon-turn',model:'gpt-5.4',effort:'medium',
            }),
            tool('fixture-beacon-terminal','functions.exec_command','2026-12-14T13:00:05Z'),
            message('token_count','2026-12-14T13:00:20Z',{
                turn_id:'fixture-beacon-turn',info:{total_token_usage:beacon,last_token_usage:beacon},
            }),
            message('task_complete','2026-12-14T13:02:00Z',{
                turn_id:'fixture-beacon-turn',duration_ms:120000,
            }),
        ],
    };
}

function claudeRecords() {
    return [
        {day:'13',input:50,read:10,write:5,output:15,
            content:[{type:'tool_use',id:'fixture-claude-bash',name:'Bash',input:{}}]},
        {day:'14',input:70,read:10,write:0,output:20,
            content:[
                {type:'tool_use',id:'fixture-claude-github',name:'mcp__github__fetch',input:{}},
                {type:'tool_use',id:'fixture-claude-skill',name:'Skill',input:{}},
            ]},
    ].map(({day,input,read,write,output,content}) => ({
        type:'assistant',timestamp:'2026-12-' + day + 'T14:00:00Z',sessionId:'fixture-claude-atlas',
        requestId:'fixture-claude-request-' + day,agent_role:'main',cwd:'/synthetic/Fixture Atlas',
        git:{repository_url:'https://fixture.invalid/examples/Fixture%20Atlas.git'},
        message:{
            id:'fixture-claude-message-' + day,role:'assistant',model:'claude-sonnet-4-5',stop_reason:'tool_use',content,
            usage:{input_tokens:input,cache_read_input_tokens:read,cache_creation_input_tokens:write,output_tokens:output},
        },
    }));
}

/** Local, synthetic browser data only. No default discovery or user stores are consulted. */
export async function startFixture(kind = 'mixed') {
    if (!KINDS.has(kind)) throw new Error('Unknown browser fixture: ' + kind);
    if (kind === 'demo') return serve({demo:true,load:demoUsage});
    const root = await mkdtemp(join(tmpdir(),'tokencortex-browser-fixture-'));
    let app;
    try {
        const codex = join(root,'codex','sessions');
        const claude = join(root,'claude','projects');
        await Promise.all([mkdir(codex,{recursive:true}),mkdir(claude,{recursive:true})]);
        if (kind === 'mixed' || kind === 'partial') {
            for (const [name,records] of Object.entries(codexRecords())) {
                await writeFile(join(codex,name+'.jsonl'),jsonl(records));
            }
        }
        if (kind === 'mixed') await writeFile(join(claude,'atlas.jsonl'),jsonl(claudeRecords()));
        if (kind === 'partial' || kind === 'broken') {
            await writeFile(join(claude,'broken.jsonl'),'{{"usage":synthetic-incomplete-record\n');
        }
        const roots = kind === 'broken' ? {claude:[claude]} : {codex:[codex],claude:[claude]};
        app = await serve({loadSources:report => readSourceSnapshot(roots,report,{projectNames:true})});
        let closing;
        return {
            url:app.url,
            close:() => closing ??= (async () => {
                try { await app.close(); }
                finally { await rm(root,{recursive:true,force:true}); }
            })(),
        };
    } catch (error) {
        try { if (app) await app.close(); }
        finally { await rm(root,{recursive:true,force:true}); }
        throw error;
    }
}

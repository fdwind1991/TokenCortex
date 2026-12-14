import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { locations } from '../lib/sources.mjs';
import { combinedUsage, readSources, readSourceSnapshot, readUsage } from '../lib/usage.mjs';

const STAMP = new Date(2026,8,20,12).toISOString();
const DAY = '2026-09-20';
const PRIOR_DAY = '2026-09-19';
const SECRET = 'FIXTURE-NOT-FOR-OUTPUT';
const encode = rows => rows.map(row=>JSON.stringify(row)+'\n').join('');
const directoryLinkType = process.platform === 'win32' ? 'junction' : 'dir';

async function temporary(t) {
    const dir = await realpath(await mkdtemp(join(tmpdir(),'tokencortex-source-fixture-')));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    return dir;
}

async function make(root,...parts) {
    const dir=join(root,...parts);
    await mkdir(dir,{recursive:true});
    return dir;
}

async function write(root,name,records) {
    const raw=encode(records);
    await writeFile(join(root,name),name.endsWith('.gz') ? gzipSync(raw) : raw);
}

function codex(id,tokens,seconds=0) {
    const time=new Date(Date.parse(STAMP)+seconds*1000).toISOString();
    return [
        {type:'session_meta',timestamp:time,payload:{id,timestamp:time,source:'cli',cwd:'/fixtures/'+SECRET}},
        {type:'turn_context',timestamp:time,payload:{model:'gpt-6.2-sol'}},
        {type:'event_msg',timestamp:time,payload:{type:'token_count',
            info:{total_token_usage:{total_tokens:tokens,input_tokens:tokens,cached_input_tokens:0,
                output_tokens:0,reasoning_output_tokens:0}}}},
        {type:'response_item',timestamp:time,payload:{type:'message',role:'assistant',content:[{text:SECRET}]}},
    ];
}

function claude(session='private-claude-session') {
    return {type:'assistant', sessionId:session, requestId:'private-claude-request',timestamp:STAMP,cwd:'/claude/'+SECRET,
        message:{id:'private-claude-message', role:'assistant',model:'claude-sonnet-4-5-20250929',
            stop_reason:'end_turn',content:[{type:'text',text:SECRET}],usage:{input_tokens:20,cache_creation_input_tokens:4,
                cache_read_input_tokens:7,output_tokens:6}}};
}

function ollama() {
    return {created_at:STAMP,model:'qwen2.5-coder:7b',done:true,prompt_eval_count:17,eval_count:5,
        response:SECRET,prompt:SECRET,context:[1,2,3]};
}

test('locations normalizes first-class roots and explicit source settings replace defaults',async t=>{
    const dir=await temporary(t);
    const home=join(dir,'synthetic-home');
    const custom=join(dir,'custom-codex');
    const xdg=join(dir,'synthetic-xdg');
    const env={CODEX_HOME:custom,XDG_CONFIG_HOME:xdg,CLAUDE_CONFIG_DIR:join(dir,'custom-claude')};
    const defaults=locations({},env,home,'linux');
    assert.ok(defaults.codex.includes(join(custom,'sessions')));
    assert.ok(defaults.codex.includes(join(custom,'archived_sessions')));
    assert.ok(defaults.codex.includes(join(home,'.codex','sessions')));
    assert.ok(defaults.codex.includes(join(xdg,'codex','sessions')));
    assert.ok(defaults.claude.includes(join(env.CLAUDE_CONFIG_DIR,'projects')));
    const direct=join(dir,'other','sessions');
    assert.deepEqual(locations({data:[custom,direct,direct],source:['codex','codex']},env,home,'linux'),{
        codex:[join(custom,'sessions'),join(custom,'archived_sessions'),direct],
    });
    const directProject=join(dir,'claude-direct','projects');
    assert.deepEqual(locations({claude:[directProject]},env,home,'linux'),{claude:[directProject]});
    assert.throws(()=>locations({source:['claude'],data:[custom]},env,home,'linux'),/Include each configured source/);
    assert.throws(()=>locations({source:['unspecified']},env,home,'linux'),/Choose --source/);
});

test('readSources combines Codex roots and verified archive links without adding copied sessions or other providers',async t=>{
    const dir=await temporary(t);
    const primary=await make(dir,'codex-primary');
    const active=await make(dir,'relocated-active');
    const archived=await make(dir,'relocated-archive');
    const alias=await make(dir,'alias-home');
    const second=await make(dir,'second','sessions');
    await symlink(active,join(primary,'sessions'),directoryLinkType);
    await symlink(archived,join(primary,'archived_sessions'),directoryLinkType);
    await symlink(active,join(alias,'sessions'),directoryLinkType);
    await write(active,'arbitrary-rollout.jsonl',codex('private-session-A',11));
    await write(archived,'active-session-copy.jsonl.gz',codex('private-session-A',11));
    await write(archived,'reimport-with-different-meta-id.jsonl',codex('private-session-import',11));
    await write(archived,'archive-only.jsonl',codex('private-session-B',19,2));
    await write(second,'second-path.jsonl',codex('private-session-C',23,3));
    const outside=await make(dir,'outside');
    await write(outside,'broken-boundary.jsonl',codex('excluded-private-id',9999,6));
    await symlink(outside,join(active,'linked-child'),directoryLinkType);
    const auto=await make(dir,'auto-home','.codex','sessions');
    await write(auto,'not-selected.jsonl',codex('automatic-store-id',762,9));
    const privateClaude=await make(dir,'auto-home','.claude','projects');
    await write(privateClaude,'not-selected.jsonl',[claude()]);
    const environment={CODEX_HOME:join(dir,'auto-home','.codex')};
    const roots=locations({data:[primary,alias,second],source:['codex']},environment,join(dir,'auto-home'),'linux');
    const progress=[];
    const result=await readSources(roots,(done,total)=>progress.push([done,total]));
    const dataset=result.codex;
    assert.deepEqual(Object.keys(result),['codex']);
    assert.equal(dataset.tokens,53);
    assert.equal(dataset.days[DAY].tokens,53);
    assert.equal(dataset.days[DAY].models['gpt-6.2-sol'][0],53);
    assert.deepEqual(dataset.roles,{main:3});
    assert.equal(dataset.hours,null);
    assert.equal(dataset.days[DAY].turns,null);
    assert.equal(dataset.days[PRIOR_DAY].tokens,null);
    assert.equal(dataset.days[PRIOR_DAY].hours,null);
    assert.equal(dataset.source,'codex');
    assert.deepEqual(dataset.sources.map(({id,tokens})=>[id,tokens]),[['codex',53]]);
    assert.equal(progress[0][0],0);
    assert.equal(progress.at(-1)[0],progress.at(-1)[1]);
    assert.deepEqual(await readSources(roots),result);
    for(const text of [dir,SECRET,'private-session-A','private-session-B','private-session-C','private-session-import','excluded-private-id']) {
        assert.ok(!JSON.stringify(result).includes(text));
    }
    await t.test('file links cannot import activity from outside the configured stores',async t=>{
        try {
            await symlink(join(outside,'broken-boundary.jsonl'),join(active,'linked-file.jsonl'),'file');
        } catch (error) {
            if (!['EPERM','EACCES','ENOTSUP'].includes(error.code)) throw error;
            t.skip(`File symlinks unavailable (${error.code}); this file-link boundary check was not verified.`);
            return;
        }
        const linked=await readSources(roots);
        assert.equal(linked.codex.tokens,53);
        assert.deepEqual(linked,result);
    });
});

test('Codex, Claude Code and Ollama remain separate even with coincident timestamps or duplicate exports',async t=>{
    const dir=await temporary(t);
    const codexDirectory=await make(dir,'codex','sessions');
    const claudeDirectory=await make(dir,'claude','projects','encoded-project-dir');
    const ollamaDirectory=await make(dir,'ollama','logs');
    await write(codexDirectory,'regular.jsonl',codex('private-codex-id',13));
    await write(claudeDirectory,'regular.jsonl',[claude()]);
    await write(claudeDirectory,'replay.jsonl',[{...claude('private-claude-replay'),isSidechain:true}]);
    await write(ollamaDirectory,'usage.jsonl',[ollama()]);
    await write(ollamaDirectory,'responses.jsonl.gz',[ollama()]);
    await write(ollamaDirectory,'unapproved-export-name.jsonl',[{...ollama(),prompt_eval_count:900}]);
    const options={data:[join(dir,'codex')],claude:[join(dir,'claude')],ollama:[join(dir,'ollama')]};
    const result=await readSources(locations(options,{},join(dir,'unused-home'),'linux'));
    assert.deepEqual(Object.keys(result),['codex','claude','ollama']);
    const specs=[
        ['codex',13,{'gpt-6.2-sol':[13,0,0,0,0,0]}],
        ['claude',37,{'claude-sonnet':[20,7,6,0,4,0]}],
        ['ollama',22,{'qwen2.5-coder:7b':[17,0,5,0,0,0]}],
    ];
    for (const [source,amount,models] of specs) {
        const reading=result[source];
        assert.equal(reading.source,source);
        assert.equal(reading.tokens,amount);
        assert.equal(reading.date,DAY);
        assert.equal(reading.hours,null);
        assert.equal(reading.days[DAY].hours,null);
        assert.equal(reading.days[DAY].turns,null);
        assert.equal(reading.days[PRIOR_DAY].tokens,null);
        assert.equal(reading.days[PRIOR_DAY].hours,null);
        assert.equal(reading.days[PRIOR_DAY].turns,null);
        assert.deepEqual(reading.days[DAY].models,models);
        assert.deepEqual(reading.sources.map(({id,tokens})=>[id,tokens]),specs.map(([id,n])=>[id,n]));
    }
    assert.deepEqual(result.ollama.roles,{});
    assert.equal(Object.hasOwn(result.ollama.days[DAY],'agents'),false);
    assert.equal(result.ollama.usedTimings,false);
    for(const text of [dir,SECRET,'private-codex-id','private-claude-session','private-claude-replay',
        'private-claude-message','private-claude-request','encoded-project-dir']) {
        assert.ok(!JSON.stringify(result).includes(text));
    }
});

test('known supplier with no data stays absent and its diagnostic measurement is null',async t=>{
    const dir=await temporary(t);
    const project=await make(dir,'claude','projects','example');
    await write(project,'recorded.jsonl',[claude()]);
    const roots=locations({claude:[join(dir,'claude')],ollama:[join(dir,'missing-ollama')]},
        {},join(dir,'unused-home'),'linux');
    const result=await readSources(roots);
    assert.deepEqual(Object.keys(result),['claude']);
    const missing=result.claude.sources.find(row=>row.id==='ollama');
    assert.deepEqual(missing,{id:'ollama',roots:0,files:0,tokens:null,partial:false,date:null,status:'not_found',
        diagnostics:{parseErrors:0,readErrors:0,oversizedRecords:0,unsupportedCompression:0,changedFiles:0,discoveryErrors:0}});
});

test('scan snapshots retain failed and empty source diagnostics without usable datasets, including cache hits',async t=>{
    const root=await temporary(t);
    const codexDirectory=await make(root,'codex','sessions');
    const claudeDirectory=await make(root,'claude','projects');
    const ollamaDirectory=await make(root,'ollama');
    await writeFile(join(claudeDirectory,'broken.jsonl'),'{{"usage":'+SECRET+'\n');
    await writeFile(join(ollamaDirectory,'responses.jsonl.gz'),SECRET);
    const roots={codex:[codexDirectory],claude:[claudeDirectory],ollama:[ollamaDirectory]};
    const empty=await readSourceSnapshot(roots);
    assert.equal(empty.schemaVersion,1);
    assert.deepEqual(empty.data,{});
    assert.deepEqual(empty.sources.map(({id,status,files,partial})=>({id,status,files,partial})),[
        {id:'codex',status:'empty',files:0,partial:false},
        {id:'claude',status:'error',files:1,partial:true},
        {id:'ollama',status:'error',files:1,partial:true},
    ]);
    assert.equal(empty.sources[1].diagnostics.parseErrors,1);
    assert.equal(empty.sources[2].diagnostics.readErrors,1);
    assert.deepEqual(await readSourceSnapshot(roots),empty);
    assert.deepEqual(await readSources(roots),{});

    await write(codexDirectory,'healthy.jsonl',codex('healthy-session',100));
    const mixed=await readSourceSnapshot(roots);
    assert.equal(mixed.data.codex.tokens,100);
    assert.equal(mixed.sources[0].status,'ready');
    assert.equal(mixed.sources[1].status,'error');
    assert.equal(mixed.sources[1].diagnostics.parseErrors,1);
    assert.deepEqual(mixed.data.codex.sources,mixed.sources);
    assert.equal(mixed.data.codex.partial,false);
    const missing=await readSourceSnapshot({codex:[join(root,'does-not-exist')]});
    assert.equal(missing.sources[0].status,'not_found');
    assert.equal(missing.sources[0].partial,false);
    for (const text of [root,SECRET,'healthy-session','broken.jsonl','responses.jsonl.gz'])
        assert.ok(!JSON.stringify([empty,mixed,missing]).includes(text));
});

test('hosted Git transports share a project identity without merging hosts, owners, ports or ambiguous SSH users',async t=>{
    const root=await temporary(t);
    const directory=await make(root,'sessions');
    const remotes=[
        'https://private-user:private-password@EXAMPLE.invalid/team/TokenCortex.git?token=private#main',
        'git@example.invalid:team/TokenCortex.git',
        'ssh://git@example.invalid:22/team/TokenCortex.git',
        'https://example.invalid:443/team/TokenCortex/',
        'https://another.invalid/team/TokenCortex.git',
        'https://example.invalid/another-team/TokenCortex.git',
        'https://example.invalid:8443/team/TokenCortex.git',
        'ssh://git@example.invalid:8443/team/TokenCortex.git',
        'ssh://another-user@example.invalid/team/TokenCortex.git',
        'https://example.invalid/team/tokencortex.git',
    ];
    for (const [index,remote] of remotes.entries()) {
        const records=codex('transport-'+index,index+1,index);
        records[0].payload.cwd='/private/clone-'+index;
        records[0].payload.git={repository_url:remote};
        await write(directory,index+'.jsonl',records);
    }
    const roots={codex:[directory]};
    const named=(await readSources(roots,undefined,{projectNames:true})).codex;
    const anonymous=(await readSources(roots)).codex;
    assert.equal(named.tokens,55);
    assert.equal(Object.keys(named.projectContext).length,7);
    const projects=Object.values(named.days[DAY].projects);
    assert.equal(named.days[DAY].projects.p01['gpt-6.2-sol'][0],10);
    assert.deepEqual(projects.map(row=>row['gpt-6.2-sol'][0]).sort((a,b)=>a-b),[5,6,7,8,9,10,10]);
    assert.deepEqual(named.days,anonymous.days);
    assert.ok(Object.values(anonymous.projectContext).every(value=>!Object.hasOwn(value,'name')));
    for (const text of [...remotes,'EXAMPLE.invalid','example.invalid','team','private-user','private-password','private/clone-'])
        assert.ok(!JSON.stringify([named,anonymous]).includes(text));
});

test('default discovery includes named homes and profile roots only for Codex', async t => {
    const home = await temporary(t);
    const named = await make(home,'.codex-work','sessions');
    const profile = await make(home,'.codex','profiles','local','archived_sessions');
    const ignored = await make(home,'unrelated','sessions');
    for (const [i,path] of [named,profile,ignored].entries())
        await write(path,'one.jsonl',codex(String(i),10+i,i));
    const roots = locations({source:['codex']},{},home,'linux');
    assert.ok(roots.codex.includes(named) && roots.codex.includes(profile));
    assert.equal((await readSources(roots)).codex.tokens,21);
    const custom = locations({data:[named]},{},home,'linux');
    assert.equal((await readSources(custom)).codex.tokens,10);
});

test('local project names are opt-in basenames and preserve aliases for distinct same-name folders', async t => {
    const root = await temporary(t);
    const home = join(root,'codex');
    const directory = await make(home,'sessions');
    const paths = [
        '/fixture/private-unix-one/SharedTools',
        '/fixture/private-unix-two/SharedTools',
        'C:\\fixture-private-drive\\Projects\\WindowsTool',
    ];
    for (const [index,cwd] of paths.entries()) {
        const rollout = codex('private-naming-session-'+index,11+index,index);
        rollout[0].payload.cwd = cwd;
        await write(directory,'record-'+index+'.jsonl',rollout);
    }
    const roots = locations({data:[home]},{},join(root,'unused-home'),'linux');
    const anonymousBefore = (await readSources(roots)).codex;
    const named = (await readSources(roots,undefined,{projectNames:true})).codex;

    assert.deepEqual(Object.keys(named.projectContext).sort(),['p01','p02','p03']);
    assert.equal(named.projectContext.p01.name,'SharedTools');
    assert.equal(named.projectContext.p02.name,'SharedTools');
    assert.equal(named.projectContext.p03.name,'WindowsTool');
    assert.deepEqual(Object.fromEntries(Object.entries(named.days[DAY].projects).map(([id,models])=>[
        id, models['gpt-6.2-sol'][0],
    ])),{p01:11,p02:12,p03:13});
    assert.deepEqual(named.days,anonymousBefore.days);
    assert.deepEqual(named.roles,anonymousBefore.roles);

    const namedOutput = JSON.stringify(named);
    for (const secret of [root,SECRET,...paths,'private-unix-one','private-unix-two','fixture-private-drive','private-naming-session-']) {
        assert.ok(!namedOutput.includes(secret));
    }
    const anonymousAfter = (await readSources(roots)).codex;
    const classicReader = await readUsage(home);
    assert.deepEqual(anonymousAfter,anonymousBefore);
    for (const anonymous of [anonymousAfter,classicReader]) {
        assert.ok(Object.values(anonymous.projectContext).every(project=>!Object.hasOwn(project,'name')));
        assert.doesNotMatch(JSON.stringify(anonymous),/SharedTools|WindowsTool/);
    }
});

test('the names option uses only the repository basename when Codex and Claude have no usable folder', async t => {
    const dir = await temporary(t);
    const codexDirectory = await make(dir,'codex','sessions');
    const claudeDirectory = await make(dir,'claude','projects','encoded-private-project-folder');
    const codexOrigin = 'https://fixture-codex-host.invalid/private-codex-owner/CodexToolkit.git';
    const claudeOrigin = 'ssh://private-user@fixture-claude-host.invalid/private-claude-owner/ClaudeToolkit.git';
    const codexRecord = codex('private-git-codex-session',17);
    codexRecord[0].payload.cwd = '/';
    codexRecord[0].payload.git = {repository_url:codexOrigin};
    await write(codexDirectory,'repo.jsonl',codexRecord);
    const claudeRecord = {...claude('private-git-claude-session'),cwd:'/',git:{repository_url:claudeOrigin}};
    await write(claudeDirectory,'repo.jsonl',[claudeRecord]);

    const roots = locations({data:[join(dir,'codex')],claude:[join(dir,'claude')]},{},join(dir,'unused'),'linux');
    const named = await readSources(roots,undefined,{projectNames:true});
    assert.equal(named.codex.projectContext.p01.name,'CodexToolkit');
    assert.equal(named.claude.projectContext.p01.name,'ClaudeToolkit');
    assert.equal(named.codex.days[DAY].tokens,17);
    assert.equal(named.claude.days[DAY].tokens,37);
    const output=JSON.stringify(named);
    for (const secret of [codexOrigin,claudeOrigin,dir,'fixture-codex-host','fixture-claude-host','private-user',
        'private-codex-owner','private-claude-owner','encoded-private-project-folder','private-git-codex-session',
        'private-git-claude-session','private-claude-request','private-claude-message',SECRET]) {
        assert.ok(!output.includes(secret));
    }
    const anonymous = await readSources(roots);
    assert.ok(!Object.hasOwn(anonymous.codex.projectContext.p01,'name'));
    assert.ok(!Object.hasOwn(anonymous.claude.projectContext.p01,'name'));
    assert.doesNotMatch(JSON.stringify(anonymous),/CodexToolkit|ClaudeToolkit/);
});

test('project labels omit credentials, owners, queries, home folders and unsafe path segments', async () => {
    const { workspace, projectLabel } = await import('../lib/projects.mjs');
    const name = (remote,dir) => projectLabel(remote,workspace(dir))?.name;
    assert.equal(name('https://user:example@host.invalid/team/Studio%20Nord.git?key=private#branch'),'Studio Nord');
    assert.equal(name('git@host.invalid:owner/Café.git'),'Café');
    assert.equal(name('ssh://user@host.invalid/owner/One%2FTwo.git','/sample/Local'),'Local');
    for (const dir of ['/','C:\\','/Users/sample','/home/example','/example/.env.local','/work/name\u202eabc',
        'relative/path','/work/ghp_0123456789abcdefgh','/work/<svg>','/work/a?token=secret']) {
        assert.equal(name(null,dir),undefined);
    }
});

test('the hundredth workspace remains selectable and private mode only changes labels', async t => {
    const home = await temporary(t);
    const dir = await make(home,'sessions');
    for (let i=0; i<101; i++) {
        const session = codex('workspace-'+i, i+1, i);
        session[0].payload.cwd = '/example/Studio-'+i;
        await write(dir,i+'.jsonl',session);
    }
    const roots = locations({data:[home]},{},home,'linux');
    const named = (await readSources(roots,undefined,{projectNames:true})).codex;
    const privateMode = (await readSources(roots)).codex;
    assert.equal(named.projectContext.p100.name,'Studio-99');
    assert.equal(Object.keys(privateMode.projectContext).length,101);
    assert.deepEqual(named.days,privateMode.days);
    assert.doesNotMatch(JSON.stringify(privateMode),/Studio-/);
});

test('Claude calls in separate assistant chunks without usage remain source-wide and deduplicated', async t=>{
    const home=await temporary(t);
    const dir=await make(home,'projects','example');
    const tool={timestamp:STAMP,sessionId:'private-id',type:'assistant',
        message:{role:'assistant',content:[{type:'tool_use',id:'call-a',name:'Read',input:{file_path:SECRET}}]}};
    await write(dir,'first.jsonl',[claude('one'),tool]);
    await write(dir,'second.jsonl',[tool,{...tool,type:'user',message:{content:[{type:'tool_result',tool_use_id:'call-a',content:SECRET}]}}]);
    const data=(await readSources(locations({claude:[home]}))).claude;
    assert.equal(data.tokens,37);
    assert.deepEqual(data.tools.totals,{'Read file':1});
    assert.deepEqual(data.tools.days[DAY],{'Read file':1});
    assert.ok(!JSON.stringify(data.tools).includes(SECRET));
});

test('extends Claude calendar from reconciled tool events and ignores late replays or conflicts', async t=>{
    const home=await temporary(t);
    const dir=await make(home,'projects','example');
    const tool=(id,name,offset,sessionId='tools-only')=>({
        timestamp:new Date(Date.parse(STAMP)+offset*86400000).toISOString(),
        sessionId,type:'assistant',
        message:{role:'assistant',content:[{type:'tool_use',id,name,input:{file_path:SECRET}}]},
    });
    await write(dir,'measured.jsonl',[claude('one')]);
    await write(dir,'tools.jsonl',[tool('last-tool','Read',2)]);
    const roots=locations({claude:[home]});
    const before=(await readSources(roots)).claude;
    assert.equal(before.date,'2026-09-22');
    assert.equal(Object.keys(before.days).length,365);
    assert.equal(before.tokens,37);
    assert.equal(before.days[DAY].tokens,37);
    assert.deepEqual(before.days[before.date],{tokens:null,hours:null,turns:null,models:{},projects:{},agents:{}});
    assert.deepEqual(before.tools.days,{'2026-09-22':{'Read file':1}});

    await write(dir,'archive.jsonl',[tool('last-tool','Read',3,'replay'),tool('conflict-tool','Read',4)]);
    await write(dir,'conflict.jsonl',[tool('conflict-tool','Edit',5)]);
    const after=(await readSources(roots)).claude;
    assert.equal(after.date,before.date);
    assert.deepEqual(after.days,before.days);
    assert.deepEqual(after.tools,{...before.tools,partial:true});
});

test('keeps a Claude source with only tool observations absent from usage', async t=>{
    const home=await temporary(t);
    const dir=await make(home,'projects','example');
    await write(dir,'tools.jsonl',[{timestamp:STAMP,sessionId:'only-tools',type:'assistant',
        message:{role:'assistant',content:[{type:'tool_use',id:'only-tool',name:'Read'}]}}]);
    const data=(await readSources(locations({claude:[home]}))).claude;
    assert.equal(data,undefined);
});

test('combines providers without conflating model, project, time or role attribution', () => {
    const day = (tokens,models,projects)=>({tokens,hours:3,turns:2,models,projects,agents:{}});
    const providers = {
        codex:{date:'2026-03-11',tokens:130,hours:3,partial:false,roles:{main:1},projectContext:{p01:{kind:'repository',size:'unmeasured',name:'Example'}},
            days:{
                '2025-03-13':day(10,{ignored:[10,0,0,0,0,0]}, {p01:{ignored:[10,0,0,0,0,0]}}),
                '2026-03-11':day(33,{common:[10,15,2,1,1,4]}, {p01:{common:[10,15,2,1,1,4]}}),
            },tools:{totals:{Terminal:5}}},
        claude:{date:'2026-03-12',tokens:90,hours:null,partial:true,roles:{other:1},projectContext:{p01:{kind:'folder',size:'unmeasured'}},
            days:{
                '2026-03-11':day(51,{common:[16,14,9,0,12,0]}, {p01:{common:[16,14,9,0,12,0]}}),
                '2026-03-12':day(0,{},{}),
            }},
        ollama:{date:'2026-03-10',tokens:40,hours:null,partial:false,roles:{},projectContext:{},
            days:{'2026-03-10':day(29,{common:[22,0,7,0,0,0]}, {unknown:{common:[22,0,7,0,0,0]}})},usedTimings:true},
    };
    const sourceList = [{id:'codex',tokens:130},{id:'claude',tokens:90},{id:'ollama',tokens:40}];
    providers.codex.sources = sourceList;
    const before = structuredClone(providers);
    const usage = combinedUsage(providers);
    assert.deepEqual(providers,before);
    assert.equal(usage.source,'all');
    assert.equal(usage.date,'2026-03-12');
    assert.equal(usage.tokens,260);
    assert.equal(usage.hours,null);
    assert.deepEqual(usage.roles,{});
    assert.equal(usage.partial,true);
    assert.deepEqual(usage.sources,sourceList);
    const dates = Object.keys(usage.days);
    assert.equal(dates.length,365);
    assert.equal(dates[0],'2025-03-13');
    assert.equal(usage.days['2026-03-11'].tokens,84);
    assert.deepEqual(usage.days['2026-03-11'].models,{
        'codex:common':[10,15,2,1,1,4],'claude:common':[16,14,9,0,12,0],
    });
    assert.deepEqual(usage.days['2026-03-11'].projects,{
        'codex:p01':{'codex:common':[10,15,2,1,1,4]},'claude:p01':{'claude:common':[16,14,9,0,12,0]},
    });
    assert.deepEqual(usage.days['2026-03-10'].projects,{'ollama:unknown':{'ollama:common':[22,0,7,0,0,0]}});
    assert.equal(usage.projectContext['codex:p01'].name,'Example');
    assert.ok(!Object.hasOwn(usage.projectContext['claude:p01'],'name'));
    assert.equal(usage.days[dates[0]].models['codex:ignored'][0],10);
    assert.equal(usage.days['2026-03-12'].tokens,0);
    assert.equal(usage.days['2026-03-09'].tokens,null);
    assert.ok(Object.values(usage.days).every(row=>row.hours===null && row.turns===null && !Object.hasOwn(row,'agents')));
    assert.ok(!Object.hasOwn(usage,'tools'));
    assert.ok(!Object.hasOwn(usage,'usedTimings'));
});

test('exposes an existing model-only split and preserves unattributed measured tokens', () => {
    const date = '2026-02-02';
    const data = combinedUsage({codex:{date,tokens:12,days:{[date]:{tokens:12,models:{m:[2,0,1,0,0,0]}}}}});
    const models = {'codex:m':[2,0,1,0,0,0],'codex:other':[0,0,0,0,0,9]};
    assert.deepEqual(data.days[date].models,models);
    assert.deepEqual(data.days[date].projects,{'codex:unknown':models});
    assert.equal(data.partial,true);
    assert.equal(combinedUsage({}),null);
    assert.equal(combinedUsage({codex:{date,tokens:1,days:{[date]:{tokens:1,models:{m:[2,0,0,0,0,0]}}}}}),null);
});

test('combined tool summaries retain independent provider totals and only in-range days', () => {
    const source = (date,tools)=>({date,tokens:10,days:{[date]:{tokens:10,models:{m:[10,0,0,0,0,0]}}},tools});
    const providers = {
        codex:source('2026-03-11',{
            totals:{Terminal:50,diagnostic:SECRET},
            days:{
                '2025-03-12':{Terminal:10},
                '2025-03-13':{Terminal:15,raw:SECRET},
                '2026-03-11':{Terminal:8},
                '2026-03-12':{Terminal:4},
            },
            partial:true,
            metadata:SECRET,
        }),
        claude:source('2026-03-12',{totals:{Terminal:9},days:{'2026-03-12':{Terminal:9}},partial:false}),
        ollama:source('2025-03-12',{totals:{Terminal:2},days:{'2025-03-12':{Terminal:2}},partial:false}),
    };
    const before = structuredClone(providers);
    const all = combinedUsage(providers);
    assert.deepEqual(providers,before);
    assert.equal(all.date,'2026-03-12');
    assert.equal(Object.keys(all.days)[0],'2025-03-13');
    assert.equal(all.tokens,30);
    assert.equal(all.days['2026-03-11'].tokens,10);
    assert.deepEqual(all.toolSources,{
        codex:{totals:{Terminal:50},days:{'2025-03-13':{Terminal:15},'2026-03-11':{Terminal:8}},partial:true},
        claude:{totals:{Terminal:9},days:{'2026-03-12':{Terminal:9}},partial:false},
    });
    assert.ok(!Object.hasOwn(all,'tools'));
    assert.doesNotMatch(JSON.stringify(all.toolSources),new RegExp(SECRET));
});

test('combined omits toolSources when a provider has totals without any usable day buckets', () => {
    const date = '2026-03-12';
    const data = combinedUsage({
        codex:{date,tokens:1,days:{[date]:{tokens:1}},tools:{totals:{Terminal:10},days:{},partial:true}},
    });
    assert.ok(!Object.hasOwn(data,'tools'));
    assert.ok(!Object.hasOwn(data,'toolSources'));
});

test('combined preserves only recorded Codex reasoning under provider-qualified project and model keys', () => {
    const date = '2024-01-09';
    const model = 'gpt-6.2-sol';
    const reading = {
        tokens:20,projects:{p01:{[model]:[8,0,6,6,0,0]}},
        agents:{p01:{[model]:{main:[8,0,6,6,0,0]}}},
        efforts:{p01:{[model]:{main:{
            medium:4,xhigh:2,'fixture-unrecognized':1,none:[0,0,0,1,0,0],
        },developer:{low:1}}}},
    };
    const provider = () => ({date,tokens:20,days:{[date]:reading}});
    const data = combinedUsage({codex:provider(),claude:provider(),ollama:provider()});
    assert.equal(data.tokens,60);
    assert.equal(data.days[date].tokens,60);
    assert.deepEqual(data.days[date].efforts,{'codex:p01':{['codex:'+model]:{main:{
        medium:4,xhigh:2,
    }}}});
    assert.ok(!Object.hasOwn(data.days[date],'agents'));
    assert.ok(!Object.hasOwn(data.days['2024-01-08'],'efforts'));
});

test('combined preserves recorded reasoning but excludes the overlapping effort bucket in either order', () => {
    const date = '2024-01-09', model = 'gpt-6.2-sol';
    const parts = [8,0,6,6,0,0], developer = [2,0,2,1,0,0];
    const entries = [['medium',4],['xhigh',2],['fixture-unrecognized',1],['high',1],['none',[0,0,0,1,0,0]]];
    for (const effort of [entries,[...entries].reverse()]) {
        const recording = {
            tokens:25, projects:{p01:{[model]:[10,0,8,7,0,0]}},
            agents:{p01:{[model]:{main:parts,developer}}},
            efforts:{p01:{[model]:{main:Object.fromEntries(effort),developer:{low:1}}}},
        };
        const result = combinedUsage({codex:{date,tokens:25,days:{[date]:recording}}});
        assert.equal(result.tokens,25);
        assert.equal(result.days[date].tokens,25);
        assert.deepEqual(result.days[date].codexAgents['codex:p01']['codex:'+model],{main:parts,developer});
        assert.deepEqual(result.days[date].efforts,{'codex:p01':{['codex:'+model]:{developer:{low:1}}}});
        assert.equal(result.partial,true);
    }
});

test('Codex-only hours and project roles stay separate in a mixed timeline', () => {
    const date = '2026-03-20', task = '2026-03-19', gap = '2026-03-18';
    const model = 'gpt-5.5', vector = [10,0,3,7,0,0];
    const day = {tokens:20,hours:0,projects:{p01:{[model]:vector}},
        agents:{p01:{[model]:{main:[5,0,1,1,0,0],developer:[5,0,2,6,0,0],
            'fixture-unrecognized':vector,worker:[0,1]}}}};
    const codex = {date,tokens:20,days:{[date]:day,[task]:{tokens:null,hours:1.75},[gap]:{hours:null}}};
    const claude = {date,tokens:40,days:{[date]:{...day,hours:99},[gap]:{...day,hours:99}}};
    const result = combinedUsage({codex,claude});
    assert.equal(result.tokens,60);
    assert.equal(result.hours,null);
    assert.equal(result.days[task].tokens,null);
    assert.equal(result.days[task].codexHours,1.75);
    assert.equal(result.days[date].codexHours,0);
    assert.equal(result.days[gap].codexHours,undefined);
    assert.equal(result.days[gap].codexAgents,undefined);
    assert.deepEqual(result.days[date].codexAgents,{'codex:p01':{'codex:gpt-5.5':{
        main:[5,0,1,1,0,0],developer:[5,0,2,6,0,0],
    }}});
    assert.equal(result.days[date].agents,undefined);
    assert.equal(result.days[date].hours,null);
    assert.ok(!JSON.stringify(result).includes('fixture-unrecognized'));
});

test('combined excludes overlapping project roles and preserves model totals in either order', () => {
    const date = '2026-03-20', model = 'gpt-5.5', vector = [10,0,3,7,0,0];
    const entries = [['main',[5,0,1,1,0,0]],['developer',[5,0,2,6,0,0]],
        ['fixture-unrecognized',vector],['worker',vector]];
    for (const roles of [entries,[...entries].reverse()]) {
        const day = {tokens:20,hours:0,projects:{p01:{[model]:vector}},
            agents:{p01:{[model]:Object.fromEntries(roles)}},
            efforts:{p01:{[model]:{main:{high:1}}}},
            effortSettings:{p01:{[model]:{main:['high']}}},
        };
        const result = combinedUsage({codex:{date,tokens:20,days:{[date]:day}}});
        assert.equal(result.tokens,20);
        assert.equal(result.days[date].tokens,20);
        assert.deepEqual(result.days[date].models['codex:'+model],vector);
        assert.equal(result.days[date].codexHours,0);
        assert.ok(!Object.hasOwn(result.days[date],'codexAgents'));
        assert.ok(!Object.hasOwn(result.days[date],'efforts'));
        assert.ok(!Object.hasOwn(result.days[date],'effortSettings'));
        assert.equal(result.partial,true);
    }
});

test('readUsage exposes persisted Codex MCP and skill calls across active and archived files',async t=>{
    const root = await temporary(t);
    const active = await make(root,'sessions');
    const archive = await make(root,'archived_sessions');
    const nextDay = '2026-09-21';
    const later = new Date(2026,8,21,12).toISOString();
    const legacy = {type:'event_msg',timestamp:STAMP,payload:{type:'mcp_tool_call_end',call_id:'private-mcp-id',
        invocation:{server:'codex_apps',tool:'github_find_issue',arguments:{query:SECRET}},result:SECRET}};
    const savedMcp = (id,server,tool,status='completed') => ({type:'event_msg',timestamp:later,payload:{
        type:'item_completed',item:{type:'McpToolCall',id,server,tool,status,arguments:{value:SECRET}},
    }});
    const skill = (id,name) => ({type:'response_item',timestamp:STAMP,payload:{
        type:'function_call',call_id:id,namespace:'skills',name,arguments:JSON.stringify({package:SECRET}),
    }});
    const readSkill = skill('private-read-id','read');
    await write(active,'tools-rollout.jsonl',[
        ...codex('private-synthetic-tools',21),legacy,readSkill,skill('private-list-id','list'),
        {type:'response_item',timestamp:STAMP,payload:{type:'custom_tool_call',call_id:'private-wrapper-id',
            namespace:'functions',name:'exec',input:'tools.mcp__codex_apps__slack_send(); '+SECRET}},
    ]);
    await write(archive,'copied-tools.jsonl.gz',[
        ...codex('private-synthetic-tools',21),savedMcp('private-mcp-id','codex_apps','github_find_issue'),
        readSkill,savedMcp('private-only-archive','playwright','view','failed'),
        savedMcp('private-planned','figma','open','pending'),
    ]);

    const data = await readUsage(root);
    const totals = {'Functions Exec':1,'List skills':1,'MCP · GitHub':1,'MCP · Playwright':1,'Read skill':1};
    assert.deepEqual(data.tools,{
        totals,
        days:{[DAY]:{'Functions Exec':1,'List skills':1,'MCP · GitHub':1,'Read skill':1},
            [nextDay]:{'MCP · Playwright':1}},
        partial:false,
    });
    assert.equal(data.tokens,21);
    assert.equal(data.date,nextDay);
    assert.equal(data.days[nextDay].tokens,null);
    assert.doesNotMatch(JSON.stringify(data),/FIXTURE-NOT-FOR-OUTPUT|private-mcp-id|private-read-id|github_find_issue|slack_send/);
    const all = combinedUsage({codex:data});
    assert.deepEqual(all.toolSources.codex,data.tools);
    assert.ok(!Object.hasOwn(all,'tools'));
});

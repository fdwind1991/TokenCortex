import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { checkExit, packageMetadata, run, sandbox, startCli, stopCli } from '../scripts/check-support.mjs';

const bin = fileURLToPath(new URL('../bin/tokencortex.mjs', import.meta.url));
const get = url => fetch(url,{signal:AbortSignal.timeout(5000)});
const withoutScanTime = ({scannedAt,...data}) => data;

test('help, installed version and invalid arguments do not start a server', {timeout:30000}, async t => {
    const isolated = await sandbox('tokencortex-cli-options-');
    t.after(isolated.close);
    const invoke = args => run(process.execPath,[bin,...args],{env:isolated.env,timeout:5000});
    const help = await invoke(['--help']);
    assert.equal(help.code,0);
    assert.match(help.stdout,/CODEX_HOME/);
    assert.match(help.stdout,/--version/);
    const {version} = await packageMetadata();
    for (const flag of ['--version','-v']) {
        const result = await invoke([flag]);
        assert.equal(result.code,0);
        assert.equal(result.stdout.trim(),version);
        assert.doesNotMatch(result.stdout,/http:\/\/127/);
    }
    for (const args of [['--data'],['--port','99999'],['--port','0'],['--port','4.5'],['--bogus'],
        ['--data','test','--demo'],['--source','unknown'],['--data',''],['--source',' ']]) {
        const result = await invoke(args);
        assert.equal(result.code,1,args.join(' '));
        assert.doesNotMatch(result.stdout,/http:\/\/127/);
    }
});

test('isolated provider homes, Zstandard, refresh, anonymity and process cleanup', {timeout:30000}, async t => {
    const isolated = await sandbox('tokencortex-cli-');
    t.after(isolated.close);
    const dir = join(isolated.root,'test home with spaces');
    await mkdir(join(dir,'sessions'),{recursive:true});
    const timestamp = '2026-01-03T08:00:00Z';
    const rows = [
        {timestamp,type:'session_meta',payload:{id:'demo-id',cwd:'/synthetic/private/Orchid'}},
        {timestamp,type:'event_msg',payload:{type:'token_count',info:{total_token_usage:{total_tokens:300}}}},
    ];
    await writeFile(join(dir,'sessions','test.jsonl.zst'),zstdCompressSync(rows.map(v=>JSON.stringify(v)).join('\n')));
    const env = {...isolated.env,CODEX_HOME:dir};
    const {version} = await packageMetadata();
    for (const [args,total] of [[[],300],[['--anonymous'],300],[['--data',isolated.root],null],[['--demo'],undefined]]) {
        const app = await startCli(bin,args,{env});
        try {
            const read = async () => (await get(app.url+'usage.json')).json();
            const data = await read();
            assert.equal(data.version,version);
            if (total === null) {
                assert.equal(data.unavailable,true);
                assert.ok(Array.isArray(data.sources));
                assert.ok(data.sources.some(source=>source.status==='not_found'));
            } else if (total === undefined) assert.ok(data.tokens>300);
            else {
                assert.equal(data.tokens,total);
                assert.equal(data.projectContext.p01.name,args.includes('--anonymous') ? undefined : 'Orchid');
                assert.doesNotMatch(JSON.stringify(data),/synthetic\/private|demo-id/);
            }
            assert.deepEqual(withoutScanTime(await read()),withoutScanTime(data));
            checkExit(await stopCli(app));
            await assert.rejects(get(app.url));
        } finally { await stopCli(app); }
    }
});

test(process.platform==='win32'
    ? 'Windows process termination releases the port and allows restart (not a console Ctrl+C test)'
    : 'POSIX SIGINT exits gracefully, releases the port and allows restart', {timeout:30000}, async t => {
    const isolated = await sandbox('tokencortex-cli-restart-');
    t.after(isolated.close);
    const first = await startCli(bin,['--demo'],{env:isolated.env});
    t.after(()=>stopCli(first));
    const port = new URL(first.url).port;
    const busy = await startCli(bin,['--demo','--port',port],{env:isolated.env});
    t.after(()=>stopCli(busy));
    assert.notEqual(new URL(busy.url).port,port);
    assert.match(busy.output().stderr,/Port already in use/);
    checkExit(await stopCli(first));
    await assert.rejects(get(first.url));
    const restarted = await startCli(bin,['--demo','--port',port],{env:isolated.env});
    t.after(()=>stopCli(restarted));
    assert.equal(new URL(restarted.url).port,port);
    assert.notEqual(restarted.url,first.url);
    assert.equal((await get(restarted.url)).status,200);
    checkExit(await stopCli(restarted));
});

import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';

const bin = fileURLToPath(new URL('../bin/tokencortex.mjs', import.meta.url));

test('help and invalid arguments do not start a server', () => {
    const help = spawnSync(process.execPath,[bin,'--help']);
    assert.equal(help.status,0);
    assert.match(help.stdout.toString(), /CODEX_HOME/);
    for (const args of [['--data'],['--port','99999'],['--bogus'],['--data','test','--demo']]) {
        assert.equal(spawnSync(process.execPath,[bin,...args]).status,1);
    }
});

test('CODEX_HOME, explicit home, Zstandard, refresh, SIGINT and restart', {timeout:15000}, async t => {
    const root = await mkdtemp(join(tmpdir(),'tokencortex-cli-'));
    const dir = join(root, 'test home');
    await mkdir(join(dir,'sessions'),{recursive:true});
    const timestamp = '2026-01-03T08:00:00Z';
    const rows = [
        {timestamp,type:'session_meta',payload:{id:'demo-id',cwd:'/hidden/work/Orchid'}},
        {timestamp,type:'event_msg',payload:{type:'token_count',info:{total_token_usage:{total_tokens:300}}}},
    ];
    await writeFile(join(dir,'sessions','test.jsonl.zst'),zstdCompressSync(rows.map(v=>JSON.stringify(v)).join('\n')));
    t.after(()=>rm(root,{recursive:true,force:true}));
    for (const [args,total] of [[[],300],[['--anonymous'],300],[['--data',root],null],[['--demo'],undefined]]) {
        const child = spawn(process.execPath,[bin,'--no-open',...args],{env:{PATH:process.env.PATH,HOME:root,USERPROFILE:root,CODEX_HOME:dir}});
        const exit = once(child,'exit');
        try {
            const url = await new Promise((resolve,reject) => {
                let output = '';
                child.stdout.on('data', data => {
                    output += data;
                    const match = /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]+\//.exec(output);
                    if (match) resolve(match[0]);
                });
                child.on('exit',()=>reject(new Error('CLI exited before serving')));
            });
            const read = async () => (await fetch(url+'usage.json')).json();
            const data = await read();
            if (total === null) assert.equal(data,null);
            else if (total === undefined) assert.ok(data.tokens>300);
            else {
                assert.equal(data.tokens,total);
                assert.equal(data.projectContext.p01.name,args.includes('--anonymous') ? undefined : 'Orchid');
                assert.doesNotMatch(JSON.stringify(data),/hidden/);
            }
            assert.deepEqual(await read(),data);
            child.kill('SIGINT');
            assert.equal((await exit)[0],0);
            await assert.rejects(fetch(url));
        } finally {
            if (child.exitCode === null && !child.signalCode) child.kill('SIGTERM');
        }
    }
});

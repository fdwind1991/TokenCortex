import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { browserSummary, isolatedEnvironment, nodeTestSummary, repositoryRoot, run, sandbox } from '../scripts/check-support.mjs';

test('verification children isolate all supported provider and configuration homes while retaining OS executables', async t => {
    const isolated = await sandbox('tokencortex-env-test-');
    t.after(isolated.close);
    const env = isolatedEnvironment(isolated.root,{HOME:'/private/home',USERPROFILE:'/private/user',
        CODEX_HOME:'/private/codex',CLAUDE_CONFIG_DIR:'/private/claude',OLLAMA_HOME:'/private/ollama',
        XDG_CONFIG_HOME:'/private/config',XDG_DATA_HOME:'/private/data',APPDATA:'/private/app',LOCALAPPDATA:'/private/local',
        PATH:'executable-search-path',SystemRoot:'windows-directory',NODE_OPTIONS:'--require /private/preload',npm_config_cache:'/private/npm'});
    for (const key of ['HOME','USERPROFILE','CODEX_HOME','CLAUDE_CONFIG_DIR','OLLAMA_HOME','XDG_CONFIG_HOME','XDG_DATA_HOME','APPDATA','LOCALAPPDATA','npm_config_cache']) {
        assert.ok(env[key].startsWith(isolated.root),key);
    }
    assert.equal(env.PATH,'executable-search-path');
    assert.equal(env.SystemRoot,'windows-directory');
    assert.equal(env.NODE_OPTIONS,undefined);
});

test('the benchmark verifies cold, cached and appended totals using a bounded synthetic fixture', {timeout:30000}, async t => {
    const isolated = await sandbox('tokencortex-benchmark-test-');
    t.after(isolated.close);
    const reportPath = join(isolated.root,'benchmark.json');
    const result = await run(process.execPath,[join(repositoryRoot,'scripts','benchmark.mjs'),'--files','12','--append','3','--report',reportPath],
        {env:isolated.env,timeout:15000});
    assert.equal(result.code,0,result.stderr);
    const report = JSON.parse(await readFile(reportPath,'utf8'));
    assert.equal(report.status,'passed');
    assert.equal(report.syntheticOnly,true);
    assert.deepEqual(report.measurements.map(row=>row.stage),['cold','warm','appended']);
    assert.deepEqual(report.measurements.map(row=>row.tokens),[1200,1200,1350]);
    assert.ok(report.measurements.every(row=>row.filesProcessed===12));
    assert.ok(report.measurements.every(row=>Number.isFinite(row.durationMs) && row.memory.sampledPeakRssBytes>0));
    const invalid = await run(process.execPath,[join(repositoryRoot,'scripts','benchmark.mjs'),'--files','50001'],{env:isolated.env,timeout:5000});
    assert.equal(invalid.code,1);
    assert.match(invalid.stderr,/between 1 and 50000/);
});

test('a timeout still terminates a process group after its launcher exits with inherited pipes open', {timeout:10000}, async t => {
    const isolated = await sandbox('tokencortex-timeout-test-');
    t.after(isolated.close);
    const source = `const {spawn}=require('node:child_process');
        const child=spawn(process.execPath,['-e','setTimeout(()=>{},6000)'],{stdio:'inherit'});
        process.stdout.write('DESCENDANT:'+child.pid+'\\n',()=>process.exit(0));`;
    let result;
    try {
        result = await run(process.execPath,['-e',source],{env:isolated.env,timeout:750});
        assert.match(result.stdout,/DESCENDANT:\d+/);
        assert.equal(result.code,0,'the launcher itself exited before the deadline');
        assert.equal(result.timedOut,true,'inherited pipes must not conceal the timeout');
        assert.ok(result.durationMs<4000,'the deadline must bound completion instead of waiting for the descendant');
    } finally {
        // Windows cannot address an exited launcher's process group. Dispose the
        // known synthetic descendant if taskkill could no longer find its parent.
        const pid = Number(/DESCENDANT:(\d+)/.exec(result?.stdout || '')?.[1]);
        if (pid) { try { process.kill(pid,'SIGKILL'); } catch { /* Already terminated. */ } }
    }
});

test('failed report writes still remove verification and benchmark sandboxes', {timeout:15000}, async t => {
    const isolated = await sandbox('tokencortex-report-error-test-');
    t.after(isolated.close);
    const blocked = join(isolated.root,'not-a-directory');
    await writeFile(blocked,'synthetic blocker');
    const report = join(blocked,'report.json');
    for (const [script,args] of [['verify.mjs',['--skip-browser']],['benchmark.mjs',['--files','1','--append','1']]]) {
        const result = await run(process.execPath,[join(repositoryRoot,'scripts',script),...args,'--report',report],
            {env:isolated.env,timeout:8000});
        assert.equal(result.code,1,script);
        assert.match(result.stderr,/ENOTDIR|EEXIST/);
        assert.deepEqual(await readdir(isolated.env.TMPDIR),[],script+' left temporary data behind');
    }
});

test('browser report summaries retain capability skips and their reasons', () => {
    const summary = browserSummary({stats:{expected:5,unexpected:0,skipped:1,flaky:0},errors:[],suites:[{
        title:'browser.spec.mjs',specs:[{title:'restores a WebGL context',tests:[{
            projectName:'chromium',status:'skipped',annotations:[{type:'skip',description:'WebGL unavailable on this host'}],results:[{status:'skipped'}]
        }]}]
    }]});
    assert.equal(summary.expected,5);
    assert.equal(summary.unexpected,0);
    assert.equal(summary.skipped,1);
    assert.deepEqual(summary.skippedTests,[{title:'browser.spec.mjs › restores a WebGL context',project:'chromium',reasons:['WebGL unavailable on this host']}]);
    assert.throws(()=>browserSummary({stats:{expected:5}}),/Invalid browser report/);
});

test('Node TAP summaries retain final counts and platform skips, including Windows line endings', () => {
    const summary = nodeTestSummary([
        'TAP version 13', '# tests 1', '# pass 1', '# fail 0', '# skipped 0',
        '    # tests 90', '    # skipped 80',
        'ok 1 - ordinary fixture', 'ok 2 - file symlink security # SKIP Windows Developer Mode unavailable',
        '1..2', '# tests 2', '# suites 0', '# pass 1', '# fail 0', '# cancelled 0', '# skipped 1', '# todo 0', '# duration_ms 12'
    ].join('\r\n')+'\r\n');
    assert.deepEqual(summary,{tests:2,pass:1,fail:0,skipped:1,cancelled:0,todo:0});
    assert.throws(()=>nodeTestSummary('# tests 2\n# pass 1\n# fail 0\n'),/Node TAP count: skipped/);
});

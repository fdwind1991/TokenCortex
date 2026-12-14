import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoUsage } from '../lib/demo.mjs';

const {version} = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

test('Pages exports only the built-in demo and shared public assets into a fresh directory', async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'tc-pages-'));
    t.after(() => rm(cwd, { force:true, recursive:true }));
    await writeFile(join(cwd, 'usage.json'), 'never publish this');
    const script = fileURLToPath(new URL('../scripts/build-demo.mjs', import.meta.url));
    const build = () => execFileSync(process.execPath, [script, 'site'], {
        cwd, env:{ CODEX_HOME:cwd, HOME:cwd }, stdio:'pipe'
    });
    build();
    const site = join(cwd,'site');
    const files = ['.nojekyll', 'LICENSE', 'THIRD_PARTY.md', 'index.html', 'usage.json'];
    const assets = ['codex-pricing.js', 'codex-usage.js', 'dashboard-core.mjs', 'mobile-layout.mjs', 'brain-anatomy.mjs', 'codex-usage.css', 'mobile.css', 'local.css', 'mark.svg',
        'progress.js', 'brain.points.json', 'brain.surface.json', 'Inter-Regular.ttf', 'Inter-Bold.ttf', 'Inter-LICENSE.txt'];
    assert.deepEqual((await readdir(site)).sort(), [...files, ...assets].sort());
    for (const asset of assets) assert.deepEqual(await readFile(join(site,asset)), await readFile(new URL('../public/'+asset,import.meta.url)));
    assert.deepEqual(JSON.parse(await readFile(join(site,'usage.json'),'utf8')), JSON.parse(JSON.stringify({...demoUsage(), schemaVersion:1, version})));
    const html = await readFile(join(site,'index.html'),'utf8');
    assert.match(html, /data-hosted-demo/);
    assert.match(html, /annual token total and mix reflect aggregate usage/);
    assert.match(html, /Content-Security-Policy/);
    assert.match(html, /run TokenCortex locally/);
    assert.match(html, /<meta name="color-scheme" content="dark">/);
    assert.match(html, /<meta name="theme-color" content="#050506">/);
    assert.match(html, /<title>TokenCortex · Demo<\/title>/);
    assert.doesNotMatch(html, /Counting local files|Reading local activity|Show detected sources|local Codex sessions/);
    assert.throws(build, /EEXIST/);
});

test('demo assembly progresses for five seconds and only finishes with data', async () => {
    const source = await readFile(new URL('../public/codex-usage.js', import.meta.url), 'utf8');
    const preview = source.match(/^    function demoPreview\(status\)[\s\S]*?^    }/m)[0];
    let frame;
    const play = new Function('requestAnimationFrame', 'cancelAnimationFrame', 'reduced',
        preview + '\nreturn demoPreview;')(next => frame = next, id => {
            assert.equal(id, frame);
            frame = null;
        }, {matches:false});
    const meter = {}, percent = {};
    const status = {dataset:{}, querySelector:name => name === '[data-assembly-meter]' ? meter : percent};
    const run = play(status);
    let done = false;
    const ready = run.ready().then(() => { done = true; });
    frame(300);
    assert.equal(meter.value, 0);
    frame(2750);
    assert.equal(meter.value, .5);
    assert.equal(percent.textContent, '50%');
    assert.equal(status.dataset.fraction, '0.5');
    frame(5200);
    assert.equal(meter.value, 1);
    await Promise.resolve();
    assert.equal(done, false);
    frame(5300);
    await ready;
    run.stop();
    assert.equal(frame, null);

    const slow = play(status);
    frame(100);
    frame(6500);
    assert.ok(meter.value > .9 && meter.value < 1);
    const late = slow.ready();
    frame(6517);
    await late;
    assert.equal(meter.value, 1);
    slow.stop();
    const failed = play(status);
    frame(0);
    failed.stop();
    assert.equal(frame, null);
});


test('reduced motion and fast local scans can open without waiting for a mesh', async () => {
    const source = await readFile(new URL('../public/codex-usage.js', import.meta.url), 'utf8');
    const start = source.match(/^    function startAssembly\(\)[\s\S]*?^    }/m)[0];
    for (const [demo, reduced] of [[true, true], [false, false]]) {
        const document = {querySelector:() => ({querySelector:() => ({})})};
        const build = new Function('document', 'get', 'demoAssembly', 'reduced', 'setTimeout', 'clearTimeout',
            start + '\nreturn startAssembly;');
        let timer;
        const begin = build(document, () => ({}), demo, {matches:reduced},
            fn => timer = fn, id => { if (id === timer) timer = null; });
        const finish = begin();
        assert.equal(!!timer, !demo);
        await finish(true);
        assert.ok(!timer);
    }
});

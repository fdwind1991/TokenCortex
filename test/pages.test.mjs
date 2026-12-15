import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoUsage } from '../lib/demo.mjs';

const {version} = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const assets = ['codex-pricing.js', 'codex-usage.js', 'dashboard-core.mjs', 'mobile-layout.mjs', 'brain-anatomy.mjs', 'brain-projection.mjs', 'brain-camera.mjs', 'brain-fibres.mjs', 'brain-network-fibres.mjs', 'brain-impact.mjs', 'brain-view.css', 'brain-cortex.mjs', 'brain.cortex.json', 'brain.cortex.bin', 'codex-usage.css', 'mobile.css', 'local.css', 'mark.svg',
    'progress.js', 'brain.points.json', 'brain.surface.json', 'Inter-Regular.ttf', 'Inter-Bold.ttf', 'Inter-LICENSE.txt'];
const script = fileURLToPath(new URL('../scripts/build-demo.mjs', import.meta.url));
const build = (cwd, output, entry = script) => execFileSync(process.execPath, [entry, output], {cwd, stdio:'pipe'});

async function cohort(site) {
    assert.deepEqual((await readdir(site)).sort(), ['.nojekyll', 'LICENSE', 'THIRD_PARTY.md', 'assets', 'index.html']);
    const folders = await readdir(join(site, 'assets'));
    assert.equal(folders.length, 1);
    assert.match(folders[0], /^[a-f0-9]{64}$/);
    const prefix = 'assets/' + folders[0] + '/';
    const directory = join(site, prefix);
    assert.deepEqual((await readdir(directory)).sort(), [...assets, 'usage.json'].sort());
    return {prefix, directory};
}

async function snapshot(directory, prefix = '') {
    const files = {};
    const entries = (await readdir(directory, {withFileTypes:true})).sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
        const path = join(directory, entry.name);
        const name = prefix + entry.name;
        if (entry.isDirectory()) Object.assign(files, await snapshot(path, name + '/'));
        else files[name] = await readFile(path);
    }
    return files;
}

test('Pages exports only the built-in demo and shared public assets into a fresh directory', async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'tc-pages-'));
    t.after(() => rm(cwd, { force:true, recursive:true }));
    await writeFile(join(cwd, 'usage.json'), 'never publish this');
    build(cwd, 'site');
    const site = join(cwd,'site');
    const {prefix, directory} = await cohort(site);
    for (const asset of assets) assert.deepEqual(await readFile(join(directory,asset)), await readFile(new URL('../public/'+asset,import.meta.url)));
    assert.deepEqual(JSON.parse(await readFile(join(directory,'usage.json'),'utf8')), JSON.parse(JSON.stringify({...demoUsage(), schemaVersion:1, version})));
    const html = await readFile(join(site,'index.html'),'utf8');
    assert.match(html, /data-hosted-demo/);
    assert.match(html, /annual token total and mix reflect aggregate usage/);
    assert.match(html, /Content-Security-Policy/);
    assert.match(html, /run TokenCortex locally/);
    assert.match(html, /<meta name="color-scheme" content="dark">/);
    assert.match(html, /<meta name="theme-color" content="#050506">/);
    assert.match(html, /<title>TokenCortex · Demo<\/title>/);
    assert.doesNotMatch(html, /Counting local files|Reading local activity|Show detected sources|local Codex sessions/);

    // Resolve the exported references as a browser would on a Pages subpath.
    // Entry URLs alone are insufficient: nested modules, fonts and JSON must
    // resolve inside this same cohort without rewriting their source bytes.
    const base = new URL('https://tokencortex.invalid/demo/');
    async function resolves(reference, parent = new URL('index.html', base)) {
        const resolved = new URL(reference, parent);
        assert.equal(resolved.origin, base.origin);
        assert.ok(resolved.pathname.startsWith(base.pathname + prefix), reference + ' escaped the release directory');
        const relative = resolved.pathname.slice(base.pathname.length);
        const bytes = await readFile(join(site, relative));
        assert.ok(bytes.length > 0);
        return resolved;
    }
    const entries = [...html.matchAll(/<(?:script|link|img)\b[^>]*\b(?:src|href)=(['"])([^'"]+)\1/g)];
    const references = entries.map(([, , reference]) => reference);
    for (const name of ['mark.svg', 'local.css', 'codex-usage.css', 'mobile.css', 'progress.js', 'codex-pricing.js', 'codex-usage.js']) {
        assert.ok(references.includes(prefix + name), name + ' must use the release directory');
    }
    for (const reference of references) await resolves(reference);
    const requests = new Set();
    for (const name of assets.filter(name => /\.(?:m?js|css)$/.test(name))) {
        const source = await readFile(join(directory, name), 'utf8');
        const parent = new URL(prefix + name, base);
        for (const [, , reference] of source.matchAll(/\b(?:from\s*|import\s*\(\s*)(['"])(\.[^'"]+)\1/g)) await resolves(reference, parent);
        for (const [, , reference] of source.matchAll(/new URL\((['"])([^'"]+)\1,\s*import\.meta\.url\)/g)) {
            const resolved = await resolves(reference, parent);
            requests.add(resolved.pathname.split('/').at(-1));
        }
        if (name.endsWith('.css')) for (const [, , reference] of source.matchAll(/url\(\s*(['"]?)([^'"\s)]+)\1\s*\)/g)) await resolves(reference, parent);
    }
    assert.deepEqual([...requests].sort(), ['brain.cortex.bin', 'brain.cortex.json', 'brain.points.json', 'brain.surface.json', 'usage.json']);

    const notices = await readFile(join(site, 'THIRD_PARTY.md'), 'utf8');
    for (const path of ['docs/network.png', 'docs/brain-preview.jpg', 'scripts/prepare-brain-surface.py']) {
        assert.ok(notices.includes('](https://github.com/fdwind1991/TokenCortex/blob/main/' + path + ')'));
    }
    assert.doesNotMatch(notices, /\]\((?:public|docs|scripts)\//);
    for (const [, reference] of notices.matchAll(/\]\((assets\/[^)]+)\)/g)) await resolves(reference);
    assert.equal(await readFile(join(cwd, 'usage.json'), 'utf8'), 'never publish this');
    const before = await snapshot(site);
    assert.throws(() => build(cwd, 'site'), /EEXIST/);
    assert.deepEqual(await snapshot(site), before, 'A refused overlay must leave every exported byte intact');
});

test('one asset change creates a new complete cohort without modifying an existing export', async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'tc-pages-cohort-'));
    t.after(() => rm(cwd, {force:true, recursive:true}));
    const fixture = join(cwd, 'source');
    const files = ['package.json', 'LICENSE', 'THIRD_PARTY.md', 'scripts/build-demo.mjs', 'lib/demo.mjs', 'lib/demo-page.mjs',
        'public/index.html', ...assets.map(name => 'public/' + name)];
    for (const file of files) {
        const target = join(fixture, file);
        await mkdir(dirname(target), {recursive:true});
        await copyFile(new URL('../' + file, import.meta.url), target);
    }
    const entry = join(fixture, 'scripts', 'build-demo.mjs');
    build(cwd, 'first', entry);
    build(cwd, 'repeat', entry);
    const first = join(cwd, 'first');
    const original = await snapshot(first);
    assert.deepEqual(await snapshot(join(cwd, 'repeat')), original, 'The same inputs must give identical URLs and bytes');
    const previous = await cohort(first);

    const stylesheet = join(fixture, 'public', 'mobile.css');
    const updated = (await readFile(stylesheet, 'utf8')) + '\n/* Cache cohort regression fixture. */\n';
    await writeFile(stylesheet, updated);
    build(cwd, 'changed', entry);
    const changed = await cohort(join(cwd, 'changed'));
    assert.notEqual(changed.prefix, previous.prefix);
    assert.equal(await readFile(join(changed.directory, 'mobile.css'), 'utf8'), updated);
    assert.deepEqual(await readFile(join(changed.directory, 'codex-usage.js')), await readFile(join(previous.directory, 'codex-usage.js')));
    const html = await readFile(join(cwd, 'changed', 'index.html'), 'utf8');
    assert.ok(html.includes('src="' + changed.prefix + 'codex-usage.js"'), 'Unchanged entry modules must move with the changed stylesheet');
    assert.ok(!html.includes(previous.prefix));
    assert.throws(() => build(cwd, 'first', entry), /EEXIST/);
    assert.deepEqual(await snapshot(first), original, 'Building changed sources cannot overlay an earlier release');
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

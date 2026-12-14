import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoUsage } from '../lib/demo.mjs';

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
    const assets = ['codex-pricing.js', 'codex-usage.js', 'codex-usage.css', 'local.css', 'mark.svg',
        'progress.js', 'brain.points.json', 'Inter-Regular.ttf', 'Inter-Bold.ttf', 'Inter-LICENSE.txt'];
    assert.deepEqual((await readdir(site)).sort(), [...files, ...assets].sort());
    for (const asset of assets) assert.deepEqual(await readFile(join(site,asset)), await readFile(new URL('../public/'+asset,import.meta.url)));
    assert.deepEqual(JSON.parse(await readFile(join(site,'usage.json'),'utf8')), JSON.parse(JSON.stringify(demoUsage())));
    const html = await readFile(join(site,'index.html'),'utf8');
    assert.match(html, /data-hosted-demo/);
    assert.match(html, /<meta name="color-scheme" content="dark">/);
    assert.match(html, /<meta name="theme-color" content="#050506">/);
    assert.match(html, /<title>TokenCortex · Demo<\/title>/);
    assert.doesNotMatch(html, /Counting local files|Reading local activity|Show detected sources|local Codex sessions/);
    assert.throws(build, /EEXIST/);
});

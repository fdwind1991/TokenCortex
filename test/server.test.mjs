import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { readFile } from 'node:fs/promises';
import { serve } from '../lib/server.mjs';
import { demoUsage } from '../lib/demo.mjs';

const {version} = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

function get(url, headers = {}) {
    return new Promise((resolve, reject) => {
        request(url, {headers}, response => {
            response.resume();
            resolve(response.statusCode);
        }).on('error', reject).end();
    });
}

test('loopback, per-run address, fixed files, no cross-site reads', async t => {
    const {url, close} = await serve({load: () => null});
    t.after(close);
    assert.equal(new URL(url).hostname, '127.0.0.1');
    assert.equal(await get(new URL('/', url)), 404);
    assert.equal(await get(url + 'usage.json', {Host:'invalid.example'}), 403);
    assert.equal(await get(url + 'usage.json', {Origin:'https://invalid.example'}), 403);
    assert.equal(await get(url + 'usage.json', {'Sec-Fetch-Site':'cross-site'}), 403);
    assert.equal(await get(url + 'package.json'), 404);
    assert.equal(await get(url + 'lib/usage.mjs'), 404);
    assert.equal((await fetch(url, {method:'POST'})).status, 405);
    const response = await fetch(url + 'usage.json');
    assert.equal(await response.json(), null);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.has('access-control-allow-origin'), false);
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.match(response.headers.get('content-security-policy'), /connect-src 'self'/);
    assert.doesNotMatch(await (await fetch(url)).text(), /TokenCortex · Demo/);
});

test('both local entry points declare the dark palette before loading styles', async t => {
    for (const demo of [false, true]) {
        const app = await serve({demo, load:demo ? demoUsage : () => null});
        t.after(app.close);
        const html = await (await fetch(app.url)).text();
        const head = html.split('<link rel="stylesheet"')[0];
        assert.equal(head.includes('data-hosted-demo'), demo);
        assert.equal(html.includes('Loading the demo'), demo);
        assert.equal(html.includes('annual token total and mix reflect aggregate usage'), demo);
        assert.equal(html.includes('This view uses only local Codex sessions'), !demo);
        assert.equal(html.includes('without --demo'), demo);
        assert.equal(html.includes('A year of synthetic activity'), demo);
        assert.equal(html.includes('Counting local files…'), !demo);
        assert.match(head, /<meta name="color-scheme" content="dark">/);
        assert.match(head, /<meta name="theme-color" content="#050506">/);
        const css = await (await fetch(app.url + 'local.css')).text();
        assert.match(css, /:root\s*\{\s*color-scheme:\s*dark;/);
        assert.match(css, /--bg:\s*#050506;/);
        assert.doesNotMatch(css, /prefers-color-scheme|light-dark\(/);
    }
});

test('busy port falls back, demo includes all assets and closes', async t => {
    const first = await serve({load: () => null});
    t.after(first.close);
    const second = await serve({port:Number(new URL(first.url).port),demo:true,load:demoUsage});
    t.after(second.close);
    assert.notEqual(new URL(first.url).port, new URL(second.url).port);
    const page = await (await fetch(second.url)).text();
    assert.match(page, /TokenCortex · Demo/);
    assert.match(page, /github:fdwind1991\/TokenCortex --data/);
    const data = await (await fetch(second.url + 'usage.json')).json();
    assert.deepEqual(data, {...demoUsage(), schemaVersion:1, version});
    for (const asset of ['mark.svg', 'local.css', 'progress.js', 'codex-usage.css', 'mobile.css', 'codex-usage.js', 'dashboard-core.mjs', 'mobile-layout.mjs', 'brain-anatomy.mjs', 'brain-projection.mjs', 'brain-camera.mjs', 'brain-fibres.mjs', 'brain-network-fibres.mjs', 'brain-impact.mjs', 'brain-view.css', 'brain-cortex.mjs', 'brain.cortex.json', 'brain.cortex.bin', 'codex-pricing.js',
        'Inter-Bold.ttf', 'Inter-Regular.ttf', 'brain.points.json', 'brain.surface.json']) {
        const response = await fetch(second.url + asset);
        assert.equal(response.status,200,asset);
        if (asset.endsWith('.mjs')) assert.equal(response.headers.get('content-type'),'text/javascript',asset);
        if (asset.endsWith('.json')) assert.equal(response.headers.get('content-type'),'application/json',asset);
        const body = Buffer.from(await response.arrayBuffer());
        if (asset==='brain-anatomy.mjs' || asset==='brain.surface.json') {
            assert.deepEqual(body,await readFile(new URL('../public/'+asset,import.meta.url)));
        }
    }
});

test('concurrent clients share the scan and progress only reports file counts', async t => {
    let calls = 0, release;
    const pending = new Promise(resolve => { release = resolve; });
    const app = await serve({load: async report => { calls++; report(1, 2); return pending; }});
    t.after(app.close);
    const one = fetch(app.url + 'usage.json');
    const two = fetch(app.url + 'usage.json');
    for (let i=0; i<20 && !calls; i++) await new Promise(resolve => setTimeout(resolve,10));
    const progress = await (await fetch(app.url + 'progress.json')).json();
    release(null);
    await Promise.all([one, two]);
    assert.deepEqual(progress, {done:1, total:2});
    assert.equal(calls, 1);
});

test('only configured source datasets are served, with no silent substitution', async t => {
    const app = await serve({loadSources: () => ({claude:{tokens:32},ollama:{tokens:14}})});
    t.after(app.close);
    const read = async key => (await fetch(app.url + key)).json();
    assert.equal(await get(app.url + '?source=claude'),200);
    assert.equal(await get(app.url + '?source=unknown'),404);
    assert.equal(await get(app.url + 'usage-unknown.json'),404);
    assert.equal(await get(app.url + 'usage-claude.json',{Origin:'https://invalid.example'}),403);
    assert.deepEqual(await read('usage.json'),{tokens:32});
    assert.deepEqual(await read('usage-ollama.json'),{tokens:14});
    assert.equal(await read('usage-codex.json'),null);
});

test('switching data sources reuses the loaded snapshot until explicit reload', async t => {
    let calls = 0;
    const app = await serve({loadSources: () => ({codex:{tokens:++calls},claude:{tokens:calls*3}})});
    t.after(app.close);
    const read = async key => (await fetch(app.url + key)).json();
    assert.equal(await get(app.url + 'usage-claude.json?current'),404);
    assert.deepEqual(await read('usage.json'),{tokens:1});
    assert.deepEqual(await read('usage-claude.json?current'),{tokens:3});
    assert.equal(await read('usage-ollama.json?current'),null);
    assert.equal(calls,1);
    assert.deepEqual(await read('usage-codex.json'),{tokens:2});
    assert.deepEqual(await read('usage-claude.json?current'),{tokens:6});
});

test('the local app starts in All models and keeps its source picker inside Filters', async t => {
    const app = await serve({loadSources: () => ({})});
    t.after(app.close);
    const html = await (await fetch(app.url)).text();
    assert.match(html, /data-standalone data-source="usage-all\.json"/);
    assert.equal((html.match(/<nav data-sources/g) ?? []).length, 1);
    assert.match(html, /data-pane="filters"[^>]*>\s*<section data-source-picker[^>]*>\s*<h3[^>]*>Sources<\/h3>\s*<nav data-sources/);
    assert.equal(await (await fetch(app.url+'usage-all.json')).json(), null);
    const demo = await serve({demo:true,load:demoUsage});
    t.after(demo.close);
    assert.doesNotMatch(await (await fetch(demo.url)).text(), /data-source="usage-all\.json"/);
});

test('all-models view uses the current scan, distinct namespaces and local logo', async t => {
    const date='2026-03-19';
    const make=source=>({source,date,tokens:22,days:{[date]:{tokens:22,models:{common:[10,5,6,1,0,0]}}}});
    let calls=0;
    const app=await serve({loadSources:()=>{calls++;return {codex:make('codex'),claude:make('claude')};}});
    t.after(app.close);
    assert.equal(await get(app.url+'?source=all'),200);
    assert.equal(await get(app.url+'usage-all.json',{Origin:'https://invalid.example'}),403);
    const mark=await fetch(app.url+'mark.svg');
    assert.equal(mark.headers.get('content-type'),'image/svg+xml');
    assert.doesNotMatch(await mark.text(),/<script|href=|onload=/i);
    const first=await (await fetch(app.url+'usage.json')).json();
    assert.equal(first.source,'codex');
    assert.equal(first.combined.tokens,44);
    const combined=await (await fetch(app.url+'usage-all.json?current')).json();
    assert.equal(calls,1);
    assert.equal(combined.source,'all');
    assert.equal(combined.days[date].tokens,44);
    assert.deepEqual(Object.keys(combined.days[date].models),['codex:common','claude:common']);
});

test('a saved combined view can reopen when only one chosen provider is still present', async t => {
    const single={source:'claude',tokens:8,date:'2026-03-19',days:{}};
    const app=await serve({loadSources:()=>({claude:single})});
    t.after(app.close);
    assert.deepEqual(await (await fetch(app.url+'usage-all.json')).json(),single);
    assert.equal(await (await fetch(app.url+'usage-ollama.json')).json(),null);
});

const diagnostics = (parseErrors = 0) => ({parseErrors, readErrors:0, oversizedRecords:0,
    unsupportedCompression:0, changedFiles:0, discoveryErrors:0});

test('scan metadata preserves failed providers beside healthy data and on source switches', async t => {
    const date = '2026-12-14';
    const sources = [
        {id:'codex', roots:1, files:1, tokens:22, partial:false, date, status:'ready', diagnostics:diagnostics()},
        {id:'claude', roots:1, files:1, tokens:null, partial:true, date:null, status:'error', diagnostics:diagnostics(1)}
    ];
    let calls = 0;
    const app = await serve({loadSources:() => {
        calls++;
        return {schemaVersion:1, sources, data:{codex:{source:'codex', date, tokens:22, partial:false,
            days:{[date]:{tokens:22, models:{common:[10,5,6,1,0,0]}}}}}};
    }});
    t.after(app.close);
    const read = async key => (await fetch(app.url + key)).json();
    const all = await read('usage-all.json');
    assert.equal(all.tokens,22);
    assert.equal(all.partial,true);
    assert.equal(all.version,version);
    assert.equal(all.schemaVersion,1);
    assert.equal(new Date(all.scannedAt).toISOString(),all.scannedAt);
    assert.deepEqual(all.sources,sources);
    const failed = await read('usage-claude.json?current');
    assert.deepEqual(failed,{source:'claude', schemaVersion:1, version, scannedAt:all.scannedAt, sources, unavailable:true});
    const codex = await read('usage-codex.json?current');
    assert.equal(codex.tokens,22);
    assert.equal(codex.partial,false);
    assert.equal(codex.scannedAt,all.scannedAt);
    assert.deepEqual(codex.sources,sources);
    assert.equal(calls,1);
    await read('usage-all.json');
    assert.equal(calls,2);
});

test('an entirely unusable scan exposes diagnostic counts without inventing zero tokens', async t => {
    const sources = [{id:'claude', roots:1, files:1, tokens:null, partial:true, date:null,
        status:'error', diagnostics:diagnostics(2)}];
    const app = await serve({loadSources:() => ({schemaVersion:1, sources, data:{}})});
    t.after(app.close);
    const data = await (await fetch(app.url+'usage-all.json')).json();
    assert.equal(data.unavailable,true);
    assert.equal(data.source,'all');
    assert.equal(data.version,version);
    assert.deepEqual(data.sources,sources);
    assert.equal('tokens' in data,false);
    assert.equal('days' in data,false);
});

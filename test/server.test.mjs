import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { serve } from '../lib/server.mjs';
import { demoUsage } from '../lib/demo.mjs';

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
    assert.deepEqual(data, demoUsage());
    for (const asset of ['local.css', 'progress.js', 'codex-usage.css', 'codex-usage.js', 'codex-pricing.js',
        'Inter-Bold.ttf', 'Inter-Regular.ttf', 'brain.points.json']) {
        assert.equal(await get(second.url + asset), 200);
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

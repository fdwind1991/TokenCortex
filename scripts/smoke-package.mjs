#!/usr/bin/env node
// Check the distributable from outside the checkout, using synthetic activity only.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { zstdCompressSync } from 'node:zlib';
import { checkExit, environmentMetadata, packageMetadata, repositoryRoot, requireSuccess,
    runNpm, sandbox, startCli, stopCli, writeReport } from './check-support.mjs';

const assets = ['', 'mark.svg', 'progress.js', 'local.css', 'codex-usage.css', 'mobile.css', 'codex-usage.js',
    'dashboard-core.mjs', 'mobile-layout.mjs', 'brain-anatomy.mjs', 'brain-projection.mjs', 'brain-camera.mjs', 'brain-fibres.mjs', 'brain-network-fibres.mjs', 'brain-impact.mjs', 'brain-view.css', 'brain-cortex.mjs', 'brain.cortex.json', 'brain.cortex.bin', 'codex-pricing.js', 'brain.points.json',
    'brain.surface.json', 'Inter-Regular.ttf', 'Inter-Bold.ttf'];
const get = (url,options={}) => fetch(url,{...options,signal:AbortSignal.timeout(10000)});
const rawStatus = (url,headers) => new Promise((resolve,reject)=>{
    const req = request(url,{headers},response=>{response.resume();resolve(response.statusCode);});
    req.setTimeout(10000,()=>req.destroy(new Error('HTTP boundary check timed out')));
    req.once('error',reject);
    req.end();
});

export async function smokePackage({root = repositoryRoot} = {}) {
    const started = performance.now();
    const metadata = await packageMetadata(root);
    const isolated = await sandbox('tokencortex-package-');
    const checks = [];
    const active = [];
    const run = async (label,args,cwd=root) => {
        const result = requireSuccess(await runNpm(args,{cwd,env:isolated.env}),label);
        checks.push({name:label,status:'passed',durationMs:result.durationMs});
        return result;
    };
    try {
        const packed = await run('pack',['pack','--json','--ignore-scripts','--pack-destination',isolated.root]);
        const [manifest] = JSON.parse(packed.stdout);
        assert.equal(manifest.name,metadata.name);
        assert.equal(manifest.version,metadata.version);
        assert.ok(manifest.files.some(file=>file.path==='bin/tokencortex.mjs'));
        for (const asset of ['dashboard-core.mjs','brain-anatomy.mjs','brain.surface.json']) {
            assert.ok(manifest.files.some(file=>file.path==='public/'+asset),'Packed artifact must contain '+asset);
        }
        assert.ok(manifest.files.every(file=>!/(?:^|\/)(?:sessions|archived_sessions|node_modules)\//.test(file.path)));
        const archive = join(isolated.root,manifest.filename);
        const install = join(isolated.root,'installed package with spaces');
        await mkdir(install);
        await writeFile(join(install,'package.json'),JSON.stringify({name:'tokencortex-package-check',private:true}));
        await run('install-packed-artifact',['install','--offline','--ignore-scripts','--no-audit','--no-fund',
            '--no-package-lock','--no-save',archive],install);
        const help = await run('npm-exec-help',['exec','--offline','--yes','--','tokencortex','--help'],install);
        assert.match(help.stdout,/CODEX_HOME/);
        const version = await run('npm-exec-version',['exec','--offline','--yes','--','tokencortex','--version'],install);
        assert.equal(version.stdout.trim(),metadata.version);
        const entry = join(install,'node_modules',metadata.name,'bin','tokencortex.mjs');
        const sessions = join(isolated.env.CODEX_HOME,'sessions');
        await mkdir(sessions);
        const timestamp = '2026-01-03T08:00:00Z';
        const rows = [
            {timestamp,type:'session_meta',payload:{id:'package-check-session',cwd:'/synthetic/private/PackageFixture'}},
            {timestamp,type:'event_msg',payload:{type:'token_count',info:{total_token_usage:{total_tokens:300}}}},
        ];
        await writeFile(join(sessions,'fixture.jsonl.zst'),zstdCompressSync(rows.map(row=>JSON.stringify(row)+'\n').join('')));
        const start = async args => {
            const app = await startCli(entry,args,{env:isolated.env,cwd:install});
            active.push(app);
            return app;
        };
        const app = await start(['--source','codex','--anonymous']);
        const response = await get(app.url+'usage.json');
        assert.equal(response.status,200);
        const data = await response.json();
        assert.equal(data.tokens,300);
        assert.equal(data.version,metadata.version);
        assert.equal(data.schemaVersion,1);
        assert.doesNotMatch(JSON.stringify(data),/PackageFixture|synthetic\/private|package-check-session/);
        for (const asset of assets) {
            const response = await get(app.url+asset);
            assert.equal(response.status,200,asset || 'index.html');
            if (asset.endsWith('.mjs')) assert.equal(response.headers.get('content-type'),'text/javascript',asset);
            if (asset.endsWith('.json')) assert.equal(response.headers.get('content-type'),'application/json',asset);
            assert.ok((await response.arrayBuffer()).byteLength,asset || 'index.html');
        }
        checks.push({name:'installed-cli-source-and-assets',status:'passed',tokens:data.tokens,assets:assets.length});
        assert.equal((await get(new URL('/',app.url))).status,404);
        assert.equal((await get(app.url+'package.json')).status,404);
        assert.equal((await get(app.url+'../package.json')).status,404);
        assert.equal(await rawStatus(app.url+'usage.json',{Origin:'https://invalid.example'}),403);
        assert.equal(await rawStatus(app.url+'usage.json',{Host:'invalid.example'}),403);
        assert.equal(await rawStatus(app.url+'usage.json',{'Sec-Fetch-Site':'cross-site'}),403);
        assert.equal((await get(app.url,{method:'POST'})).status,405);
        assert.equal(response.headers.get('cache-control'),'no-store');
        assert.equal(response.headers.get('referrer-policy'),'no-referrer');
        assert.equal(response.headers.has('access-control-allow-origin'),false);
        assert.match(response.headers.get('content-security-policy'),/connect-src 'self'/);
        checks.push({name:'installed-server-boundaries',status:'passed'});
        const port = new URL(app.url).port;
        const busy = await start(['--demo','--port',port]);
        assert.notEqual(new URL(busy.url).port,port);
        const demo = await (await get(busy.url+'usage.json')).json();
        assert.ok(demo.tokens>300);
        assert.equal(Object.keys(demo.days).length,365);
        checkExit(await stopCli(busy));
        const termination = checkExit(await stopCli(app));
        await assert.rejects(get(app.url));
        const restarted = await start(['--source','codex','--port',port]);
        assert.equal(new URL(restarted.url).port,port);
        assert.notEqual(restarted.url,app.url);
        assert.equal((await (await get(restarted.url+'usage.json')).json()).tokens,300);
        checkExit(await stopCli(restarted));
        checks.push({name:'busy-port-termination-restart',status:'passed',termination});
        return {schemaVersion:1,status:'passed',package:metadata.name,version:metadata.version,
            environment:environmentMetadata(),checkedAt:new Date().toISOString(),syntheticOnly:true,
            distribution:{files:manifest.entryCount,packedBytes:manifest.size,unpackedBytes:manifest.unpackedSize},
            checks,durationMs:Math.round((performance.now()-started)*100)/100,
            limits:['Local packed artifact; GitHub download transport is not exercised.',
                'Windows process termination is not evidence of console Ctrl+C handling.']};
    } finally {
        await Promise.all(active.map(app=>stopCli(app).catch(()=>{})));
        await isolated.close();
    }
}

async function main() {
    const {values} = parseArgs({options:{report:{type:'string'},help:{type:'boolean',short:'h'}}});
    if (values.help) return console.log('Usage: node scripts/smoke-package.mjs [--report artifacts/package-smoke.json]\nChecks a local npm package using only synthetic activity. No GitHub Actions or registry access.');
    const path = resolve(values.report || 'artifacts/package-smoke.json');
    try {
        const report = await smokePackage();
        await writeReport(path,report);
        console.log(`Package smoke passed on ${report.environment.platform} ${report.environment.node}. Report: ${path}`);
    } catch (error) {
        await writeReport(path,{schemaVersion:1,status:'failed',environment:environmentMetadata(),checkedAt:new Date().toISOString(),error:error.message});
        console.error('Package smoke failed:',error.message);
        process.exitCode = 1;
    }
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) await main();

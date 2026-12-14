#!/usr/bin/env node
// Synthetic parser/cache benchmark. Timing and memory are observations, not pass thresholds.
import assert from 'node:assert/strict';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { readUsage } from '../lib/usage.mjs';
import { environmentMetadata, packageMetadata, sandbox, writeReport } from './check-support.mjs';

const {values} = parseArgs({options:{files:{type:'string'},append:{type:'string'},report:{type:'string'},help:{type:'boolean',short:'h'}}});
if (values.help) {
    console.log('Usage: node scripts/benchmark.mjs [--files 1000] [--append 100] [--report artifacts/benchmark.json]\n--files accepts 1–50000; useful sizes are 1000, 12000 and 50000.\nMeasures an empty parser cache, a warm rescan and a rescan after appending to existing files.\nOnly synthetic data is generated; operating-system file caches are not cleared.');
} else {
    const files = Number(values.files ?? 1000);
    const appended = Number(values.append ?? Math.min(files,100));
    if (!/^\d+$/.test(values.files ?? '1000') || !Number.isInteger(files) || files<1 || files>50000)
        throw new Error('--files must be an integer between 1 and 50000.');
    if (!/^\d+$/.test(values.append ?? String(appended)) || !Number.isInteger(appended) || appended<1 || appended>files)
        throw new Error('--append must be an integer between 1 and --files.');
    const path = resolve(values.report || 'artifacts/benchmark.json');
    const metadata = await packageMetadata();
    const isolated = await sandbox('tokencortex-benchmark-');
    const home = isolated.env.CODEX_HOME;
    const sessions = join(home,'sessions');
    const stamp = index => new Date(Date.UTC(2026,0,3,8)+index*1000).toISOString();
    const filename = index => join(sessions,`sample-${String(index).padStart(6,'0')}.jsonl`);
    const count = (index,total) => ({timestamp:stamp(index),type:'event_msg',payload:{type:'token_count',
        info:{total_token_usage:{total_tokens:total,input_tokens:total*.8,output_tokens:total*.2}}}});
    const serialize = rows => rows.map(row=>JSON.stringify(row)+'\n').join('');
    const report = {schemaVersion:1,status:'running',version:metadata.version,
        environment:environmentMetadata(),checkedAt:new Date().toISOString(),syntheticOnly:true,
        fixture:{files,appendedFiles:appended,initialTokensPerFile:100,addedTokensPerChangedFile:50,bytes:0},
        measurements:[],notes:[
            'Cold means an empty TokenCortex parser cache; filesystem caches are not cleared.',
            'Warm rescans still enumerate and stat files. The parser cache is bounded at 12000 files per provider.',
            'RSS peaks are sampled every 25 ms and at scan boundaries; no forced garbage collection is used.',
            'Elapsed time and memory are observations for this host, not machine-dependent test assertions.'
        ]};
    async function batch(total,operation) {
        for (let start=0;start<total;start+=32) await Promise.all(
            Array.from({length:Math.min(32,total-start)},(_,offset)=>operation(start+offset)));
    }
    async function measure(stage,expectedTokens) {
        let processed = 0;
        const before = process.memoryUsage();
        let sampledPeakRssBytes = before.rss;
        const sample = () => {sampledPeakRssBytes=Math.max(sampledPeakRssBytes,process.memoryUsage().rss);};
        const timer = setInterval(sample,25);
        const start = performance.now();
        let data;
        try { data = await readUsage(home,done=>{processed=done;}); }
        finally { clearInterval(timer);sample(); }
        const durationMs = performance.now()-start;
        const after = process.memoryUsage();
        assert.equal(data.tokens,expectedTokens,`${stage}: incorrect synthetic total`);
        assert.equal(data.partial,false,`${stage}: incomplete synthetic scan`);
        assert.equal(processed,files,`${stage}: incomplete inventory`);
        const measurement = {stage,durationMs:Math.round(durationMs*100)/100,
            filesPerSecond:Math.round(files/(durationMs/1000)),filesProcessed:processed,tokens:data.tokens,
            memory:{rssBeforeBytes:before.rss,rssAfterBytes:after.rss,sampledPeakRssBytes,
                heapUsedBeforeBytes:before.heapUsed,heapUsedAfterBytes:after.heapUsed}};
        report.measurements.push(measurement);
        console.log(`${stage}: ${measurement.durationMs} ms; ${measurement.filesPerSecond} files/s; sampled RSS ${(sampledPeakRssBytes/1048576).toFixed(1)} MiB`);
    }
    try {
        await mkdir(sessions);
        await batch(files,async index=>{
            const text = serialize([
                {timestamp:stamp(index),type:'session_meta',payload:{id:`synthetic-benchmark-${index}`,source:'cli',cwd:`/synthetic/benchmark/Project-${index%20}`}},
                {timestamp:stamp(index),type:'turn_context',payload:{model:'gpt-5.5'}},
                count(index,100)
            ]);
            report.fixture.bytes += Buffer.byteLength(text);
            await writeFile(filename(index),text);
        });
        await measure('cold',files*100);
        await measure('warm',files*100);
        await batch(appended,index=>appendFile(filename(index),serialize([count(files+index,150)])));
        await measure('appended',files*100+appended*50);
        report.status = 'passed';
    } catch (error) {
        report.status = 'failed';
        report.error = error.message;
        process.exitCode = 1;
        console.error('Benchmark failed:',error.message);
    } finally {
        try { await writeReport(path,report); }
        finally { await isolated.close(); }
    }
    console.log(`Benchmark report: ${path}`);
}

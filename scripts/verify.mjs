#!/usr/bin/env node
// Local release gate. It runs on the current host; it never creates an Actions workflow.
import { readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { browserSummary, environmentMetadata, nodeTestSummary, packageMetadata, repositoryRoot, run, runNpm, sandbox, writeReport } from './check-support.mjs';
import { smokePackage } from './smoke-package.mjs';

const {values} = parseArgs({options:{report:{type:'string'},browser:{type:'string'},'skip-browser':{type:'boolean'},help:{type:'boolean',short:'h'}}});
if (values.help) {
    console.log('Usage: node scripts/verify.mjs [--report artifacts/verification.json] [--browser chromium|webkit] [--skip-browser]\nRuns the Node suite, a packed installation smoke check, and browser journeys on this host.\nBoth browser projects run by default; --browser records an explicitly narrowed browser scope.\n--skip-browser explicitly records missing browser verification; it is not a full release pass.');
} else {
    if (values.browser && !['chromium','webkit'].includes(values.browser)) throw new Error('--browser must be chromium or webkit.');
    if (values.browser && values['skip-browser']) throw new Error('Choose --browser or --skip-browser.');
    const path = resolve(values.report || 'artifacts/verification.json');
    const metadata = await packageMetadata();
    const isolated = await sandbox('tokencortex-verify-');
    const started = performance.now();
    const report = {schemaVersion:1,version:metadata.version,environment:environmentMetadata(),
        startedAt:new Date().toISOString(),syntheticOnly:true,status:'running',
        browserProjects:values['skip-browser'] ? [] : values.browser ? [values.browser] : ['chromium','webkit'],checks:[]};
    const commandCheck = async (name,command,operation,summarize) => {
        const log = join(dirname(path),`verification-${name}.log`);
        try {
            console.log(`Checking ${name}…`);
            const result = await operation();
            await writeFile(log,result.stdout+'\n'+result.stderr);
            let passed = result.code===0 && !result.timedOut && !result.outputLimit;
            let summary;
            if (summarize) {
                try { summary = await summarize(result); }
                catch (error) { passed=false;summary={reportError:error.message}; }
                if (summary.unexpected>0 || summary.errors>0 || summary.fail>0 || summary.cancelled>0) passed=false;
            }
            const status = !passed ? 'failed' : summary?.skipped>0 || summary?.todo>0 ? 'passed_with_skips' : 'passed';
            report.checks.push({name,command,status,exitCode:result.code,
                signal:result.signal,timedOut:result.timedOut,durationMs:result.durationMs,log,...(summary ? {summary} : {})});
            console.log(`${name}: ${status}${summary?.skipped ? ` (${summary.skipped} skipped)` : ''}`);
            if (!passed) console.error((result.stderr || result.stdout).slice(-2000));
        } catch (error) {
            report.checks.push({name,command,status:'failed',error:error.message});
            console.error(`${name}: ${error.message}`);
        }
        await writeReport(path,report);
    };
    try {
        await writeReport(path,report);
        await commandCheck('node-tests','node --test --test-reporter=tap',()=>run(process.execPath,['--test','--test-reporter=tap'],{
            cwd:repositoryRoot,env:isolated.env,timeout:180000}),result=>nodeTestSummary(result.stdout));
        const packageReport = join(dirname(path),'package-smoke.json');
        try {
            console.log('Checking packed installation…');
            const result = await smokePackage();
            await writeReport(packageReport,result);
            report.checks.push({name:'package-smoke',status:'passed',durationMs:result.durationMs,report:packageReport});
            console.log('package-smoke: passed');
        } catch (error) {
            await writeReport(packageReport,{schemaVersion:1,status:'failed',version:metadata.version,
                environment:environmentMetadata(),checkedAt:new Date().toISOString(),error:error.message});
            report.checks.push({name:'package-smoke',status:'failed',report:packageReport,error:error.message});
            console.error('package-smoke:',error.message);
        }
        await writeReport(path,report);
        if (values['skip-browser']) {
            report.checks.push({name:'browser',status:'skipped',reason:'Explicit --skip-browser; browser journeys were not verified.'});
        } else {
            const args = ['run','test:browser',...(values.browser ? ['--','--project='+values.browser] : [])];
            const browserReport = join(repositoryRoot,'artifacts','browser-results.json');
            // A previous successful report cannot stand in for the current run.
            await rm(browserReport,{force:true});
            await commandCheck('browser','npm '+args.join(' '),()=>runNpm(args,{
                cwd:repositoryRoot,env:isolated.env,timeout:300000}),async()=>({
                    report:browserReport,...browserSummary(JSON.parse(await readFile(browserReport,'utf8')))
                }));
        }
        report.status = report.checks.some(check=>check.status==='failed') ? 'failed'
            : report.checks.some(check=>['skipped','passed_with_skips'].includes(check.status)) ? 'passed_with_skips' : 'passed';
        report.durationMs = Math.round((performance.now()-started)*100)/100;
        report.finishedAt = new Date().toISOString();
        await writeReport(path,report);
        console.log(`Verification: ${report.status}. Report: ${path}`);
        if (report.status==='failed') process.exitCode = 1;
    } finally { await isolated.close(); }
}

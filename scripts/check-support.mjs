// Shared by the local release checks. No shell command interpolation or user activity.
import { spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));

export function isolatedEnvironment(root, base = process.env) {
    // Keep platform necessities such as SystemRoot and PATH, but no inherited
    // provider homes, npm configuration, preload scripts or coverage destinations.
    const env = {...base};
    const overrides = {
        HOME:join(root,'home'), USERPROFILE:join(root,'home'),
        CODEX_HOME:join(root,'home','.codex'), CLAUDE_CONFIG_DIR:join(root,'home','.claude'),
        OLLAMA_HOME:join(root,'home','.ollama'),
        APPDATA:join(root,'home','AppData','Roaming'), LOCALAPPDATA:join(root,'home','AppData','Local'),
        XDG_CONFIG_HOME:join(root,'home','.config'), XDG_DATA_HOME:join(root,'home','.local','share'),
        XDG_CACHE_HOME:join(root,'home','.cache'), TMPDIR:join(root,'tmp'), TMP:join(root,'tmp'), TEMP:join(root,'tmp'),
        npm_config_cache:join(root,'npm-cache'), npm_config_userconfig:join(root,'npmrc'),
        npm_config_update_notifier:'false', npm_config_audit:'false', npm_config_fund:'false',
    };
    const names = new Set(Object.keys(overrides).map(key=>key.toLowerCase()));
    for (const key of Object.keys(env)) {
        if (names.has(key.toLowerCase()) || /^npm_config_/i.test(key) || /^node_(?:options|v8_coverage)$/i.test(key)) delete env[key];
    }
    // Reuse only installed browser binaries, never a browser profile or session.
    // Otherwise an isolated HOME would hide a normally installed Playwright.
    if (!env.PLAYWRIGHT_BROWSERS_PATH) {
        const home = base.HOME || base.USERPROFILE || homedir();
        const cache = process.platform === 'win32' ? (base.LOCALAPPDATA || join(home,'AppData','Local'))
            : process.platform === 'darwin' ? join(home,'Library','Caches') : (base.XDG_CACHE_HOME || join(home,'.cache'));
        env.PLAYWRIGHT_BROWSERS_PATH = join(cache,'ms-playwright');
    }
    return {...env,...overrides};
}

export async function sandbox(prefix = 'tokencortex-check-') {
    const root = await realpath(await mkdtemp(join(tmpdir(),prefix)));
    const env = isolatedEnvironment(root);
    const close = ()=>rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
    try {
        await Promise.all(['HOME','CODEX_HOME','CLAUDE_CONFIG_DIR','OLLAMA_HOME','APPDATA','LOCALAPPDATA',
            'XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','TMPDIR','npm_config_cache']
            .map(key=>mkdir(env[key],{recursive:true})));
        await writeFile(env.npm_config_userconfig,'');
        return {root,env,close};
    } catch (error) { await close().catch(()=>{});throw error; }
}

export async function writeReport(path, report) {
    await mkdir(dirname(resolve(path)),{recursive:true});
    await writeFile(path,JSON.stringify(report,null,2)+'\n');
}

export async function packageMetadata(root = repositoryRoot) {
    return JSON.parse(await readFile(join(root,'package.json'),'utf8'));
}

export function environmentMetadata() {
    return {platform:process.platform,arch:process.arch,node:process.version};
}

export function nodeTestSummary(tap) {
    const counts = {};
    // Only the final top-level TAP summary counts; nested subtest summaries
    // are indented, and diagnostic output can contain earlier summaries.
    for (const match of tap.matchAll(/^# (tests|pass|fail|skipped|cancelled|todo) (\d+)\r?$/gm)) {
        counts[match[1]] = Number(match[2]);
    }
    for (const key of ['tests','pass','fail','skipped']) {
        if (!Number.isSafeInteger(counts[key])) throw new Error('Missing or invalid Node TAP count: '+key);
    }
    for (const key of ['cancelled','todo']) {
        counts[key] ??= 0;
        if (!Number.isSafeInteger(counts[key])) throw new Error('Invalid Node TAP count: '+key);
    }
    return counts;
}

export function browserSummary(report) {
    const stats = report?.stats;
    const counts = {};
    for (const key of ['expected','unexpected','skipped','flaky']) {
        if (!Number.isSafeInteger(stats?.[key]) || stats[key]<0) throw new Error('Invalid browser report count: '+key);
        counts[key] = stats[key];
    }
    const skippedTests = [];
    function visit(suite,parents=[]) {
        const titles = [...parents,suite.title].filter(Boolean);
        for (const spec of suite.specs || []) {
            for (const test of spec.tests || []) {
                if (test.status!=='skipped' && !test.results?.some(result=>result.status==='skipped')) continue;
                const annotations = [...(test.annotations || []),...(test.results || []).flatMap(result=>result.annotations || [])];
                skippedTests.push({title:[...titles,spec.title].join(' › '),project:test.projectName || test.projectId,
                    reasons:[...new Set(annotations.filter(item=>item.type==='skip').map(item=>item.description).filter(Boolean))]});
            }
        }
        for (const child of suite.suites || []) visit(child,titles);
    }
    for (const suite of report.suites || []) visit(suite);
    return {...counts,errors:Array.isArray(report.errors) ? report.errors.length : 0,skippedTests};
}

async function npmCli(env) {
    const candidates = [];
    if (env.npm_execpath && basename(env.npm_execpath).toLowerCase() === 'npm-cli.js') candidates.push(env.npm_execpath);
    const path = Object.entries(env).find(([key])=>key.toLowerCase()==='path')?.[1] || '';
    for (const dir of new Set([dirname(process.execPath),...path.split(delimiter).filter(Boolean)])) {
        candidates.push(join(dir,'node_modules','npm','bin','npm-cli.js'),resolve(dir,'../lib/node_modules/npm/bin/npm-cli.js'));
        try {
            const resolved = await realpath(join(dir,'npm'));
            if (basename(resolved)==='npm-cli.js') candidates.push(resolved);
        } catch { /* Not every PATH entry contains npm. */ }
    }
    for (const candidate of candidates) {
        try { await access(candidate); return candidate; } catch { /* Try the next installation. */ }
    }
    throw new Error('Cannot locate npm-cli.js. Install npm with Node.js, or run this check through npm run.');
}

async function killTree(child) {
    if (!child.pid) return;
    if (process.platform !== 'win32') {
        // A launcher can exit while descendants still hold its inherited pipes.
        // Its process group must be terminated even after the launcher exited.
        try { process.kill(-child.pid,'SIGKILL'); } catch { child.kill('SIGKILL'); }
        return;
    }
    await new Promise(resolve => {
        const command = process.env.SystemRoot ? join(process.env.SystemRoot,'System32','taskkill.exe') : 'taskkill.exe';
        const killer = spawn(command,['/PID',String(child.pid),'/T','/F'],{stdio:'ignore',windowsHide:true});
        const timer = setTimeout(()=>{killer.kill();child.kill('SIGKILL');resolve();},1000);
        killer.once('error',()=>{clearTimeout(timer);child.kill('SIGKILL');resolve();});
        killer.once('close',()=>{clearTimeout(timer);resolve();});
    });
}

export function run(command, args, {cwd = repositoryRoot, env = process.env, timeout = 120000} = {}) {
    return new Promise((resolve,reject) => {
        const started = performance.now();
        const child = spawn(command,args,{cwd,env,stdio:['ignore','pipe','pipe'],windowsHide:true,detached:process.platform!=='win32'});
        let stdout = '', stderr = '', timedOut = false, outputLimit = false, settled = false, cleanupTimer;
        const finish = (code,signal) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            clearTimeout(cleanupTimer);
            resolve({code,signal,stdout,stderr,timedOut,outputLimit,durationMs:Math.round((performance.now()-started)*100)/100});
        };
        const terminate = () => {
            void killTree(child).catch(()=>{});
            // Even escaped descendants or an unavailable Windows taskkill must
            // not keep a failed verification waiting forever for inherited pipes.
            cleanupTimer ??= setTimeout(()=>{
                child.stdout.destroy();child.stderr.destroy();child.unref();
                finish(child.exitCode,child.signalCode);
            },1500);
        };
        const timer = setTimeout(()=>{timedOut=true;terminate();},timeout);
        function record(which,chunk) {
            if (which==='stdout') stdout += chunk; else stderr += chunk;
            if (stdout.length+stderr.length > 8*1024*1024 && !outputLimit) { outputLimit=true;terminate(); }
        }
        child.stdout.on('data',chunk=>record('stdout',chunk));
        child.stderr.on('data',chunk=>record('stderr',chunk));
        child.once('error',error=>{settled=true;clearTimeout(timer);clearTimeout(cleanupTimer);reject(error);});
        child.once('close',finish);
    });
}

export async function runNpm(args, options = {}) {
    const cli = await npmCli(options.env || process.env);
    return run(process.execPath,[cli,...args],options);
}

export function requireSuccess(result,label) {
    if (result.code !== 0 || result.timedOut || result.outputLimit) {
        const reason = result.timedOut ? 'timed out' : result.outputLimit ? 'exceeded output limit' : `exited ${result.code ?? result.signal}`;
        throw new Error(`${label} ${reason}.\n${(result.stderr || result.stdout).slice(-6000)}`);
    }
    return result;
}

function deadline(promise,ms,message) {
    let timer;
    return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(message)),ms);})])
        .finally(()=>clearTimeout(timer));
}

export async function startCli(entry,args,{env,cwd = repositoryRoot,timeout = 15000} = {}) {
    if (!env) throw new Error('CLI checks require an isolated environment.');
    const child = spawn(process.execPath,[entry,'--no-open',...args],{env,cwd,stdio:['ignore','pipe','pipe'],windowsHide:true});
    let stdout = '', stderr = '', resolveReady, rejectReady;
    const ready = new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
    const exit = new Promise(resolve=>{
        child.once('error',error=>{rejectReady(error);resolve({code:null,signal:null,error:error.message});});
        child.once('close',(code,signal)=>{rejectReady(new Error(`CLI exited before serving (${code ?? signal}). ${stderr}`));resolve({code,signal});});
    });
    child.stdout.on('data',chunk=>{
        stdout += chunk;
        const match = /http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\//.exec(stdout);
        if (match) resolveReady(match[0]);
    });
    child.stderr.on('data',chunk=>{stderr += chunk;});
    const app = {child,exit,output:()=>({stdout,stderr})};
    try { return {...app,url:await deadline(ready,timeout,'CLI startup timed out')}; }
    catch (error) { await stopCli(app).catch(()=>{});throw error; }
}

export async function stopCli(app,signal = 'SIGINT') {
    if (app.child.exitCode === null && !app.child.signalCode) app.child.kill(signal);
    try { return await deadline(app.exit,5000,'CLI did not exit after '+signal); }
    catch (error) {
        app.child.kill('SIGKILL');
        await deadline(app.exit,5000,'CLI did not exit after forced cleanup');
        throw error;
    }
}

export function checkExit(result) {
    // Windows child.kill uses TerminateProcess, not a console Ctrl+C event.
    // POSIX is the only platform on which this exercises the graceful handler.
    if (result.error) throw new Error(result.error);
    if (process.platform !== 'win32' && (result.code !== 0 || result.signal !== null))
        throw new Error(`Expected graceful exit 0, got ${result.code ?? result.signal}.`);
    if (process.platform === 'win32' && result.code === null && result.signal === null)
        throw new Error('Windows termination did not produce an exit result.');
    return process.platform === 'win32' ? 'windows-process-termination' : 'posix-graceful-SIGINT';
}

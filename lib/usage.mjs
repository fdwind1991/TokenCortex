import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import * as zlib from 'node:zlib';
import { addVector, addWork, dateKey, hours, knownReasoningEffort, knownRole, natural, orderedReasoningEfforts, sessionCounter, sha } from './counters.mjs';

import { toolCounter } from './tools.mjs';
import { summarizeToolsAndDate } from './tool-summary.mjs';
import { acceptsFile, locations } from './sources.mjs';
import { claudeCounter, claudeReadings } from './claude.mjs';
import { ollamaCounter, ollamaReadings } from './ollama.mjs';

const SERIES = 365;
const DAY_MS = 86400000;
const MAX_LINE = 2 * 1024 * 1024;
const MAX_CACHE_FILES = 12000;
const SIGNATURE_FIELDS = ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'];
const INTERESTING = /"type"\s*:\s*"(?:session_meta|turn_context|token_count|task_started|task_complete|task_completed|turn_completed|turn_aborted|mcp_tool_call_begin|mcp_tool_call_end|item_started|item_completed|function_call|custom_tool_call|local_shell_call|shell_call|web_search_call|file_search_call|computer_call|image_generation_call|code_interpreter_call|apply_patch_call|tool_search_call|mcp_call)"/;
const caches = new Map(), pending = new Map();
const DIAGNOSTICS = ['parseErrors', 'readErrors', 'oversizedRecords', 'unsupportedCompression', 'changedFiles', 'discoveryErrors'];

const object = map => Object.fromEntries(map);
const signature = stat => SIGNATURE_FIELDS.map(name => stat[name]).join(':');
const diagnostics = () => Object.fromEntries(DIAGNOSTICS.map(key => [key,0]));
function addDiagnostics(target, source) {
    for (const key of DIAGNOSTICS) target[key] += source?.[key] ?? 0;
}

async function * rolls(directory, provider, depth = 0) {
    if (depth > 20 || await realpath(directory) !== directory) return;
    const entries = await opendir(directory);
    for await (const entry of entries) {
        const path = join(directory, entry.name);
        if (entry.isDirectory() && provider !== 'ollama') yield* rolls(path, provider, depth + 1);
        if (entry.isFile() && acceptsFile(provider,entry.name)) yield path;
    }
}

async function parse(stream, provider, nativeLog, projectNames) {
    const counter = provider === 'claude' ? claudeCounter(projectNames) : provider === 'ollama' ? ollamaCounter() : sessionCounter(projectNames);
    const tools = provider === 'ollama' ? null : toolCounter(provider);
    const issues = diagnostics();
    function record(line) {
        if (nativeLog) return counter.line(line.toString('utf8'));
        // JSON object keys may appear in any order. A prefix-only check silently
        // loses valid exported records when metadata precedes their type field.
        const text = line.toString('utf8');
        if (provider === 'codex' && !INTERESTING.test(text)) return;
        if (provider === 'claude' && !line.includes('"usage"') && !line.includes('tool_use"')) return;
        try {
            const event = JSON.parse(text);
            tools?.recorded(event);
            counter.recorded(event);
        }
        catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
            partial = true;
            issues.parseErrors++;
        }
    }
    let fragments = [], size = 0, skip = false, partial = false;
    function consume(chunk, endsLine) {
        if (!skip) {
            if (size + chunk.length > MAX_LINE) {
                skip = true;
                partial = true;
                issues.oversizedRecords++;
                fragments = [];
            } else {
                if (chunk.length) fragments.push(chunk);
                size += chunk.length;
            }
        }
        if (!endsLine) return;
        if (!skip && size) {
            const line = fragments.length === 1 ? fragments[0] : Buffer.concat(fragments, size);
            record(line);
        }
        fragments = [];
        size = 0;
        skip = false;
    }
    for await (const chunk of stream) {
        let start = 0;
        for (let end; (end = chunk.indexOf(10, start)) !== -1; start = end + 1) {
            consume(chunk.subarray(start, end), true);
        }
        consume(chunk.subarray(start), false);
    }
    if (!skip && size) record(Buffer.concat(fragments, size));
    // A copy without the winning token snapshot may still contain unique tools.
    const usage = counter.finish(partial);
    const calls = tools?.finish();
    const reading = calls?.length ? {...(usage ?? {partial}),calls} : usage;
    return {reading, partial:partial || !!usage?.partial, diagnostics:issues};
}

async function inspect(path, index, seenFiles, provider, projectNames) {
    let file;
    try {
        const before = await lstat(path, {bigint:true});
        if (!before.isFile() || await realpath(path) !== path) return {reading:null, partial:false};
        const inode = before.dev + ':' + before.ino;
        if (seenFiles.has(inode)) return {reading:null, partial:false};
        seenFiles.add(inode);
        const key = sha(path);
        const statKey = signature(before);
        const cached = index.get(key);
        if (cached?.statKey === statKey) return {...cached, key};
        if (before.size === 0n) return {reading:null, partial:false, key, statKey};
        const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
        if (extension === 'zst' && typeof zlib.createZstdDecompress !== 'function') {
            return {reading:null, partial:true, key, statKey, diagnostics:{unsupportedCompression:1}};
        }
        file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        if (signature(await file.stat({bigint:true})) !== statKey)
            return {reading:null, partial:true, diagnostics:{changedFiles:1}};
        if (before.size > BigInt(Number.MAX_SAFE_INTEGER))
            return {reading:null, partial:true, diagnostics:{readErrors:1}};
        const source = file.createReadStream({autoClose:false, start:0, end:Number(before.size) - 1});
        const decompressor = extension === 'gz' ? zlib.createGunzip()
            : extension === 'zst' ? zlib.createZstdDecompress({chunkSize:256*1024}) : null;
        let result;
        const log = provider === 'ollama' && /\.log(?:\.(gz|zst))?$/i.test(path);
        if (decompressor) {
            await pipeline(source, decompressor, async stream => { result = await parse(stream, provider, log, projectNames); });
        } else {
            result = await parse(source, provider, log, projectNames);
        }
        const stable = signature(await file.stat({bigint:true})) === statKey;
        if (!stable) result.diagnostics.changedFiles++;
        return {...result, partial:!stable || result.partial, key:stable ? key : null, statKey};
    } catch (error) {
        // File names and data from these errors must never reach callers.
        if (error instanceof Error) return {reading:null, partial:true, diagnostics:{readErrors:1}};
        throw error;
    } finally {
        if (file) await file.close().catch(() => {});
    }
}

function better(a,b) {
    if (!b) return a;
    if (a.tokenTotal !== b.tokenTotal) return a.tokenTotal > b.tokenTotal ? a : b;
    if (a.evidence !== b.evidence) return a.evidence > b.evidence ? a : b;
    if (a.last !== b.last) return a.last > b.last ? a : b;
    if (a.partial !== b.partial) return a.partial ? b : a;
    if ((a.role === 'other') !== (b.role === 'other')) return a.role === 'other' ? b : a;
    if (!!a.origin !== !!b.origin) return a.origin ? a : b;
    return a.id.localeCompare(b.id) < 0 ? a : b;
}

async function discover(provider, candidates) {
    const visited = new Set(), files = new Set();
    let partial = false, roots = 0;
    const issues = diagnostics();
    for (const dir of candidates) {
        try {
            // Resolve configured storage roots, without following arbitrary links below them.
            const root = await realpath(dir);
            if (visited.has(root) || !(await lstat(root)).isDirectory()) continue;
            visited.add(root);
            const before = files.size;
            for await (const path of rolls(root, provider)) files.add(path);
            if (files.size > before) roots++;
        } catch (error) {
            if (!['ENOENT','ENOTDIR'].includes(error.code)) {
                partial = true;
                issues.discoveryErrors++;
            }
        }
    }
    return {provider, roots, foundRoots:visited.size, partial, diagnostics:issues, files:[...files].sort().reverse()};
}

async function scan({provider, files, partial, diagnostics:discoveryIssues}, state, report, projectNames) {
    const chunks = [], toolChunks = [], byId = new Map(), nextFiles = new Map(), seenFiles = new Set();
    const observationCopies = new Map();
    const issues = diagnostics();
    addDiagnostics(issues,discoveryIssues);
    for (const path of files) {
        const {reading, partial:incomplete, key, statKey, diagnostics:fileIssues} =
            await inspect(path, state.files, seenFiles, provider, projectNames);
        partial ||= incomplete;
        addDiagnostics(issues,fileIssues);
        if (key && nextFiles.size < MAX_CACHE_FILES)
            nextFiles.set(key,{reading,partial:incomplete,statKey,diagnostics:fileIssues});
        report();
        if (!reading) continue;
        if (reading.calls) toolChunks.push(reading.calls);
        if (provider !== 'codex') {
            chunks.push(reading);
            continue;
        }
        if (!reading.evidence) continue;
        if (!observationCopies.has(reading.fingerprint)) observationCopies.set(reading.fingerprint,[]);
        observationCopies.get(reading.fingerprint).push({efforts:reading.effortObservations,work:reading.workObservations});
        const previous = byId.get(reading.id);
        if (previous?.evidence === reading.evidence && previous.fingerprint !== reading.fingerprint) partial = true;
        byId.set(reading.id, better(reading, previous));
    }
    state.files = nextFiles;
    let readings, usedTimings = false;
    if (provider === 'codex') {
        const distinct = new Map();
        for (const value of byId.values()) distinct.set(value.fingerprint, better(value, distinct.get(value.fingerprint)));
        readings = [...distinct.values()];
    } else {
        const result = provider === 'claude' ? claudeReadings(chunks) : ollamaReadings(chunks);
        readings = result.readings;
        partial ||= result.partial;
        usedTimings = !!result.usedTimings;
    }
    if (!readings.length) return {data:null, partial, diagnostics:issues};
    const lastMeasurement = dateKey(readings.reduce((latest,session)=>Math.max(latest,session.last),0));
    const {date,tools} = summarizeToolsAndDate(toolChunks,lastMeasurement,partial);
    const data = aggregate(readings,state,partial,date,observationCopies,provider === 'codex');
    if (data && tools) data.tools = tools;
    if (data && provider === 'ollama') {
        // An inference request isn't an agent, task or conversation.
        data.roles = {};
        for (const row of Object.values(data.days)) delete row.agents;
        data.usedTimings = usedTimings;
    }
    return {data, partial:partial || !!data?.partial || !data, diagnostics:issues};
}

function projectKeys(readings, state) {
    const origins = new Map();
    for (const row of readings) {
        if (!row.folder || !row.origin) continue;
        if (!origins.has(row.folder)) origins.set(row.folder, new Set());
        origins.get(row.folder).add(row.origin);
    }
    const projects = new Map(), names = new Map();
    const sorted = readings.slice().sort((a,b) => (a.created ?? a.last) - (b.created ?? b.last) || a.id.localeCompare(b.id));
    for (const row of sorted) {
        const matching = origins.get(row.folder);
        const origin = row.origin ?? (matching?.size === 1 ? matching.values().next().value : null);
        const identity = origin ? 'r:' + origin : row.folder ? 'f:' + row.folder : null;
        let alias = identity ? state.aliases.get(identity) : 'unknown';
        if (!alias) {
            alias = 'p' + String(state.aliases.size + 1).padStart(2, '0');
            state.aliases.set(identity, alias);
        }
        if (alias?.startsWith('p') && row.label && (!names.has(alias) || row.label.repository)) {
            names.set(alias, row.label);
        }
        projects.set(row.id, {alias, kind:origin ? 'repository' : row.kind});
    }
    return {projects,names};
}

function effortBucket(byProject,project,model,role) {
    if (!byProject.has(project)) byProject.set(project,new Map());
    const byModel = byProject.get(project);
    if (!byModel.has(model)) byModel.set(model,new Map());
    const byRole = byModel.get(model);
    if (!byRole.has(role)) byRole.set(role,new Map());
    return byRole.get(role);
}

function shapeEfforts(byProject, shapeLevels) {
    return object([...byProject].map(([project,byModel])=>[project,
        object([...byModel].map(([model,byRole])=>[model,
            object([...byRole].map(([role,levels])=>[role,shapeLevels(levels)])),
        ])),
    ]));
}

function aggregate(readings,state,partial,date,observationCopies,includeWork) {
    if (!date) return null;
    const end = Date.parse(date + 'T00:00:00Z');
    const days = new Map();
    for (let offset = SERIES - 1; offset >= 0; offset--) {
        days.set(new Date(end - offset * DAY_MS).toISOString().slice(0,10), {
            tokens:null, ms:null, turns:null, models:new Map(), projects:new Map(), agents:new Map(),
        });
    }
    const roles = new Map(), context = new Map();
    const {projects:labels,names} = projectKeys(readings, state);
    let allTokens = 0, allMs = null;
    for (const session of readings) {
        allTokens += session.tokenTotal;
        if (!natural(allTokens)) return null;
        if (session.elapsedMs !== null) allMs = (allMs ?? 0) + session.elapsedMs;
        roles.set(session.role, (roles.get(session.role) ?? 0) + 1);
        const {alias, kind} = labels.get(session.id);
        for (const [day, measured] of session.days) {
            const row = days.get(day);
            if (!row) continue;
            if (measured.tokens !== null) row.tokens = (row.tokens ?? 0) + measured.tokens;
            if (measured.missingDuration) row.missingDuration = true;
            if (measured.ms !== null) row.ms = (row.ms ?? 0) + measured.ms;
            if (measured.turns !== null) row.turns = (row.turns ?? 0) + measured.turns;
            if (!measured.models.size && !(includeWork && measured.turns)) continue;
            if (alias.startsWith('p') && (!context.has(alias) || kind === 'repository')) {
                context.set(alias, {kind, size:'unmeasured'});
            }
            if (!measured.models.size) continue;
            if (!row.projects.has(alias)) row.projects.set(alias, new Map());
            if (!row.agents.has(alias)) row.agents.set(alias, new Map());
            for (const [model, vector] of measured.models) {
                addVector(row.models, model, vector);
                addVector(row.projects.get(alias), model, vector);
                const agents = row.agents.get(alias);
                if (!agents.has(model)) agents.set(model, new Map());
                addVector(agents.get(model), session.role, vector);
            }
        }
        const copies = observationCopies.get(session.fingerprint);
        if (!copies) continue;
        for (const [index,observation] of session.workObservations) {
            const row = days.get(observation.day);
            if (!row) continue;
            let model = observation.model;
            // Matching fingerprints have the same completions, but can disagree on context timing.
            if (copies.some(copy=>copy.work.get(index)?.model !== model)) {
                model = session.role === 'guardian' ? 'guardian_unreported' : 'turn_gap';
                partial = true;
            }
            row.work ??= new Map();
            addWork(row.work,[alias,model,session.role].join('\0'),observation.ms);
        }
        for (const [index,observation] of session.effortObservations) {
            const row = days.get(observation.day);
            if (!row) continue;
            let effort = null, reasoning = observation.reasoning, settingOnly = observation.settingOnly;
            // Copies can fill missing settings. Conflicting explicit settings invalidate this attribution.
            for (const copy of copies) {
                const candidate = copy.efforts.get(index);
                if (!candidate || candidate.model !== observation.model || candidate.day !== observation.day) {
                    settingOnly = false;
                    continue;
                }
                if (candidate.effort === false || (effort !== null && candidate.effort && effort !== candidate.effort)) {
                    partial = true;
                    effort = null;
                    break;
                }
                settingOnly &&= candidate.settingOnly;
                // A copy without a level can still prove a tighter request boundary.
                reasoning = Math.min(reasoning,candidate.reasoning);
                if (candidate.effort) effort = candidate.effort;
            }
            if (!effort) continue;
            if (reasoning) {
                row.efforts ??= new Map();
                const byEffort = effortBucket(row.efforts,alias,observation.model,session.role);
                byEffort.set(effort,(byEffort.get(effort) ?? 0)+reasoning);
            } else if (settingOnly) {
                row.effortSettings ??= new Map();
                effortBucket(row.effortSettings,alias,observation.model,session.role).set(effort,true);
            }
        }
    }
    for (const [alias, item] of context) {
        if (names.has(alias)) item.name = names.get(alias).name;
    }
    const shaped = new Map();
    for (const [stamp, row] of days) {
        const work = [], workDurations = [];
        for (const key of [...(row.work?.keys() ?? [])].sort()) {
            const {knownMs,count,timedCount} = row.work.get(key);
            if (natural(knownMs) && timedCount > 0 && timedCount < count) {
                workDurations.push([work.length,knownMs,timedCount]);
            }
            work.push([...key.split('\0'),timedCount === count ? knownMs : null,count]);
        }
        shaped.set(stamp, {
            tokens:row.tokens, hours:row.missingDuration ? null : hours(row.ms), turns:row.turns, models:object(row.models),
            projects:object([...row.projects].map(([key,models])=>[key,object(models)])),
            agents:object([...row.agents].map(([key,models])=>[key,object([...models].map(([model,byRole])=>[model,object(byRole)]))])),
            ...(work.length ? {work} : {}),
            ...(workDurations.length ? {workDurations} : {}),
            ...(row.efforts ? {efforts:shapeEfforts(row.efforts,object)} : {}),
            ...(row.effortSettings ? {effortSettings:shapeEfforts(row.effortSettings,orderedReasoningEfforts)} : {}),
        });
    }
    return {date, tokens:allTokens, hours:hours(allMs), roles:object(roles), days:object(shaped),
        partial, projectContext:object(context)};
}

// Each provider is a separate accounting boundary. A client may itself use
// Ollama, so adding server and client totals can double-count a single request.
export async function readSourceSnapshot(roots, report = () => {}, {projectNames = false} = {}) {
    const key = sha(JSON.stringify([roots,projectNames]));
    if (pending.has(key)) return pending.get(key);
    if (!caches.has(key)) {
        if (caches.size >= 2) caches.delete(caches.keys().next().value);
        caches.set(key,new Map());
    }
    const states = caches.get(key);
    async function read() {
        const inventory = await Promise.all(Object.entries(roots).map(([k,dirs])=>discover(k,dirs)));
        const total = inventory.reduce((n,entry)=>n+entry.files.length,0);
        let done = 0;
        report(done,total);
        const results = {}, sources = [];
        for (const entry of inventory) {
            const id = entry.provider;
            if (!states.has(id)) states.set(id,{files:new Map(),aliases:new Map()});
            const {data,partial,diagnostics:issues} = await scan(entry, states.get(id), () => report(++done,total), projectNames);
            if (data) results[id] = data;
            const status = data ? partial ? 'partial' : 'ready'
                : partial ? 'error' : entry.foundRoots ? 'empty' : 'not_found';
            sources.push({id, roots:entry.roots, files:entry.files.length, tokens:data?.tokens ?? null,
                partial, date:data?.date ?? null, status, diagnostics:issues});
        }
        for (const [source, data] of Object.entries(results)) Object.assign(data,{source,sources});
        return {schemaVersion:1,sources,data:results};
    }
    const task = read();
    pending.set(key,task);
    try { return await task; }
    finally { pending.delete(key); }
}

// Keep existing reader callers compatible; the snapshot API also retains
// discovery and parsing diagnostics when no provider has usable activity.
export async function readSources(roots, report, options) {
    return (await readSourceSnapshot(roots,report,options)).data;
}

export async function readUsage(home, report) {
    const {codex} = await readSources(locations({data:[home]}),report);
    if (!codex) return null;
    const {source,sources,...data} = codex;
    return data;
}

// Project rankings can use Codex role measurements without claiming a
// provider-wide role breakdown. Retain all six parts for token-type filters.
function projectRoles(agents,parts) {
    const roles = [];
    const remaining = parts.slice();
    for (const [role,vector] of Object.entries(agents ?? {})) {
        if (!knownRole(role) || !Array.isArray(vector) || vector.length!==parts.length ||
            !vector.every(natural) || !vector.some(Boolean)) continue;
        if (vector.some((n,i)=>n>remaining[i])) return null;
        vector.forEach((n,i)=>{ remaining[i] -= n; });
        roles.push([role,vector.slice()]);
    }
    return object(roles);
}

function combinedEfforts(byRole, measuredRoles) {
    const roles = [];
    let partial = false;
    for (const [role,byEffort] of Object.entries(byRole)) {
        const budget = measuredRoles?.[role]?.[3];
        if (!natural(budget)) continue;
        const levels = Object.entries(byEffort ?? {})
            .filter(([effort,count])=>knownReasoningEffort(effort) && natural(count) && count>0);
        const total = levels.reduce((n,[,count])=>n+count,0);
        if (!natural(total) || total > budget) {
            partial = true;
            continue;
        }
        if (levels.length) roles.push([role,object(levels)]);
    }
    return {levels:object(roles),partial};
}

function combinedCodexWork(measured) {
    if (!Array.isArray(measured?.work) || !measured.work.length || !natural(measured.turns)) return null;
    const work = [], coordinates = new Set();
    let turns = 0, ms = 0, missingDuration = false;
    for (const tuple of measured.work) {
        if (!Array.isArray(tuple) || tuple.length !== 5) return null;
        const [project,model,role,duration,count] = tuple;
        if (typeof project !== 'string' || (project !== 'unknown' && !/^p\d{2,}$/.test(project)) ||
            typeof model !== 'string' || !/^[a-z0-9][a-z0-9_.:-]{0,79}$/.test(model) || !knownRole(role) ||
            (duration !== null && !natural(duration)) || !natural(count) || count === 0) return null;
        const key = [project,model,role].join('\0');
        if (coordinates.has(key)) return null;
        coordinates.add(key);
        turns += count;
        if (duration === null) missingDuration = true;
        else ms += duration;
        if (!natural(turns) || !natural(ms)) return null;
        work.push(['codex:'+project,'codex:'+model,role,duration,count]);
    }
    return turns === measured.turns && measured.hours === (missingDuration ? null : hours(ms)) ? work : null;
}

function combinedWorkDurations(entries,work) {
    if (!Array.isArray(entries)) return null;
    const durations = new Map();
    let totalKnownMs = work.reduce((total,tuple)=>total+(tuple[3] ?? 0),0);
    for (const item of entries) {
        if (!Array.isArray(item) || item.length !== 3) return null;
        const [index,knownMs,timedCount] = item;
        if (!natural(index) || !natural(knownMs) || !natural(timedCount) || timedCount === 0 || durations.has(index)) return null;
        const tuple = work[index];
        if (!tuple || tuple[3] !== null || timedCount >= tuple[4]) return null;
        totalKnownMs += knownMs;
        if (!natural(totalKnownMs)) return null;
        durations.set(index,[index,knownMs,timedCount]);
    }
    return [...durations.values()].sort(([a],[b])=>a-b);
}

// Display recorded observations from multiple accounting boundaries together.
// A client and its inference server can report the same request independently.
export function combinedUsage(results) {
    const providers = ['codex','claude','ollama'];
    const entries = providers.map(provider=>[provider,results?.[provider]])
        .filter(([,data])=>data && natural(data.tokens) && data.date && data.days);
    if (!entries.length) return null;
    const tokens = entries.reduce((total,[,data])=>total+data.tokens,0);
    if (!natural(tokens)) return null;
    const date = entries.map(([,data])=>data.date).sort().at(-1);
    const end = Date.parse(date+'T00:00:00Z');
    if (!Number.isFinite(end)) return null;
    const context = {};
    let partial = entries.some(([,data])=>data.partial);

    for (const [provider,data] of entries) {
        for (const [id,{kind,size,purpose,name}] of Object.entries(data.projectContext ?? {})) {
            const metadata = {kind,size};
            if (purpose) metadata.purpose = purpose;
            if (name) metadata.name = name;
            context[provider+':'+id] = metadata;
        }
    }

    const days = {};
    for (let offset=SERIES-1; offset>=0; offset--) {
        const stamp = new Date(end-offset*DAY_MS).toISOString().slice(0,10);
        const row = days[stamp] = {tokens:null,hours:null,turns:null,models:{},projects:{}};
        const models = new Map(), projects = new Map();
        for (const [provider,data] of entries) {
            const measured = data.days[stamp];
            // Duration can be recorded on a task-only day. Never fill gaps
            // with another provider's timings or attribute hours to a filter.
            if (provider === 'codex') {
                if (Number.isFinite(measured?.hours) && measured.hours>=0) row.codexHours = measured.hours;
                if (stamp <= data.date) {
                    const work = combinedCodexWork(measured);
                    if (work) row.codexWork = work;
                    if (measured?.workDurations !== undefined) {
                        const durations = work ? combinedWorkDurations(measured.workDurations,work) : null;
                        if (!durations) partial = true;
                        else if (durations.length) row.codexWorkDurations = durations;
                    }
                }
            }
            if (!natural(measured?.tokens)) continue;
            row.tokens = (row.tokens ?? 0)+measured.tokens;
            if (!natural(row.tokens)) return null;
            const sourceProjects = Object.entries(measured.projects ?? {});
            if (!sourceProjects.length) sourceProjects.push(['unknown',measured.models ?? {}]);
            let attributed = 0;
            function allocate(id,model,parts) {
                if (!Array.isArray(parts) || parts.length!==6 || !parts.every(natural)) return false;
                const volume = parts.reduce((total,value)=>total+value,0);
                if (!natural(attributed+volume) || attributed+volume > measured.tokens) return false;
                if (volume===0) return true;
                attributed+=volume;
                const projectKey = provider+':'+id, modelKey = provider+':'+model;
                if (!Object.hasOwn(context,projectKey)) context[projectKey] = {kind:'unknown',size:'unmeasured'};
                if (!projects.has(projectKey)) projects.set(projectKey,new Map());
                addVector(projects.get(projectKey),modelKey,parts);
                addVector(models,modelKey,parts);
                return true;
            }
            for (const [id,byModel] of sourceProjects) {
                for (const [model,parts] of Object.entries(byModel)) {
                    if (!allocate(id,model,parts)) return null;
                    if (provider!=='codex' || !measured.agents?.[id]?.[model]) continue;
                    const roles = projectRoles(measured.agents[id][model],parts);
                    if (roles === null) {
                        partial = true;
                        continue;
                    }
                    if (!Object.keys(roles).length) continue;
                    row.codexAgents ??= {};
                    row.codexAgents['codex:'+id] ??= {};
                    row.codexAgents['codex:'+id]['codex:'+model] = roles;
                    if (measured.efforts?.[id]?.[model]) {
                        const {levels,partial:effortOverlap} = combinedEfforts(measured.efforts[id][model],roles);
                        partial ||= effortOverlap;
                        if (Object.keys(levels).length) {
                            row.efforts ??= {};
                            row.efforts['codex:'+id] ??= {};
                            row.efforts['codex:'+id]['codex:'+model] = levels;
                        }
                    }
                    const settings = Object.entries(measured.effortSettings?.[id]?.[model] ?? {})
                        .filter(([role,levels])=>Object.hasOwn(roles,role) && Array.isArray(levels))
                        .map(([role,levels])=>[role,orderedReasoningEfforts(new Set(levels))])
                        .filter(([,levels])=>levels.length);
                    if (settings.length) {
                        row.effortSettings ??= {};
                        row.effortSettings['codex:'+id] ??= {};
                        row.effortSettings['codex:'+id]['codex:'+model] = object(settings);
                    }
                }
            }
            if (attributed < measured.tokens) {
                // Older measurements can have a known total and no usable split.
                partial = true;
                if (!allocate('unknown','other',[0,0,0,0,0,measured.tokens-attributed])) return null;
            }
        }
        row.models = Object.fromEntries(models);
        row.projects = Object.fromEntries([...projects].map(([id,byModel])=>[id,Object.fromEntries(byModel)]));
    }

    // Preserve each provider's public tool counts. A call may appear in more
    // than one source, so there is no combined tool counter.
    const toolSources = {};
    const counts = value => value && typeof value === 'object' && !Array.isArray(value)
        ? Object.entries(value).filter(([,n])=>natural(n) && n>0) : [];
    for (const [provider,data] of entries) {
        const tools = data.tools;
        if (!tools?.days || typeof tools.partial !== 'boolean') continue;
        const totals = object(counts(tools.totals));
        const toolDays = {};
        for (const [stamp,values] of Object.entries(tools.days)) {
            if (!Object.hasOwn(days,stamp) || stamp>data.date) continue;
            const publicCounts = counts(values).filter(([name,n])=>Object.hasOwn(totals,name) && n<=totals[name]);
            if (publicCounts.length) toolDays[stamp] = object(publicCounts);
        }
        if (Object.keys(toolDays).length) toolSources[provider] = {totals,days:toolDays,partial:tools.partial};
    }

    return {
        source:'all', date, tokens, hours:null, roles:{}, days, partial, projectContext:context,
        ...(Object.keys(toolSources).length ? {toolSources} : {}),
        sources:entries.find(([,data])=>Array.isArray(data.sources))?.[1].sources ??
            entries.map(([id,data])=>({id,tokens:data.tokens,partial:!!data.partial,date:data.date})),
    };
}

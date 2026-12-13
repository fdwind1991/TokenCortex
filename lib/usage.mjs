import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import * as zlib from 'node:zlib';
import { addVector, dateKey, hours, natural, sessionCounter, sha } from './counters.mjs';

const SERIES = 365;
const DAY_MS = 86400000;
const MAX_LINE = 2 * 1024 * 1024;
const MAX_CACHE_FILES = 12000;
const SIGNATURE_FIELDS = ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'];
const INTERESTING = /"type"\s*:\s*"(?:session_meta|turn_context|token_count|task_started|task_complete|task_completed|turn_completed)"/;
const caches = new Map(), pending = new Map();

const object = map => Object.fromEntries(map);
const signature = stat => SIGNATURE_FIELDS.map(name => stat[name]).join(':');

async function * rolls(directory, depth = 0) {
    if (depth > 20 || await realpath(directory) !== directory) return;
    const entries = await opendir(directory);
    for await (const entry of entries) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) yield* rolls(path, depth + 1);
        if (entry.isFile() && /\.jsonl(?:\.(?:gz|zst))?$/i.test(entry.name)) yield path;
    }
}

async function parse(stream) {
    const counter = sessionCounter();
    let fragments = [], size = 0, skip = false, partial = false;
    function consume(chunk, endsLine) {
        if (!skip) {
            if (size + chunk.length > MAX_LINE) {
                skip = true;
                partial = true;
                fragments = [];
            } else {
                if (chunk.length) fragments.push(chunk);
                size += chunk.length;
            }
        }
        if (!endsLine) return;
        if (!skip && size) {
            const line = fragments.length === 1 ? fragments[0] : Buffer.concat(fragments, size);
            if (INTERESTING.test(line.subarray(0,512).toString('utf8'))) {
                try { counter.recorded(JSON.parse(line.toString('utf8'))); }
                catch (error) {
                    if (!(error instanceof SyntaxError)) throw error;
                    partial = true;
                }
            }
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
    // A final incomplete record can belong to a live writer.
    if (!skip && size) {
        const line = Buffer.concat(fragments, size);
        try {
            if (INTERESTING.test(line.subarray(0,512).toString('utf8'))) counter.recorded(JSON.parse(line.toString('utf8')));
        } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
            partial = true;
        }
    }
    return counter.finish(partial);
}

async function inspect(path, index, seenFiles) {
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
            return {reading:null, partial:true, key, statKey};
        }
        file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        if (signature(await file.stat({bigint:true})) !== statKey) return {reading:null, partial:true};
        if (before.size > BigInt(Number.MAX_SAFE_INTEGER)) return {reading:null, partial:true};
        const source = file.createReadStream({autoClose:false, start:0, end:Number(before.size) - 1});
        const decompressor = extension === 'gz' ? zlib.createGunzip()
            : extension === 'zst' ? zlib.createZstdDecompress({chunkSize:256*1024}) : null;
        let reading;
        if (decompressor) {
            await pipeline(source, decompressor, async stream => { reading = await parse(stream); });
        } else {
            reading = await parse(source);
        }
        const stable = signature(await file.stat({bigint:true})) === statKey;
        return {reading, partial:!stable || !!reading?.partial, key:stable ? key : null, statKey};
    } catch (error) {
        // File names and data from these errors must never reach callers.
        if (error instanceof Error) return {reading:null, partial:true};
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

async function scan(home, state, report) {
    let partial = false;
    const files = [];
    const byId = new Map(), nextFiles = new Map(), seenFiles = new Set();
    for (const folder of ['sessions', 'archived_sessions']) {
        try {
            // Codex can relocate these configured roots. Reject links below them.
            const root = await realpath(join(home, folder));
            const entry = await lstat(root);
            if (!entry.isDirectory()) continue;
            for await (const path of rolls(root)) files.push(path);
        } catch (error) {
            if (error.code !== 'ENOENT') partial = true;
        }
    }
    // Rollout names contain dates. Visit recent files first.
    files.sort().reverse();
    let done = 0;
    report(0, files.length);
    for (const path of files) {
        const {reading, partial:incomplete, key, statKey} = await inspect(path, state.files, seenFiles);
        partial ||= incomplete;
        if (key && nextFiles.size < MAX_CACHE_FILES) nextFiles.set(key, {reading, partial:incomplete, statKey});
        report(++done, files.length);
        if (!reading?.evidence) continue;
        const previous = byId.get(reading.id);
        if (previous?.evidence === reading.evidence && previous.fingerprint !== reading.fingerprint) partial = true;
        byId.set(reading.id, better(reading, previous));
    }
    state.files = nextFiles;
    const distinct = new Map();
    for (const value of byId.values()) distinct.set(value.fingerprint, better(value, distinct.get(value.fingerprint)));
    return {readings:[...distinct.values()], partial};
}

function projectKeys(readings, state) {
    const origins = new Map();
    for (const row of readings) {
        if (!row.folder || !row.origin) continue;
        if (!origins.has(row.folder)) origins.set(row.folder, new Set());
        origins.get(row.folder).add(row.origin);
    }
    const projects = new Map();
    const sorted = readings.slice().sort((a,b) => (a.created ?? a.last) - (b.created ?? b.last) || a.id.localeCompare(b.id));
    for (const row of sorted) {
        const matching = origins.get(row.folder);
        const origin = row.origin ?? (matching?.size === 1 ? matching.values().next().value : null);
        const identity = origin ? 'r:' + origin : row.folder ? 'f:' + row.folder : null;
        let alias = identity ? state.aliases.get(identity) : 'unknown';
        if (!alias && state.aliases.size < 99) {
            alias = 'p' + String(state.aliases.size + 1).padStart(2, '0');
            state.aliases.set(identity, alias);
        }
        projects.set(row.id, {alias:alias ?? 'rest', kind:origin ? 'repository' : row.kind});
    }
    return projects;
}

function aggregate(readings, state, partial) {
    if (!readings.length) return null;
    const date = dateKey(readings.reduce((latest, session) => Math.max(latest, session.last), 0));
    const end = Date.parse(date + 'T00:00:00Z');
    const days = new Map();
    for (let offset = SERIES - 1; offset >= 0; offset--) {
        days.set(new Date(end - offset * DAY_MS).toISOString().slice(0,10), {
            tokens:null, ms:null, turns:null, models:new Map(), projects:new Map(), agents:new Map(),
        });
    }
    const roles = new Map(), context = new Map();
    const labels = projectKeys(readings, state);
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
            if (!measured.models.size) continue;
            if (alias.startsWith('p') && (!context.has(alias) || kind === 'repository')) {
                context.set(alias, {kind, size:'unmeasured'});
            }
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
    }
    const shaped = new Map();
    for (const [stamp, row] of days) {
        shaped.set(stamp, {
            tokens:row.tokens, hours:row.missingDuration ? null : hours(row.ms), turns:row.turns, models:object(row.models),
            projects:object([...row.projects].map(([key,models])=>[key,object(models)])),
            agents:object([...row.agents].map(([key,models])=>[key,object([...models].map(([model,byRole])=>[model,object(byRole)]))])),
        });
    }
    return {date, tokens:allTokens, hours:hours(allMs), roles:object(roles), days:object(shaped),
        partial, projectContext:object(context)};
}

/** Read one Codex home. No file or service is modified. */
export async function readUsage(home, report = () => {}) {
    let root;
    try {
        root = await realpath(resolve(home));
        if (!(await lstat(root)).isDirectory()) return null;
    } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EACCES') return null;
        throw new Error('Unable to access the local Codex home.');
    }
    const key = sha(root);
    if (pending.has(key)) return pending.get(key);
    let state = caches.get(key);
    if (!state) {
        if (caches.size >= 2) caches.delete(caches.keys().next().value);
        caches.set(key, state = {files:new Map(), aliases:new Map()});
    }
    const task = scan(root,state,report).then(({readings,partial})=>aggregate(readings,state,partial));
    pending.set(key,task);
    try { return await task; }
    finally { pending.delete(key); }
}

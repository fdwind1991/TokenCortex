import { createHash } from 'node:crypto';
import { workspace, projectLabel, repositoryIdentity } from './projects.mjs';

const MODELS = new Set(('gpt-6.1-sol gpt-6.2-sol gpt-5.6-sol gpt-5.5 gpt-6-sol gpt-6.2-astra gpt-5.4 ' +
    'gpt-6-luna gpt-6-astra gpt-5.3-codex gpt-6.3-astra gpt-5.6-terra gpt-6.1-terra gpt-5.3-codex-spark ' +
    'gpt-5 gpt-reserve gpt-5.6-luna codex-auto-review qwen2.5-coder:7b').split(' '));
const ROLES = new Set(('main guardian other default architect developer explorer worker security_specialist ' +
    'test_executor independent_reviewer orchestrator frontend_specialist engine_specialist ' +
    'catalog_specialist content_manager').split(' '));
const TOKEN_FIELDS = ['input_tokens', 'cached_input_tokens', 'output_tokens', 'reasoning_output_tokens',
    'total_tokens', 'cache_write_input_tokens'];
const DONE = new Set(['task_complete', 'task_completed', 'turn_completed']);
const REASONING_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'ultra']);
const DAY = new Intl.DateTimeFormat('sv-SE', {year:'numeric', month:'2-digit', day:'2-digit'});
const HOUR_MS = 3600000;

export const sha = value => createHash('sha256').update(value).digest('hex');
export const natural = n => Number.isSafeInteger(n) && n >= 0;
export const knownReasoningEffort = value => REASONING_EFFORTS.has(value);
export const orderedReasoningEfforts = values => [...REASONING_EFFORTS].filter(level=>values.has(level));
export const knownRole = value => ROLES.has(value);
export const dateKey = timestamp => DAY.format(new Date(timestamp));
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = value => typeof value === 'string' && value.length > 0 && value.length <= 2048;
const keyOf = value => string(value) ? sha(value) : null;

const ISO = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;
export function safeTime(value) {
    const match = typeof value==='string' && ISO.exec(value);
    if (!match) return null;
    const [,day,clock,fraction='',offset] = match;
    const calendar = Date.parse(day+'T00:00:00Z');
    if (!Number.isFinite(calendar) || new Date(calendar).toISOString().slice(0,10)!==day) return null;
    if (+clock.slice(0,2)>23 || +clock.slice(3,5)>59 || +clock.slice(6,8)>59) return null;
    const at = Date.parse(day+'T'+clock+'.'+fraction.padEnd(3,'0').slice(0,3)+offset);
    return Number.isFinite(at) ? {at,precision:fraction.padEnd(9,'0').slice(3)} : null;
}

function timestamp(value) {
    if (natural(value)) return value < 1e12 ? value * 1000 : value <= 8640000000000000 ? value : null;
    if (typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null;
    const time = Date.parse(value);
    return Number.isFinite(time) ? time : null;
}

function sourceRole(meta) {
    const source = meta.source;
    const spawn = source?.subagent?.thread_spawn;
    if (source?.subagent?.other === 'guardian') return 'guardian';
    const explicit = spawn?.agent_role ?? source?.subagent?.agent_role ?? meta.agent_role;
    if (knownRole(explicit)) return explicit;
    return ['cli', 'exec', 'vscode', 'tui'].includes(source) ? 'main' : 'other';
}

export function projectOf(meta, projectNames) {
    const remote = meta.git?.repository_url ?? meta.git?.origin_url ?? meta.git_origin_url;
    const identity = repositoryIdentity(remote);
    const origin = identity ? sha(identity) : keyOf(remote);
    const head = meta.git?.commit_hash ?? meta.git_sha;
    const gitEvidence = !!origin || (typeof head === 'string' && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(head));
    const cwd = workspace(meta.cwd);
    const project = {origin, folder:cwd ? sha(cwd) : null, kind:gitEvidence ? 'repository' : 'folder'};
    if (projectNames) project.label = projectLabel(remote,cwd);
    return project;
}

function modelOf(context) {
    const model = context.model ?? context.collaboration_mode?.settings?.model;
    return MODELS.has(model) ? model : string(model) ? 'unlisted' : 'other';
}

function effortOf(context) {
    const settings = context.collaboration_mode?.settings;
    const values = [context.effort, context.model_reasoning_effort, context.reasoning_effort,
        settings?.reasoning_effort, settings?.model_reasoning_effort].filter(value=>value != null);
    if (values.some(knownReasoningEffort) && !values.every(value=>value===values[0])) return false;
    return knownReasoningEffort(values[0]) ? values[0] : null;
}

function vector(usage) {
    if (!plain(usage) || !natural(usage.total_tokens)) return null;
    // Older counters may omit cache writes. Missing input/read/output/reasoning
    // fields leave the known total unclassified.
    const signed = TOKEN_FIELDS.map((key,index) => index === 5 ? usage[key] ?? 0 : usage[key]);
    return signed.every(natural) ? signed : [0,0,0,0,usage.total_tokens,0];
}

function parts(delta) {
    const [input, read, output, reasons, total, write] = delta;
    const split = [input - read - write, read, output - reasons, reasons, write, total - input - output];
    return split.every(natural) ? split : [0,0,0,0,0,total];
}

export function addVector(map, key, values) {
    let existing = map.get(key);
    if (!existing) map.set(key, existing = [0,0,0,0,0,0]);
    for (let index = 0; index < 6; index++) existing[index] += values[index];
}

export function addWork(map, key, ms, turns = 1) {
    let bucket = map.get(key);
    if (!bucket) map.set(key,bucket={knownMs:0,count:0,timedCount:0});
    if (ms !== null) {
        const total = bucket.knownMs === null ? null : bucket.knownMs + ms;
        bucket.knownMs = natural(total) ? total : null;
        bucket.timedCount += turns;
    }
    bucket.count += turns;
}

/**
 * Reduce only structured rollout records. The returned structure holds hashed
 * identities, allowlisted codes and numbers, never message or path strings.
 */
export function sessionCounter(projectNames = false) {
    const days = new Map(), turns = new Map(), openTurns = new Set(), effortObservations = new Map();
    const workObservations = new Map();
    const fingerprint = createHash('sha256');
    let session, previous, activeTurn, model = 'other', partial = false, evidence = 0, last = 0;
    let tokenTotal = 0, elapsedMs = null;

    function day(time) {
        const date = dateKey(time);
        let row = days.get(date);
        if (!row) days.set(date, row = {tokens:null, ms:null, turns:null, models:new Map()});
        return row;
    }

    function taskOf(payload) {
        const id = keyOf(payload.turn_id);
        if (!id) return null;
        let known = turns.get(id);
        if (!known) turns.set(id, known = {id, start:null, done:false, model:null});
        return known;
    }

    function runningTurn(payload) {
        return payload.turn_id == null && openTurns.size === 1 && activeTurn?.start != null && openTurns.has(activeTurn.id)
            ? activeTurn : null;
    }

    function recorded(event) {
        const p = event?.payload;
        if (!plain(p)) return;
        const time = timestamp(event.timestamp);
        if (event.type === 'session_meta') {
            if (session) return;
            const id = keyOf(p.id);
            if (!id) return;
            session = {id, created:timestamp(p.timestamp) ?? time, role:sourceRole(p), ...projectOf(p,projectNames),
                fork:!!p.forked_from_id, linked:!!p.parent_thread_id};
            fingerprint.update(JSON.stringify([session.created, session.folder, session.origin, session.role]));
            return;
        }
        if (!session) return;
        if (session.linked && time !== null && session.created !== null && time < session.created) session.fork = true;
        if (event.type === 'turn_context') {
            const turn = taskOf(p);
            const attempt = turn ?? activeTurn;
            const retry = attempt?.abortedAt !== undefined;
            const effortTurn = turn ?? runningTurn(p);
            const observedModel = modelOf(p);
            fingerprint.update(JSON.stringify(['model',turn?.id,observedModel]));
            // Explicit context may prepare the next attempt before its start.
            // An unbound event can only describe a running, unambiguous retry.
            if (retry && (time === null || attempt.abortedAt === null || time <= attempt.abortedAt ||
                (!turn && (!effortTurn || time < attempt.start)))) return;
            if (retry) {
                if (attempt.modelAt == null || time > attempt.modelAt) {
                    attempt.model = observedModel;
                    attempt.modelAt = time;
                } else if (time === attempt.modelAt && attempt.model !== observedModel) {
                    attempt.model = 'turn_gap';
                }
            }
            if (turn) {
                if (!retry) turn.model = observedModel;
                if (observedModel !== 'other' && time !== null) {
                    if (turn.workModel === undefined) turn.workModel = observedModel;
                    else if (turn.workModel !== observedModel) turn.workModel = null;
                    turn.workModelAt = Math.max(turn.workModelAt ?? time,time);
                }
            }
            if (effortTurn && time !== null && (effortTurn.start === null || time >= effortTurn.start || (retry && turn))) {
                const effort = effortOf(p);
                if (effortTurn.effortAt == null || time > effortTurn.effortAt) {
                    effortTurn.effortAt = time;
                    effortTurn.effort = effort;
                    effortTurn.effortModel = observedModel;
                } else if (time === effortTurn.effortAt) {
                    if (retry && observedModel !== effortTurn.effortModel) effortTurn.effort = false;
                    else if (effort !== effortTurn.effort) {
                        effortTurn.effort = effort === false || effortTurn.effort === false || (effort && effortTurn.effort) ? false : null;
                    }
                }
            }
            if (!turn?.aborted && (!turn || !activeTurn || activeTurn.id === turn.id)) model = retry ? attempt.model : observedModel;
            return;
        }
        if (event.type !== 'event_msg') return;
        if (p.type === 'task_started') {
            activeTurn = taskOf(p);
            if (activeTurn) {
                const start = timestamp(p.started_at) ?? time;
                if (!activeTurn.aborted || (start !== null && activeTurn.abortedAt !== null && start > activeTurn.abortedAt)) {
                    activeTurn.start = start;
                    activeTurn.aborted = false;
                    openTurns.add(activeTurn.id);
                }
            }
            model = activeTurn?.aborted ? 'turn_gap' : activeTurn?.model ?? 'turn_gap';
            return;
        }
        if (p.type === 'turn_aborted') {
            const turn = taskOf(p) ?? runningTurn(p);
            if (turn && !turn.aborted && (time === null || turn.start === null || time >= turn.start)) {
                turn.aborted = true;
                turn.abortedAt = time;
                turn.abortedModel = turn.model;
                turn.model = null;
                turn.modelAt = undefined;
                turn.effort = null;
                turn.effortAt = undefined;
                turn.effortModel = undefined;
                turn.workModel = undefined;
                turn.workModelAt = undefined;
                if (activeTurn===turn) model = 'turn_gap';
                openTurns.delete(turn.id);
            }
            return;
        }
        if (DONE.has(p.type)) {
            const doneTime = timestamp(p.completed_at) ?? time;
            if (doneTime === null || (session.fork && (session.created === null || doneTime < session.created)) ||
                (p.status && p.status !== 'completed' && p.status !== 'complete')) return;
            const turn = taskOf(p);
            if (!turn || turn.done || turn.aborted || (turn.start !== null && doneTime < turn.start)) return;
            const reportedStart = timestamp(p.started_at);
            if (turn.abortedAt != null && reportedStart !== null && reportedStart <= turn.abortedAt) return;
            if (session.fork && (turn.start === null || turn.start < session.created)) {
                partial = true;
                return;
            }
            turn.done = true;
            openTurns.delete(turn.id);
            const start = reportedStart ?? turn.start;
            const duration = natural(p.duration_ms) ? p.duration_ms : start !== null && start <= doneTime ? doneTime - start : null;
            const row = day(doneTime);
            row.turns = (row.turns ?? 0) + 1;
            const fallback = session.role === 'guardian' ? 'guardian_unreported' : 'turn_gap';
            const taskModel = turn.workModelAt <= doneTime ? turn.workModel ?? fallback : fallback;
            workObservations.set(evidence,{day:dateKey(doneTime),model:taskModel,ms:duration});
            if (duration !== null) {
                row.ms = (row.ms ?? 0) + duration;
                elapsedMs = (elapsedMs ?? 0) + duration;
            } else {
                row.missingDuration = true;
                partial = true;
            }
            fingerprint.update(JSON.stringify(['task', turn.id, doneTime, duration]));
            evidence++;
            last = Math.max(last, doneTime);
            return;
        }
        if (p.type !== 'token_count') return;
        const counter = vector(p.info?.total_token_usage);
        if (!counter || time === null) return;
        const explicitTurn = taskOf(p);
        const associated = explicitTurn ?? activeTurn;
        if (session.fork && (session.created === null || time < session.created ||
            associated?.start == null || associated.start < session.created)) {
            // Inherited history is the baseline, not evidence of fresh activity.
            previous = counter;
            return;
        }
        if (previous && counter[4] === previous[4]) return;
        if (previous && counter[4] < previous[4]) {
            // A smaller cumulative value can be replayed history. No extra tokens are assigned.
            partial = true;
            return;
        }
        const delta = previous ? counter.map((value,index) => value - previous[index]) : counter;
        previous = counter;
        if (delta[4] === 0 && counter[4] !== 0) return;
        const row = day(time);
        if (delta[4] === 0 && row.tokens !== null) return;
        row.tokens = (row.tokens ?? 0) + delta[4];
        if (delta[4] > 0) {
            const beforeRetry = associated?.abortedAt != null && associated.start !== null && time < associated.start;
            const beforeContext = associated?.modelAt > time;
            // A trailing counter can still report usage from the aborted model.
            // A future retry's context is not evidence for those earlier tokens.
            let code = associated?.aborted ? associated.abortedModel ?? 'turn_gap' : beforeRetry || beforeContext ? 'turn_gap' :
                associated?.model ?? (associated && associated!==activeTurn ? 'turn_gap' : model);
            if (session.role === 'guardian' && (code === 'other' || code === 'turn_gap')) code = 'guardian_unreported';
            const split = parts(delta);
            const lastUsage = p.info?.last_token_usage;
            const needsWrite = Object.hasOwn(p.info.total_token_usage,'cache_write_input_tokens') || delta[5] !== 0;
            const request = needsWrite && !natural(lastUsage?.cache_write_input_tokens) ? null : vector(lastUsage);
            const requestSplit = request ? parts(request) : null;
            const measured = split[5] > 0 && request?.[4] === delta[4] && requestSplit?.[5] === 0 ? requestSplit : split;
            addVector(row.models, code, measured);
            const effortTurn = explicitTurn ?? runningTurn(p);
            const hasSettingContext = !associated?.aborted && !beforeRetry && effortTurn?.effortAt <= time && code === effortTurn.effortModel &&
                (effortTurn.start === null || effortTurn.start <= time);
            const settingOnly = measured[3] === 0 && measured[5] === 0 && hasSettingContext && !effortTurn.aborted &&
                (effortTurn.abortedAt == null || effortTurn.effortAt > effortTurn.abortedAt) &&
                code !== 'other' && code === effortTurn.effortModel && natural(p.info.total_token_usage.reasoning_output_tokens) &&
                (lastUsage == null || (requestSplit?.[5] === 0 && request[4] > 0 &&
                    requestSplit.every((value,index)=>value <= measured[index])));
            if (measured[3] > 0 || settingOnly) {
                const effort = hasSettingContext ? effortTurn.effort : null;
                let reasoning = measured[3];
                // The last request can be smaller than the delta. Equal totals
                // with inconsistent components cannot corroborate an effort.
                if (lastUsage != null) {
                    reasoning = requestSplit?.every((value,index)=>value <= measured[index]) ? requestSplit[3] : 0;
                }
                // The evidence index aligns observations across matching session fingerprints.
                effortObservations.set(evidence,{day:dateKey(time),model:code,reasoning,effort,settingOnly});
            }
            tokenTotal += delta[4];
        }
        fingerprint.update(JSON.stringify(['token', associated?.id ?? null, time, counter]));
        evidence++;
        last = Math.max(last, time);
    }

    function finish(incomplete) {
        if (!session) return null;
        return {...session, days, effortObservations, workObservations, tokenTotal, elapsedMs, evidence, last, partial:partial || incomplete,
            fingerprint:fingerprint.digest('hex')};
    }
    return {recorded, finish};
}

export function hours(ms) {
    return ms === null ? null : ms / HOUR_MS;
}

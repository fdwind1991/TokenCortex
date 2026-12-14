import { addVector, dateKey, natural, projectOf, safeTime, sha } from './counters.mjs';

const FAMILIES = '(opus|sonnet|haiku)';
const MODEL = new RegExp(
    '^claude-(?:' + FAMILIES + '(?:-\\d+){0,4}|(?:\\d+-){1,2}' + FAMILIES + '(?:-\\d+){0,2})(?:-latest)?(?:\\[(?:1m|200k)\\])?$',
);
const ROLES = new Set(('main guardian other default architect developer explorer worker security_specialist ' +
    'test_executor independent_reviewer orchestrator frontend_specialist engine_specialist ' +
    'catalog_specialist content_manager').split(' '));
const COMPLETE = new Set(['end_turn','max_tokens','stop_sequence','tool_use','pause_turn',
    'refusal','model_context_window_exceeded']);
const present = object => object !== null && typeof object === 'object' && !Array.isArray(object);
const identifier = value => typeof value === 'string' && value.length > 0 && value.length <= 2048 &&
    value.length === value.trim().length && !/[\x00-\x1f]/.test(value);
const idHash = (kind,value) => identifier(value) ? sha('claude:' + kind + ':' + value) : null;

function modelFamily(value) {
    const matched = typeof value === 'string' && value.length <= 100 && MODEL.exec(value);
    return matched ? 'claude-' + (matched[1] ?? matched[2]) : 'other';
}

function usageVector(usage) {
    let bad = false;
    function component(object,key) {
        if (!Object.hasOwn(object,key)) return null;
        if (!natural(object[key])) {
            bad = true;
            return null;
        }
        return object[key];
    }
    const input = component(usage,'input_tokens');
    const read = component(usage,'cache_read_input_tokens');
    const output = component(usage,'output_tokens');
    let write = component(usage,'cache_creation_input_tokens');
    if (!Object.hasOwn(usage,'cache_creation_input_tokens') && present(usage.cache_creation)) {
        const short = component(usage.cache_creation,'ephemeral_5m_input_tokens');
        const long = component(usage.cache_creation,'ephemeral_1h_input_tokens');
        if (short !== null || long !== null) {
            const total = (short ?? 0) + (long ?? 0);
            if (natural(total)) write = total;
            else bad = true;
        }
    }
    // Claude reports generated tokens together, including any thinking.
    return {values:[input,read,output,write],bad};
}

/** Reduce one Claude Code JSONL file to structured, pseudonymous usage evidence. */
export function claudeCounter(projectNames = false) {
    const records = [];
    let partial = false;
    function recorded(event) {
        const message = event?.message;
        if (event?.type !== 'assistant' || !present(message?.usage) ||
            (message.role != null && message.role !== 'assistant')) return;
        const {values,bad} = usageVector(message.usage);
        partial ||= bad;
        if (values.every(value=>value === null)) return;
        const id = idHash('session',event.sessionId);
        const msg = idHash('message',message.id);
        const request = idHash('request',event.requestId);
        const time = safeTime(event.timestamp)?.at;
        if (!id || (!msg && !request) || !natural(time)) {
            partial = true;
            return;
        }
        const role = ROLES.has(event.agent_role) ? event.agent_role : 'other';
        records.push({id,msg,request,time,role,...projectOf(event,projectNames),model:modelFamily(message.model),
            terminal:COMPLETE.has(message.stop_reason),sidechain:event.isSidechain===true,values});
    }
    return {recorded, finish:incomplete=>({records,partial:partial || !!incomplete})};
}

function stronger(left,right) {
    if (left.terminal !== right.terminal) return left.terminal ? left : right;
    if (left.terminal && left.time !== right.time) return left.time > right.time ? left : right;
    if ((left.values[2] ?? -1) !== (right.values[2] ?? -1)) return (left.values[2] ?? -1) > (right.values[2] ?? -1) ? left : right;
    const leftCount = left.values.filter(value=>value !== null).length;
    const rightCount = right.values.filter(value=>value !== null).length;
    if (leftCount !== rightCount) return leftCount > rightCount ? left : right;
    if (left.time !== right.time) return left.time > right.time ? left : right;
    for (let index=0; index<4; index++) {
        if (left.values[index] !== right.values[index]) return (left.values[index] ?? -1) < (right.values[index] ?? -1) ? left : right;
    }
    return left.id < right.id ? left : right;
}

function ownership(left,right) {
    if (left.time !== right.time) return left.time < right.time ? left : right;
    if (left.sidechain !== right.sidechain) return left.sidechain ? right : left;
    if ((left.role === 'other') !== (right.role === 'other')) return left.role === 'other' ? right : left;
    if (!!left.origin !== !!right.origin) return left.origin ? left : right;
    return left.id < right.id ? left : right;
}

function consensus(values) {
    return values.size === 1 ? values.values().next().value : null;
}

/** Reconcile per-message cumulative Claude observations across all input files. */
export function claudeReadings(chunks) {
    let partial = false;
    const requestMessages = new Map();
    for (const chunk of chunks) {
        partial ||= !!chunk?.partial;
        for (const {request,msg} of chunk?.records ?? []) {
            if (!request || !msg) continue;
            if (!requestMessages.has(request)) requestMessages.set(request, new Set());
            requestMessages.get(request).add(msg);
        }
    }

    const groups = new Map();
    for (const chunk of chunks) {
        for (const row of chunk?.records ?? []) {
            const candidates = requestMessages.get(row.request);
            if (!row.msg && candidates?.size > 1) {
                partial = true;
                continue;
            }
            const identity = row.msg ?? (candidates && consensus(candidates)) ?? row.request;
            let group = groups.get(identity);
            if (!group) groups.set(identity, group = {
                reported:Array.from({length:4},()=>new Set()),
                terminal:Array.from({length:4},()=>new Set()), models:new Set(), strongest:row, owner:row,
            });
            group.strongest = stronger(group.strongest,row);
            group.owner = ownership(group.owner,row);
            if (row.model !== 'other') group.models.add(row.model);
            for (let index=0; index<4; index++) {
                const value = row.values[index];
                if (value === null) continue;
                group.reported[index].add(value);
                if (row.terminal) group.terminal[index].add(value);
            }
        }
    }

    const sessions = new Map();
    for (const {reported,terminal,strongest,owner,models} of groups.values()) {
        // Input is fixed per request. Earlier output is only a lower bound if final output is missing.
        if (strongest.terminal && strongest.values[2] === null) partial = true;
        const [input,read,output,write] = strongest.values.map((value,index)=>value ?? consensus(reported[index]));
        if (input === null || output === null || terminal.some(options=>options.size > 1) || models.size > 1) partial = true;
        const values = [input ?? 0,read ?? 0,output ?? 0,0,write ?? 0,0];
        const volume = values.reduce((total,value)=>total + value,0);
        if (!natural(volume)) {
            partial = true;
            continue;
        }
        let session = sessions.get(owner.id);
        if (!session) sessions.set(owner.id,session = {
            id:owner.id, role:owner.role, folder:owner.folder, origin:owner.origin, kind:owner.kind, label:owner.label,
            created:owner.time, last:strongest.time, tokenTotal:0, elapsedMs:null, days:new Map(),
        });
        if (!natural(session.tokenTotal + volume)) {
            partial = true;
            continue;
        }
        session.created = Math.min(owner.time,session.created);
        session.last = Math.max(strongest.time,session.last);
        session.tokenTotal += volume;
        if (session.role !== owner.role) session.role = 'other';
        // Project hints must agree across observations of a single session.
        if (session.origin !== owner.origin) session.origin = null;
        if (session.folder !== owner.folder) session.folder = null;
        if (session.label?.repository ? !session.origin : !session.folder) session.label = null;
        if (session.kind !== owner.kind) session.kind = 'folder';
        const date = dateKey(strongest.time);
        let day = session.days.get(date);
        if (!day) session.days.set(date,day = {tokens:0,turns:null,ms:null,models:new Map()});
        day.tokens += volume;
        const model = models.size > 1 ? 'other' : consensus(models) ?? 'other';
        if (volume) addVector(day.models,model,values);
    }
    return {readings:[...sessions.values()],partial};
}

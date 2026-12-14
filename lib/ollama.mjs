import { addVector, dateKey, natural, safeTime, sha } from './counters.mjs';

const FAMILIES = new Set([
    'codellama','deepseek-r1','gemma2','gemma3','gpt-oss','llama2','llama3','llama3.1',
    'llama3.2','llama3.3','mistral','mistral-small','mixtral','phi3','phi4','qwen2',
    'qwen2.5','qwen2.5-coder','qwen3','qwen3-coder','qwen3.5','smollm2',
]);
const FAMILY = /^([a-z0-9.-]+)(?::(latest|[0-9]{1,3}(?:\.[0-9])?b))?$/i;
const GIN = /^\[GIN\]\s+(\d{4})\/(\d{2})\/(\d{2})\s+-\s+(\d{2}:\d{2}:\d{2})\s*\|\s*(\d{3})\s*\|[^|]*\|[^|]*\|\s*([A-Z]+)\s+"([^"]+)"\s*$/;
const TIMING = /^\s*slot\s+print_timing:\s*id\s+(\d+)\s*\|\s*task\s+(\d+)\s*\|\s*(prompt eval|eval|total) time\s*=\s*(\d+(?:\.\d+)?)\s+ms\s*\/\s*(\d+)\s+tokens\b/;
const PREAMBLE = /^slot\s+print_timing:\s*id\s+(\d+)\s*\|\s*task\s+(\d+)\s*\|\s*n_gen\s*=\s*\d+(?:\s*,\s*n_past\s*=\s*\d+|\s*,\s*tg\s*=\s*[\d.]+\s*t\/s,\s*tg_3s\s*=\s*[\d.]+\s*t\/s)?\s*$/;
const ANCILLARY = /^slot\s+print_timing:\s*id\s+(\d+)\s*\|\s*task\s+(\d+)\s*\|\s*(?:graphs reused\s*=\s*\d+|graph reallocs\s*=\s*\d+\s*\/\s*\d+\s*\(same size\)\s*\/\s*\(changed size\))\s*$/;
const IDLE = /^srv\s+update_slots:\s*all slots are idle\s*$/;
const RELEASE = /^\s*slot\s+release:\s*id\s+(\d+)\s*\|\s*task\s+(\d+)\s*\|/;
const OPEN_TIMESTAMP = /(?:^(?:time="?)?|\stime="?)(\d{4}-\d{2}-\d{2}T[^\s"]+)/;
const GENERATION = new Set(['/api/chat','/api/generate','/v1/chat/completions','/v1/completions']);
const MAX_FILE_EVENTS = 50000;

function knownModel(value) {
    if (typeof value !== 'string' || value.length > 64) return 'other';
    const match = FAMILY.exec(value);
    if (!match) return 'other';
    const name = match[1].toLowerCase();
    if (!FAMILIES.has(name)) return 'other';
    if (name==='qwen2.5-coder' && match[2]?.toLowerCase()==='7b') return 'qwen2.5-coder:7b';
    return name;
}

function access(line) {
    const match = GIN.exec(line);
    if (!match) return null;
    const [,year,month,day,clock,status,verb,path] = match;
    const date = year+'-'+month+'-'+day;
    // The local Ollama server records wall-clock time in its access log.
    const at = Date.parse(date+'T'+clock);
    if (!Number.isFinite(at) || dateKey(at)!==date || +clock.slice(0,2)>23 ||
        +clock.slice(3,5)>59 || +clock.slice(6,8)>59) return null;
    return {date,at,success:status==='200' && verb==='POST' && GENERATION.has(path)};
}

function eventOf(at,date,model,input,output,identity) {
    return {at,date,model,input,output,id:sha(JSON.stringify(identity))};
}

/** Process one file. Intermediate state contains only validated counts and timing evidence. */
export function ollamaCounter() {
    const responses = new Map(), timings = new Map();
    let partial = false, before = null, pending = null, heading = null, barred = false;

    function add(target,event) {
        if (target.size>=MAX_FILE_EVENTS) partial = true;
        else target.set(event.id,event);
    }

    function recorded(event) {
        if (event?.done!==true ||
            (!Object.hasOwn(event,'prompt_eval_count') && !Object.hasOwn(event,'eval_count'))) return;
        const time = safeTime(event.created_at ?? event.timestamp);
        const input = event.prompt_eval_count, output = event.eval_count;
        if (!time || !natural(input) || !natural(output) || !natural(input+output)) {
            partial = true;
            return;
        }
        const model = knownModel(event.model);
        add(responses,eventOf(time.at,dateKey(time.at),model,input,output,
            ['response',time.at,time.precision,model,input,output]));
    }

    function broken() {
        pending = null;
        heading = null;
        barred = true;
        partial = true;
    }

    function line(text) {
        const value = text.trim();
        if (value.startsWith('{')) {
            try { recorded(JSON.parse(value)); }
            catch (error) {
                if (!(error instanceof SyntaxError)) throw error;
                if (/"(?:done|prompt_eval_count|eval_count)"\s*:/.test(value)) partial = true;
            }
            return;
        }
        const end = access(value);
        if (end) {
            if (pending) {
                const {key,prompt,output,start} = pending;
                if (!barred && end.success && output && start && end.date===start.date && end.at>=start.at) {
                    const {count:input} = prompt, {count:generated} = output;
                    if (natural(input+generated)) add(timings,eventOf(end.at,end.date,'other',input,generated,
                        ['timing',end.at,key,prompt,output]));
                    else partial = true;
                } else partial = true;
            }
            if (heading) partial = true;
            pending = null;
            heading = null;
            barred = false;
            before = end;
            return;
        }
        const preamble = PREAMBLE.exec(value);
        if (preamble) {
            if (barred) return;
            const key = preamble[1]+':'+preamble[2];
            if (pending || (heading && heading!==key)) broken();
            else heading = key;
            return;
        }
        const ancillary = ANCILLARY.exec(value);
        if (ancillary) {
            if (barred) return;
            if (!pending || ancillary[1]+':'+ancillary[2]!==pending.key || !pending.total || pending.released) broken();
            return;
        }
        if (IDLE.test(value) && pending?.released) return;
        const timing = TIMING.exec(value);
        if (timing) {
            if (barred) return;
            const [,slot,task,phase,ms,countText] = timing;
            const key = slot+':'+task, count = Number(countText);
            if (!natural(count) || !Number.isFinite(Number(ms))) return broken();
            const datum = {count, ms:Number(ms)};
            if (phase==='prompt eval') {
                if (pending || (heading && heading!==key)) return broken();
                heading = null;
                pending = {key,prompt:datum,start:before};
            } else if (!pending || pending.key!==key) broken();
            else if (phase==='eval') {
                if (pending.output || pending.released) broken();
                else pending.output = datum;
            } else if (!pending.output || pending.total || pending.released || count!==pending.prompt.count+pending.output.count) broken();
            else pending.total = true;
            return;
        }
        const release = RELEASE.exec(value);
        if (release && pending) {
            if (release[1]+':'+release[2]!==pending.key || !pending.output || pending.released) broken();
            else pending.released = true;
            return;
        }
        const marker = OPEN_TIMESTAMP.exec(value);
        const time = marker && safeTime(marker[1]);
        if (marker || value.startsWith('[GIN]')) {
            if (pending || heading) broken();
            before = time ? {at:time.at,date:dateKey(time.at)} : null;
        } else if ((pending || heading) && /^(?:slot\s+(?:print_timing|release|update_slots|launch_slot_)|srv\s+update_slots:)/.test(value)) {
            broken();
        }
    }

    return {
        recorded,line,
        finish(incomplete = false) {
            return {responses:[...responses.values()],timings:[...timings.values()],
                partial:partial || Boolean(incomplete || pending || heading)};
        },
    };
}

/** Reduce cached per-file evidence into one local source reading. */
export function ollamaReadings(chunks) {
    const responses = new Map(), timings = new Map();
    let partial = false;
    for (const chunk of chunks) {
        partial ||= chunk.partial;
        for (const event of chunk.responses) responses.set(event.id,event);
        for (const event of chunk.timings) timings.set(event.id,event);
    }
    const responseDays = new Set([...responses.values()].map(item => item.date));
    const days = new Map();
    let created = Infinity, last = -Infinity, tokenTotal = 0, evidence = 0, usedTimings = false;
    for (const [source,events] of [['response',responses],['timing',timings]]) {
        for (const {at,date,model,input,output} of events.values()) {
            if (source==='timing' && responseDays.has(date)) {
                // Coverage ranges can overlap without a common request identity.
                partial = true;
                continue;
            }
            const total = input + output;
            if (!natural(tokenTotal+total)) { partial = true; continue; }
            let row = days.get(date);
            if (!row) {
                row = {models:new Map(),tokens:0,turns:null,ms:null};
                days.set(date,row);
            }
            if (total) addVector(row.models,model,[input,0,output,0,0,0]);
            row.tokens += total;
            tokenTotal += total;
            created = Math.min(created,at);
            last = Math.max(last,at);
            evidence++;
            if (source==='timing') usedTimings = true;
        }
    }
    if (!evidence) return {readings:[],partial,usedTimings};
    const id = sha('tokencortex:ollama:counter');
    const reading = {
        id, role:'other', folder:null, origin:null, kind:'unknown', created, last,
        tokenTotal, elapsedMs:null, days, partial, evidence,
    };
    return {readings:[reading],partial,usedTimings};
}

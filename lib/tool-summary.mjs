import { reconcileToolLabel } from './tools.mjs';

const DAY_MS = 86400000;
const LOOKBACK = 364;
const BATCH_SIZE = 131072;
const HEX = '0123456789abcdef';
const HASH = /^[a-f0-9]{64}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_LENGTHS = [31,28,31,30,31,30,31,31,30,31,30,31];

function isDay(value) {
    if (typeof value !== 'string' || !DAY.test(value)) return false;
    const year = +value.slice(0,4), month = +value.slice(5,7), day = +value.slice(8,10);
    if (month < 1 || month > 12 || day < 1) return false;
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return day <= MONTH_LENGTHS[month-1] + Number(month === 2 && leap);
}

function isObservation(value) {
    // The provider reader owns the tool-name allowlist. Reject malformed metadata
    // here before it can affect deduplication or be returned as a label.
    return value && typeof value.id === 'string' && HASH.test(value.id) &&
        isDay(value.day) && typeof value.name === 'string' && value.name.length <= 64 &&
        value.name.trim() === value.name && value.name.length > 0 &&
        !/[\u0000-\u001f\u007f]/.test(value.name);
}

function count(map,key) {
    map.set(key,(map.get(key) ?? 0)+1);
}

function ordered(map) {
    return Object.fromEntries([...map.keys()].sort().map(key=>[key,map.get(key)]));
}

/** Aggregate one provider's normalized tool observations. IDs stay local. */
export function summarizeTools(chunks,lastDate,partial=false) {
    return summarizeBatches(chunks,lastDate,partial,BATCH_SIZE);
}

/** Include the newest accepted tool day in the source calendar. */
export function summarizeToolsAndDate(chunks,lastDate,partial=false) {
    return collectBatches(chunks,lastDate,partial,BATCH_SIZE,true);
}

/** @internal Kept separate so partition overflow can be tested on a small fixture. */
export function summarizeBatches(chunks,lastDate,partial,batchSize) {
    return collectBatches(chunks,lastDate,partial,batchSize,false).tools;
}

function collectBatches(chunks,lastDate,partial,batchSize,extendDate) {
    // A caller can supply a one-shot iterable. Cache array references, never
    // flatten the records into a second collection.
    const files = [];
    let observations = 0;
    for (const chunk of chunks) {
        if (Array.isArray(chunk)) {
            files.push(chunk);
            observations+=chunk.length;
        } else partial=true;
    }

    const firstDay = date => date === null ? null :
        new Date(Date.parse(date+'T00:00:00Z')-LOOKBACK*DAY_MS).toISOString().slice(0,10);
    let date = isDay(lastDate) ? lastDate : null;
    let start = firstDay(date);
    const totals = new Map(), days = new Map();
    let found = false;
    function consume(call) {
        if (!call) return;
        count(totals,call.name);
        // The end only moves forward, so days outside the moving window
        // cannot become visible again. Process only reconciled calls here.
        if (extendDate && (date === null || call.day > date)) {
            date=call.day;
            start=firstDay(date);
            for (const old of days.keys()) if (old < start) days.delete(old);
        }
        if (start === null || call.day < start || call.day > date) return;
        let bucket = days.get(call.day);
        if (!bucket) days.set(call.day,bucket=new Map());
        count(bucket,call.name);
    }

    function reduce(prefix) {
        const batch = new Map();
        for (const file of files) {
            for (const observation of file) {
                const id = observation?.id;
                if (prefix && (typeof id !== 'string' || !id.startsWith(prefix))) continue;
                if (!isObservation(observation)) {
                    partial=true;
                    continue;
                }
                const known = batch.get(id);
                if (known === null) continue;
                if (known === undefined) {
                    if (batch.size === batchSize) {
                        // This prefix is too dense. Nothing has been counted
                        // yet, so retry its disjoint child prefixes separately.
                        batch.clear();
                        for (const digit of HEX) reduce(prefix+digit);
                        return;
                    }
                    batch.set(id,observation);
                } else if (known.name !== observation.name) {
                    const label = reconcileToolLabel(known.name,observation.name);
                    if (label) {
                        // An older lifecycle record may only identify the MCP family.
                        const specific = label === known.name ? known : observation;
                        const day = known.day < observation.day ? known.day : observation.day;
                        batch.set(id,day === specific.day ? specific : {...specific,day});
                    } else {
                        // A later copy must not restore either conflicting version.
                        batch.set(id,null);
                        partial=true;
                    }
                } else if (observation.day < known.day) {
                    batch.set(id,observation);
                }
            }
        }
        found ||= batch.size>0;
        for (const call of batch.values()) consume(call);
    }

    if (observations <= batchSize) reduce('');
    else {
        const prefixes = new Set();
        for (const file of files) {
            for (const observation of file) {
                // Flag malformed records once even when their IDs don't belong
                // to any hash partition.
                if (isObservation(observation)) prefixes.add(observation.id[0]);
                else partial=true;
            }
        }
        for (const prefix of prefixes) reduce(prefix);
    }
    if (!found) return {date,tools:null};
    const daily = new Map([...days].map(([day,counts])=>[day,ordered(counts)]));
    return {date,tools:{totals:ordered(totals),days:ordered(daily),partial:Boolean(partial || start === null)}};
}

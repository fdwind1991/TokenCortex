// Shared, DOM-free rules for loading, measurement status and renderer ownership.
// Keeping these separate makes recovery paths testable without a browser or GPU.
export const sourceNames = Object.freeze({codex:'Codex', claude:'Claude Code', ollama:'Ollama', all:'All models'});

const diagnosticLabels = Object.freeze({
    parseErrors:'unreadable records',
    readErrors:'files that could not be read',
    oversizedRecords:'oversized records skipped',
    unsupportedCompression:'unsupported compressed files',
    changedFiles:'files changed during the scan',
    discoveryErrors:'locations that could not be checked'
});

export function sourceStatus(source) {
    const diagnostics=Object.entries(diagnosticLabels).flatMap(([key,label])=>{
        const count=source?.diagnostics?.[key];
        return Number.isSafeInteger(count) && count>0 ? [{key,label,count}] : [];
    });
    const measured=Number.isFinite(source?.tokens) && source.tokens>=0;
    const known=['not_found','empty','ready','partial','error'];
    const status=known.includes(source?.status) ? source.status :
        measured ? source.partial || diagnostics.length ? 'partial' : 'ready' :
        diagnostics.length ? 'error' : source?.roots ? 'empty' : 'not_found';
    const labels={not_found:'Not found',empty:'No usable activity',ready:'Ready',partial:'Partial history',error:'Could not read activity'};
    return {id:source?.id,label:sourceNames[source?.id] ?? 'Source',status,
        description:labels[status],diagnostics,
        files:Number.isSafeInteger(source?.files) && source.files>=0 ? source.files : null,
        roots:Number.isSafeInteger(source?.roots) && source.roots>=0 ? source.roots : null};
}

export function activityStatus(data, demo=false) {
    const sources=(Array.isArray(data?.sources) ? data.sources : [])
        .filter(source=>source && ['codex','claude','ollama'].includes(source.id)).map(sourceStatus);
    const relevant=data?.source && data.source!=='all' ? sources.filter(source=>source.id===data.source) : sources;
    const problem=relevant.some(source=>source.status==='partial' || source.status==='error');
    const attention=sources.some(source=>source.status==='error');
    const incomplete=Boolean(data?.partial || problem);
    const failed=Boolean(data?.unavailable && relevant.some(source=>source.status==='error'));
    const label=demo ? 'Synthetic demo' : data?.unavailable ? failed ? 'Reading failed' : 'No activity' :
        incomplete ? 'Partial history' : attention ? 'Source needs attention' : 'Local history';
    const scanned=typeof data?.scannedAt==='string' && Number.isFinite(Date.parse(data.scannedAt)) ? data.scannedAt : null;
    const version=typeof data?.version==='string' && /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(data.version) ? data.version : null;
    return {label,incomplete:!demo && incomplete,attention:!demo && attention,failed,sources,scannedAt:demo ? null : scanned,version};
}

// Require a contiguous calendar, so an invalid feed cannot shift a selected date.
export function usageBounds(data, allowUnknownHours=false) {
    const valid=value=>Number.isFinite(value) && value>=0;
    if (!data || !valid(data.tokens) || (!valid(data.hours) && !(allowUnknownHours && data.hours===null)) ||
        !data.days || !data.roles) return null;
    const dates=Object.keys(data.days).sort();
    if (dates.length!==365 || dates.at(-1)!==data.date) return null;
    const first=Date.parse(dates[0]+'T00:00:00Z');
    if (!Number.isFinite(first)) return null;
    for (let i=0;i<dates.length;i++) {
        const stamp=first+i*86400000;
        if (new Date(stamp).toISOString().slice(0,10)!==dates[i] ||
            !data.days[dates[i]] || typeof data.days[dates[i]]!=='object') return null;
    }
    return {dates,first,end:first+364*86400000};
}

// A single owner survives source changes. Invalidated async results are disposed
// instead of being attached after a retry, lost context or page teardown.
export function createRendererLifecycle() {
    let generation=0, state='idle', current=null, pending=null, request=null;
    const dispose=value=>{ try { value?.dispose?.(); } catch { /* Cleanup must not prevent a retry. */ } };
    const reset=(next='idle')=>{
        if (state==='disposed') return;
        generation++;
        request?.abort();
        request=null;
        pending=null;
        dispose(current);
        current=null;
        state=next;
    };
    return {
        get state() { return state; },
        get current() { return current; },
        load(factory) {
            if (state==='ready') return Promise.resolve(current);
            if (pending) return pending;
            if (state==='lost' || state==='disposed' || state==='failed') return Promise.resolve(null);
            const own=++generation;
            const controller=new AbortController();
            request=controller;
            state='loading';
            pending=Promise.resolve().then(()=>controller.signal.aborted ? null : factory(controller.signal)).then(value=>{
                if (own!==generation) { dispose(value); return null; }
                current=value || null;
                state=current ? 'ready' : 'failed';
                return current;
            },()=>{
                if (own===generation) state='failed';
                return null;
            }).finally(()=>{
                if (own===generation) { pending=null; request=null; }
            });
            return pending;
        },
        reset,
        dispose() { reset('disposed'); }
    };
}

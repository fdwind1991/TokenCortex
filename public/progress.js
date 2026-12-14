// Skip polling entirely on fast reads. Only file counts leave the local reader.
const status = document.querySelector('[data-pending]');
async function update() {
    if (status.hidden || status.parentElement.hidden) return;
    try {
        const response = await fetch('progress.json', {cache:'no-store', credentials:'omit', redirect:'error'});
        const {done, total} = await response.json();
        if (total) status.textContent = 'Reading local activity… ' + done + ' / ' + total + ' files';
    } catch { /* The usage request owns the error state. */ }
    setTimeout(update, 1000);
}
setTimeout(update, 1200);

const root = document.querySelector('[data-usage]');
const sources = {codex:'Codex', claude:'Claude Code', ollama:'Ollama'};
const requested = new URLSearchParams(location.search).get('source');
if (Object.hasOwn(sources, requested)) root.dataset.source = 'usage-' + requested + '.json';

root.addEventListener('usage-source', ({detail:data}) => {
    const source = sources[data.source];
    const get = selector => root.querySelector(selector);
    const compact = new Intl.NumberFormat('en', {notation:'compact',maximumFractionDigits:2});
    const current = data.sources.find(item => item.id === data.source);
    const show = selector => { get(selector).hidden = false; };
    get('[data-copy="macDay"]').textContent = source + ' · Day';
    get('[data-copy="macRange"]').textContent = source + ' · Total';
    get('[data-panel="lens"]').setAttribute('aria-label', 'Sources & views');
    get('#usage-mac').textContent = source + ' activity';
    const note = data.usedTimings
        ? 'Includes partial server timings without model names. '
        : data.source === 'claude' ? 'Includes reported cache reads and writes. ' : '';
    get('[data-source-note]').textContent = note + current.files + ' files checked in ' + current.roots +
        (current.roots === 1 ? ' location.' : ' locations.') + ' Reload to rescan. Empty dates have no usable reading.';
    for (const nav of root.querySelectorAll('[data-sources]')) {
        if (data.sources.length < 2) continue;
        const quick=nav.hasAttribute('data-quick');
        if (quick && data.sources.filter(item=>item.tokens!==null).length<2) continue;
        nav.hidden = false;
        nav.style.gridTemplateColumns = 'repeat(' + data.sources.length + ', minmax(0, 1fr))';
        for (const {id,tokens} of data.sources) {
            if (quick && tokens===null) continue;
            const active = id === data.source;
            const item = document.createElement(active || tokens === null ? 'span' : 'a');
            if (active) item.setAttribute('aria-current','page');
            else if (tokens !== null) item.href = '?source=' + id;
            const amount = document.createElement('small');
            amount.textContent = tokens === null ? 'No data' : compact.format(tokens) + ' tokens';
            item.append(sources[id], amount);
            nav.append(item);
        }
        if (quick) continue;
        const why = document.createElement('small');
        why.textContent = 'Local totals are shown separately because the same request can appear in two sources.';
        nav.append(why);
    }
    if (data.source === 'codex') return;
    root.dataset.split = 'tokens';
    for (const el of root.querySelectorAll('[data-codex-only]')) el.hidden=true;
    for (const el of root.querySelectorAll('[data-detail="cost"],[data-detail="costCoverage"],[data-global="hours"],[data-global="turns"]'))
        el.parentElement.hidden=true;
    get('[data-metric="hours"]').hidden = true;
    get('[data-total="hours"]').parentElement.hidden = true;
    get('[data-hours]').parentElement.hidden = true;
    get('[data-hours-scope]').textContent = 'Input includes recorded cache reads and writes. Task counts and durations are unavailable.';
    show('[data-split="in"]');
    show('[data-split="out"]');
    for (const key of ['hours','turns','cost','efficiency']) get('[data-mode="' + key + '"]').hidden = true;
    for (const key of ['efficiency','hoursPerTask','costPerTask']) get('[data-extra="' + key + '"]').parentElement.hidden = true;
    if (data.source === 'ollama') {
        get('[data-hours-scope]').textContent = 'Only input and output tokens are available. Model names require saved responses.';
        get('[data-overview="sessions"]').hidden = true;
        get('[data-mode="cache"]').hidden = true;
        get('[data-extra="cache"]').parentElement.hidden = true;
    }
});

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
    const sourceScope = data.sources.length > 1
        ? ' Source totals are shown separately because the same request can appear in two sources.' : '';
    get('[data-source-note]').textContent = note + current.files + ' files checked in ' + current.roots +
        (current.roots === 1 ? ' location.' : ' locations.') + ' Reload to rescan. Empty dates have no usable reading.' + sourceScope;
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

// Keep both groups accessible without moving focus into the date controls.
let lens, lensSheet, lensJump, lensViews, lensCompare;
let jumpToViews = false;
const lensResize = new ResizeObserver(syncLensJump);
const lensVisibility = new MutationObserver(syncLensJump);
const lensReducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

function compareScrollTop() {
    const offset = lensCompare.getBoundingClientRect().top - lens.getBoundingClientRect().top;
    return Math.max(0, Math.min(lens.scrollHeight - lens.clientHeight, lens.scrollTop + offset));
}

function syncLensJump() {
    if (!lensJump || !lens.isConnected) return;
    const visible = !lens.closest('[hidden],[inert]') && lens.clientHeight > 0;
    const target = visible ? compareScrollTop() : 0;
    const show = target > 1 && lens.scrollHeight - lens.clientHeight > 1;
    const moveFocus = !show && visible && document.activeElement === lensJump;
    lensJump.hidden = !show;
    if (moveFocus) lensSheet.querySelector('[data-return]').focus({preventScroll:true});
    if (!show) return;

    jumpToViews = lens.scrollTop >= Math.max(1, target - 2);
    const label = jumpToViews ? 'Views ↑' : 'Compare ↓';
    if (lensJump.textContent !== label) {
        lensJump.textContent = label;
        lensJump.setAttribute('aria-controls', (jumpToViews ? lensViews : lensCompare).id);
    }
}

function observeLens() {
    const next = root.querySelector('[data-pane="lens"]');
    if (next !== lens) {
        lensResize.disconnect();
        lensVisibility.disconnect();
        lens = next;
        lensSheet = lens.closest('.usage-sheet');
        lensJump = lensSheet.querySelector('[data-lens-jump]');
        lensViews = lens.querySelector('#usage-lens-views');
        lensCompare = lens.querySelector('#usage-lens-compare');
        for (const section of [lens,lensViews,lensCompare]) lensResize.observe(section);
        for (const section of [lens,lensSheet]) {
            lensVisibility.observe(section,{attributes:true,attributeFilter:['hidden','inert']});
        }
    }
    syncLensJump();
}

root.addEventListener('scroll', event => { if (event.target === lens) syncLensJump(); }, true);
root.addEventListener('click', event => {
    if (event.target.closest('[data-lens-jump]') !== lensJump || lensJump.hidden) return;
    const instant = lensReducedMotion.matches || lens.closest('.usage-static');
    const target = jumpToViews ? 0 : compareScrollTop();
    if (event.detail === 0) {
        const heading = jumpToViews ? lensViews : lensCompare.firstElementChild;
        heading.focus({preventScroll:true});
    }
    lens.scrollTo({top:target,behavior:instant?'instant':'smooth'});
});
root.addEventListener('usage-source', observeLens);
observeLens();

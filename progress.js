// The public site only has the static demo. Never poll for local scan progress there.
const hostedDemo = document.documentElement.hasAttribute('data-hosted-demo');
if (!hostedDemo) {
    const status = document.querySelector('[data-status]');
    const pending = status.querySelector('[data-pending]');
    const meter = pending.querySelector('[data-assembly-meter]');
    const percent = pending.querySelector('[data-assembly-percent]');
    const count = pending.querySelector('[data-assembly-count]');
    const number = new Intl.NumberFormat('en');
    let timer, request, stopped = false;
    const visible = () => !stopped && !status.hidden && !pending.hidden;
    const observer = new MutationObserver(() => { if (!visible()) stop(); });

    function stop() {
        stopped = true;
        clearTimeout(timer);
        request?.abort();
        observer.disconnect();
    }

    function updateMeter(done, total) {
        const measured = total > 0;
        const fraction = measured ? String(done / total) : undefined;
        const label = measured ? number.format(done) + ' / ' + number.format(total) + ' files checked' : 'Counting local files…';
        if (measured) meter.value = Number(fraction);
        else meter.removeAttribute('value');
        percent.textContent = measured ? Math.floor(100 * done / total) + '%' : '—';
        if (count.textContent !== label) count.textContent = label;
        if (status.dataset.fraction !== fraction) {
            if (measured) status.dataset.fraction = fraction;
            else delete status.dataset.fraction;
            status.dispatchEvent(new Event('assembly-progress'));
        }
    }

    async function readProgress() {
        if (!visible()) return stop();
        request = new AbortController();
        const timeout=setTimeout(()=>request?.abort(),5000);
        try {
            const response = await fetch('progress.json', {
                cache:'no-store', credentials:'omit', redirect:'error', signal:request.signal
            });
            if (response.ok) {
                const {done, total} = await response.json();
                if (visible() && Number.isSafeInteger(done) && Number.isSafeInteger(total) && done >= 0 && done <= total) {
                    updateMeter(done, total);
                }
            }
        } catch { /* Progress is advisory. The usage request owns the error state. */ }
        finally {
            clearTimeout(timeout);
            request = null;
            if (visible()) timer = setTimeout(readProgress, 650);
            else stop();
        }
    }

    for (const element of [status, pending]) observer.observe(element, {attributes:true, attributeFilter:['hidden']});
    readProgress();
}

const root = document.querySelector('[data-usage]');
const sources = {codex:'Codex', claude:'Claude Code', ollama:'Ollama', all:'All models'};
const requested = new URLSearchParams(location.search).get('source');
if (!hostedDemo && Object.hasOwn(sources, requested)) root.dataset.source = 'usage-' + requested + '.json';

root.addEventListener('usage-source', ({detail:data}) => {
    const source = sources[data.source];
    const get = selector => root.querySelector(selector);
    const compact = new Intl.NumberFormat('en', {notation:'compact',maximumFractionDigits:2});
    const combined = data.source === 'all';
    const available = new Map(data.sources
        .filter(({id}) => id !== 'all' && Object.hasOwn(sources,id))
        .map(item => [item.id,item]));
    const readableSources = [...available.values()].filter(item=>Number.isFinite(item.tokens));
    if (readableSources.length >= 2 && data.combined?.id === 'all' && Number.isFinite(data.combined.tokens))
        available.set('all',data.combined);
    const choices = [...available.values()].sort((a,b) => Number(b.id==='all')-Number(a.id==='all'));
    const current = available.get(data.source);
    const show = selector => { get(selector).hidden = false; };
    root.toggleAttribute('data-combined',combined);
    get('[data-reading-info]').hidden = !combined;
    get('[data-copy="macDay"]').textContent = source + ' · Day';
    get('[data-copy="macRange"]').textContent = source + ' · Total';
    get('#usage-mac').textContent = combined ? source : source + ' activity';
    const note = data.usedTimings
        ? 'Includes partial server timings without model names. '
        : data.source === 'claude' ? 'Includes reported cache reads and writes. ' : '';
    const sourceScope = available.has('all')
        ? ' All models sums the available sources. Readings may overlap.'
        : data.sources.length > 1 ? ' Source totals are shown separately because the same request can appear in two sources.' : '';
    get('[data-source-note]').textContent = combined
        ? 'Source coverage varies by date. This view adds recorded tokens. Multiple sources can count the same request. Reload to rescan. Empty dates have no usable reading.'
        : note + current.files + ' files checked in ' + current.roots +
        (current.roots === 1 ? ' location.' : ' locations.') + ' Reload to rescan. Empty dates have no usable reading.' + sourceScope;
    get('[data-source-picker]').hidden = choices.length < 2;
    if (choices.length > 1) {
        const nav = get('[data-sources]');
        nav.replaceChildren();
        nav.style.setProperty('--sources',choices.length);
        for (const {id,tokens,status} of choices) {
            const active = id === data.source;
            const item = document.createElement(active || tokens === null ? 'span' : 'a');
            if (active) item.setAttribute('aria-current','page');
            else if (tokens !== null) item.href = '?source=' + id;
            const amount = document.createElement('small');
            const states={not_found:'Not found',empty:'No activity',error:'Read error',partial:'Partial'};
            amount.textContent = tokens === null ? states[status] ?? 'No data' :
                compact.format(tokens) + ' tokens'+(status==='partial'?' · partial':'');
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
    get('[data-hours-scope]').textContent = combined
        ? 'Input includes reported cache reads and writes. Output includes reasoning. Unclassified tokens count only toward the total.'
        : 'Input includes recorded cache reads and writes. Task counts and durations are unavailable.';
    show('[data-split="in"]');
    show('[data-split="out"]');
    for (const key of ['hours','turns','cost','efficiency']) get('[data-mode="' + key + '"]').hidden = true;
    for (const key of ['efficiency','hoursPerTask','costPerTask']) get('[data-extra="' + key + '"]').parentElement.hidden = true;
    if (combined) {
        get('[data-overview="sessions"]').hidden = true;
        get('[data-overview="localTokens"] dt').textContent = 'Combined token readings';
    }
    if (data.source === 'ollama') {
        get('[data-hours-scope]').textContent = 'Only input and output tokens are available. Model names require saved responses.';
        get('[data-overview="sessions"]').hidden = true;
    }
    if (combined || data.source === 'ollama') {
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

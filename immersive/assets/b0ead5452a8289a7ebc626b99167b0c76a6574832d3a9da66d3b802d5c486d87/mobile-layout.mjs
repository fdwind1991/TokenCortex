// This controller only rearranges controls on phone-sized screens. The existing
// application remains the owner of the readings, routes, canvas and playback.
export const MOBILE_QUERY = '(max-width:760px), (max-width:960px) and (max-height:500px) and (pointer:coarse)';

export function createMobileLayout({dialog, signal, state, onPanel, onChart, onHome, onShare, beforeClose}) {
    const get = selector => dialog.querySelector(selector);
    const all = selector => [...dialog.querySelectorAll(selector)];
    const media = matchMedia(MOBILE_QUERY);
    const header = get('.usage-masthead');
    const deck = get('.usage-deck');
    const transport = get('.usage-transport');
    const anchor = document.createComment('timeline position');
    transport.before(anchor);
    const home = get('[data-mobile-home]');
    home.querySelector('span').textContent = 'TokenCortex';
    const menu = get('[data-mobile-open="menu"]');
    const activity = get('[data-mobile-open="activity"]');
    const drawers = all('[data-mobile-drawer-pane]');
    const recovery = get('.usage-recovery');
    const recoveryAnchor = document.createComment('empty selection position');
    recovery.before(recoveryAnchor);
    const shareResult = get('[data-share-result]');
    const shareAnchor = document.createComment('copy feedback position');
    shareResult.before(shareAnchor);
    let openDrawer = null;
    let opener = null;
    let priorInert = null;
    let routeTrigger = null;
    let disposed = false;
    const listen = (node, type, fn, options = {}) => node.addEventListener(type, fn, {...options, signal});
    const usable = node => node?.isConnected && !node.disabled && !node.closest('[hidden],[inert]') && node.getClientRects().length;
    const put = (selector, value) => {
        const node = get(selector);
        if (node.textContent !== value) node.textContent = value;
    };

    function close(restoreFocus = true) {
        if (!openDrawer) return false;
        beforeClose?.();
        const origin = opener;
        for (const drawer of drawers) drawer.hidden = true;
        if (anchor.parentNode) anchor.after(transport);
        if (priorInert) {
            deck.inert = priorInert.deck;
            header.inert = priorInert.header;
        }
        priorInert = null;
        openDrawer = opener = null;
        delete dialog.dataset.mobileDrawer;
        menu.setAttribute('aria-expanded', 'false');
        activity.setAttribute('aria-expanded', 'false');
        if (restoreFocus && media.matches && usable(origin)) origin.focus({preventScroll:true});
        return true;
    }

    function open(name, trigger) {
        if (!media.matches || !get('[data-handoff]').hidden) return;
        if (name === openDrawer) return close();
        close(false);
        const drawer = drawers.find(node => node.dataset.mobileDrawerPane === name);
        if (!drawer) return;
        opener = trigger;
        openDrawer = name;
        if (name === 'activity') get('.usage-mobile-activity-slot').append(transport);
        priorInert = {deck:deck.inert, header:header.inert};
        deck.inert = header.inert = true;
        dialog.dataset.mobileDrawer = name;
        drawer.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        drawer.querySelector('[data-mobile-dismiss]').focus({preventScroll:true});
    }

    function openerFor(name) {
        if (!media.matches) return null;
        if (usable(routeTrigger)) return routeTrigger;
        const target = name === 'filters' ? get('.usage-mobile-header [data-mobile-panel="filters"]') :
            name === 'tools' ? get('.usage-mobile-nav [data-mobile-panel="tools"]') : menu;
        return usable(target) ? target : menu;
    }

    function sync() {
        if (disposed) return;
        const current = state();
        if (media.matches) {
            if (recovery.parentNode !== get('.usage-core')) get('.usage-core').append(recovery);
            if (shareResult.parentNode !== get('.usage-mobile-header')) get('.usage-mobile-header').append(shareResult);
        } else {
            if (recovery.previousSibling !== recoveryAnchor) recoveryAnchor.after(recovery);
            if (shareResult.previousSibling !== shareAnchor) shareAnchor.after(shareResult);
        }
        dialog.dataset.mobileView = current.view === 'brain' && current.chart ? 'list' : current.view;
        for (const button of all('[data-mobile-panel]')) {
            const name = button.dataset.mobilePanel;
            button.setAttribute('aria-expanded', String(name === current.view));
            if (name === 'tools') button.hidden = !current.hasTools;
        }
        for (const button of all('[data-mobile-chart="3"]')) button.hidden = !current.hasRoles;
        get('[data-mobile-share]').disabled = !current.canShare;
        put('[data-mobile-share] span', current.canShare ? 'Copy the selected day' : 'Select one day to enable');
        const count = get('[data-mobile-filter-count]');
        count.hidden = !current.filterCount;
        put('[data-mobile-filter-count]', String(current.filterCount));
        get('.usage-mobile-header [data-mobile-panel="filters"]').setAttribute('aria-label',
            'Filters' + (current.filterCount ? ' · ' + current.filterCount : ''));
    }

    listen(dialog, 'click', event => {
        const trigger = event.target.closest('button');
        if (!trigger || !media.matches) return;
        if (trigger.hasAttribute('data-mobile-open')) open(trigger.dataset.mobileOpen, trigger);
        else if (trigger.hasAttribute('data-mobile-dismiss')) close();
        else if (trigger.hasAttribute('data-mobile-home')) {
            close(false);
            onHome();
            home.focus({preventScroll:true});
        } else if (trigger.hasAttribute('data-mobile-panel')) {
            routeTrigger = opener || trigger;
            close(false);
            try { onPanel(trigger.dataset.mobilePanel); }
            finally { routeTrigger = null; }
        } else if (trigger.hasAttribute('data-mobile-chart')) {
            routeTrigger = opener || trigger;
            close(false);
            try { onChart(Number(trigger.dataset.mobileChart)); }
            finally { routeTrigger = null; }
        } else if (trigger.hasAttribute('data-mobile-share')) {
            close(false);
            onShare();
        }
    });
    listen(dialog, 'keydown', event => {
        if (!openDrawer || event.key !== 'Tab') return;
        const drawer = drawers.find(node => node.dataset.mobileDrawerPane === openDrawer);
        const controls = [...drawer.querySelectorAll('button,a[href],input,select,textarea,[tabindex]')]
            .filter(node => node.tabIndex >= 0 && usable(node));
        const index = controls.indexOf(document.activeElement);
        // Safari's system keyboard setting can skip buttons entirely. Advance
        // explicitly within the drawer so Tab never escapes to browser chrome.
        event.preventDefault();
        const next=index < 0 ? (event.shiftKey ? controls.length - 1 : 0) :
            (index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length;
        controls[next]?.focus({preventScroll:true});
    }, {capture:true});
    // The timeline's existing detail actions still use the application's routes.
    // Restore it before their handlers run, keeping one set of live controls.
    listen(dialog, 'click', event => {
        if (openDrawer && event.target.closest('[data-panel],[data-detail-return]')) close(false);
    }, {capture:true});
    listen(media, 'change', () => {
        const hadDrawer = !!openDrawer;
        close(false);
        sync();
        // A resize must preserve the open report/list, while avoiding focus on
        // controls that just became display:none in either layout.
        if (!usable(document.activeElement) || hadDrawer) {
            const current = state();
            const target = current.view !== 'brain' ? get('.usage-sheet > .usage-bar [data-return]') :
                current.chart ? get('.usage-inspect [data-return]') : media.matches ? home : get('[data-home]');
            if (usable(target)) target.focus({preventScroll:true});
        }
    });
    const dispose = () => {
        if (disposed) return;
        close(false);
        anchor.remove();
        recoveryAnchor.after(recovery);
        recoveryAnchor.remove();
        shareAnchor.after(shareResult);
        shareAnchor.remove();
        delete dialog.dataset.mobileView;
        disposed = true;
    };
    signal.addEventListener('abort', dispose, {once:true});
    sync();
    return {
        get active() { return media.matches; },
        get isOpen() { return !!openDrawer; },
        close, sync, openerFor, dispose,
        chartOpener: () => usable(routeTrigger) ? routeTrigger : menu,
        setReading({value, unit, scope}) {
            put('[data-mobile-value]', value);
            put('[data-mobile-unit]', unit);
            put('[data-mobile-scope]', scope);
        },
    };
}

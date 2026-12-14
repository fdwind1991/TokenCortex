import { test as base, expect } from '@playwright/test';
import { startFixture } from './fixtures.mjs';

// Touch viewports exercise browser layout and input. They are not physical-device tests.
const test = base.extend({
    kind: ['demo', {option:true}],
    app: async ({kind}, use) => {
        const fixture = await startFixture(kind);
        try { await use(fixture); }
        finally { await fixture.close(); }
    },
    javascriptErrors: [async ({page}, use) => {
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await use(errors);
        expect(errors, 'The mobile journey must not throw JavaScript errors').toEqual([]);
    }, {auto:true}],
});

const dialog = page => page.locator('[data-usage] dialog');
const home = page => page.locator('[data-mobile-home]');
const menu = page => page.locator('[data-mobile-open="menu"]');
const drawer = (page, name) => page.locator('[data-mobile-drawer-pane="'+name+'"]');
const paneBack = page => page.locator('.usage-sheet > .usage-bar [data-return]');

async function open(page, app) {
    await page.goto(app.url);
    await expect(dialog(page)).toBeVisible();
    await expect(page.locator('[data-status]')).toBeHidden();
    await expect(home(page)).toBeVisible();
    await home(page).tap();
    await expect(dialog(page)).toHaveAttribute('data-mobile-view','brain');
}

async function reachable(control, {scroll = false} = {}) {
    await expect(control).toBeVisible();
    if (scroll) await control.scrollIntoViewIfNeeded();
    await expect(control).toBeInViewport({ratio:0.99});
    await expect(control).toBeEnabled();
    // Trial action checks hit-testing, including overlays, without changing state.
    await control.click({trial:true});
}

async function noHorizontalOverflow(page) {
    const overflow = await page.evaluate(() => {
        const visible = node => node.getClientRects().length &&
            !node.closest('[hidden],[inert]') && getComputedStyle(node).visibility !== 'hidden';
        const nodes = [document.documentElement, document.querySelector('[data-usage] dialog'),
            ...document.querySelectorAll('[data-pane],[data-mobile-drawer-pane],.usage-mobile-drawer-body')];
        return nodes.filter(node => node && visible(node) && node.scrollWidth > node.clientWidth + 1)
            .map(node => ({element:node.dataset.pane || node.dataset.mobileDrawerPane || node.className || node.tagName,
                client:node.clientWidth,scroll:node.scrollWidth}));
    });
    // The calendar may pan inside its own frame; the page and active pane may not.
    expect(overflow, 'Horizontal scrolling must stay inside the calendar, not the page or drawer').toEqual([]);
}

async function fullContentWidth(page, target) {
    const bounds = await target.boundingBox();
    const viewport = page.viewportSize();
    expect(bounds).not.toBeNull();
    expect(bounds.width).toBeGreaterThanOrEqual(viewport.width - 40);
    expect(bounds.x).toBeGreaterThanOrEqual(-1);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width + 1);
}

async function openMenu(page) {
    await menu(page).tap();
    await expect(dialog(page)).toHaveAttribute('data-mobile-drawer','menu');
    await expect(menu(page)).toHaveAttribute('aria-expanded','true');
    await expect(drawer(page,'menu')).toBeVisible();
}

async function menuPanel(page, name) {
    await openMenu(page);
    await drawer(page,'menu').locator('[data-mobile-panel="'+name+'"]').tap();
    await expect(drawer(page,'menu')).toBeHidden();
    await expect(dialog(page)).toHaveAttribute('data-mobile-view',name);
    await expect(page.locator('[data-pane="'+name+'"]')).toBeVisible();
}

for (const viewport of [
    {width:375,height:667}, {width:390,height:844},
    {width:430,height:932}, {width:844,height:390},
]) {
    test.describe('touch '+viewport.width+'×'+viewport.height, () => {
        test.use({viewport,screen:viewport,isMobile:true,hasTouch:true});
        test('Home and fullscreen drawers keep their controls reachable', async ({page, app}) => {
            await open(page,app);
            await expect(page.locator('.usage-mobile-summary')).toBeVisible();
            for (const selector of ['[data-mobile-scope]','[data-mobile-value]','[data-mobile-unit]']) {
                await expect(page.locator(selector)).not.toBeEmpty();
            }
            for (const selector of ['[data-mobile-home]','.usage-mobile-header [data-mobile-panel="filters"]',
                '[data-mobile-open="menu"]','.usage-mobile-nav [data-mobile-chart="0"]',
                '[data-mobile-open="activity"]','.usage-mobile-nav [data-mobile-panel="tools"]']) {
                await reachable(page.locator(selector));
            }
            await noHorizontalOverflow(page);
            for (const name of ['menu','activity']) {
                const trigger = page.locator('[data-mobile-open="'+name+'"]');
                await trigger.tap();
                const panel = drawer(page,name);
                await expect(panel).toBeVisible();
                await expect(trigger).toHaveAttribute('aria-expanded','true');
                await expect(dialog(page)).toHaveAttribute('data-mobile-drawer',name);
                const bounds = await panel.boundingBox();
                expect(Math.abs(bounds.x)).toBeLessThanOrEqual(1);
                expect(Math.abs(bounds.y)).toBeLessThanOrEqual(1);
                expect(Math.abs(bounds.width - viewport.width)).toBeLessThanOrEqual(1);
                expect(Math.abs(bounds.height - viewport.height)).toBeLessThanOrEqual(1);
                await reachable(panel.locator('[data-mobile-dismiss]'));
                await noHorizontalOverflow(page);
                await panel.locator('[data-mobile-dismiss]').tap();
                await expect(panel).toBeHidden();
                await expect(trigger).toHaveAttribute('aria-expanded','false');
                await expect(trigger).toBeFocused();
            }
        });
    });
}

test.describe('mobile navigation', () => {
    test.use({viewport:{width:390,height:844},isMobile:true,hasTouch:true});

    test('Projects and Models reports return to the same usable ranking', async ({page,app}) => {
        await open(page,app);
        for (const dimension of [0,1]) {
            if (dimension === 0) await page.locator('.usage-mobile-nav [data-mobile-chart="0"]').tap();
            else {
                await openMenu(page);
                await drawer(page,'menu').locator('[data-mobile-chart="1"]').tap();
            }
            await expect(dialog(page)).toHaveAttribute('data-mobile-view','list');
            await fullContentWidth(page,page.locator('.usage-inspect'));
            const rows = page.locator('[data-list] button:not([inert]):visible');
            const selected = rows.nth(Math.min(3,await rows.count()-1));
            await selected.scrollIntoViewIfNeeded();
            const label = await selected.innerText();
            await selected.tap();
            await expect(dialog(page)).toHaveAttribute('data-mobile-view','project');
            await expect(page.locator('[data-project-metric="tokens"]')).not.toHaveText('—');
            await fullContentWidth(page,page.locator('.usage-sheet'));
            await reachable(paneBack(page));
            await noHorizontalOverflow(page);
            await paneBack(page).tap();
            await expect(dialog(page)).toHaveAttribute('data-mobile-view','list');
            await expect(selected).toHaveText(label,{useInnerText:true});
            await expect(selected).toBeFocused();
            await reachable(selected);
            await page.locator('.usage-inspect [data-return]').tap();
            await expect(dialog(page)).toHaveAttribute('data-mobile-view','brain');
        }
        for (const dimension of [3,2]) {
            await openMenu(page);
            await drawer(page,'menu').locator('[data-mobile-chart="'+dimension+'"]').tap();
            await expect(dialog(page)).toHaveAttribute('data-mobile-view','list');
            await expect(page.locator('[data-list] button:not([inert]):visible').first()).toBeVisible();
            await noHorizontalOverflow(page);
            await page.locator('.usage-inspect [data-return]').tap();
        }
    });

    test('each menu page uses the full content width and keeps Back available', async ({page,app}) => {
        await open(page,app);
        for (const name of ['tools','lens','details','profile','year']) {
            await menuPanel(page,name);
            await fullContentWidth(page,page.locator('.usage-sheet'));
            await reachable(paneBack(page));
            await noHorizontalOverflow(page);
            if (name === 'tools') {
                await page.locator('[data-tool-family="MCP"]').tap();
                await expect(page.locator('[data-tool-family="MCP"]')).toHaveAttribute('aria-pressed','true');
                await reachable(page.locator('[data-tool-list] button:visible').first(),{scroll:true});
            } else if (name === 'lens') {
                await reachable(page.locator('[data-compare-form] input[name="start"]'),{scroll:true});
                await reachable(paneBack(page));
            } else if (name === 'profile') {
                await expect(page.locator('[data-build-info]')).not.toBeEmpty();
                await reachable(page.locator('[data-pane="profile"] [data-reload]'),{scroll:true});
            } else if (name === 'year') {
                await expect(page.locator('[data-calendar-mode="flat"]')).toHaveAttribute('aria-pressed','true');
                await expect(page.locator('[data-calendar-frame]')).toBeVisible();
                await reachable(page.locator('[data-calendar-mode="depth"]'));
                const day = page.locator('[data-calendar] button:not([disabled])').first();
                await reachable(day,{scroll:true});
                await noHorizontalOverflow(page);
            }
            await paneBack(page).tap();
            await expect(dialog(page)).toHaveAttribute('data-mobile-view','brain');
            await reachable(menu(page));
            expect(await page.evaluate(()=>!!document.activeElement.closest('[hidden],[inert]'))).toBe(false);
        }
    });

    test('menu keyboard focus stays inside the drawer and Escape restores its opener', async ({page,app}) => {
        await open(page,app);
        await openMenu(page);
        const panel = drawer(page,'menu');
        const count = await panel.locator('button:visible').count();
        for (const key of ['Tab','Shift+Tab']) {
            for (let i=0;i<count+2;i++) {
                await page.keyboard.press(key);
                expect(await panel.evaluate(node=>node.contains(document.activeElement))).toBe(true);
                expect(await page.evaluate(()=>!!document.activeElement.closest('[inert]'))).toBe(false);
            }
        }
        await page.keyboard.press('Escape');
        await expect(panel).toBeHidden();
        await expect(menu(page)).toBeFocused();
        await expect(menu(page)).toHaveAttribute('aria-expanded','false');
        await reachable(page.locator('.usage-mobile-nav [data-mobile-panel="tools"]'));
    });

    test('Activity keeps one timeline, closes date editing, and restores desktop after resize', async ({page,app}) => {
        await open(page,app);
        const transport = await page.locator('.usage-transport').elementHandle();
        const originalParent = await transport.evaluateHandle(node=>node.parentElement);
        const trigger = page.locator('[data-mobile-open="activity"]');
        await trigger.tap();
        expect(await transport.evaluate(node=>node.closest('[data-mobile-drawer-pane]')?.dataset.mobileDrawerPane)).toBe('activity');
        await expect(page.locator('.usage-transport')).toHaveCount(1);
        await page.locator('[data-dates]').tap();
        await expect(page.locator('[data-custom]')).toBeVisible();
        await reachable(page.locator('[data-custom] input[name="from"]'),{scroll:true});
        await reachable(page.locator('[data-custom] input[name="to"]'),{scroll:true});
        await page.locator('[data-custom] [data-cancel]').tap();
        await expect(page.locator('[data-custom]')).toBeHidden();
        await drawer(page,'activity').locator('[data-mobile-dismiss]').tap();
        expect(await transport.evaluate((node,parent)=>node.parentElement===parent,originalParent)).toBe(true);
        await expect(trigger).toBeFocused();
        await trigger.tap();
        await page.locator('[data-dates]').tap();
        await page.setViewportSize({width:1280,height:800});
        await expect(page.locator('.usage-mobile-header')).toBeHidden();
        await expect(drawer(page,'activity')).toBeHidden();
        await expect(dialog(page)).not.toHaveAttribute('data-mobile-drawer',/./);
        await expect(page.locator('[data-custom]')).toBeHidden();
        expect(await transport.evaluate((node,parent)=>node.parentElement===parent,originalParent)).toBe(true);
        await expect(page.locator('.usage-transport')).toHaveCount(1);
        expect(await transport.evaluate(node=>!!node.closest('[inert]'))).toBe(false);
        await reachable(page.locator('[data-home]'));
        await page.locator('[data-panel="tools"]').tap();
        await expect(page.locator('[data-pane="tools"]')).toBeVisible();
        await page.setViewportSize({width:390,height:844});
        await expect(dialog(page)).toHaveAttribute('data-mobile-view','tools');
        await reachable(paneBack(page));
        await home(page).tap();
        await expect(dialog(page)).toHaveAttribute('data-mobile-view','brain');
        await reachable(trigger);
        await originalParent.dispose();
        await transport.dispose();
    });

    test('Copy date enables for one day, reports clipboard failure, and cancels an expired link visibly', async ({page,app}) => {
        await page.addInitScript(() => {
            window.__copyDateAttempts = [];
            Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
                writeText:async value => {
                    window.__copyDateAttempts.push(value);
                    throw new DOMException('Denied by the synthetic fixture','NotAllowedError');
                },
            }});
        });
        await open(page,app);
        await openMenu(page);
        const copy = drawer(page,'menu').locator('[data-mobile-share]');
        await expect(copy).toBeDisabled();
        await expect(copy).toContainText('Select one day to enable');
        await drawer(page,'menu').locator('[data-mobile-dismiss]').tap();
        await page.locator('.usage-step [data-day-step="-1"]').tap();
        await openMenu(page);
        await expect(copy).toBeEnabled();
        await copy.tap();
        const handoff = page.locator('[data-handoff]');
        await expect(drawer(page,'menu')).toBeHidden();
        await expect(handoff).toBeVisible();
        await expect(handoff).not.toHaveAttribute('data-expired');
        await expect(handoff.locator('[data-share-confirm]')).toBeFocused();
        await reachable(handoff.locator('[data-share-confirm]'));
        await handoff.locator('[data-share-confirm]').tap();
        const feedback = page.locator('.usage-mobile-header [data-share-result]');
        await expect(feedback).toHaveText('Unable to copy');
        await expect(feedback).toBeVisible();
        await expect(feedback).toBeInViewport({ratio:0.99});
        await expect(handoff).toBeHidden();
        await expect(menu(page)).toBeFocused();
        await reachable(menu(page));
        const attempts = await page.evaluate(()=>window.__copyDateAttempts);
        expect(attempts).toHaveLength(1);
        expect(attempts[0]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        await noHorizontalOverflow(page);

        await page.evaluate(()=>{location.hash='codex-usage-1900-01-01';});
        await expect(handoff).toBeVisible();
        await expect(handoff).toHaveAttribute('data-expired','');
        await reachable(handoff.locator('[data-share-cancel]'));
        await handoff.locator('[data-share-cancel]').tap();
        await expect(handoff).toBeHidden();
        expect(new URL(page.url()).hash).toBe('');
        await expect(menu(page)).toBeFocused();
        await reachable(menu(page));
        expect(await page.locator('.usage-deck').evaluate(node=>node.inert)).toBe(false);
        expect(await page.evaluate(()=>!!document.activeElement.closest('[hidden],[inert]'))).toBe(false);
    });

    test('the mobile routes remain usable without WebGL', async ({page,app}) => {
        await page.addInitScript(() => {
            const getContext = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function(type,...args) {
                return /^(webgl2?|experimental-webgl)$/.test(type) ? null : getContext.call(this,type,...args);
            };
        });
        await open(page,app);
        await expect(page.locator('[data-renderer-status]')).toBeVisible();
        await reachable(page.locator('[data-retry-renderer]'));
        await page.locator('.usage-mobile-nav [data-mobile-panel="tools"]').tap();
        await expect(page.locator('[data-tool-list] button:visible').first()).toBeVisible();
        await home(page).tap();
        await menuPanel(page,'year');
        await expect(page.locator('[data-calendar-frame]')).toBeVisible();
        await reachable(paneBack(page));
    });
});

test.describe('mobile sources and filters', () => {
    test.use({kind:'mixed',viewport:{width:375,height:667},isMobile:true,hasTouch:true});
    test('filter selection and source history remain reachable on a short phone', async ({page,app}) => {
        await open(page,app);
        const filters = page.locator('.usage-mobile-header [data-mobile-panel="filters"]');
        await filters.tap();
        await expect(dialog(page)).toHaveAttribute('data-mobile-view','filters');
        await fullContentWidth(page,page.locator('.usage-sheet'));
        const choice = page.locator('[data-options="0"] button').first();
        await choice.tap();
        await expect(choice).toHaveAttribute('aria-pressed','true');
        await page.locator('[data-pane="filters"] > [data-return]').tap();
        await expect(dialog(page)).toHaveAttribute('data-mobile-view','brain');
        await expect(page.locator('[data-mobile-filter-count]')).toHaveText('1');
        await filters.tap();
        await expect(choice).toHaveAttribute('aria-pressed','true');
        for (const id of ['codex','claude']) {
            if (!await page.locator('[data-pane="filters"]').isVisible()) await filters.tap();
            await page.locator('[data-sources] a[href="?source='+id+'"]').tap();
            await expect(page).toHaveURL(new RegExp('\\?source='+id+'$'));
            await expect(page.locator('[data-status]')).toBeHidden();
            await expect(page.locator('[data-sources] [aria-current="page"]')).toContainText(id === 'codex' ? 'Codex' : 'Claude Code');
            await reachable(filters);
            await noHorizontalOverflow(page);
        }
        await page.goBack();
        await expect(page).toHaveURL(/\?source=codex$/);
        await expect(page.locator('[data-sources] [aria-current="page"]')).toContainText('Codex');
        await page.goForward();
        await expect(page).toHaveURL(/\?source=claude$/);
        await expect(page.locator('[data-sources] [aria-current="page"]')).toContainText('Claude Code');
        await home(page).tap();
        await expect(dialog(page)).toHaveAttribute('data-mobile-view','brain');
        await expect(page.locator('[data-mobile-filter-count]')).toBeHidden();
    });
});

test.describe('short desktop window', () => {
    test.use({viewport:{width:844,height:390},isMobile:false,hasTouch:false});
    test('landscape mobile controls do not replace a fine-pointer desktop', async ({page,app}) => {
        await page.goto(app.url);
        await expect(page.locator('[data-status]')).toBeHidden();
        await expect(page.locator('.usage-mobile-header')).toBeHidden();
        await expect(page.locator('.usage-mobile-nav')).toBeHidden();
        await expect(page.locator('[data-home]')).toBeVisible();
        expect(await page.evaluate(()=>matchMedia('(pointer:coarse)').matches)).toBe(false);
    });
});

test.describe('mobile partial scan', () => {
    test.use({kind:'partial',viewport:{width:375,height:667},isMobile:true,hasTouch:true});
    test('a partial source stays visible on Home and opens its diagnostics', async ({page,app}) => {
        await open(page,app);
        const status = page.locator('[data-mobile-status]');
        await expect(status).toContainText('Partial history');
        await reachable(status);
        await status.tap();
        await expect(dialog(page)).toHaveAttribute('data-mobile-view','profile');
        const overview = page.locator('[data-pane="profile"]');
        await expect(overview.locator('[data-source-id="claude"]')).toHaveAttribute('data-source-status','error');
        await expect(overview.locator('[data-source-id="claude"]')).toContainText('unreadable records');
        await expect(overview.locator('[data-source-id="codex"]')).toHaveAttribute('data-source-status','ready');
        await reachable(paneBack(page));
        await noHorizontalOverflow(page);
        await paneBack(page).tap();
        await expect(dialog(page)).toHaveAttribute('data-mobile-view','brain');
        await reachable(status);
    });
});

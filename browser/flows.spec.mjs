import { test as base, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { startFixture } from './fixtures.mjs';

const {version} = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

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
        expect(errors, 'The complete browser journey must not throw JavaScript errors').toEqual([]);
    }, {auto:true}]
});

async function open(page, app) {
    await page.goto(app.url);
    await expect(page.locator('[data-usage] dialog')).toBeVisible();
    await expect(page.locator('[data-status]')).toBeHidden();
}

async function tools(page) {
    await page.locator('[data-panel="tools"]').click();
    await expect(page.locator('[data-pane="tools"]')).toBeVisible();
}

async function source(page, id) {
    const pane = page.locator('[data-pane="filters"]');
    if (!await pane.isVisible()) await page.locator('[data-panel="filters"]').click();
    await page.locator('[data-sources] a[href="?source='+id+'"]').click();
    await expect(page).toHaveURL(new RegExp('\\?source='+id+'$'));
    await expect(page.locator('[data-sources] [aria-current="page"]')).toContainText(
        {codex:'Codex', claude:'Claude Code', all:'All models'}[id]);
}

for (const family of ['MCP', 'Skills']) {
    test('Home resets '+family+' rows, totals, selected controls and chart together', async ({page, app}) => {
        await open(page, app);
        await page.locator('[data-home]').click();
        await tools(page);
        const total = await page.locator('[data-tool-total]').innerText();
        const active = await page.locator('[data-tool-active]').innerText();
        const rows = page.locator('[data-tool-list] button:visible');
        const count = await rows.count();
        expect(count).toBeGreaterThan(2);
        await page.locator('[data-tool-family="'+family+'"]').click();
        await expect(page.locator('[data-tool-family="'+family+'"]')).toHaveAttribute('aria-pressed','true');
        await expect(page.locator('[data-tool-total]')).not.toHaveText(total);
        expect(await rows.count()).toBeLessThan(count);
        await rows.first().click();
        await page.locator('[data-home]').click();
        await tools(page);
        await expect(page.locator('[data-tool-family=""]')).toHaveAttribute('aria-pressed','true');
        await expect(page.locator('[data-tool-family="'+family+'"]')).toHaveAttribute('aria-pressed','false');
        await expect(page.locator('[data-tool-total]')).toHaveText(total);
        await expect(page.locator('[data-tool-active]')).toHaveText(active);
        await expect(page.locator('[data-tool-focus]')).toHaveText('All tools');
        await expect(page.locator('[data-tool-total-label]')).toHaveText('All tools · all time');
        await expect(rows).toHaveCount(count);
    });
}

test('project report returns by keyboard and selection labels distinguish global work metrics', async ({page, app}) => {
    await open(page, app);
    await page.locator('[data-home]').click();
    await page.locator('[data-expand="0"]').click();
    const ranking = page.locator('[data-list] button');
    await expect(ranking.first()).toBeVisible();
    await ranking.first().click();
    await expect(page.locator('[data-pane="project"]')).toBeVisible();
    await expect(page.locator('[data-project-metric="tokens"]')).not.toHaveText('—');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-pane="project"]')).toBeHidden();
    await expect(ranking.first()).toBeVisible();
    await page.locator('[data-home]').click();
    await page.locator('[data-panel="filters"]').click();
    await page.locator('[data-options="0"] button').first().click();
    await page.locator('[data-pane="filters"] [data-return]').click();
    await expect(page.locator('[data-selection-label]')).toBeVisible();
    await expect(page.locator('[data-kpi-scope="hours"]')).toHaveText('All projects');
    await expect(page.locator('[data-kpi-scope="turns"]')).toHaveText('All projects');
});

test('no WebGL keeps tools and navigation usable and exposes an explicit retry', async ({page, app}) => {
    await page.addInitScript(() => {
        const getContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function(type, ...args) {
            return /^(webgl2?|experimental-webgl)$/.test(type) ? null : getContext.call(this,type,...args);
        };
    });
    await open(page, app);
    await expect(page.locator('[data-renderer-status]')).toBeVisible();
    await expect(page.locator('[data-retry-renderer]')).toBeEnabled();
    await page.locator('[data-retry-renderer]').click();
    await expect(page.locator('[data-usage]')).toHaveAttribute('data-renderer-state','failed');
    await tools(page);
    await expect(page.locator('[data-tool-list] button').first()).toBeVisible();
    await page.locator('[data-home]').click();
    await expect(page.locator('[data-pane="tools"]')).toBeHidden();
});

test('a failed mesh download can be retried without reloading the application', async ({page, app}) => {
    let meshRequests = 0;
    await page.route('**/brain.points.json', async route => {
        meshRequests++;
        if (meshRequests === 1) await route.fulfill({status:503,body:'Fixture failure'});
        else await route.continue();
    });
    await open(page, app);
    const graphics = await page.evaluate(() => {
        const gl = document.createElement('canvas').getContext('webgl');
        gl?.getExtension('WEBGL_lose_context')?.loseContext();
        return !!gl;
    });
    test.skip(!graphics, 'This browser has no WebGL context; the required text fallback is checked separately.');
    await expect(page.locator('[data-renderer-status]')).toBeVisible();
    await page.locator('[data-retry-renderer]').click();
    await expect.poll(() => meshRequests).toBeGreaterThan(1);
    await expect(page.locator('[data-usage]')).not.toHaveAttribute('data-renderer-state','loading');
    await tools(page);
    await expect(page.locator('[data-tool-list] button').first()).toBeVisible();
});

test('a lost WebGL context restores the renderer and leaves navigation intact', async ({page, app}) => {
    await open(page, app);
    const root = page.locator('[data-usage]');
    await expect(root).not.toHaveAttribute('data-renderer-state','loading');
    const loss = await page.locator('[data-cortex]').evaluateHandle(canvas => {
        const gl = canvas.getContext('webgl');
        return gl?.getExtension('WEBGL_lose_context') ?? null;
    });
    const available = await loss.evaluate(extension => !!extension);
    test.skip(!available, 'This browser cannot simulate WebGL context loss; lifecycle rules and text fallback remain required.');
    await expect(root).toHaveAttribute('data-renderer-state','ready');
    await loss.evaluate(extension => extension.loseContext());
    await expect(root).toHaveAttribute('data-renderer-state','lost');
    await expect(page.locator('[data-renderer-status]')).toBeVisible();
    await loss.evaluate(extension => extension.restoreContext());
    await expect(root).toHaveAttribute('data-renderer-state','ready');
    await expect(page.locator('[data-renderer-status]')).toBeHidden();
    await tools(page);
    await expect(page.locator('[data-tool-list] button').first()).toBeVisible();
    await loss.dispose();
});

test.describe('multiple local providers', () => {
    test.use({kind:'mixed'});

    test('provider changes and browser history keep the URL and source in agreement', async ({page, app}) => {
        await open(page, app);
        await source(page,'codex');
        await source(page,'claude');
        await page.goBack();
        await expect(page).toHaveURL(/\?source=codex$/);
        await expect(page.locator('[data-sources] [aria-current="page"]')).toContainText('Codex');
        await page.goForward();
        await expect(page).toHaveURL(/\?source=claude$/);
        await expect(page.locator('[data-sources] [aria-current="page"]')).toContainText('Claude Code');
        await page.locator('[data-home]').click();
        await expect(page).toHaveURL(/\?source=all$/);
        await expect(page.locator('[data-sources] [aria-current="page"]')).toContainText('All models');
    });

    test('Home also resets the provider in the combined tool view', async ({page, app}) => {
        await open(page, app);
        await page.locator('[data-home]').click();
        await tools(page);
        const firstProvider = await page.locator('[data-tool-provider][aria-pressed="true"]').getAttribute('data-tool-provider');
        const total = await page.locator('[data-tool-total]').innerText();
        const rows = await page.locator('[data-tool-list] button:visible').allTextContents();
        await page.locator('[data-tool-provider]:not([aria-pressed="true"])').last().click();
        await page.locator('[data-home]').click();
        await tools(page);
        await expect(page.locator('[data-tool-provider="'+firstProvider+'"]')).toHaveAttribute('aria-pressed','true');
        await expect(page.locator('[data-tool-total]')).toHaveText(total);
        expect(await page.locator('[data-tool-list] button:visible').allTextContents()).toEqual(rows);
    });

    test('Overview exposes the build, scan timestamp and bundled price-table date', async ({page, app}) => {
        await open(page, app);
        await page.locator('[data-data-status]').click();
        const overview = page.locator('[data-pane="profile"]');
        await expect(overview).toBeVisible();
        await expect(overview.locator('[data-build-info]')).toContainText(version);
        await expect(overview.locator('[data-scan-stamp]')).not.toBeEmpty();
        await expect(overview.locator('[data-pricing-info]')).toContainText('2026-12-13');
        await expect(overview.locator('[data-source-id="codex"]')).toHaveAttribute('data-source-status','ready');
        await expect(overview.locator('[data-source-id="claude"]')).toHaveAttribute('data-source-status','ready');
    });
});

test.describe('partial scan', () => {
    test.use({kind:'partial'});
    test('healthy data stays usable and failed providers remain visible', async ({page, app}) => {
        await open(page, app);
        await expect(page.locator('[data-data-status]')).toContainText('Partial history');
        await page.locator('[data-data-status]').click();
        const failed = page.locator('[data-pane="profile"] [data-source-id="claude"]');
        await expect(failed).toHaveAttribute('data-source-status','error');
        await expect(failed).toContainText('unreadable records');
        await expect(page.locator('[data-pane="profile"] [data-source-id="codex"]')).toHaveAttribute('data-source-status','ready');
        await page.locator('[data-home]').click();
        await tools(page);
    });
});

for (const [kind, expected] of [['broken','error'], ['empty','empty']]) {
    test.describe(kind+' scan', () => {
        test.use({kind});
        test('shows source diagnostics and a rescan action without fabricated zero totals', async ({page, app}) => {
            await page.goto(app.url);
            await expect(page.locator('[data-load-diagnostics]')).toBeVisible();
            const status = page.locator('[data-load-diagnostics] [data-source-status="'+expected+'"]');
            await expect(status.first()).toBeVisible();
            await expect(page.locator('[data-load-diagnostics] [data-reload]')).toBeEnabled();
            await expect(page.locator('[data-usage]')).toBeHidden();
            await expect(page.locator(kind==='broken' ? '[data-failed]' : '[data-empty]')).toBeVisible();
        });
    });
}

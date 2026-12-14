import { test as base, expect } from '@playwright/test';
import { startFixture } from './fixtures.mjs';

const test = base.extend({
    app: async ({}, use) => {
        const fixture = await startFixture('demo');
        try { await use(fixture); }
        finally { await fixture.close(); }
    },
    javascriptErrors: [async ({page}, use) => {
        const errors = [];
        page.on('pageerror',error=>errors.push(error.message));
        await use(errors);
        expect(errors,'Optional anatomy must not break the existing dashboard').toEqual([]);
    }, {auto:true}],
});

// Touch support lets the same fresh context cross both mobile breakpoints.
// These are emulated viewports, not physical-device runs.
test.use({viewport:{width:1280,height:800},hasTouch:true});

const root = page => page.locator('[data-usage]');
const canvas = page => page.locator('[data-cortex]');
const frames = page => page.evaluate(()=>new Promise(resolve=>
    requestAnimationFrame(()=>requestAnimationFrame(resolve))));

async function open(page,app,state) {
    await page.goto(app.url);
    await expect(page.locator('[data-usage] dialog')).toBeVisible();
    await expect(page.locator('[data-status]')).toBeHidden();
    const graphics = await page.evaluate(()=>{
        const gl = document.createElement('canvas').getContext('webgl');
        gl?.getExtension('WEBGL_lose_context')?.loseContext();
        return !!gl;
    });
    test.skip(!graphics,'This browser has no WebGL context; the mandatory text/navigation fallback is covered separately.');
    await expect(root(page)).toHaveAttribute('data-renderer-state','ready');
    await expect(canvas(page)).toHaveAttribute('data-anatomy-state',state);
    await frames(page);
    // Keep references to the original DOM node, context and main program. A new
    // canvas or context cannot satisfy the later checks just by copying flags.
    return canvas(page).evaluateHandle(surface=>{
        const gl = surface.getContext('webgl');
        const program = gl.getParameter(gl.CURRENT_PROGRAM);
        const monitor = {surface,gl,program,losses:0};
        surface.addEventListener('webglcontextlost',()=>monitor.losses++);
        return monitor;
    });
}

async function intact(page,monitor,state='ready') {
    await expect(root(page)).toHaveAttribute('data-renderer-state','ready');
    await expect(canvas(page)).toHaveAttribute('data-anatomy-state',state);
    await frames(page);
    // Check errors once. Polling getError() would clear a real error and allow a
    // second clean read to turn a broken frame into a passing assertion.
    const actual = await monitor.evaluate(({surface,gl,losses})=>({
        sameCanvas:document.querySelector('[data-cortex]')===surface && surface.isConnected,
        canvasCount:document.querySelectorAll('[data-cortex]').length,
        sameContext:surface.getContext('webgl')===gl,
        contextLost:gl.isContextLost(),losses,error:gl.getError(),
        hasBackingStore:gl.drawingBufferWidth>0 && gl.drawingBufferHeight>0,
    }));
    expect(actual).toEqual({sameCanvas:true,canvasCount:1,sameContext:true,contextLost:false,
        losses:0,error:0,hasBackingStore:true});
}

async function home(page) {
    const mobile = page.locator('[data-mobile-home]');
    await (await mobile.isVisible() ? mobile : page.locator('[data-home]')).click();
    await expect(page.locator('.usage-inspect')).toBeHidden();
    await expect(page.locator('.usage-sheet')).toBeHidden();
}

async function panel(page,name) {
    if (await page.locator('[data-mobile-home]').isVisible()) {
        await page.locator('[data-mobile-open="menu"]').click();
        await page.locator('[data-mobile-drawer-pane="menu"] [data-mobile-panel="'+name+'"]').click();
    } else await page.locator('[data-panel="'+name+'"]').click();
    await expect(page.locator('[data-pane="'+name+'"]')).toBeVisible();
}

async function ranking(page) {
    await (await page.locator('[data-mobile-home]').isVisible() ?
        page.locator('.usage-mobile-nav [data-mobile-chart="0"]') : page.locator('[data-expand="0"]')).click();
    await expect(page.locator('[data-list] button:not([inert]):visible').first()).toBeVisible();
}

async function rotate(page,monitor) {
    const angle = ()=>monitor.evaluate(({gl,program})=>{
        const uniform = gl.getUniformLocation(program,'angle');
        return uniform ? [...gl.getUniform(program,uniform)] : null;
    });
    const hit = page.locator('[data-brain-hit]');
    await expect(hit).toBeVisible();
    const before = await angle();
    expect(before,'The existing main camera uniform must remain available').toHaveLength(2);
    const bounds = await hit.boundingBox();
    const x = bounds.x+bounds.width*.45, y = bounds.y+bounds.height*.45;
    await page.mouse.move(x,y);
    await page.mouse.down();
    try { await page.mouse.move(x+Math.min(70,bounds.width*.2),y+24,{steps:6}); }
    finally { await page.mouse.up(); }
    await frames(page);
    expect(await angle(),'Dragging must rotate the existing camera').not.toEqual(before);
    await hit.focus();
    const dragged = await angle();
    await page.keyboard.press('ArrowLeft');
    await frames(page);
    expect(await angle(),'Keyboard rotation must keep the existing camera live').not.toEqual(dragged);
}

test('anatomy shares the original canvas through rotation, responsive resize, charts and calendar modes', async ({page,app}) => {
    test.setTimeout(60_000);
    const monitor = await open(page,app,'ready');
    try {
        await home(page);
        await rotate(page,monitor);
        await intact(page,monitor);
        for (const viewport of [{width:390,height:844},{width:844,height:390},{width:1280,height:800}]) {
            await page.setViewportSize(viewport);
            if (viewport.width<1000) await expect(page.locator('[data-mobile-home]')).toBeVisible();
            else await expect(page.locator('[data-mobile-home]')).toBeHidden();
            await rotate(page,monitor);
            await intact(page,monitor);
        }
        for (const viewport of [{width:1280,height:800},{width:390,height:844}]) {
            await page.setViewportSize(viewport);
            await home(page);
            await ranking(page);
            await intact(page,monitor);
            await page.locator('.usage-inspect [data-return]').click();
            await intact(page,monitor);
            await panel(page,'year');
            for (const mode of ['flat','depth','flat']) {
                await page.locator('[data-calendar-mode="'+mode+'"]').click();
                await expect(page.locator('[data-calendar-mode="'+mode+'"]')).toHaveAttribute('aria-pressed','true');
                if (mode==='depth') await expect(page.locator('[data-usage] dialog')).toHaveClass(/has-year-mesh/);
                else await expect(page.locator('[data-calendar-frame]')).toBeVisible();
                await intact(page,monitor);
            }
            await page.locator('.usage-sheet > .usage-bar [data-return]').click();
            await rotate(page,monitor);
            await intact(page,monitor);
        }
    } finally { await monitor.dispose(); }
});

async function fallbackNavigation(page,monitor) {
    await intact(page,monitor,'fallback');
    await panel(page,'tools');
    await expect(page.locator('[data-tool-list] button:visible').first()).toBeVisible();
    await home(page);
    await page.setViewportSize({width:390,height:844});
    await expect(page.locator('[data-mobile-home]')).toBeVisible();
    await ranking(page);
    await page.locator('.usage-inspect [data-return]').click();
    await intact(page,monitor,'fallback');
    await expect(page.locator('[data-renderer-status]')).toBeHidden();
}

test('missing optional topology preserves the ready renderer and navigation', async ({page,app}) => {
    let requests = 0;
    await page.route('**/brain.surface.json',async route=>{
        requests++;
        await route.fulfill({status:404,contentType:'application/json',body:'{"error":"Synthetic missing topology"}'});
    });
    const monitor = await open(page,app,'fallback');
    try {
        expect(requests).toBeGreaterThan(0);
        await fallbackNavigation(page,monitor);
    } finally { await monitor.dispose(); }
});

test('missing optional VAO support disables anatomy without disabling the main renderer', async ({page,app}) => {
    await page.addInitScript(()=>{
        const prototype = window.WebGLRenderingContext?.prototype;
        if (!prototype) return;
        const getExtension = prototype.getExtension;
        prototype.getExtension = function(name) {
            return name==='OES_vertex_array_object' ? null : getExtension.call(this,name);
        };
    });
    const monitor = await open(page,app,'fallback');
    try { await fallbackNavigation(page,monitor); }
    finally { await monitor.dispose(); }
});

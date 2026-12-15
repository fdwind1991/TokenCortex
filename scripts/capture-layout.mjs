#!/usr/bin/env node
// Capture synthetic layouts for before/after review. Uses a fresh browser context,
// never a user's browser profile. Mobile dimensions are emulation, not an iPhone run.
import { chromium, webkit } from '@playwright/test';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { startFixture } from '../browser/fixtures.mjs';

const root = fileURLToPath(new URL('../',import.meta.url));
const profiles = [
    {name:'desktop-1280x800',width:1280,height:800,mobile:false},
    {name:'desktop-1440x900',width:1440,height:900,mobile:false},
    {name:'mobile-390x844',width:390,height:844,mobile:true},
    {name:'mobile-375x667',width:375,height:667,mobile:true},
    {name:'mobile-430x932',width:430,height:932,mobile:true,optional:true},
    {name:'mobile-844x390',width:844,height:390,mobile:true,optional:true},
];
const mobileUi = page => page.locator('[data-mobile-home]').isVisible();
async function homeRoute(page) {
    if (await mobileUi(page)) {
        const dismiss = page.locator('[data-mobile-dismiss]:visible');
        if (await dismiss.count()) await dismiss.click();
        await page.locator('[data-mobile-home]').click();
    } else await page.locator('[data-home]').click();
}
async function menuRoute(page) {
    await page.locator('[data-mobile-open="menu"]').click();
    return page.locator('[data-mobile-drawer-pane="menu"]');
}
async function chartRoute(page, dimension) {
    if (!await mobileUi(page)) return page.locator('[data-expand="'+dimension+'"]').click();
    const target = dimension === 0 ? page.locator('.usage-mobile-nav') : await menuRoute(page);
    await target.locator('[data-mobile-chart="'+dimension+'"]').click();
}
async function panelRoute(page, name) {
    if (!await mobileUi(page)) return page.locator('[data-panel="'+name+'"]').click();
    const target = name === 'filters' ? page.locator('.usage-mobile-header') :
        name === 'tools' ? page.locator('.usage-mobile-nav') : await menuRoute(page);
    await target.locator('[data-mobile-panel="'+name+'"]').click();
}
const states = [
    ['home',async()=>{}],
    ['projects',page=>chartRoute(page,0)],
    ['project-report',async page=>{
        await chartRoute(page,0);
        await page.locator('[data-list] button:not([inert]):visible').first().click();
    }],
    ['models',page=>chartRoute(page,1)],
    ['model-report',async page=>{
        await chartRoute(page,1);
        await page.locator('[data-list] button:not([inert]):visible').first().click();
    }],
    ['token-mix',page=>chartRoute(page,2)],
    ['roles',page=>chartRoute(page,3)],
    ['filters',page=>panelRoute(page,'filters')],
    ['lens',page=>panelRoute(page,'lens')],
    ['lens-compare',async page=>{
        await panelRoute(page,'lens');
        await page.locator('#usage-lens-compare').scrollIntoViewIfNeeded();
    }],
    ['tools',page=>panelRoute(page,'tools')],
    ['tools-mcp',async page=>{
        await panelRoute(page,'tools');
        await page.locator('[data-tool-family="MCP"]').click();
    }],
    ['calendar-2d',async page=>{
        await panelRoute(page,'year');
        await page.locator('[data-calendar-mode="flat"]').click();
    }],
    ['calendar-3d',async page=>{
        await panelRoute(page,'year');
        await page.locator('[data-calendar-mode="depth"]').click();
    }],
    ['overview',page=>panelRoute(page,'profile')],
    ['details',page=>panelRoute(page,'details')],
    ['period',async page=>{
        if (await mobileUi(page)) await page.locator('[data-mobile-open="activity"]').click();
        await page.locator('[data-dates]').click();
    }],
];
const uiCaptureStyle = `
    [data-cortex], [data-wires], [data-ranks], [data-scene] canvas { visibility:hidden!important; }
    [data-build-info], [data-scan-stamp] { visibility:hidden!important; }
`;
const {values} = parseArgs({options:{
    output:{type:'string'},browser:{type:'string'},executable:{type:'string'},
    profiles:{type:'string'},states:{type:'string'},help:{type:'boolean',short:'h'},
}});
if (values.help) {
    console.log('Usage: node scripts/capture-layout.mjs --output <new-directory> [--browser webkit|chromium] [--executable <path>]\nOptional: --profiles desktop-1280x800,mobile-390x844 --states home,tools,filters,project-report,overview,calendar-2d\nCaptures raw screenshots, stable UI screenshots and layout geometry from synthetic demo data.');
} else {
    if (!values.output) throw new Error('--output must name a new directory outside the repository.');
    const output = resolve(values.output);
    const engine = values.browser || 'webkit';
    if (!['webkit','chromium'].includes(engine)) throw new Error('--browser must be webkit or chromium.');
    const selectedProfiles = values.profiles ? values.profiles.split(',') : profiles.filter(item=>!item.optional).map(item=>item.name);
    const selectedStates = values.states ? values.states.split(',') : states.map(([name])=>name);
    if (selectedProfiles.some(name=>!profiles.some(profile=>profile.name===name))) throw new Error('Unknown profile.');
    if (selectedStates.some(name=>!states.some(([state])=>state===name))) throw new Error('Unknown state.');
    await mkdir(dirname(output),{recursive:true});
    await mkdir(output);
    const git = async args => (await promisify(execFile)('git',args,{cwd:root})).stdout.trim();
    const metadata = JSON.parse(await readFile(join(root,'package.json'),'utf8'));
    const manifest = {
        schemaVersion:1,sourceCommit:await git(['rev-parse','HEAD']),trackedChanges:await git(['diff','--name-only']),
        packageVersion:metadata.version,platform:process.platform,arch:process.arch,node:process.version,
        engine,startedAt:new Date().toISOString(),syntheticOnly:true,status:'running',captures:[],
        notes:[
            'Mobile captures use touch-enabled emulated viewports, not physical iPhones.',
            'Raw screenshots include the WebGL scene. UI screenshots hide only visual canvases/wires/ranks and volatile build/scan labels.',
            'Canvas and main-region geometry are recorded separately so hiding rendering does not hide a layout change.'
        ]
    };
    const save = ()=>writeFile(join(output,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
    let browser, app;
    await save();
    try {
        browser = await ({webkit,chromium}[engine]).launch({headless:true,
            ...(values.executable ? {executablePath:values.executable} : {})});
        manifest.browserVersion = browser.version();
        app = await startFixture('demo');
        for (const profile of profiles.filter(item=>selectedProfiles.includes(item.name))) {
            const context = await browser.newContext({viewport:{width:profile.width,height:profile.height},
                screen:{width:profile.width,height:profile.height},deviceScaleFactor:1,
                isMobile:profile.mobile,hasTouch:profile.mobile,locale:'en-US',timezoneId:'UTC',
                colorScheme:'dark',reducedMotion:'reduce'});
            try {
                const page = await context.newPage();
                page.setDefaultTimeout(6000);
                const errors = [];
                page.on('pageerror',error=>errors.push(error.message));
                // Keep presentation timestamps stable while leaving the fixture's
                // data and installed application code unchanged.
                await page.route('**/usage.json',async route=>{
                    const response = await route.fetch();
                    const json = await response.json();
                    await route.fulfill({response,json:{...json,scannedAt:'2026-12-14T12:00:00.000Z'}});
                });
                await page.goto(app.url);
                await page.locator('[data-usage] dialog').waitFor({state:'visible'});
                await page.locator('[data-status]').waitFor({state:'hidden'});
                await page.waitForFunction(()=>['ready','failed'].includes(document.querySelector('[data-usage]')?.dataset.rendererState),undefined,{timeout:15000});
                if (await page.locator('[data-usage]').getAttribute('data-renderer-state')==='ready') {
                    await page.waitForFunction(()=>['ready','fallback'].includes(document.querySelector('[data-cortex]')?.dataset.anatomyState),undefined,{timeout:6000});
                }
                await page.evaluate(async()=>{await document.fonts.ready;});
                for (const [state,enter] of states.filter(([name])=>selectedStates.includes(name))) {
                    const capture = {profile:profile.name,state,viewport:{width:profile.width,height:profile.height},mobileEmulation:profile.mobile};
                    errors.length = 0;
                    try {
                        await homeRoute(page);
                        await enter(page);
                        await page.mouse.move(0,0);
                        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
                    } catch (error) { capture.routeError = error.message; }
                    capture.geometry = await page.evaluate(()=>{
                        const rect = element => {
                            if (!element) return null;
                            const r = element.getBoundingClientRect();
                            return {x:r.x,y:r.y,width:r.width,height:r.height,scrollWidth:element.scrollWidth,
                                scrollHeight:element.scrollHeight,clientWidth:element.clientWidth,clientHeight:element.clientHeight,
                                hidden:!!element.closest('[hidden]'),inert:!!element.closest('[inert]')};
                        };
                        const selectors = {dialog:'[data-usage] dialog',masthead:'.usage-masthead',context:'.usage-context',
                            universe:'.usage-universe',brain:'.usage-core',canvas:'[data-cortex]',sheet:'.usage-sheet',
                            inspect:'.usage-inspect',transport:'.usage-transport',calendar:'[data-calendar-frame]',
                            mobileHeader:'.usage-mobile-header',mobileSummary:'.usage-mobile-summary',mobileNav:'.usage-mobile-nav',
                            menu:'[data-mobile-drawer-pane="menu"]',activity:'[data-mobile-drawer-pane="activity"]'};
                        const regions = Object.fromEntries(Object.entries(selectors).map(([name,selector])=>[name,rect(document.querySelector(selector))]));
                        const visible = element => element.getClientRects().length && !element.closest('[hidden],[inert]')
                            && getComputedStyle(element).visibility!=='hidden';
                        const panes = [...document.querySelectorAll('[data-pane]')].filter(visible)
                            .map(element=>({name:element.dataset.pane,...rect(element)}));
                        const controls = [...document.querySelectorAll('[data-usage] button,[data-usage] input,[data-usage] a')]
                            .filter(visible).map(element=>{
                                const bounds = rect(element);
                                const x = bounds.x+bounds.width/2, y = bounds.y+bounds.height/2;
                                const hit = document.elementFromPoint(x,y);
                                return {label:element.getAttribute('aria-label') || element.innerText || element.name || element.type,
                                    data:{...element.dataset},...bounds,disabled:!!element.disabled,
                                    inViewport:bounds.x>=-1 && bounds.y>=-1 && bounds.x+bounds.width<=innerWidth+1 && bounds.y+bounds.height<=innerHeight+1,
                                    receivesHit:!!hit && (element===hit || element.contains(hit))};
                            });
                        return {viewport:{width:innerWidth,height:innerHeight},document:{width:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth},
                            pointerCoarse:matchMedia('(pointer:coarse)').matches,rendererState:document.querySelector('[data-usage]')?.dataset.rendererState,
                            anatomyState:document.querySelector('[data-cortex]')?.dataset.anatomyState,depthState:document.querySelector('[data-cortex]')?.dataset.depthState,
                            regions,panes,controls};
                    });
                    const stem = profile.name+'--'+state;
                    const raw = await page.screenshot({path:join(output,stem+'.png'),animations:'disabled',caret:'hide'});
                    const ui = await page.screenshot({path:join(output,stem+'--ui.png'),animations:'disabled',caret:'hide',style:uiCaptureStyle});
                    Object.assign(capture,{raw:stem+'.png',ui:stem+'--ui.png',
                        rawSha256:createHash('sha256').update(raw).digest('hex'),uiSha256:createHash('sha256').update(ui).digest('hex'),javascriptErrors:[...errors]});
                    manifest.captures.push(capture);
                    await save();
                    console.log(`${profile.name} ${state}: ${capture.routeError ? 'route error' : 'captured'}; renderer ${capture.geometry.rendererState}`);
                }
            } finally { await context.close(); }
        }
        manifest.status = manifest.captures.some(item=>item.routeError || item.javascriptErrors.length) ? 'partial' : 'complete';
        if (manifest.status!=='complete') process.exitCode = 1;
    } catch (error) {
        manifest.status = 'failed';manifest.error=error.message;process.exitCode=1;
        console.error(error.message);
    } finally {
        try { if (browser) await browser.close(); }
        finally { if (app) await app.close(); }
        manifest.finishedAt = new Date().toISOString();
        await save();
    }
    console.log(`Capture manifest: ${join(output,'manifest.json')}`);
}

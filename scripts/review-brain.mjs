#!/usr/bin/env node
// Repeatable visual/performance review of the actual renderer with synthetic data.
// This launches an isolated browser context; it never reuses a signed-in profile.
import {webkit} from '@playwright/test';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {startFixture} from '../browser/fixtures.mjs';

const output=resolve(process.argv[2] || 'artifacts/brain-review');
await mkdir(output,{recursive:false});
const target=process.argv[3];
if (target && !['http:','https:'].includes(new URL(target).protocol)) throw new Error('Review URL must use HTTP or HTTPS');
const app=target ? {url:target,close:async()=>{}} : await startFixture('demo');
const browser=await webkit.launch({headless:true});
const report={syntheticOnly:true,browser:browser.version(),url:app.url,views:[],errors:[]};
let context;
try {
    context=await browser.newContext({viewport:{width:1440,height:900},hasTouch:true,
        reducedMotion:'no-preference',locale:'en-US',timezoneId:'UTC'});
    const page=await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror',error=>report.errors.push(error.message));
    await page.addInitScript(()=>{
        const p=WebGLRenderingContext.prototype,compile=p.compileShader,drawArrays=p.drawArrays,drawElements=p.drawElements;
        window.__brainReview={shaders:[],frames:[],draws:0,armed:false,last:0};
        p.compileShader=function(shader) {
            compile.call(this,shader);
            if (!this.getShaderParameter(shader,this.COMPILE_STATUS)) window.__brainReview.shaders.push(this.getShaderInfoLog(shader));
        };
        for (const [name,fn] of [['drawArrays',drawArrays],['drawElements',drawElements]]) p[name]=function(...args) {
            const result=fn.apply(this,args),probe=window.__brainReview;
            if (probe.armed && this.canvas.matches('[data-cortex]')) {
                probe.draws++;
                const program=this.getParameter(this.CURRENT_PROGRAM),shape=this.getUniformLocation(program,'shape');
                const fibre=this.getUniformLocation(program,'fibrePass');
                // The original final network point pass marks one rendered frame.
                if (name==='drawArrays' && args[0]===this.POINTS && shape && this.getUniform(program,shape)===2 &&
                    (!fibre || this.getUniform(program,fibre)===0)) {
                    const now=performance.now();
                    if (probe.last && probe.frames.length<200) probe.frames.push(now-probe.last);
                    probe.last=now;
                }
            }
            return result;
        };
    });
    await page.goto(app.url);
    await page.locator('[data-status]').waitFor({state:'hidden'});
    await page.waitForFunction(()=>['ready','fallback'].includes(document.querySelector('[data-cortex]')?.dataset.anatomyState));
    async function capture(name,{measure=false}={}) {
        await page.mouse.move(0,0);
        await page.waitForTimeout(1000);
        const state=await page.locator('[data-cortex]').evaluate(canvas=>{
            const gl=canvas.getContext('webgl'),program=gl.getParameter(gl.CURRENT_PROGRAM);
            return {renderer:document.querySelector('[data-usage]').dataset.rendererState,...canvas.dataset,
                shaderErrors:window.__brainReview.shaders,glError:gl.getError(),
                camera:Array.from(gl.getUniform(program,gl.getUniformLocation(program,'camera'))),
                angle:Array.from(gl.getUniform(program,gl.getUniformLocation(program,'angle'))),
                backing:[canvas.width,canvas.height],viewport:[innerWidth,innerHeight]};
        });
        if (measure) {
            await page.evaluate(()=>Object.assign(window.__brainReview,{frames:[],draws:0,armed:true,last:0}));
            await page.waitForTimeout(4000);
            state.performance=await page.evaluate(()=>{
                const probe=window.__brainReview;probe.armed=false;
                const frames=[...probe.frames].sort((a,b)=>a-b),at=p=>frames[Math.floor((frames.length-1)*p)];
                return {frames:frames.length,draws:probe.draws,medianMs:at(.5),p95Ms:at(.95)};
            });
        }
        await page.screenshot({path:join(output,name+'.png')});
        report.views.push({name,...state});
        console.log(name,JSON.stringify(state));
    }
    await capture('desktop-all',{measure:true});
    await page.locator('[data-panel="filters"]').click();
    await page.locator('[data-options="0"] button').filter({hasText:'Git project K'}).click();
    await page.locator('[data-pane="filters"] [data-return]').click();
    await capture('desktop-project');
    const hit=page.locator('[data-brain-hit]');
    const box=await hit.boundingBox();
    await page.mouse.move(box.x+box.width*.5,box.y+box.height*.5);
    await page.mouse.wheel(0,-510);
    await page.waitForTimeout(300);
    await page.mouse.down();
    await page.mouse.move(box.x+box.width*.5+90,box.y+box.height*.5-25,{steps:10});
    await page.mouse.up();
    await capture('desktop-detail',{measure:true});
    const reset=page.locator('[data-camera-reset]');
    if (await reset.count()) await reset.click();
    else { await hit.focus();await page.keyboard.press('Home'); }
    await page.setViewportSize({width:390,height:844});
    await capture('mobile-project',{measure:true});
    await page.locator('[data-mobile-home]').click();
    await capture('mobile-all');
    report.ok=report.errors.length===0 && report.views.every(view=>!view.glError && !view.shaderErrors.length &&
        view.anatomyState==='ready' && view.fibreState==='ready' && Number(view.fibreCurvedEdges)>0);
    if (!report.ok) process.exitCode=1;
} catch(error) {
    report.ok=false;report.errors.push(error.stack||String(error));process.exitCode=1;
} finally {
    await context?.close();await browser.close();await app.close();
    await writeFile(join(output,'report.json'),JSON.stringify(report,null,2)+'\n');
}

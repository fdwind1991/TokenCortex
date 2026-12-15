#!/usr/bin/env node
// Observe real incoming packets in a fresh synthetic demo. This probe neither
// supplies pulse events nor changes a renderer clock, uniform or source value.
import {webkit} from '@playwright/test';
import {mkdir,writeFile,rename,rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {startFixture} from '../browser/fixtures.mjs';

const args=process.argv.slice(2),videoRequested=args.includes('--video'),groupModels=args.includes('--group-models');
if (args.some(arg=>arg.startsWith('--') && !['--video','--group-models'].includes(arg)))
    throw new Error('Usage: review-brain-impact.mjs <new-output-directory> [demo-url] [--video] [--group-models]');
const [destination,target]=args.filter(arg=>!arg.startsWith('--'));
if (target && !['http:','https:'].includes(new URL(target).protocol)) throw new Error('Review URL must use HTTP or HTTPS');
const output=resolve(destination || 'artifacts/brain-impact-review');
await mkdir(output,{recursive:false});
const app=target ? {url:target,close:async()=>{}} : await startFixture('demo'),browser=await webkit.launch({headless:true});
const report={syntheticOnly:true,browser:browser.version(),url:app.url,model:'gpt-6-astra',grouping:groupModels?'models':'projects',
    captureMethod:'Screenshots retain a real completed draw by deferring requestAnimationFrame callbacks; renderer clocks and data are untouched. Callbacks resume after capture.',
    captures:[],errors:[],video:{requested:videoRequested,available:false}};
let context,page,video;
try {
    const options={viewport:{width:1440,height:900},hasTouch:true,
        reducedMotion:'no-preference',locale:'en-US',timezoneId:'UTC'};
    if (videoRequested) {
        try {
            context=await browser.newContext({...options,recordVideo:{dir:join(output,'video'),size:options.viewport}});
            page=await context.newPage();video=page.video();report.video.available=Boolean(video);
        } catch(error) {
            report.video.unavailableReason=error.message;
            await context?.close();context=null;page=null;
        }
    }
    context??=await browser.newContext(options);
    page??=await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror',error=>report.errors.push(error.message));
    await page.addInitScript(()=>{
        const api=WebGLRenderingContext.prototype,locations=new WeakMap(),programs=new WeakMap();
        const info=program=>{
            if (!programs.has(program)) programs.set(program,{});
            return programs.get(program);
        };
        const probe=window.__brainImpactReview={held:false,wanted:null,snapshot:null,
            shaderErrors:[],glErrors:[],frames:0,impactFrames:0,strikeFrames:0,
            wakeFrames:0,quietFrames:0,peakStrength:0,latest:null};
        // Keep public request/cancel semantics while a screenshot holds a real
        // frame. No synthetic timestamps are passed to application callbacks.
        const nativeFrame=window.requestAnimationFrame.bind(window),nativeCancel=window.cancelAnimationFrame.bind(window);
        const callbacks=new Map();let sequence=0;
        function dispatch(item) {
            item.native=nativeFrame(stamp=>{
                item.native=null;
                if (!callbacks.has(item.id) || probe.held) return;
                callbacks.delete(item.id);item.callback(stamp);
            });
        }
        window.requestAnimationFrame=callback=>{
            const item={id:++sequence,callback,native:null};callbacks.set(item.id,item);dispatch(item);return item.id;
        };
        window.cancelAnimationFrame=id=>{
            const item=callbacks.get(id);
            if (item && item.native!==null) nativeCancel(item.native);
            callbacks.delete(id);
        };
        probe.resume=()=>{
            probe.held=false;
            for (const item of callbacks.values()) if (item.native===null) dispatch(item);
        };
        probe.arm=wanted=>{probe.wanted=wanted;probe.snapshot=null;probe.resume();};
        const locate=api.getUniformLocation,upload4=api.uniform4fv,upload1=api.uniform1f,compile=api.compileShader,draw=api.drawArrays;
        api.getUniformLocation=function(program,name) {
            const location=locate.call(this,program,name);
            if (location) locations.set(location,{program,name:name.replace(/\[0\]$/,'')});
            return location;
        };
        api.uniform4fv=function(location,values) {
            const result=upload4.apply(this,arguments),where=locations.get(location);
            if (where && ['impactPosition','impactColor'].includes(where.name))
                info(where.program)[where.name]=Array.from(values).slice(0,16);
            return result;
        };
        api.uniform1f=function(location,value) {
            const result=upload1.apply(this,arguments),where=locations.get(location);
            if (where && ['shape','fibrePass'].includes(where.name)) info(where.program)[where.name]=value;
            return result;
        };
        api.compileShader=function(shader) {
            compile.call(this,shader);
            if (!this.getShaderParameter(shader,this.COMPILE_STATUS)) probe.shaderErrors.push(this.getShaderInfoLog(shader));
        };
        api.drawArrays=function(mode,first,count) {
            const result=draw.apply(this,arguments);
            if (!this.canvas.matches('[data-cortex]') || mode!==this.POINTS || !count) return result;
            const program=this.getParameter(this.CURRENT_PROGRAM),state=info(program);
            // Replacement moving samples have fibrePass=2. Only the original
            // final point pass completes the actual visible network frame.
            if (state.shape!==2 || (state.fibrePass ?? 0)!==0 || !state.impactPosition || !state.impactColor) return result;
            const contacts=[];
            for (let at=0;at<16;at+=4) if (state.impactColor[at+3]>0) contacts.push({
                point:state.impactPosition.slice(at,at+3),age:state.impactPosition[at+3],
                color:state.impactColor.slice(at,at+3),strength:state.impactColor[at+3]});
            const strike=contacts.filter(item=>item.age>=.01 && item.age<=.05);
            const wake=contacts.filter(item=>item.age>=.09 && item.age<=.17);
            const quiet=contacts.every(item=>item.age>=.17);
            const error=this.getError();if (error && probe.glErrors.length<16) probe.glErrors.push(error);
            probe.frames++;probe.impactFrames+=Number(contacts.length>0);probe.strikeFrames+=Number(strike.length>0);
            probe.wakeFrames+=Number(wake.length>0);probe.quietFrames+=Number(quiet);
            probe.peakStrength=Math.max(probe.peakStrength,...contacts.map(item=>item.strength));
            probe.latest={frame:probe.frames,at:performance.now(),contacts,error};
            const wanted=probe.wanted;
            if (!wanted || probe.held) return result;
            let candidates=wanted.kind==='strike' ? strike : wanted.kind==='wake' ? wake : [];
            if (wanted.point) candidates=candidates.filter(item=>Math.hypot(...item.point.map((value,i)=>value-wanted.point[i]))<1e-5);
            const match=wanted.kind==='quiet' ? quiet : wanted.kind==='next' || candidates.length>0;
            if (!match) return result;
            candidates.sort((a,b)=>b.strength-a.strength);
            const actualUniform=name=>{
                const location=locate.call(this,program,name);
                return location ? Array.from(this.getUniform(program,location)) : null;
            };
            probe.snapshot={...probe.latest,name:wanted.name,condition:wanted.kind,selected:candidates[0] ?? null,
                renderer:document.querySelector('[data-usage]')?.dataset.rendererState,...this.canvas.dataset,
                camera:actualUniform('camera'),angle:actualUniform('angle'),fit:actualUniform('fit'),
                backing:[this.canvas.width,this.canvas.height],viewport:[innerWidth,innerHeight],
                selection:document.querySelector('[data-crumbs]')?.textContent?.trim() ?? null};
            probe.wanted=null;probe.held=true;
            return result;
        };
    });
    await page.goto(app.url);
    await page.locator('[data-status]').waitFor({state:'hidden'});
    await page.waitForFunction(()=>document.querySelector('[data-cortex]')?.dataset.fibreState==='ready');
    await page.locator('[data-panel="filters"]').click();
    const model=page.locator('[data-options="1"] button').filter({hasText:'gpt-6-astra'});
    if (await model.count()!==1) throw new Error('The synthetic model must resolve to exactly one gpt-6-astra filter');
    await model.click();
    await page.locator('[data-pane="filters"] [data-return]').click();
    if (groupModels) await page.locator('[data-cluster="projects"]').click();
    await page.mouse.move(0,0);
    await page.waitForTimeout(1000);
    async function capture(name,condition,{timeout=12000,optional=false}={}) {
        await page.evaluate(wanted=>window.__brainImpactReview.arm(wanted),{name,...condition});
        try {
            // Polling is deliberately timer-based; a held application rAF must
            // not prevent the harness from reading its completed frame.
            await page.waitForFunction(()=>window.__brainImpactReview.held,null,{polling:20,timeout});
            const observation=await page.evaluate(()=>window.__brainImpactReview.snapshot);
            await page.screenshot({path:join(output,name+'.png'),animations:'allow',caret:'initial',timeout:6000});
            observation.heldForScreenshotMs=await page.evaluate(()=>performance.now()-window.__brainImpactReview.snapshot.at);
            report.captures.push(observation);console.log(name,JSON.stringify(observation));
            return observation;
        } catch(error) {
            await page.evaluate(()=>{window.__brainImpactReview.wanted=null;window.__brainImpactReview.resume();});
            if (!optional) throw error;
            report.quietUnavailable='No frame with all current impacts beyond age .17 was observed in the bounded quiet window.';
            return null;
        }
    }
    await capture('quiet',{kind:'quiet'},{timeout:6000,optional:true});
    const strike=await capture('strike',{kind:'strike'});
    const wake=await capture('wake',{kind:'wake',point:strike.selected.point});
    report.sameArrival=wake.at-strike.at<1200 && wake.selected.age>strike.selected.age;
    await page.evaluate(()=>window.__brainImpactReview.resume());
    if (video) {
        await page.waitForTimeout(10000);
        report.video.unpausedObservationMs=10000;
        report.video.includesSetupAndScreenshotHolds=true;
    }
    report.observed=await page.evaluate(()=>{
        const p=window.__brainImpactReview;
        return {frames:p.frames,impactFrames:p.impactFrames,strikeFrames:p.strikeFrames,wakeFrames:p.wakeFrames,
            quietFrames:p.quietFrames,peakStrength:p.peakStrength,shaderErrors:p.shaderErrors,glErrors:p.glErrors};
    });
    report.ok=report.errors.length===0 && report.observed.impactFrames>0 && report.observed.strikeFrames>0 &&
        !report.observed.shaderErrors.length && !report.observed.glErrors.length &&
        report.sameArrival && report.captures.some(item=>item.name==='strike') && report.captures.some(item=>item.name==='wake') &&
        report.captures.every(item=>!item.error && item.renderer==='ready' && item.anatomyState==='ready' &&
            item.fibreState==='ready' && item.selection?.includes(report.model));
    if (!report.ok) process.exitCode=1;
} catch(error) {
    report.ok=false;report.errors.push(error.stack||String(error));process.exitCode=1;
} finally {
    await page?.evaluate(()=>window.__brainImpactReview?.resume()).catch(()=>{});
    await context?.close();
    if (video) {
        try {
            await rename(await video.path(),join(output,'impact-motion.webm'));
            await rm(join(output,'video'),{recursive:true,force:true});
            report.video.path='impact-motion.webm';
        } catch(error) {report.video.saveError=error.message;}
    }
    await browser.close();await app.close();
    await writeFile(join(output,'report.json'),JSON.stringify(report,null,2)+'\n');
}

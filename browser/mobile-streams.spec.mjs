import { test as base, expect } from '@playwright/test';
import { startFixture } from './fixtures.mjs';
import { demoUsage } from '../lib/demo.mjs';

const test = base.extend({
    app: async ({}, use) => {
        const app = await startFixture('demo');
        try { await use(app); }
        finally { await app.close(); }
    },
    javascriptErrors: [async ({page}, use) => {
        const errors=[];
        page.on('pageerror',error=>errors.push(error.message));
        await use(errors);
        expect(errors).toEqual([]);
    }, {auto:true}],
});

test.use({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
    reducedMotion:'no-preference',locale:'en-US',timezoneId:'UTC'});

// Observe real GPU submissions, not the renderer's geometry-producing functions.
// Keep four compact frame samples only while armed. Uploaded buffers are viewed
// synchronously, never cloned or retained as a frame history.
function installStreamProbe() {
    const prototype=window.WebGLRenderingContext?.prototype;
    let armed=false, frame=0, raf, deadline, samples=[], errors=[], uploads=new WeakMap();
    const programs=new WeakMap();
    const littleEndian=new Uint8Array(new Uint16Array([1]).buffer)[0]===1;
    const bounds=node=>{
        const r=node.getBoundingClientRect();
        return {x:r.x,y:r.y,width:r.width,height:r.height};
    };
    const visible=node=>{
        if (!node.getClientRects().length || node.closest('[hidden],[inert]')) return false;
        for (let el=node;el;el=el.parentElement) {
            const style=getComputedStyle(el);
            if (style.display==='none' || style.visibility==='hidden' || Number(style.opacity)===0) return false;
        }
        return true;
    };
    const ports=()=>[...document.querySelectorAll('[data-orbit="0"],[data-orbit="1"]')].flatMap(rail=>
        [...rail.querySelectorAll('.usage-pin.is-present > i,.usage-other-port:not([hidden])')].map(dot=>({
            id:rail.dataset.orbit+':'+(dot.parentElement.value || 'other'),rail:rail.dataset.orbit,
            visible:visible(dot),bounds:bounds(dot),railBounds:bounds(rail),
        })));
    function tick(now) {
        if (!armed) return;
        if (samples.length>=4 || now>=deadline) { armed=false;return; }
        frame++;
        raf=requestAnimationFrame(tick);
    }
    window.__tokenCortexStreamProbe={
        begin() {
            cancelAnimationFrame(raf);
            samples=[];errors=[];uploads=new WeakMap();frame=0;armed=true;
            deadline=performance.now()+4000;raf=requestAnimationFrame(tick);
        },
        read:()=>({samples,errors}),
        stop() { armed=false;cancelAnimationFrame(raf);uploads=new WeakMap(); },
    };
    if (!prototype) return;
    const bufferSubData=prototype.bufferSubData, drawArrays=prototype.drawArrays;
    prototype.bufferSubData=function(target,offset,data) {
        const result=bufferSubData.apply(this,arguments);
        if (armed && target===this.ARRAY_BUFFER && this.canvas.matches?.('[data-cortex]') && ArrayBuffer.isView(data)) {
            uploads.set(this.getParameter(this.ARRAY_BUFFER_BINDING),{
                offset,view:new DataView(data.buffer,data.byteOffset,data.byteLength),
            });
        }
        return result;
    };
    prototype.drawArrays=function(mode,first,count) {
        const result=drawArrays.apply(this,arguments);
        if (!armed || mode!==this.TRIANGLE_STRIP || !this.canvas.matches?.('[data-cortex]')) return result;
        try {
            const gl=this, program=gl.getParameter(gl.CURRENT_PROGRAM);
            if (!program) return result;
            if (!programs.has(program)) programs.set(program,{
                shape:gl.getUniformLocation(program,'shape'),
                attributes:Object.fromEntries(['pos','phase','before','after'].map(name=>[name,gl.getAttribLocation(program,name)])),
            });
            const info=programs.get(program);
            if (!info.shape || gl.getUniform(program,info.shape)!==3) return result;
            if (count>250_000) throw new Error('Stream probe vertex budget exceeded');
            const reader=name=>{
                const location=info.attributes[name];
                if (location<0 || gl.getVertexAttrib(location,gl.VERTEX_ATTRIB_ARRAY_TYPE)!==gl.FLOAT) throw new Error('Missing stream attribute '+name);
                const buffer=gl.getVertexAttrib(location,gl.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING);
                const upload=uploads.get(buffer);
                if (!upload) throw new Error('Draw has no observed stream upload');
                const stride=gl.getVertexAttrib(location,gl.VERTEX_ATTRIB_ARRAY_STRIDE) ||
                    4*gl.getVertexAttrib(location,gl.VERTEX_ATTRIB_ARRAY_SIZE);
                const offset=gl.getVertexAttribOffset(location,gl.VERTEX_ATTRIB_ARRAY_POINTER)-upload.offset;
                return (index,component=0)=>upload.view.getFloat32(offset+(first+index)*stride+component*4,littleEndian);
            };
            const pos=reader('pos'), junction=reader('phase'), ink=reader('before'), signal=reader('after');
            const rect=bounds(gl.canvas), viewport=gl.getParameter(gl.VIEWPORT);
            const screen=(x,y)=>({
                x:rect.x+(viewport[0]+(x+1)*viewport[2]/2)/gl.drawingBufferWidth*rect.width,
                y:rect.y+(1-(viewport[1]+(y+1)*viewport[3]/2)/gl.drawingBufferHeight)*rect.height,
            });
            const midpoint=(a,b)=>screen((pos(a)+pos(b))/2,(pos(a,1)+pos(b,1))/2);
            const endpoints=[];
            // Degenerate cap vertices mark disconnected strips. A full shared
            // stem begins at the DOM port; fan branches begin with zero share.
            // This reads the submitted shader inputs, without recomputing routes.
            for (let i=0;i<count-4;i++) {
                if (!(pos(i,2)<0 && pos(i,2)===pos(i+1,2) && pos(i+2,2)>0 &&
                    pos(i)===pos(i+1) && pos(i,1)===pos(i+1,1) && junction(i)>.999)) continue;
                let opacity=0;
                for (let j=i;j<Math.min(count,i+12);j++) opacity=Math.max(opacity,ink(j,3));
                if (!(opacity>0)) continue;
                endpoints.push({...midpoint(i+1,i+2),next:midpoint(i+3,i+4),phase:signal(i),carrier:signal(i,2)});
                if (endpoints.length>256) throw new Error('Stream probe endpoint budget exceeded');
            }
            const error=gl.getError();
            if (error!==gl.NO_ERROR) throw new Error('WebGL error during stream draw: '+error);
            const snapshot={frame,count,endpoints,ports:ports()};
            if (samples.at(-1)?.frame===frame) samples[samples.length-1]=snapshot;
            else if (samples.length<4) samples.push(snapshot);
        } catch (error) {
            if (errors.length<4) errors.push(error.message);
        }
        return result;
    };
}

async function settle(page) {
    await page.evaluate(async()=>{
        const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
        await frame();await frame();
        const animations=document.querySelector('.usage-space').getAnimations({subtree:true})
            .filter(animation=>Number.isFinite(animation.effect?.getComputedTiming().endTime));
        await Promise.allSettled(animations.map(animation=>animation.finished));
        await frame();await frame();
    });
}

async function checkStreams(page,testInfo,label,{mobile=true}={}) {
    await expect(page.locator('[data-usage]')).toHaveAttribute('data-renderer-state','ready');
    if (mobile) {
        await expect(page.locator('[data-mobile-home] span')).toHaveText('TokenCortex');
        await expect(page.locator('[data-usage] dialog')).toHaveAttribute('data-mobile-view','brain');
        await expect(page.locator('.usage-mobile-summary')).toBeVisible();
        await expect(page.locator('.usage-mobile-nav')).toBeVisible();
    } else await expect(page.locator('.usage-mobile-header')).toBeHidden();
    for (const id of ['0','1']) await expect(page.locator('[data-orbit="'+id+'"]')).toBeVisible();
    await settle(page);
    await page.evaluate(()=>window.__tokenCortexStreamProbe.begin());
    let observation;
    try {
        await expect.poll(async()=>{
            observation=await page.evaluate(()=>window.__tokenCortexStreamProbe.read());
            if (observation.errors.length) throw new Error(observation.errors.join('; '));
            return observation.samples.length;
        },{message:label+': moving streams must submit real GPU strips',timeout:6000}).toBe(4);
    } finally {
        await page.evaluate(()=>window.__tokenCortexStreamProbe.stop());
        await testInfo.attach('streams-'+label,{body:JSON.stringify(observation,null,2),contentType:'application/json'});
    }
    const phases=new Map();
    for (const snapshot of observation.samples) {
        const connected=new Set();
        expect(snapshot.count).toBeGreaterThan(0);
        expect(snapshot.endpoints.length,label+': no port stems were drawn').toBeGreaterThan(1);
        for (const port of snapshot.ports) {
            expect(port.visible,label+': invisible port '+port.id).toBe(true);
            for (const value of Object.values(port.bounds)) expect(Number.isFinite(value)).toBe(true);
            expect(port.bounds.width).toBeGreaterThan(0);expect(port.bounds.height).toBeGreaterThan(0);
            const x=port.bounds.x+port.bounds.width/2,y=port.bounds.y+port.bounds.height/2;
            expect(x).toBeGreaterThanOrEqual(port.railBounds.x-1);
            expect(x).toBeLessThanOrEqual(port.railBounds.x+port.railBounds.width+1);
            expect(y).toBeGreaterThanOrEqual(port.railBounds.y-1);
            expect(y).toBeLessThanOrEqual(port.railBounds.y+port.railBounds.height+1);
        }
        for (const endpoint of snapshot.endpoints) {
            for (const value of [endpoint.x,endpoint.y,endpoint.next.x,endpoint.next.y,endpoint.phase,endpoint.carrier]) {
                expect(Number.isFinite(value)).toBe(true);
            }
            expect(Math.hypot(endpoint.x,endpoint.y),label+': phantom viewport-origin stem').toBeGreaterThan(3);
            const port=snapshot.ports.find(port=>port.visible && Math.hypot(
                endpoint.x-port.bounds.x-port.bounds.width/2,endpoint.y-port.bounds.y-port.bounds.height/2)<=2);
            expect(port,label+': unanchored GPU endpoint '+JSON.stringify(endpoint)).toBeDefined();
            connected.add(port.rail);
            const dx=endpoint.next.x-endpoint.x,dy=endpoint.next.y-endpoint.y;
            const inward=(port.rail==='0' ? 1 : -1)*(mobile ? dy : dx);
            expect(inward,label+': stem must enter the brain from its rail').toBeGreaterThan(0);
            expect(Math.abs(mobile ? dx : dy)).toBeLessThan(.05*Math.abs(inward)+.02);
            expect(endpoint.carrier,label+': the stream must carry a moving highlight').toBeGreaterThan(0);
            if (!phases.has(port.id)) phases.set(port.id,new Set());
            phases.get(port.id).add(endpoint.phase);
        }
        expect([...connected].sort(),label+': both source and destination need live streams').toEqual(['0','1']);
    }
    for (const rail of ['0','1']) expect([...phases].some(([id,values])=>id.startsWith(rail+':') && values.size>1),
        label+': stream phase must advance on rail '+rail).toBe(true);
}

test('mobile streams stay attached through camera changes, Dec 6 detail, timeline, day and responsive changes', async ({page,app},testInfo) => {
    test.setTimeout(60_000);
    await page.addInitScript(installStreamProbe);
    await page.goto(app.url+'#codex-usage-2026-12-06');
    await expect(page.locator('[data-status]')).toBeHidden();
    const graphics=await page.evaluate(()=>{
        const gl=document.createElement('canvas').getContext('webgl');
        gl?.getExtension('WEBGL_lose_context')?.loseContext();
        return !!gl;
    });
    test.skip(!graphics,'This regression needs actual WebGL draws; text-only fallback is covered separately.');
    await expect(page.locator('[data-date]')).toContainText('December 6');
    const original=await page.locator('[data-cortex]').elementHandle();
    try {
        const models=Object.keys(demoUsage().days['2026-12-06'].models).length;
        await expect(page.locator('[data-orbit="1"] .usage-pin.is-present > i')).toHaveCount(models);
        await expect(page.locator('[data-model-summary]')).toBeVisible();
        await checkStreams(page,testInfo,'dec6');

        // Move the real camera through normal input while observing the same
        // submitted strips. Ports must not drift, disappear or acquire a stale
        // screen-space trail when the anatomy moves underneath them.
        const hit=page.locator('[data-brain-hit]');
        const bounds=await hit.boundingBox();
        const x=bounds.x+bounds.width*.45,y=bounds.y+bounds.height*.45;
        await page.locator('[data-camera-zoom="in"]').click();
        await checkStreams(page,testInfo,'camera-zoom');
        await page.mouse.move(x,y);
        await page.mouse.down();
        try { await page.mouse.move(x+Math.min(35,bounds.width*.12),y+14,{steps:5}); }
        finally { await page.mouse.up(); }
        await checkStreams(page,testInfo,'camera-orbit');
        await page.locator('[data-camera-reset]').click();
        await checkStreams(page,testInfo,'camera-reset');

        // Follow a real recorded connection: standalone '+' opens a report,
        // while this existing route reaches depth 2 through normal controls.
        await page.locator('[data-mobile-open="menu"]').click();
        await page.locator('[data-mobile-drawer-pane="menu"] [data-mobile-panel="details"]').click();
        await page.locator('[data-paths] [data-detail-row]').first().click();
        await page.locator('[data-route-apply]').click();
        await expect(page.locator('.usage-space')).toHaveAttribute('data-depth','2');
        await checkStreams(page,testInfo,'dec6-depth2');

        await page.locator('[data-mobile-open="activity"]').click();
        const scrubber=page.locator('[data-trend-scrubber]');
        await scrubber.scrollIntoViewIfNeeded();
        const selected=Number(await scrubber.inputValue());
        await scrubber.press('ArrowRight');
        await expect(scrubber).toHaveValue(String(selected+1));
        await page.locator('[data-mobile-drawer-pane="activity"] [data-mobile-dismiss]').click();
        await expect(page.locator('[data-date]')).toContainText('December 7');
        await expect(page.locator('.usage-space')).toHaveAttribute('data-depth','2');
        await checkStreams(page,testInfo,'timeline-dec7');

        await page.locator('.usage-step [data-day-step="-1"]').click();
        await expect(page.locator('[data-date]')).toContainText('December 6');
        await checkStreams(page,testInfo,'day-back-dec6');
        for (const viewport of [{width:375,height:667},{width:844,height:390}]) {
            await page.setViewportSize(viewport);
            await checkStreams(page,testInfo,'resize-'+viewport.width);
        }
        await page.setViewportSize({width:1280,height:800});
        await checkStreams(page,testInfo,'desktop-restored',{mobile:false});
        expect(await original.evaluate(node=>node===document.querySelector('[data-cortex]') && node.isConnected)).toBe(true);
    } finally {
        await page.evaluate(()=>window.__tokenCortexStreamProbe.stop());
        await original.dispose();
    }
});

import { test as base, expect } from '@playwright/test';
import { startFixture } from './fixtures.mjs';

// Count native submissions without keeping frames, geometry, textures or pixel
// copies. A framebuffer only counts as a depth pass after an actual depth
// attachment and a non-empty draw; a readiness flag cannot satisfy this probe.
function installGpuProbe() {
    const prototype=window.WebGLRenderingContext?.prototype;
    const contexts=new WeakMap();
    let active;
    const state=gl=>{
        if (!gl.canvas.matches?.('[data-cortex]')) return null;
        if (!contexts.has(gl)) contexts.set(gl,{framebuffer:null,depth:new WeakSet(),screenDraws:0,depthDraws:0,draws:0});
        return active=contexts.get(gl);
    };
    window.__immersiveGpu={read:()=>active ? {
        draws:active.draws,screenDraws:active.screenDraws,depthDraws:active.depthDraws,
    } : {draws:0,screenDraws:0,depthDraws:0}};
    if (!prototype) return;
    const bindFramebuffer=prototype.bindFramebuffer;
    prototype.bindFramebuffer=function(target,framebuffer) {
        const result=bindFramebuffer.apply(this,arguments), current=state(this);
        if (current && target===this.FRAMEBUFFER) current.framebuffer=framebuffer;
        return result;
    };
    const framebufferRenderbuffer=prototype.framebufferRenderbuffer;
    prototype.framebufferRenderbuffer=function(target,attachment,renderbufferTarget,renderbuffer) {
        const result=framebufferRenderbuffer.apply(this,arguments), current=state(this);
        if (current?.framebuffer && target===this.FRAMEBUFFER &&
            [this.DEPTH_ATTACHMENT,this.DEPTH_STENCIL_ATTACHMENT].includes(attachment)) {
            if (renderbuffer) current.depth.add(current.framebuffer);
            else current.depth.delete(current.framebuffer);
        }
        return result;
    };
    for (const method of ['drawArrays','drawElements']) {
        const original=prototype[method];
        prototype[method]=function(...args) {
            const result=original.apply(this,args), current=state(this);
            const count=args[method==='drawArrays' ? 2 : 1];
            if (current && count>0 && !this.isContextLost()) {
                current.draws++;
                if (!current.framebuffer) current.screenDraws++;
                else if (current.depth.has(current.framebuffer)) current.depthDraws++;
            }
            return result;
        };
    }
}

const test=base.extend({
    app: async ({},use)=>{
        const app=await startFixture('demo');
        try { await use(app); }
        finally { await app.close(); }
    },
    gpuProbe: [async ({page},use)=>{
        await page.addInitScript(installGpuProbe);
        await use();
    },{auto:true}],
    javascriptErrors: [async ({page},use)=>{
        const errors=[];
        page.on('pageerror',error=>errors.push(error.message));
        await use(errors);
        expect(errors,'Camera controls and rendering must not throw JavaScript errors').toEqual([]);
    },{auto:true}],
});

test.use({viewport:{width:1280,height:800},reducedMotion:'reduce',locale:'en-US',timezoneId:'UTC'});

const root=page=>page.locator('[data-usage]');
const surface=page=>page.locator('[data-cortex]');
const hit=page=>page.locator('[data-brain-hit]');
const frames=(page,count=3)=>page.evaluate(async count=>{
    for (let i=0;i<count;i++) await new Promise(resolve=>requestAnimationFrame(resolve));
},count);
const gpu=page=>page.evaluate(()=>window.__immersiveGpu.read());
const reading=page=>page.locator('[data-total], [data-metric="tokens"] strong, [data-mobile-value]').allTextContents();

async function monitor(page) {
    return surface(page).evaluateHandle(canvas=>{
        const gl=canvas.getContext('webgl'), program=gl.getParameter(gl.CURRENT_PROGRAM);
        const uniforms=Object.fromEntries(['camera','angle','fit'].map(name=>[name,gl.getUniformLocation(program,name)]));
        if (Object.values(uniforms).some(location=>!location) || !gl.getUniformLocation(program,'progress')) {
            throw new Error('The original main renderer program must be restored after its optional passes');
        }
        return {canvas,gl,program,uniforms};
    });
}

async function open(page,app,{whole=false}={}) {
    await page.goto(app.url+(whole ? '' : '#codex-usage-2026-12-06'));
    await expect(page.locator('[data-status]')).toBeHidden();
    const graphics=await page.evaluate(()=>{
        const gl=document.createElement('canvas').getContext('webgl');
        gl?.getExtension('WEBGL_lose_context')?.loseContext();
        return !!gl;
    });
    test.skip(!graphics,'This regression requires actual WebGL draws; the text/navigation fallback is required separately.');
    await expect(root(page)).toHaveAttribute('data-renderer-state','ready');
    await expect(surface(page)).toHaveAttribute('data-anatomy-state','ready');
    await expect(hit(page)).toBeVisible();
    await frames(page);
    return monitor(page);
}

const camera=handle=>handle.evaluate(({gl,program,uniforms})=>Object.fromEntries(
    Object.entries(uniforms).map(([name,location])=>[name,Array.from(gl.getUniform(program,location))])));
const distance=(a,b)=>Math.max(...a.map((value,index)=>Math.abs(value-b[index])));
const changed=(handle,before,key='camera')=>expect.poll(async()=>distance((await camera(handle))[key],before[key])).toBeGreaterThan(.005);

async function cameraEquals(handle,expected) {
    await expect.poll(async()=>{
        const actual=await camera(handle);
        return Math.max(distance(actual.camera,expected.camera),distance(actual.angle,expected.angle));
    }).toBeLessThan(.001);
}

async function pointerAtBrain(page) {
    const bounds=await hit(page).boundingBox();
    expect(bounds).not.toBeNull();
    const x=bounds.x+bounds.width*.45,y=bounds.y+bounds.height*.45;
    await page.mouse.move(x,y);
    return {x,y,width:bounds.width,height:bounds.height};
}

async function drag(page,{pan=false}={}) {
    const {x,y,width,height}=await pointerAtBrain(page);
    if (pan) await page.keyboard.down('Shift');
    await page.mouse.down();
    try { await page.mouse.move(x+Math.min(85,width*.2),y+Math.min(35,height*.13),{steps:6}); }
    finally {
        await page.mouse.up();
        if (pan) await page.keyboard.up('Shift');
    }
}

async function intact(handle) {
    const actual=await handle.evaluate(({canvas,gl})=>({
        sameCanvas:canvas===document.querySelector('[data-cortex]') && canvas.isConnected,
        canvasCount:document.querySelectorAll('[data-cortex]').length,
        sameContext:gl===canvas.getContext('webgl'),lost:gl.isContextLost(),error:gl.getError(),
        pixels:gl.drawingBufferWidth*gl.drawingBufferHeight,
    }));
    expect(actual).toMatchObject({sameCanvas:true,canvasCount:1,sameContext:true,lost:false,error:0});
    expect(actual.pixels).toBeGreaterThan(0);
    expect(actual.pixels,'Camera zoom must not grow the backing store beyond its existing budget').toBeLessThan(3_010_000);
}

test('orbit, pan, bounded zoom and camera reset act only on the brain and preserve the reading',async ({page,app},testInfo)=>{
    test.setTimeout(60_000);
    const original=await open(page,app);
    try {
        const initial=await camera(original);
        const date=await page.locator('[data-date]').textContent();
        const initialReading=await reading(page);
        expect(initialReading.some(value=>/\d/.test(value)),'The camera test needs an actual measured reading').toBe(true);
        await expect(page.locator('.usage-space')).toHaveAttribute('data-depth','0');

        await pointerAtBrain(page);
        await page.mouse.wheel(0,-450);
        await expect.poll(async()=>(await camera(original)).camera[2]).toBeGreaterThan(initial.camera[2]+.01);
        await page.locator('[data-camera-reset]').click();
        await cameraEquals(original,initial);

        await page.locator('.usage-masthead').hover({position:{x:12,y:12}});
        await page.mouse.wheel(0,-450);
        await frames(page,6);
        await cameraEquals(original,initial);

        await drag(page);
        await changed(original,initial,'angle');
        const rotated=await camera(original);
        await hit(page).focus();
        await page.keyboard.press('ArrowLeft');
        await changed(original,rotated,'angle');

        for (let i=0;i<4;i++) await page.locator('[data-camera-zoom="in"]').click();
        await expect.poll(async()=>(await camera(original)).camera[2]).toBeGreaterThan(1.5);
        const beforePan=await camera(original);
        await drag(page,{pan:true});
        await expect.poll(async()=>distance((await camera(original)).camera.slice(0,2),beforePan.camera.slice(0,2))).toBeGreaterThan(.02);
        expect(distance((await camera(original)).angle,beforePan.angle),'Shift-drag pans without orbiting').toBeLessThan(.001);

        const beforeOut=await camera(original);
        await page.locator('[data-camera-zoom="out"]').click();
        await expect.poll(async()=>(await camera(original)).camera[2]).toBeLessThan(beforeOut.camera[2]-.01);
        await hit(page).focus();
        await page.keyboard.press('Home');
        await cameraEquals(original,initial);
        await page.keyboard.press('Shift+Equal');
        await expect.poll(async()=>(await camera(original)).camera[2]).toBeGreaterThan(initial.camera[2]+.01);
        const keyboardZoom=await camera(original);
        await page.keyboard.press('Minus');
        await expect.poll(async()=>(await camera(original)).camera[2]).toBeLessThan(keyboardZoom.camera[2]-.01);

        // Saturate through public input, then send more input at each bound.
        // These are the manual camera limits relative to the fitted Home rig;
        // selection focus and viewport framing are independent of manual zoom.
        for (let i=0;i<24;i++) await page.keyboard.press('Shift+Equal');
        await expect.poll(async()=>(await camera(original)).camera[2]).toBeCloseTo(initial.camera[2]*4,2);
        const maximum=await camera(original);
        for (let i=0;i<4;i++) await page.keyboard.press('Shift+Equal');
        await frames(page);
        await cameraEquals(original,maximum);
        for (let i=0;i<32;i++) await page.keyboard.press('Minus');
        await expect.poll(async()=>(await camera(original)).camera[2]).toBeCloseTo(initial.camera[2]*.65,2);
        const minimum=await camera(original);
        for (let i=0;i<4;i++) await page.keyboard.press('Minus');
        await frames(page);
        await cameraEquals(original,minimum);
        await page.keyboard.press('Home');
        await cameraEquals(original,initial);
        await expect(page.locator('[data-date]')).toHaveText(date);
        expect(await reading(page),'Camera geometry must preserve the displayed token reading').toEqual(initialReading);

        // A camera Home must not secretly execute the dashboard's Home action.
        await page.locator('[data-panel="filters"]').click();
        await page.locator('[data-options="0"] button').first().click();
        await page.locator('[data-pane="filters"] [data-return]').click();
        const selection=await page.locator('[data-selection-label]').textContent();
        await expect(page.locator('[data-selection-label]')).toBeVisible();
        await page.locator('[data-camera-reset]').click();
        await frames(page);
        const selectedCamera=await camera(original);
        const selectedDepth=await page.locator('.usage-space').getAttribute('data-depth');
        const selectedReading=await reading(page);
        await drag(page);
        await hit(page).focus();
        await page.keyboard.press('Shift+Equal');
        await changed(original,selectedCamera);
        await page.keyboard.press('Home');
        await cameraEquals(original,selectedCamera);
        await expect(page.locator('[data-date]')).toHaveText(date);
        await expect(page.locator('[data-selection-label]')).toHaveText(selection);
        await expect(page.locator('.usage-space')).toHaveAttribute('data-depth',selectedDepth);
        expect(await reading(page),'Resetting the camera must preserve the selected reading').toEqual(selectedReading);
        await intact(original);
        await testInfo.attach('camera-range',{body:JSON.stringify({initial,maximum,minimum,selectedCamera},null,2),contentType:'application/json'});
    } finally { await original.dispose(); }
});

test('production contour pixels stay transparent between lines and show the far layer through the near layer',async ({page,app},testInfo)=>{
    const original=await open(page,app);
    try {
        const result=await page.evaluate(async()=>{
            const {createBrainAnatomy}=await import(new URL('brain-anatomy.mjs',location.href).href);
            const {prepareCortexContours}=await import(new URL('brain-fibres.mjs',location.href).href);
            const canvas=document.createElement('canvas');
            canvas.width=832;canvas.height=704;
            const gl=canvas.getContext('webgl',{alpha:true,antialias:false,depth:false});
            if (!gl) throw new Error('The isolated production-shader probe needs WebGL');
            const positions=[-.60,-.50,.8, .60,-.50,.8, 0,.65,.8,
                -.28,-.2,-.4, .28,-.2,-.4, 0,.32,-.4];
            const normals=[0,0,1, 0,0,1, 0,0,1, 0,0,-1, 0,0,-1, 0,0,-1];
            const groups=[0,0,0,1,1,1];
            // Only the two indexed triangles contribute geometry. Unused slots
            // meet the unchanged 9,800-point input contract without expanding
            // the contour bounds or introducing any activity or extra edges.
            for (let i=6;i<9800;i++) {
                positions.push(0,0,0);
                normals.push(0,0,1);groups.push(i+2);
            }
            const topology={version:1,pointCount:9800,
                triangles:[0,1,2,3,4,5],
                edges:[0,1,1,2,2,0,3,4,4,5,5,3]};
            const mesh={positions,normals,groups};
            const originalInput=JSON.stringify({mesh,topology});
            const vertices=new Float32Array(9800*9);
            for (let i=0;i<9800;i++) {
                vertices.set(positions.slice(i*3,i*3+3),i*9);
                vertices.set(normals.slice(i*3,i*3+3),i*9+3);
            }
            // The helper locates existing contour segments, not the expected
            // pixels or opacity. Rasterization, projection and transparency
            // below are checked independently against the production shaders.
            const contours=prepareCortexContours({vertices,indices:new Uint16Array(topology.triangles)});
            if (contours.segmentCount<8) throw new Error('Synthetic layered geometry needs complete visible contours');
            const sourceSegments=[];
            for (let at=0;at<contours.vertices.length;at+=18) {
                const a=[...contours.vertices.subarray(at,at+3)];
                const b=[...contours.vertices.subarray(at+9,at+12)];
                const layer=Math.abs(a[2]-.8)<.001 ? 0 : 1;
                if (Math.abs(a[2]-b[2])>.0001 || Math.abs(a[2]-[.8,-.4][layer])>.001)
                    throw new Error('A contour left its original source plane');
                sourceSegments.push({a,b,layer});
            }
            // Independent pinhole projection: focal distance 4, then viewport
            // fit, manual zoom and NDC pan. Do not import the shader's formula.
            function project(point,state) {
                const [yaw,pitch]=state.angle, [x,y,z]=point;
                const rx=Math.cos(yaw)*x-Math.sin(yaw)*z;
                const rz=Math.sin(yaw)*x+Math.cos(yaw)*z;
                const ry=Math.cos(pitch)*y-Math.sin(pitch)*rz;
                const depth=Math.sin(pitch)*y+Math.cos(pitch)*rz;
                const [vx,vy,width,height]=state.viewport;
                return [vx+(1+rx*state.fit[0]*state.camera[2]/(1-depth/4)+state.camera[0])*width/2,
                    vy+(1+ry*state.fit[1]*state.camera[2]/(1-depth/4)+state.camera[1])*height/2,depth];
            }
            function lineDistance(point,{a,b}) {
                const dx=b[0]-a[0],dy=b[1]-a[1];
                const t=Math.max(0,Math.min(1,((point[0]-a[0])*dx+(point[1]-a[1])*dy)/(dx*dx+dy*dy || 1)));
                return Math.hypot(point[0]-a[0]-dx*t,point[1]-a[1]-dy*t);
            }
            function inside(point,[a,b,c],margin=.04) {
                const cross=(u,v)=>u[0]*v[1]-u[1]*v[0];
                const ab=[b[0]-a[0],b[1]-a[1]],ac=[c[0]-a[0],c[1]-a[1]],ap=[point[0]-a[0],point[1]-a[1]];
                const area=cross(ab,ac),u=cross(ap,ac)/area,v=cross(ab,ap)/area;
                return u>margin && v>margin && u+v<1-margin;
            }
            function spread(candidates,count=3) {
                const chosen=[];
                for (const candidate of candidates.sort((a,b)=>b.clearance-a.clearance)) {
                    if (chosen.every(other=>Math.hypot(candidate.at[0]-other.at[0],candidate.at[1]-other.at[1])>9)) chosen.push(candidate);
                    if (chosen.length===count) break;
                }
                return chosen;
            }
            let layer,reader;
            const observations=[];
            try {
                layer=createBrainAnatomy(gl,mesh,topology);
                if (!layer) throw new Error('Production anatomy rejected valid synthetic contour geometry or shaders');
                reader=gl.createFramebuffer();
                if (!reader) throw new Error('Pixel probe framebuffer unavailable');
                const scenarios=[
                    {name:'front',angle:[0,0],fit:[1,1],camera:[0,0,1],viewport:[0,0,768,640]},
                    {name:'orbit-180',angle:[Math.PI,0],fit:[1,1],camera:[0,0,1],viewport:[0,0,768,640]},
                    {name:'pan-zoom-offset-fit',angle:[0,0],fit:[.78,1],camera:[.30,-.12,1.28],viewport:[28,20,768,640]},
                ];
                for (const scenario of scenarios) {
                    const state={...scenario,compact:false,slow:false,opacity:1,paper:false,pixelRatio:1};
                    const projected=sourceSegments.map(segment=>({...segment,a:project(segment.a,state),b:project(segment.b,state)}));
                    const triangles=[0,1].map(id=>[0,1,2].map(point=>project(positions.slice(id*9+point*3,id*9+point*3+3),state)));
                    const front=triangles[0][0][2]>triangles[1][0][2] ? 0 : 1;
                    const [vx,vy,width,height]=scenario.viewport;
                    const onScreen=at=>at[0]>vx+5 && at[0]<vx+width-5 && at[1]>vy+5 && at[1]<vy+height-5;
                    const candidates={front:[],rear:[],gap:[]};
                    projected.forEach((segment,index)=>{
                        for (let step=2;step<=18;step++) {
                            const t=step/20;
                            const at=segment.a.map((value,axis)=>value+(segment.b[axis]-value)*t);
                            if (!onScreen(at) || !inside(at,triangles[front])) continue;
                            const clearance=Math.min(...projected.filter((_,other)=>other!==index).map(other=>lineDistance(at,other)));
                            // A rear sample is isolated from every front strand,
                            // so front-line antialiasing cannot fake visibility.
                            if (clearance>4) candidates[segment.layer===front ? 'front' : 'rear'].push({at,clearance});
                        }
                    });
                    for (let y=vy+8;y<vy+height-8;y+=3) for (let x=vx+8;x<vx+width-8;x+=3) {
                        const at=[x+.5,y+.5];
                        if (!triangles.every(triangle=>inside(at,triangle,.08))) continue;
                        const clearance=Math.min(...projected.map(segment=>lineDistance(at,segment)));
                        if (clearance>2.6) candidates.gap.push({at,clearance});
                    }
                    const selected=Object.fromEntries(Object.entries(candidates).map(([name,values])=>[name,spread(values)]));
                    for (const name of ['front','rear','gap']) if (selected[name].length<3)
                        throw new Error(scenario.name+' has insufficient isolated '+name+' samples: '+selected[name].length);
                    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
                    gl.viewport(...scenario.viewport);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
                    const target=layer.prepare(state);
                    if (!target) throw new Error('No production depth target for '+scenario.name);
                    layer.draw(state);
                    const restored={framebuffer:gl.getParameter(gl.FRAMEBUFFER_BINDING)===null,
                        viewport:[...gl.getParameter(gl.VIEWPORT)],depthTest:gl.isEnabled(gl.DEPTH_TEST)};
                    const samples=[];
                    for (const [kind,values] of Object.entries(selected)) for (const sample of values) {
                        const radius=kind==='gap' ? 0 : 1,size=radius*2+1;
                        const pixels=new Uint8Array(size*size*4);
                        gl.readPixels(Math.floor(sample.at[0])-radius,Math.floor(sample.at[1])-radius,size,size,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
                        const alpha=Math.max(...pixels.filter((_,index)=>index%4===3));
                        samples.push({...sample,kind,alpha});
                    }
                    // This proves the rear samples really lie behind a nearer
                    // surface. A clear depth map cannot accidentally make the
                    // transparency requirement pass.
                    gl.bindFramebuffer(gl.FRAMEBUFFER,reader);
                    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,target.texture,0);
                    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) throw new Error('Depth texture is not readable');
                    for (const sample of samples) {
                        const pixel=new Uint8Array(4);
                        gl.readPixels(Math.floor((sample.at[0]-vx)*target.width/width),
                            Math.floor((sample.at[1]-vy)*target.height/height),1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
                        sample.depthAlpha=pixel[3];sample.frontDepth=pixel[0]/255+pixel[1]/(255*255);
                    }
                    observations.push({name:scenario.name,width:target.width,height:target.height,
                        viewport:scenario.viewport,expectedFrontDepth:.5+.25*triangles[front][0][2],restored,samples});
                }
                gl.bindFramebuffer(gl.FRAMEBUFFER,null);
                return {observations,segmentCount:contours.segmentCount,
                    inputUnchanged:JSON.stringify({mesh,topology})===originalInput,error:gl.getError()};
            } finally {
                gl.bindFramebuffer(gl.FRAMEBUFFER,null);
                if (reader) gl.deleteFramebuffer(reader);
                layer?.dispose();
                gl.getExtension('WEBGL_lose_context')?.loseContext();
            }
        });
        await testInfo.attach('production-transparent-contour-pixels',{body:JSON.stringify(result,null,2),contentType:'application/json'});
        expect(result.error).toBe(0);
        expect(result.inputUnchanged,'Display geometry must not rewrite the original sample positions, normals, groups or edges').toBe(true);
        expect(result.observations).toHaveLength(3);
        for (const observation of result.observations) {
            expect(observation.restored).toEqual({framebuffer:true,viewport:observation.viewport,depthTest:false});
            for (const sample of observation.samples) {
                const label=observation.name+' '+sample.kind+' at '+sample.at.slice(0,2).map(Math.round).join(',');
                expect(sample.depthAlpha,label+': sample lies inside the actual front surface').toBe(255);
                expect(sample.frontDepth,label+': front depth agrees with independent camera projection').toBeCloseTo(observation.expectedFrontDepth,2);
                if (sample.kind==='gap') expect(sample.alpha,label+': there must be no visible filled surface between contours').toBe(0);
                else {
                    expect(sample.alpha,label+': actual contour pixels must remain visible, including the rear layer').toBeGreaterThan(3);
                    expect(sample.alpha,label+': a contour must remain translucent').toBeLessThan(200);
                    if (sample.kind==='rear') expect(sample.frontDepth-(.5+.25*sample.at[2]),label+': rear line is behind the front surface').toBeGreaterThan(.1);
                }
            }
        }
        await intact(original);
    } finally { await original.dispose(); }
});

test('an incoming contact flashes locally, releases light along fibres and leaves the gaps transparent',async ({page,app},testInfo)=>{
    const original=await open(page,app);
    try {
        const result=await page.evaluate(async()=>{
            const {createBrainAnatomy}=await import(new URL('brain-anatomy.mjs',location.href).href);
            const {prepareCortexContours}=await import(new URL('brain-fibres.mjs',location.href).href);
            const positions=[-.60,-.50,.8, .60,-.50,.8, 0,.65,.8,
                -.28,-.20,-.4, .28,-.20,-.4, 0,.32,-.4];
            const normals=[0,0,1, 0,0,1, 0,0,1, 0,0,-1, 0,0,-1, 0,0,-1];
            const groups=[0,0,0,1,1,1];
            for (let i=6;i<9800;i++) {positions.push(0,0,0);normals.push(0,0,1);groups.push(i+2);}
            const mesh={positions,normals,groups};
            const topology={version:1,pointCount:9800,triangles:[0,1,2,3,4,5],
                edges:[0,1,1,2,2,0,3,4,4,5,5,3]};
            const source=JSON.stringify({mesh,topology});
            const vertices=new Float32Array(9800*9);
            for (let i=0;i<9800;i++) {
                vertices.set(positions.slice(i*3,i*3+3),i*9);
                vertices.set(normals.slice(i*3,i*3+3),i*9+3);
            }
            const contours=prepareCortexContours({vertices,indices:new Uint16Array(topology.triangles)});
            const segments=[];
            for (let at=0;at<contours.vertices.length;at+=18) segments.push({
                a:[...contours.vertices.subarray(at,at+3)],b:[...contours.vertices.subarray(at+9,at+12)]});
            const front=segments.filter(segment=>Math.abs(segment.a[2]-.8)<.001);
            const contacts=front.map(({a,b})=>a.map((value,axis)=>(value+b[axis])/2));
            contacts.sort((a,b)=>Math.hypot(a[0],a[1])-Math.hypot(b[0],b[1]));
            const contact=contacts[0];
            if (!contact || Math.hypot(contact[0],contact[1])>.1) throw new Error('Need a visible central contact for the pulse probe');
            const width=768,height=640,canvas=document.createElement('canvas');
            canvas.width=width;canvas.height=height;
            const gl=canvas.getContext('webgl',{alpha:true,antialias:false,depth:false});
            if (!gl) throw new Error('The production impact probe needs WebGL');
            const state={angle:[0,0],fit:[1,1],camera:[0,0,1],viewport:[0,0,width,height],
                compact:false,slow:false,opacity:1,paper:false,pixelRatio:1};
            // Independent perspective projection onto this fixed view. Tests
            // derive sampling positions from original geometry, not shaders.
            const project=point=>[(1+point[0]/(1-point[2]/4))*width/2,
                (1+point[1]/(1-point[2]/4))*height/2];
            const projected=segments.map(({a,b})=>({a:project(a),b:project(b)}));
            const lineDistance=(x,y,{a,b})=>{
                const dx=b[0]-a[0],dy=b[1]-a[1];
                const t=Math.max(0,Math.min(1,((x-a[0])*dx+(y-a[1])*dy)/(dx*dx+dy*dy || 1)));
                return Math.hypot(x-a[0]-dx*t,y-a[1]-dy*t);
            };
            const gaps=[];
            for (let y=16;y<height-16;y+=8) for (let x=16;x<width-16;x+=8) {
                if (Math.min(...projected.map(segment=>lineDistance(x+.5,y+.5,segment)))>4)
                    gaps.push((y*width+x)*4+3);
            }
            let layer;
            try {
                layer=createBrainAnatomy(gl,mesh,topology);
                if (!layer) throw new Error('The production impact shaders must compile');
                const draw=(age,gain=.72)=>{
                    gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.viewport(...state.viewport);
                    gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
                    if (!layer.prepare(state)) throw new Error('No depth target for the impact pass');
                    if (age===null) layer.draw(state);
                    else {
                        const impactPosition=new Float32Array(16),impactColor=new Float32Array(16);
                        impactPosition.set([...contact,age]);impactColor.set([.65,.86,.27,gain]);
                        layer.draw({...state,impactPosition,impactColor});
                    }
                    const pixels=new Uint8Array(width*height*4);
                    gl.readPixels(0,0,width,height,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
                    return pixels;
                };
                const baseline=draw(null);
                const samples=[['before',-.01,.72],['strike',.03,.72],['release',.10,.72],
                    ['expired',.221,.72],['zero-gain',.03,0],['cleared',null,.72]];
                const observations=[];
                for (const [name,age,gain] of samples) {
                    const pixels=draw(age,gain);
                    let differentBytes=0,coreGain=0,ringGain=0,farGain=0,totalGain=0,weightedDistance=0,peakGain=0;
                    for (let at=0;at<pixels.length;at++) if (pixels[at]!==baseline[at]) differentBytes++;
                    for (let y=0;y<height;y++) for (let x=0;x<width;x++) {
                        const at=(y*width+x)*4;
                        const delta=Math.max(0,pixels[at]+pixels[at+1]+pixels[at+2]-baseline[at]-baseline[at+1]-baseline[at+2]);
                        if (!delta) continue;
                        // On the front source plane, invert the independent
                        // camera to measure the actual lit footprint in 3D.
                        const px=((x+.5)/width*2-1)*(1-contact[2]/4);
                        const py=((y+.5)/height*2-1)*(1-contact[2]/4);
                        const distance=Math.hypot(px-contact[0],py-contact[1]);
                        totalGain+=delta;weightedDistance+=delta*distance;peakGain=Math.max(peakGain,delta);
                        if (distance<.055) coreGain+=delta;
                        if (distance>.14 && distance<.27) ringGain+=delta;
                        if (distance>.40) farGain+=delta;
                    }
                    observations.push({name,age,gain,differentBytes,coreGain,ringGain,farGain,totalGain,
                        meanRadius:weightedDistance/Math.max(1,totalGain),peakGain,
                        filledGaps:gaps.filter(at=>pixels[at]!==0).length});
                }
                return {observations,gapCount:gaps.length,contact,
                    inputUnchanged:source===JSON.stringify({mesh,topology}),error:gl.getError()};
            } finally {layer?.dispose();gl.getExtension('WEBGL_lose_context')?.loseContext();}
        });
        await testInfo.attach('production-contact-impact-pixels',{body:JSON.stringify(result,null,2),contentType:'application/json'});
        expect(result.error).toBe(0);expect(result.inputUnchanged).toBe(true);
        expect(result.gapCount).toBeGreaterThan(100);
        const byName=Object.fromEntries(result.observations.map(item=>[item.name,item]));
        for (const name of ['before','expired','zero-gain','cleared'])
            expect(byName[name].differentBytes,name+': no incoming event means exactly the resting renderer').toBe(0);
        expect(byName.strike.peakGain,'The arriving packet must create a visible hot contact').toBeGreaterThan(60);
        expect(byName.strike.coreGain,'The strike must illuminate existing fibres at the actual contact').toBeGreaterThan(1000);
        expect(byName.release.coreGain,'The local contact must discharge after its initial strike').toBeLessThan(byName.strike.coreGain*.35);
        expect(byName.release.ringGain,'The later energy must reach surrounding fibres').toBeGreaterThan(byName.strike.ringGain+500);
        expect(byName.release.meanRadius,'The visible illumination must move outwards, not just flicker in place').toBeGreaterThan(byName.strike.meanRadius+.05);
        for (const observation of result.observations) {
            expect(observation.filledGaps,observation.name+': expanding light must not fill the space between fibres').toBe(0);
            expect(observation.farGain/Math.max(1,observation.totalGain),observation.name+': impact must stay local').toBeLessThan(.10);
        }
        await intact(original);
    } finally {await original.dispose();}
});

test.describe('live measured impacts',()=>{
    test.use({viewport:{width:1440,height:900},reducedMotion:'no-preference'});

    test('small real arrivals survive the graph propagation cutoff for the selected model',async ({page,app},testInfo)=>{
        const original=await open(page,app,{whole:true});
        try {
            await page.locator('[data-panel="filters"]').click();
            const model=page.locator('[data-options="1"] button').filter({hasText:'gpt-6-astra'});
            await expect(model).toHaveCount(1);
            await model.click();
            await page.locator('[data-pane="filters"] [data-return]').click();
            await page.mouse.move(0,0);
            await expect(page.locator('[data-crumbs]')).toContainText('gpt-6-astra');
            // Wait for the selected graph to finish its normal data handoff;
            // earlier all-models activity cannot satisfy this regression.
            await frames(page,4);
            await expect.poll(()=>original.evaluate(({gl,program})=>
                gl.getUniform(program,gl.getUniformLocation(program,'progress')))).toBe(1);
            await frames(page,2);
            const beforeReading=await reading(page),beforeSelection=await page.locator('[data-crumbs]').textContent();
            const beforeDate=await page.locator('[data-date]').textContent(),beforeGpu=await gpu(page);
            const observed=await original.evaluate(async ({gl,program})=>{
                const slots=Array.from({length:4},(_,i)=>({
                    position:gl.getUniformLocation(program,'impactPosition['+i+']'),
                    color:gl.getUniformLocation(program,'impactColor['+i+']')}));
                if (slots.some(slot=>!slot.position || !slot.color)) throw new Error('Production main shader must expose all actual impact slots');
                const began=performance.now(),events=[],prior=new Map(),errors=[];
                let frames=0,smallFrames=0,advancingSmall=false,minStrength=Infinity,maxStrength=0;
                while (performance.now()-began<6000) {
                    await new Promise(resolve=>requestAnimationFrame(resolve));frames++;
                    let small=false;
                    for (const slot of slots) {
                        // Read the actual GPU values. No uniforms, clocks,
                        // packet sources or animation functions are replaced.
                        const position=Array.from(gl.getUniform(program,slot.position));
                        const color=Array.from(gl.getUniform(program,slot.color));
                        const strength=color[3];
                        if (!(strength>0)) continue;
                        if (![...position,...color].every(Number.isFinite) || position.length!==4 || color.length!==4 ||
                            position[3]<0 || position[3]>.220001) throw new Error('Invalid real impact uniform');
                        const event={point:position.slice(0,3),age:position[3],strength,color:color.slice(0,3)};
                        minStrength=Math.min(minStrength,strength);maxStrength=Math.max(maxStrength,strength);
                        if (events.length<40) events.push(event);
                        if (strength<.004) {
                            small=true;
                            const key=event.point.join(','),last=prior.get(key);
                            if (last!==undefined && event.age>last+.001) advancingSmall=true;
                            prior.set(key,event.age);
                        }
                    }
                    const error=gl.getError();if (error) errors.push(error);
                    smallFrames+=Number(small);
                    if (advancingSmall && smallFrames>=2) break;
                }
                return {frames,smallFrames,advancingSmall,minStrength:Number.isFinite(minStrength)?minStrength:null,
                    maxStrength,events,errors,durationMs:performance.now()-began};
            });
            await testInfo.attach('real-small-model-arrivals',{body:JSON.stringify(observed,null,2),contentType:'application/json'});
            expect(observed.errors).toEqual([]);
            expect(observed.events.length,'The selected model must have real positive incoming arrivals').toBeGreaterThan(0);
            expect(observed.minStrength).toBeGreaterThan(0);
            expect(observed.minStrength,'The former .004 graph cutoff must not suppress a genuine smaller impact').toBeLessThan(.004);
            expect(observed.smallFrames).toBeGreaterThanOrEqual(2);
            expect(observed.advancingSmall,'The low-energy contact must advance with its real pulse clock').toBe(true);
            expect((await gpu(page)).screenDraws).toBeGreaterThan(beforeGpu.screenDraws);
            expect(await reading(page)).toEqual(beforeReading);
            expect(await page.locator('[data-crumbs]').textContent()).toBe(beforeSelection);
            await expect(page.locator('[data-date]')).toHaveText(beforeDate);
            await intact(original);
        } finally {await original.dispose();}
    });
});

test.describe('live immersive rendering',()=>{
    test.use({viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:'no-preference'});

    test('a restored context draws the depth pass and screen again on the original canvas',async ({page,app})=>{
        const original=await open(page,app);
        let restored;
        const loss=await original.evaluateHandle(({gl})=>gl.getExtension('WEBGL_lose_context'));
        try {
            test.skip(!await loss.evaluate(extension=>!!extension),'This browser cannot simulate context loss; navigation and no-WebGL fallback are checked separately.');
            await expect.poll(async()=>(await gpu(page)).depthDraws).toBeGreaterThan(0);
            await expect.poll(async()=>(await gpu(page)).screenDraws).toBeGreaterThan(0);
            await page.locator('[data-camera-zoom="in"]').click();
            const before=await gpu(page);
            await loss.evaluate(extension=>extension.loseContext());
            await expect(root(page)).toHaveAttribute('data-renderer-state','lost');
            await expect(page.locator('[data-renderer-status]')).toBeVisible();
            await loss.evaluate(extension=>extension.restoreContext());
            await expect(root(page)).toHaveAttribute('data-renderer-state','ready');
            await expect(surface(page)).toHaveAttribute('data-anatomy-state','ready');
            await expect.poll(async()=>(await gpu(page)).depthDraws).toBeGreaterThan(before.depthDraws);
            await expect.poll(async()=>(await gpu(page)).screenDraws).toBeGreaterThan(before.screenDraws);
            await frames(page);
            restored=await monitor(page);
            const beforeZoom=await camera(restored);
            await page.locator('[data-camera-zoom="in"]').click();
            await expect.poll(async()=>(await camera(restored)).camera[2]).toBeGreaterThan(beforeZoom.camera[2]+.01);
            await expect(page.locator('[data-date]')).toContainText('December 6');
            await intact(original);
        } finally {
            await loss.dispose();
            await restored?.dispose();
            await original.dispose();
        }
    });

    test('opaque mobile drawers suspend GPU submissions and closing them resumes the same scene',async ({page,app},testInfo)=>{
        const original=await open(page,app);
        try {
            await expect.poll(async()=>(await gpu(page)).depthDraws).toBeGreaterThan(0);
            const observations=[];
            for (const name of ['menu','activity']) {
                await page.locator('[data-mobile-open="'+name+'"]').click();
                const pane=page.locator('[data-mobile-drawer-pane="'+name+'"]');
                await expect(pane).toBeVisible();
                await frames(page,4);
                const paused=await gpu(page);
                // This bounded interval proves the steady-state absence of work;
                // merely observing a readiness flag or one idle frame would not.
                await page.waitForTimeout(300);
                expect(await gpu(page),'The covered scene must not continue submitting GPU work').toEqual(paused);
                await pane.locator('[data-mobile-dismiss]').click();
                await expect(pane).toBeHidden();
                await expect.poll(async()=>(await gpu(page)).screenDraws).toBeGreaterThan(paused.screenDraws);
                observations.push({drawer:name,paused,resumed:await gpu(page)});
                await expect(page.locator('[data-date]')).toContainText('December 6');
                await intact(original);
            }
            await testInfo.attach('covered-scene-submissions',{body:JSON.stringify(observations,null,2),contentType:'application/json'});
        } finally { await original.dispose(); }
    });
});

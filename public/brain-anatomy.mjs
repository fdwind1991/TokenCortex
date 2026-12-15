// Display-only cortical fibres. The original points, measured routes and pulse
// clocks remain owned by the network renderer. Geometry: THIRD_PARTY.md.
import {brainProjectionGLSL} from './brain-projection.mjs';
import {loadCortexGeometry} from './brain-cortex.mjs';
import {createBrainFibres,prepareCortexContours} from './brain-fibres.mjs';

const precision = `
    #ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif
`;

// The filled triangles below are written only into an off-screen depth map.
// They never contribute colour or opacity to the visible framebuffer.
const depthVertex = `
    attribute vec3 position;
    uniform vec2 angle, fit;
    uniform vec3 camera;
    varying mediump vec3 viewPoint;
    ${brainProjectionGLSL}
    void main() {
        viewPoint=rotateBrain(position,angle);
        gl_Position=clipBrain(viewPoint,fit,camera);
    }`;
const depthSource = `${precision}
    varying mediump vec3 viewPoint;
    void main() {
        float z=clamp(.5+.25*viewPoint.z,.001,.999);
        vec2 encodedDepth=fract(z*vec2(1.,255.));
        encodedDepth.x-=encodedDepth.y/255.;
        gl_FragColor=vec4(encodedDepth,0.,1.);
    }`;

// Age is the caller's existing incoming-pulse phase minus its landing phase.
// This only shades the supplied contact: no timer or activity is created here.
// Sharing the envelope keeps a strand's fine width and light core in step.
const impactGLSL = `
    uniform mediump vec4 impactPosition[4], impactColor[4];
    vec3 impactBands(vec3 point, vec4 contact) {
        float age=contact.w;
        float alive=step(0.,age)*(1.-step(.22,age));
        float t=clamp(age/.22,0.,1.);
        float distance=length(point-contact.xyz);
        float attack=smoothstep(.0,.012,age);
        float core=(1.-smoothstep(.012,.085,distance))*attack*
            (1.-smoothstep(.028,.085,age));
        float radius=.018+.27*(1.-(1.-t)*(1.-t));
        float width=.022+.018*t;
        float front=(1.-smoothstep(width*.20,width,abs(distance-radius)))*
            attack*pow(1.-t,1.3);
        float wake=(1.-smoothstep(.0,.13+.12*t,distance))*attack*
            (1.-smoothstep(.045,.22,age))*.22;
        return vec3(core,front,wake)*alive;
    }`;

// Each contour segment becomes a narrow screen-space ribbon. That gives the
// same subpixel feather on desktop, Retina and WebGL implementations whose
// native lineWidth is restricted to one pixel. No cortical face is rendered.
const fibreVertex = `
    attribute vec3 position, normal, other, mark;
    uniform vec2 angle, fit;
    uniform vec3 camera;
    uniform vec4 viewport;
    uniform float pixelRatio;
    varying mediump vec3 objectPoint, viewPoint, viewNormal;
    varying mediump float edge, fold;
    ${brainProjectionGLSL}
    ${impactGLSL}
    void main() {
        objectPoint=position;
        viewPoint=rotateBrain(position,angle);
        viewNormal=rotateBrain(normal,angle);
        edge=mark.x;
        fold=mark.z;
        vec4 centre=clipBrain(viewPoint,fit,camera);
        vec4 neighbour=clipBrain(rotateBrain(other,angle),fit,camera);
        vec2 span=(neighbour.xy/neighbour.w-centre.xy/centre.w)*viewport.zw;
        // Both ends use the same oriented tangent, so ribbon coordinates never
        // flip halfway through a segment.
        span*=1.-2.*mark.y;
        vec2 tangent=span/max(length(span),.0001);
        vec2 across=vec2(-tangent.y,tangent.x);
        float nearLayer=smoothstep(-1.,1.,viewPoint.z);
        float zoom=clamp(pow(max(.65,camera.z),.14),.92,1.30);
        float energy=0.;
        for (int i=0;i<4;i++) {
            vec3 bands=impactBands(position,impactPosition[i]);
            float exposure=1.-exp(-12.*sqrt(max(.0,impactColor[i].a)));
            energy+=dot(bands,vec3(.85,.55,.25))*exposure;
        }
        float flare=min(1.3,energy*.8);
        float radius=(.84+.18*nearLayer)*pixelRatio*zoom*(1.+.42*flare);
        vec2 offset=across*mark.x*radius;
        // A fraction of a pixel covers joints between the small curved pieces.
        offset+=tangent*(2.*mark.y-1.)*.22*pixelRatio;
        centre.xy+=offset*2./viewport.zw*centre.w;
        gl_Position=centre;
    }`;
const fibreSource = `${precision}
    uniform float paper, opacity;
    uniform sampler2D frontDepth;
    uniform vec4 viewport;
    varying mediump vec3 objectPoint, viewPoint, viewNormal;
    varying mediump float edge, fold;
    ${impactGLSL}
    void main() {
        float edgeDistance=abs(edge);
        float core=1.-smoothstep(.17,.70,edgeDistance);
        float feather=.13*(1.-smoothstep(.48,1.,edgeDistance));
        float coverage=min(1.,core+feather);
        if (coverage<.001) discard;
        vec3 n=normalize(viewNormal);
        vec3 eye=normalize(vec3(0.,0.,4.)-viewPoint);
        float facing=abs(dot(n,eye));
        float rim=pow(1.-facing,2.1);
        float nearLayer=smoothstep(-.85,.95,viewPoint.z);
        float softLight=.55+.45*abs(dot(n,normalize(vec3(-.48,.68,.73))));
        vec4 front=texture2D(frontDepth,(gl_FragCoord.xy-viewport.xy)/viewport.zw);
        float frontZ=dot(front.rg,vec2(1.,1./255.));
        float behind=front.a*smoothstep(.008,.075,frontZ-(.5+.25*viewPoint.z));
        // All layers stay visible. This is a relative depth cue, never a depth
        // test or an opaque shell hiding the fibres on the other side.
        float layer=mix(1.,.70,behind);
        float cavity=.94-.13*max(.0,fold);
        vec3 ink=mix(vec3(.27,.39,.51),vec3(.64,.77,.86),nearLayer);
        ink*=.80+.20*softLight;
        ink+=vec3(.075,.12,.15)*rim;
        float alpha=(.050+.083*nearLayer+.105*rim)*layer*cavity;
        vec3 emitted=vec3(0.);
        float energy=0.;
        for (int i=0;i<4;i++) {
            // A monotonic exposure response keeps small real arrivals visible
            // without a synthetic minimum, or altering their measured gain.
            float exposure=1.-exp(-12.*sqrt(max(.0,impactColor[i].a)));
            vec3 bands=impactBands(objectPoint,impactPosition[i])*exposure;
            vec3 colour=impactColor[i].rgb;
            // The strike briefly approaches white, then releases the original
            // route colour into a travelling front across nearby folded fibres.
            emitted+=mix(colour,vec3(1.),.82)*bands.x*2.7+
                colour*(bands.y*1.5+bands.z*.6);
            energy+=dot(bands,vec3(1.4,.95,.20));
        }
        // Light exists only where a contour ribbon already covers a pixel;
        // the space inside the expanding front stays fully transparent.
        ink+=emitted;
        alpha+=min(.64,energy*.56)*layer;
        ink=mix(ink,vec3(.10,.19,.26)+emitted*.20,paper);
        alpha*=mix(1.,1.65,paper);
        alpha=min(.78,alpha)*coverage*opacity;
        gl_FragColor=vec4(ink*alpha,alpha);
    }`;

function validGeometry(mesh, topology) {
    const count=mesh.positions?.length/3;
    if (topology?.version!==1 || topology.pointCount!==count || count!==9800 ||
        !Array.isArray(mesh.normals) || mesh.normals.length!==mesh.positions.length ||
        !mesh.normals.every(v=>Number.isFinite(v) && Math.abs(v)<=1.01)) return false;
    for (const [name,width,limit] of [['triangles',3,90000],['edges',2,80000]]) {
        const values=topology[name];
        if (!Array.isArray(values) || !values.length || values.length%width || values.length>limit ||
            !values.every(i=>Number.isInteger(i) && i>=0 && i<count)) return false;
    }
    return true;
}

// Compatibility geometry for callers supplying just the original point cloud.
// It is also useful for exact framebuffer tests of the real production shaders.
function sampledGeometry(mesh,topology) {
    const vertices=new Float32Array(mesh.positions.length*3);
    for (let i=0;i<mesh.positions.length/3;i++) {
        vertices.set(mesh.positions.slice(i*3,i*3+3),i*9);
        vertices.set(mesh.normals.slice(i*3,i*3+3),i*9+3);
    }
    return {vertices,indices:new Uint16Array(topology.triangles)};
}

export function createBrainAnatomy(gl,mesh,topology,dense=null) {
    if (gl.isContextLost() || !validGeometry(mesh,topology)) return null;
    const arrays=gl.getExtension('OES_vertex_array_object');
    if (!arrays) return null;
    const programs=[],buffers=[],vaos=[];
    let depthTexture,depthBuffer,depthFBO;
    let width=0,height=0,disposed=false,failed=false;
    let fibres,depthMesh,highFibres,lowFibres,compactGeometry=false;
    const emptyLight=new Float32Array(16);
    // The parent uses premultiplied blending, no depth/culling and the supplied
    // viewport. Its calendar pass restores this same program and default VAO.
    const parent={vao:gl.getParameter(arrays.VERTEX_ARRAY_BINDING_OES),
        buffer:gl.getParameter(gl.ARRAY_BUFFER_BINDING),program:gl.getParameter(gl.CURRENT_PROGRAM),
        framebuffer:gl.getParameter(gl.FRAMEBUFFER_BINDING)};
    const restore=viewport=>{
        gl.bindFramebuffer(gl.FRAMEBUFFER,parent.framebuffer);
        arrays.bindVertexArrayOES(parent.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER,parent.buffer);
        gl.useProgram(parent.program);
        gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.enable(gl.DITHER);
        gl.depthMask(true);gl.depthFunc(gl.LESS);
        gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
        gl.activeTexture(gl.TEXTURE0);
        if (viewport) gl.viewport(...viewport);
    };
    const releaseTargets=()=>{
        if (depthTexture) gl.deleteTexture(depthTexture);
        if (depthFBO) gl.deleteFramebuffer(depthFBO);
        if (depthBuffer) gl.deleteRenderbuffer(depthBuffer);
        depthTexture=depthBuffer=depthFBO=null;
        width=height=0;
    };
    const release=()=>{
        releaseTargets();fibres?.clear();
        for (const vao of vaos) arrays.deleteVertexArrayOES(vao);
        for (const buffer of buffers) gl.deleteBuffer(buffer);
        for (const program of programs) gl.deleteProgram(program);
    };
    function program(vertex,fragment,attributes) {
        const result=gl.createProgram();
        if (!result) throw new Error('Anatomy program unavailable');
        programs.push(result);
        for (const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]) {
            const shader=gl.createShader(type);
            if (!shader) throw new Error('Anatomy shader unavailable');
            gl.shaderSource(shader,source);gl.compileShader(shader);
            const valid=gl.getShaderParameter(shader,gl.COMPILE_STATUS);
            if (valid) gl.attachShader(result,shader);
            gl.deleteShader(shader);
            if (!valid) throw new Error('Anatomy shader did not compile');
        }
        attributes.forEach((name,index)=>gl.bindAttribLocation(result,index,name));
        gl.linkProgram(result);
        if (!gl.getProgramParameter(result,gl.LINK_STATUS)) throw new Error('Anatomy shader did not link');
        return result;
    }
    function buffer(target,data) {
        const value=gl.createBuffer();if (!value) throw new Error('Anatomy buffer unavailable');
        buffers.push(value);gl.bindBuffer(target,value);gl.bufferData(target,data,gl.STATIC_DRAW);return value;
    }
    function vao() {
        const value=arrays.createVertexArrayOES();if (!value) throw new Error('Anatomy VAO unavailable');
        vaos.push(value);arrays.bindVertexArrayOES(value);return value;
    }
    function depthGeometry(source) {
        const target=vao(),positions=new Float32Array(source.vertices.length/3);
        for (let i=0;i<positions.length/3;i++) positions.set(source.vertices.subarray(i*9,i*9+3),i*3);
        buffer(gl.ARRAY_BUFFER,positions);
        gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,3,gl.FLOAT,false,12,0);
        buffer(gl.ELEMENT_ARRAY_BUFFER,source.indices);
        return {vao:target,count:source.indices.length};
    }
    function ribbons(contours) {
        if (contours.stride!==9 || !Number.isSafeInteger(contours.segmentCount) || contours.segmentCount<0 ||
            contours.segmentCount>24000 || contours.vertices.length!==contours.segmentCount*18 ||
            !contours.vertices.every(Number.isFinite)) throw new RangeError('Invalid contour buffer');
        const result=[];
        // Four vertices and six Uint16 indices per segment; each complete
        // batch stays below WebGL 1's portable index limit.
        for (let start=0;start<contours.segmentCount;start+=16000) {
            const count=Math.min(16000,contours.segmentCount-start);
            const vertices=new Float32Array(count*4*12),indices=new Uint16Array(count*6);
            for (let segment=0;segment<count;segment++) {
                const input=(start+segment)*18;
                for (let end=0;end<2;end++) for (let side=0;side<2;side++) {
                    const point=input+end*9,other=input+(1-end)*9;
                    const at=(segment*4+end*2+side)*12;
                    vertices.set(contours.vertices.subarray(point,point+6),at);
                    vertices.set(contours.vertices.subarray(other,other+3),at+6);
                    vertices[at+9]=side*2-1;vertices[at+10]=end;vertices[at+11]=contours.vertices[point+8];
                }
                const at=segment*4;
                indices.set([at,at+1,at+2,at+2,at+1,at+3],segment*6);
            }
            const target=vao();
            buffer(gl.ARRAY_BUFFER,vertices);
            for (let i=0;i<4;i++) {
                gl.enableVertexAttribArray(i);gl.vertexAttribPointer(i,3,gl.FLOAT,false,48,i*12);
            }
            buffer(gl.ELEMENT_ARRAY_BUFFER,indices);
            result.push({vao:target,count:indices.length});
        }
        return result;
    }
    const uniforms=(p,names)=>Object.fromEntries(names.map(name=>[name,gl.getUniformLocation(p,name)]));
    let depthProgram,fibreProgram,depthUniforms,fibreUniforms;
    try {
        const source=dense?.low ?? sampledGeometry(mesh,topology);
        fibres=dense ? createBrainFibres(mesh,source) : null;
        depthProgram=program(depthVertex,depthSource,['position']);
        fibreProgram=program(fibreVertex,fibreSource,['position','normal','other','mark']);
        depthUniforms=uniforms(depthProgram,['angle','fit','camera']);
        fibreUniforms=uniforms(fibreProgram,['angle','fit','camera','viewport','pixelRatio','paper','opacity','frontDepth','impactPosition','impactColor']);
        depthMesh=depthGeometry(source);
        highFibres=ribbons(prepareCortexContours(source,{compact:false,maxSegments:24000}));
        lowFibres=ribbons(prepareCortexContours(source,{compact:true,maxSegments:15000}));
    } catch { release();restore();return null; }
    finally { restore(); }

    function targets(viewport,compact) {
        const maxPixels=compact ? 320000 : 720000;
        const scale=Math.min(1,Math.sqrt(maxPixels/(viewport[2]*viewport[3])),1400/Math.max(viewport[2],viewport[3]));
        const w=Math.max(1,Math.round(viewport[2]*scale)),h=Math.max(1,Math.round(viewport[3]*scale));
        if (w===width && h===height && depthFBO) return;
        releaseTargets();width=w;height=h;
        depthBuffer=gl.createRenderbuffer();if (!depthBuffer) throw new Error('Anatomy depth unavailable');
        gl.bindRenderbuffer(gl.RENDERBUFFER,depthBuffer);
        gl.renderbufferStorage(gl.RENDERBUFFER,gl.DEPTH_COMPONENT16,width,height);
        gl.bindRenderbuffer(gl.RENDERBUFFER,null);
        gl.activeTexture(gl.TEXTURE0);
        depthTexture=gl.createTexture();if (!depthTexture) throw new Error('Anatomy depth texture unavailable');
        gl.bindTexture(gl.TEXTURE_2D,depthTexture);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,width,height,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
        depthFBO=gl.createFramebuffer();if (!depthFBO) throw new Error('Anatomy depth framebuffer unavailable');
        gl.bindFramebuffer(gl.FRAMEBUFFER,depthFBO);
        gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,depthTexture,0);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,depthBuffer);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) throw new Error('Anatomy framebuffer incomplete');
    }
    function pose(uniforms,{angle,fit,camera}) {
        gl.uniform2fv(uniforms.angle,angle);gl.uniform2fv(uniforms.fit,fit);
        gl.uniform3fv(uniforms.camera,camera.slice(0,3));
    }
    return {
        fibres,
        // Only one colour depth map plus DEPTH16 remain: <=4.32 MB desktop and
        // <=1.92 MB compact. There is no colour surface or composite target.
        prepare(state) {
            if (disposed || failed || gl.isContextLost()) return null;
            try {
                compactGeometry=state.slow || state.compact && state.camera[2]<1.8;
                targets(state.viewport,state.compact);
                gl.bindFramebuffer(gl.FRAMEBUFFER,depthFBO);gl.viewport(0,0,width,height);
                gl.disable(gl.BLEND);gl.disable(gl.DITHER);gl.enable(gl.DEPTH_TEST);gl.depthMask(true);gl.depthFunc(gl.LEQUAL);
                gl.disable(gl.CULL_FACE);
                gl.clearColor(0,0,0,0);gl.clearDepth(1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
                gl.useProgram(depthProgram);pose(depthUniforms,state);arrays.bindVertexArrayOES(depthMesh.vao);
                gl.drawElements(gl.TRIANGLES,depthMesh.count,gl.UNSIGNED_SHORT,0);
                return {texture:depthTexture,width,height,strength:.20};
            } catch { failed=true;releaseTargets();return null; }
            finally { restore(state.viewport); }
        },
        draw(state) {
            if (disposed || failed || !depthFBO || state.opacity<=.001 || gl.isContextLost()) return;
            try {
                gl.bindFramebuffer(gl.FRAMEBUFFER,parent.framebuffer);gl.viewport(...state.viewport);
                gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.depthMask(false);
                gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
                gl.useProgram(fibreProgram);pose(fibreUniforms,state);
                gl.uniform4fv(fibreUniforms.viewport,state.viewport);
                gl.uniform1f(fibreUniforms.pixelRatio,Math.min(3,Math.max(.5,state.pixelRatio ?? 1)));
                gl.uniform1f(fibreUniforms.paper,state.paper ? 1 : 0);gl.uniform1f(fibreUniforms.opacity,state.opacity);
                gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,depthTexture);gl.uniform1i(fibreUniforms.frontDepth,1);
                gl.uniform4fv(fibreUniforms.impactPosition,state.impactPosition ?? emptyLight);
                gl.uniform4fv(fibreUniforms.impactColor,state.impactColor ?? emptyLight);
                for (const mesh of compactGeometry ? lowFibres : highFibres) {
                    arrays.bindVertexArrayOES(mesh.vao);gl.drawElements(gl.TRIANGLES,mesh.count,gl.UNSIGNED_SHORT,0);
                }
            } finally { restore(state.viewport); }
        },
        dispose() { if (disposed) return;disposed=true;release(); }
    };
}

export async function loadBrainAnatomy(gl,mesh,signal) {
    if (signal?.aborted || gl.isContextLost()) return null;
    const download=new AbortController(),abort=()=>download.abort();
    signal?.addEventListener('abort',abort,{once:true});
    const timeout=setTimeout(abort,8000);
    try {
        const [response,dense]=await Promise.all([
            fetch(new URL('./brain.surface.json',import.meta.url),
                {credentials:'omit',referrerPolicy:'no-referrer',signal:download.signal}),
            loadCortexGeometry(download.signal)
        ]);
        if (!response.ok) return null;
        const topology=await response.json();
        if (signal?.aborted || download.signal.aborted || gl.isContextLost()) return null;
        return createBrainAnatomy(gl,mesh,topology,dense);
    } catch { return null; }
    finally { download.abort();clearTimeout(timeout);signal?.removeEventListener('abort',abort); }
}

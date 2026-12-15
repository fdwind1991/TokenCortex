// Display-only anatomy. The original points, measured routes and pulse clocks
// remain owned by the network renderer. Geometry attribution: THIRD_PARTY.md.
import {brainProjectionGLSL} from './brain-projection.mjs';
import {prepareSurfaceDetail} from './brain-surface-detail.mjs';
import {loadCortexGeometry} from './brain-cortex.mjs';

const vertexSource = `
    attribute vec3 position, normal;
    attribute vec2 uv;
    attribute float cavity;
    uniform vec2 angle, fit;
    uniform vec3 camera;
    varying mediump vec3 objectPoint, viewPoint, viewNormal;
    varying mediump vec2 disc;
    varying mediump float fold;
    ${brainProjectionGLSL}
    void main() {
        objectPoint=position;
        viewPoint=rotateBrain(position,angle);
        viewNormal=rotateBrain(normal,angle);
        disc=uv;
        fold=cavity;
        gl_Position=clipBrain(viewPoint,fit,camera);
    }`;

const precision = `
    #ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif
`;
const depthSource = `${precision}
    uniform float surfel;
    varying mediump vec3 viewPoint;
    varying mediump vec2 disc;
    void main() {
        if (surfel>.5 && dot(disc,disc)>.96) discard;
        float z=clamp(.5+.25*viewPoint.z,.001,.999);
        vec2 encodedDepth=fract(z*vec2(1.,255.));
        encodedDepth.x-=encodedDepth.y/255.;
        gl_FragColor=vec4(encodedDepth,0.,1.);
    }`;

const materialSource = `${precision}
    uniform float surfel, paper;
    uniform sampler2D frontDepth;
    uniform vec2 resolution;
    uniform vec4 lamp[4], radiance[4];
    varying mediump vec3 objectPoint, viewPoint, viewNormal;
    varying mediump vec2 disc;
    varying mediump float fold;
    float cavitySample(vec2 offset,float centre) {
        vec4 tap=texture2D(frontDepth,(gl_FragCoord.xy+offset)/resolution);
        float delta=dot(tap.rg,vec2(1.,1./255.))-centre;
        return tap.a*smoothstep(.002,.026,delta)*(1.-smoothstep(.055,.15,delta));
    }
    void main() {
        if (surfel>.5 && dot(disc,disc)>.96) discard;
        vec3 n=normalize(viewNormal);
        vec3 eye=normalize(vec3(0.,0.,4.)-viewPoint);
        float facing=max(.0,dot(n,eye));
        float z=.5+.25*viewPoint.z;
        // Bounded four-tap contact shade, backed by the actual nearest surface.
        float shade=cavitySample(vec2(5.,0.),z)+cavitySample(vec2(-5.,0.),z)
            +cavitySample(vec2(0.,5.),z)+cavitySample(vec2(0.,-5.),z);
        float ao=(1.-.24*shade)*(1.-.43*max(.0,fold));
        vec3 key=normalize(vec3(-.48,.68,.73));
        vec3 fill=normalize(vec3(.64,-.25,.44));
        float diffuse=max(.0,dot(n,key));
        float reflected=max(.0,dot(n,fill));
        float fresnel=pow(1.-facing,3.8);
        float crest=pow(max(.0,dot(n,normalize(key+eye))),42.);
        float edge=pow(max(.0,dot(n,normalize(vec3(.72,.18,-.56)))),2.5)*fresnel;
        // Smoked mineral material: broad soft light, a restrained cool rim,
        // and dark sulci. It stays neutral enough to read project colours.
        vec3 ink=vec3(.034,.052,.075)*(.42+.58*ao);
        ink+=vec3(.16,.205,.26)*diffuse*ao;
        ink+=vec3(.065,.092,.13)*reflected*ao;
        ink+=vec3(.28,.39,.48)*crest*(.35+.65*ao);
        ink+=vec3(.17,.37,.45)*edge*.64;
        ink+=vec3(.07,.105,.15)*fresnel;
        for (int i=0;i<4;i++) {
            vec3 delta=lamp[i].xyz-objectPoint;
            float reach=max(.0,1.-dot(delta,delta)*lamp[i].w);
            float field=reach*reach*radiance[i].a;
            // These are the existing measured emitters. No decorative pulse
            // oscillator or synthetic event is introduced by this material.
            ink+=radiance[i].rgb*field*(.12+.20*diffuse)*(.55+.45*ao);
        }
        float depth=smoothstep(-1.,1.,viewPoint.z);
        ink*=.65+.35*depth;
        vec3 lightInk=vec3(.15,.21,.27)*(.82-.40*diffuse)+vec3(.03)*fold;
        ink=mix(ink,lightInk,paper);
        float alpha=mix(.82,.37,paper);
        gl_FragColor=vec4(ink*alpha,alpha);
    }`;

const quadVertex = `
    attribute vec2 position;
    varying mediump vec2 uv;
    void main(){ uv=position*.5+.5;gl_Position=vec4(position,0.,1.); }
`;
const compositeSource = `${precision}
    uniform sampler2D image;
    uniform float opacity;
    varying mediump vec2 uv;
    void main(){ gl_FragColor=texture2D(image,uv)*opacity; }
`;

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

export function createBrainAnatomy(gl,mesh,topology,dense=null) {
    if (gl.isContextLost() || !validGeometry(mesh,topology)) return null;
    const arrays=gl.getExtension('OES_vertex_array_object');
    if (!arrays) return null;
    const programs=[], buffers=[], vaos=[];
    let depthTexture, materialTexture, depthBuffer, depthFBO, materialFBO;
    let width=0,height=0,disposed=false,failed=false;
    // This optional layer is called only from the network renderer. Its parent
    // uses premultiplied blending, no depth/culling and the supplied viewport.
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
        for (const texture of [depthTexture,materialTexture]) if (texture) gl.deleteTexture(texture);
        for (const framebuffer of [depthFBO,materialFBO]) if (framebuffer) gl.deleteFramebuffer(framebuffer);
        if (depthBuffer) gl.deleteRenderbuffer(depthBuffer);
        depthTexture=materialTexture=depthBuffer=depthFBO=materialFBO=null;
        width=height=0;
    };
    const release=()=>{
        releaseTargets();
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
        if (!gl.getProgramParameter(result,gl.LINK_STATUS)) throw new Error('Anatomy program did not link');
        return result;
    }
    function buffer(target,data) {
        const value=gl.createBuffer();if (!value) throw new Error('Anatomy buffer unavailable');
        buffers.push(value);gl.bindBuffer(target,value);gl.bufferData(target,data,gl.STATIC_DRAW);return value;
    }
    function geometry(vertices,indices) {
        const vao=arrays.createVertexArrayOES();if (!vao) throw new Error('Anatomy VAO unavailable');
        vaos.push(vao);arrays.bindVertexArrayOES(vao);
        buffer(gl.ARRAY_BUFFER,vertices);
        for (const [index,size,offset] of [[0,3,0],[1,3,12],[2,2,24],[3,1,32]]) {
            gl.enableVertexAttribArray(index);gl.vertexAttribPointer(index,size,gl.FLOAT,false,36,offset);
        }
        buffer(gl.ELEMENT_ARRAY_BUFFER,indices);
        return {vao,count:indices.length};
    }
    const uniforms=(p,names)=>Object.fromEntries(names.map(name=>[name,gl.getUniformLocation(p,name)]));
    let depthProgram,materialProgram,compositeProgram,triangles,surfels,quad,highGeometry,lowGeometry,compactGeometry=false;
    let depthUniforms,materialUniforms,compositeUniforms;
    try {
        const detail=dense ? null : prepareSurfaceDetail(mesh,topology);
        depthProgram=program(vertexSource,depthSource,['position','normal','uv','cavity']);
        materialProgram=program(vertexSource,materialSource,['position','normal','uv','cavity']);
        compositeProgram=program(quadVertex,compositeSource,['position']);
        depthUniforms=uniforms(depthProgram,['angle','fit','camera','surfel']);
        materialUniforms=uniforms(materialProgram,['angle','fit','camera','surfel','paper','frontDepth','resolution','lamp','radiance']);
        compositeUniforms=uniforms(compositeProgram,['image','opacity']);
        if (dense) {
            highGeometry=geometry(dense.high.vertices,dense.high.indices);
            lowGeometry=geometry(dense.low.vertices,dense.low.indices);
        } else {
            triangles=geometry(detail.triangleVertices,new Uint16Array(topology.triangles));
            surfels=geometry(detail.surfelVertices,detail.surfelIndices);
        }
        quad=arrays.createVertexArrayOES();if (!quad) throw new Error('Anatomy composite unavailable');
        vaos.push(quad);arrays.bindVertexArrayOES(quad);
        buffer(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]));
        gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,2,gl.FLOAT,false,8,0);
    } catch { release();restore();return null; }
    finally { restore(); }

    function targetTexture(filter) {
        const texture=gl.createTexture();if (!texture) throw new Error('Anatomy texture unavailable');
        gl.bindTexture(gl.TEXTURE_2D,texture);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,filter);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,filter);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,width,height,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
        return texture;
    }
    function targetFramebuffer(texture) {
        const framebuffer=gl.createFramebuffer();if (!framebuffer) throw new Error('Anatomy framebuffer unavailable');
        gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,texture,0);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.RENDERBUFFER,depthBuffer);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE) {
            gl.deleteFramebuffer(framebuffer);throw new Error('Anatomy framebuffer incomplete');
        }
        return framebuffer;
    }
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
        depthTexture=targetTexture(gl.NEAREST);materialTexture=targetTexture(gl.LINEAR);
        depthFBO=targetFramebuffer(depthTexture);materialFBO=targetFramebuffer(materialTexture);
    }
    function pose(uniforms,{angle,fit,camera}) {
        gl.uniform2fv(uniforms.angle,angle);gl.uniform2fv(uniforms.fit,fit);
        gl.uniform3fv(uniforms.camera,camera.slice(0,3));
    }
    function surface(uniforms) {
        if (highGeometry) {
            const mesh=compactGeometry ? lowGeometry : highGeometry;
            gl.uniform1f(uniforms.surfel,0);arrays.bindVertexArrayOES(mesh.vao);
            gl.drawElements(gl.TRIANGLES,mesh.count,gl.UNSIGNED_SHORT,0);
            return;
        }
        gl.uniform1f(uniforms.surfel,0);arrays.bindVertexArrayOES(triangles.vao);
        gl.drawElements(gl.TRIANGLES,triangles.count,gl.UNSIGNED_SHORT,0);
        gl.uniform1f(uniforms.surfel,1);arrays.bindVertexArrayOES(surfels.vao);
        gl.drawElements(gl.TRIANGLES,surfels.count,gl.UNSIGNED_SHORT,0);
    }
    return {
        // The extra render targets are bounded: <=7.2 MB on desktop and
        // <=3.2 MB compact (two RGBA8 textures + one shared DEPTH16 buffer).
        prepare(state) {
            if (disposed || failed || gl.isContextLost()) return null;
            try {
                compactGeometry=state.slow || state.compact && state.camera[2]<1.8;
                targets(state.viewport,state.compact);
                gl.bindFramebuffer(gl.FRAMEBUFFER,depthFBO);gl.viewport(0,0,width,height);
                gl.disable(gl.BLEND);gl.disable(gl.DITHER);gl.enable(gl.DEPTH_TEST);gl.depthMask(true);gl.depthFunc(gl.LEQUAL);
                // Small reduced cerebellum folds can contain locally reversed
                // faces. The nearest-depth pass resolves both sides; do not
                // turn those recorded simplification defects into pinholes.
                gl.disable(gl.CULL_FACE);
                gl.clearColor(0,0,0,0);gl.clearDepth(1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
                gl.useProgram(depthProgram);pose(depthUniforms,state);surface(depthUniforms);
                return {texture:depthTexture,width,height};
            } catch { failed=true;releaseTargets();return null; }
            finally { restore(state.viewport); }
        },
        draw(state) {
            if (disposed || failed || !depthFBO || state.opacity<=.001 || gl.isContextLost()) return;
            try {
                gl.bindFramebuffer(gl.FRAMEBUFFER,materialFBO);gl.viewport(0,0,width,height);
                gl.disable(gl.BLEND);gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);gl.depthMask(false);
                gl.disable(gl.CULL_FACE);
                gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);
                gl.useProgram(materialProgram);pose(materialUniforms,state);
                gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,depthTexture);
                gl.uniform1i(materialUniforms.frontDepth,1);gl.uniform2f(materialUniforms.resolution,width,height);
                gl.uniform1f(materialUniforms.paper,state.paper ? 1 : 0);
                gl.uniform4fv(materialUniforms.lamp,state.lamp);gl.uniform4fv(materialUniforms.radiance,state.radiance);
                surface(materialUniforms);
                gl.bindFramebuffer(gl.FRAMEBUFFER,parent.framebuffer);gl.viewport(...state.viewport);
                gl.disable(gl.DEPTH_TEST);gl.disable(gl.CULL_FACE);gl.depthMask(true);
                gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
                arrays.bindVertexArrayOES(quad);gl.useProgram(compositeProgram);
                gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,materialTexture);
                gl.uniform1i(compositeUniforms.image,0);gl.uniform1f(compositeUniforms.opacity,state.opacity);
                gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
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

// Display-only anatomy adapted from the TokenCortex Immersive Lab.
// The original mesh, territories, pulses and picking never use these extra edges.
// Brain geometry/render: Anderson Winkler, CC BY-SA 3.0; see THIRD_PARTY.md.

const vertexSource = `
    attribute vec3 position, normal;
    uniform vec2 angle, fit;
    uniform vec3 camera;
    uniform float ratio;
    uniform mediump float compact;
    varying mediump float facing, depth, rim, light;
    void main() {
        mat2 yaw=mat2(cos(angle.x),sin(angle.x),-sin(angle.x),cos(angle.x));
        mat2 pitch=mat2(cos(angle.y),sin(angle.y),-sin(angle.y),cos(angle.y));
        vec3 p=position, n=normal;
        p.xz=yaw*p.xz;
        p.yz=pitch*p.yz;
        n.xz=yaw*n.xz;
        n.yz=pitch*n.yz;
        n=normalize(n);
        // Use the live network's projection, including its restrained perspective.
        gl_Position=vec4(p.xy*fit*(1.+p.z*.09)*camera.z+camera.xy,0.,1.);
        facing=smoothstep(-.15,.72,n.z);
        depth=smoothstep(-.77,.8,p.z);
        rim=pow(1.-abs(n.z),2.4);
        light=.28+.72*max(0.,dot(n,normalize(vec3(-.4,.65,.7))));
        gl_PointSize=ratio*mix(1.05,1.8,facing)*mix(1.,.82,compact);
    }`;

const fragmentSource = `
    precision mediump float;
    uniform float shape, paper, opacity, compact;
    varying mediump float facing, depth, rim, light;
    void main() {
        // This light is static. Only the original measured network emits pulses.
        float front=(.12+.88*facing)*(.24+.76*depth);
        vec3 color=mix(vec3(.22,.27,.38),vec3(.18,.22,.30),paper);
        float alpha=(.10+.22*light+.06*rim)*front;
        if (shape>.5) {
            color=mix(vec3(.43,.48,.60),vec3(.24,.28,.36),paper);
            alpha=(.055+.065*rim)*front*mix(1.,.72,compact);
        }
        if (shape>1.5) {
            float radius=length(gl_PointCoord-.5);
            alpha=(.12+.09*light)*front*(1.-smoothstep(.06,.48,radius));
        }
        alpha*=opacity*mix(1.,.68,paper);
        gl_FragColor=vec4(color*alpha,alpha);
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

export function createBrainAnatomy(gl, mesh, topology) {
    if (gl.isContextLost() || !validGeometry(mesh,topology)) return null;
    const arrays=gl.getExtension('OES_vertex_array_object');
    if (!arrays) return null;
    const program=gl.createProgram();
    if (!program) return null;
    let vao, vertices, indices;
    const release=()=>{
        if (vao) arrays.deleteVertexArrayOES(vao);
        if (vertices) gl.deleteBuffer(vertices);
        if (indices) gl.deleteBuffer(indices);
        gl.deleteProgram(program);
    };
    for (const [kind,source] of [[gl.VERTEX_SHADER,vertexSource],[gl.FRAGMENT_SHADER,fragmentSource]]) {
        const shader=gl.createShader(kind);
        if (!shader) { release(); return null; }
        gl.shaderSource(shader,source);
        gl.compileShader(shader);
        const compiled=gl.getShaderParameter(shader,gl.COMPILE_STATUS);
        if (compiled) gl.attachShader(program,shader);
        gl.deleteShader(shader);
        if (!compiled) { release(); return null; }
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) { release(); return null; }
    const uniforms=Object.fromEntries(['angle','fit','camera','ratio','shape','paper','opacity','compact']
        .map(name=>[name,gl.getUniformLocation(program,name)]));
    vao=arrays.createVertexArrayOES();
    vertices=gl.createBuffer();
    indices=gl.createBuffer();
    if (!vao || !vertices || !indices) { release(); return null; }

    // The parent renderer keeps one VAO/program/buffer. Restore all three after
    // both construction and drawing, as its calendar renderer does too.
    const previousVAO=gl.getParameter(arrays.VERTEX_ARRAY_BINDING_OES);
    const previousArray=gl.getParameter(gl.ARRAY_BUFFER_BINDING);
    const previousProgram=gl.getParameter(gl.CURRENT_PROGRAM);
    const restore=()=>{
        arrays.bindVertexArrayOES(previousVAO);
        gl.bindBuffer(gl.ARRAY_BUFFER,previousArray);
        gl.useProgram(previousProgram);
    };
    const count=topology.pointCount;
    const packed=new Float32Array(count*6);
    for (let i=0;i<count;i++) {
        for (let axis=0;axis<3;axis++) {
            packed[i*6+axis]=mesh.positions[i*3+axis];
            packed[i*6+3+axis]=mesh.normals[i*3+axis];
        }
    }
    // Every other complete edge gives mobile a uniform, deterministic reduction.
    // A prefix of the full edge list would hide one side of the brain instead.
    const compactEdges=[];
    for (let i=0;i<topology.edges.length;i+=4) compactEdges.push(topology.edges[i],topology.edges[i+1]);
    const triangleCount=topology.triangles.length;
    const edgeCount=topology.edges.length;
    const elements=new Uint16Array(triangleCount+edgeCount+compactEdges.length);
    elements.set(topology.triangles);
    elements.set(topology.edges,triangleCount);
    elements.set(compactEdges,triangleCount+edgeCount);
    try {
        arrays.bindVertexArrayOES(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER,vertices);
        gl.bufferData(gl.ARRAY_BUFFER,packed,gl.STATIC_DRAW);
        for (const [name,offset] of [['position',0],['normal',12]]) {
            const location=gl.getAttribLocation(program,name);
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location,3,gl.FLOAT,false,24,offset);
        }
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,indices);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,elements,gl.STATIC_DRAW);
    } catch {
        release();
        return null;
    } finally { restore(); }

    let disposed=false;
    return {
        draw({angle,fit,camera,ratio,paper,opacity=1,compact=false,slow=false}) {
            if (disposed || opacity<=.001 || gl.isContextLost()) return;
            try {
                arrays.bindVertexArrayOES(vao);
                gl.useProgram(program);
                gl.uniform2fv(uniforms.angle,angle);
                gl.uniform2fv(uniforms.fit,fit);
                gl.uniform3fv(uniforms.camera,camera.slice(0,3));
                gl.uniform1f(uniforms.ratio,ratio);
                gl.uniform1f(uniforms.paper,paper ? 1 : 0);
                gl.uniform1f(uniforms.opacity,opacity);
                gl.uniform1f(uniforms.compact,compact ? 1 : 0);
                gl.uniform1f(uniforms.shape,0);
                gl.drawElements(gl.TRIANGLES,triangleCount,gl.UNSIGNED_SHORT,0);
                // Under load, keep the silhouette and spend the frame on the
                // unchanged measured network. No pulse budget is reduced here.
                if (!slow) {
                    gl.uniform1f(uniforms.shape,1);
                    gl.drawElements(gl.LINES,compact ? compactEdges.length : edgeCount,gl.UNSIGNED_SHORT,
                        (triangleCount+(compact ? edgeCount : 0))*2);
                    gl.uniform1f(uniforms.shape,2);
                    gl.drawArrays(gl.POINTS,0,count);
                }
            } finally { restore(); }
        },
        dispose() {
            if (disposed) return;
            disposed=true;
            release();
        }
    };
}

// Optional detail must never hold up the working viewer, including offline use
// with an older cache. Its request and GPU resources belong to this renderer.
export async function loadBrainAnatomy(gl, mesh, signal) {
    if (signal?.aborted || gl.isContextLost()) return null;
    const download=new AbortController();
    const abort=()=>download.abort();
    signal?.addEventListener('abort',abort,{once:true});
    const timeout=setTimeout(abort,4000);
    try {
        const response=await fetch(new URL('./brain.surface.json',import.meta.url),
            {credentials:'omit',referrerPolicy:'no-referrer',signal:download.signal});
        if (!response.ok) return null;
        const topology=await response.json();
        if (signal?.aborted || download.signal.aborted || gl.isContextLost()) return null;
        return createBrainAnatomy(gl,mesh,topology);
    } catch { return null; }
    finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort',abort);
    }
}

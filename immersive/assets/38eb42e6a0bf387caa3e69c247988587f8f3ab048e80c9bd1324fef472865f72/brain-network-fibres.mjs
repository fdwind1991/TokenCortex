// Render-only subdivisions of existing measured edges. The original graph,
// pulse clocks, calendar slots and point identities remain in codex-usage.js.
const STRIDE=21;
const ATTRIBUTES=[['pos',3,0],['before',4,12],['after',4,28],['phase',1,44],
    ['chartBefore',3,48],['chartAfter',3,60],['flowAndDays',3,72]];

export function pointOnFibre(path,t,out=[0,0,0]) {
    const count=path.t.length;
    t=Math.max(0,Math.min(1,t));
    let low=0,high=count-1;
    while (high-low>1) {const middle=(low+high)>>1;if (path.t[middle]<t) low=middle;else high=middle;}
    const amount=(t-path.t[low])/Math.max(1e-12,path.t[high]-path.t[low]);
    for (let axis=0;axis<3;axis++) out[axis]=path.points[low*3+axis]+(path.points[high*3+axis]-path.points[low*3+axis])*amount;
    return out;
}

export function compileNetworkFibres({points,edges,moving,source,sourceOffset,router,maxVertices=150000}) {
    if (!Array.isArray(edges) || !Array.isArray(moving) || !Number.isSafeInteger(maxVertices) || maxVertices<0 ||
        !Number.isSafeInteger(sourceOffset) || sourceOffset<0 || !(source instanceof Float32Array)) {
        throw new TypeError('Invalid network fibre buffers');
    }
    const vertices=[],signals=[],samples=[],displayPaths=new Map();
    if (edges.length*6+moving.length>maxVertices) throw new RangeError('Fibre display budget exceeded');
    const maxSamples=Math.max(2,Math.min(32,Math.floor((maxVertices-moving.length)/Math.max(1,edges.length)/2)-1));
    let surfaceEdges=0,chordEdges=0;
    for (const {a,b,first} of edges) {
        const path=router.path(points[a],points[b]),offset=(first-sourceOffset)*STRIDE;
        if (offset<0 || offset+STRIDE*2>source.length) throw new RangeError('Fibre endpoints outside original vertex buffer');
        const count=Math.min(path.t.length,maxSamples);
        if (vertices.length/STRIDE+(count*2+2)+moving.length>maxVertices) throw new RangeError('Fibre display budget exceeded');
        const positions=[],fractions=[];
        for (let i=0;i<count;i++) {
            const t=count===path.t.length ? path.t[i] : i/(count-1);
            positions.push(pointOnFibre(path,t));fractions.push(t);
        }
        // The displayed route may use fewer samples on a busy small screen.
        // Its colour, packet interpolation and moving point must share that
        // exact route and its own cumulative length, including rounded folds.
        let length=0;
        fractions[0]=0;
        for (let i=1;i<count;i++) {
            length+=Math.hypot(...positions[i].map((value,axis)=>value-positions[i-1][axis]));fractions[i]=length;
        }
        for (let i=1;i<count;i++) fractions[i]=length ? fractions[i]/length : i/(count-1);
        fractions[count-1]=1;
        displayPaths.set(a*points.length+b,{points:new Float64Array(positions.flat()),t:new Float32Array(fractions),kind:path.kind});
        const record=new Float32Array(STRIDE);
        function emit(i,side) {
            const t=fractions[i],from=positions[Math.max(0,i-1)],to=positions[Math.min(count-1,i+1)];
            record.set(positions[i]);
            for (let j=3;j<11;j++) record[j]=source[offset+j]+(source[offset+STRIDE+j]-source[offset+j])*t;
            record[11]=source[offset+11];
            for (let axis=0;axis<3;axis++) record[12+axis]=to[axis]-from[axis];
            record[15]=side;record[16]=t;record[17]=0;
            record[18]=source[offset+18]+(source[offset+STRIDE+18]-source[offset+18])*t;
            record[19]=record[20]=0; // Curves fade before any discrete calendar morph.
            vertices.push(...record);signals.push(first,first+1,t);
        }
        emit(0,-1); // Degenerate joins keep every independent curve in one draw.
        for (let i=0;i<count;i++) {emit(i,-1);emit(i,1);}
        emit(count-1,1);
        if (path.kind==='surface') surfaceEdges++;else chordEdges++;
    }
    const lineCount=vertices.length/STRIDE;
    for (const [slot,a,b,reverse] of moving) {
        const offset=(slot-sourceOffset)*STRIDE;
        if (offset<0 || offset+STRIDE>source.length) throw new RangeError('Moving sample outside original vertex buffer');
        let path=displayPaths.get(a*points.length+b);
        if (!path) throw new RangeError('Moving sample has no displayed source fibre');
        if (reverse) {
            const count=path.t.length,positions=new Float64Array(path.points.length),fractions=new Float32Array(count);
            for (let i=0;i<count;i++) {positions.set(path.points.subarray((count-i-1)*3,(count-i)*3),i*3);fractions[i]=1-path.t[count-i-1];}
            path={points:positions,t:fractions,kind:path.kind};
        }
        samples.push({path,slot,offset:(vertices.length/STRIDE-lineCount)*STRIDE});
        vertices.push(...source.subarray(offset,offset+STRIDE));
    }
    return {vertices:new Float32Array(vertices),signals:new Float32Array(signals),samples,lineCount,
        sampleCount:samples.length,sourceEdges:edges.length,surfaceEdges,chordEdges};
}

export function updateFibreSignals(compiled,original,out) {
    const {signals,lineCount,samples}=compiled;
    for (let i=0;i<lineCount;i++) {
        const a=signals[i*3]*2,b=signals[i*3+1]*2,t=signals[i*3+2];
        out[i*2]=original[a]+(original[b]-original[a])*t;
        out[i*2+1]=original[a+1]+(original[b+1]-original[a+1])*t;
    }
    for (let i=0;i<samples.length;i++) {
        out[(lineCount+i)*2]=original[samples[i].slot*2];
        out[(lineCount+i)*2+1]=original[samples[i].slot*2+1];
    }
    return out;
}

export function updateFibreSamples(compiled,time,flowAmount) {
    const tail=compiled.vertices.subarray(compiled.lineCount*STRIDE),point=[0,0,0];
    for (const sample of compiled.samples) {
        const phase=tail[sample.offset+15]+time*(.33+.15*flowAmount),cursor=phase-Math.floor(phase);
        pointOnFibre(sample.path,cursor,point);
        tail.set(point,sample.offset);
    }
    return tail;
}

export function createNetworkFibres(gl,program,mainBuffer) {
    const arrays=gl.getExtension('OES_vertex_array_object');
    if (!arrays) return null;
    const parent=gl.getParameter(arrays.VERTEX_ARRAY_BINDING_OES),vao=arrays.createVertexArrayOES(),buffer=gl.createBuffer();
    if (!vao || !buffer) {if (vao) arrays.deleteVertexArrayOES(vao);if (buffer) gl.deleteBuffer(buffer);return null;}
    const firing=gl.getAttribLocation(program,'firing');
    const shape=gl.getUniformLocation(program,'shape'),pass=gl.getUniformLocation(program,'fibrePass');
    let compiled=null,signalValues=new Float32Array(0),disposed=false;
    const restore=()=>{arrays.bindVertexArrayOES(parent);gl.bindBuffer(gl.ARRAY_BUFFER,mainBuffer);gl.uniform1f(pass,0);};
    return {
        get ready(){return Boolean(compiled);},
        get statistics(){return compiled ? {sourceEdges:compiled.sourceEdges,surfaceEdges:compiled.surfaceEdges,
            chordEdges:compiled.chordEdges,lineVertices:compiled.lineCount,movingSamples:compiled.sampleCount} : null;},
        build(options) {
            if (disposed || gl.isContextLost()) return;
            compiled=null; // A failed rebuild must never retain another data selection.
            const next=compileNetworkFibres(options);
            try {
                arrays.bindVertexArrayOES(vao);gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
                signalValues=new Float32Array(next.vertices.length/STRIDE*2);
                gl.bufferData(gl.ARRAY_BUFFER,next.vertices.byteLength+signalValues.byteLength,gl.DYNAMIC_DRAW);
                gl.bufferSubData(gl.ARRAY_BUFFER,0,next.vertices);
                for (const [name,size,offset] of ATTRIBUTES) {
                    const location=gl.getAttribLocation(program,name);
                    if (location>=0) {gl.enableVertexAttribArray(location);gl.vertexAttribPointer(location,size,gl.FLOAT,false,STRIDE*4,offset);}
                }
                gl.enableVertexAttribArray(firing);gl.vertexAttribPointer(firing,2,gl.FLOAT,false,0,next.vertices.byteLength);
                compiled=next;
            } finally {restore();}
        },
        draw({signals,time,flowAmount}) {
            if (!compiled || disposed || gl.isContextLost()) return;
            try {
                arrays.bindVertexArrayOES(vao);gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
                updateFibreSignals(compiled,signals,signalValues);
                gl.bufferSubData(gl.ARRAY_BUFFER,compiled.vertices.byteLength,signalValues);
                const tail=updateFibreSamples(compiled,time,flowAmount);
                if (tail.length) gl.bufferSubData(gl.ARRAY_BUFFER,compiled.lineCount*STRIDE*4,tail);
                gl.uniform1f(pass,1);gl.uniform1f(shape,1);
                if (compiled.lineCount) gl.drawArrays(gl.TRIANGLE_STRIP,0,compiled.lineCount);
                gl.uniform1f(pass,2);gl.uniform1f(shape,2);
                if (compiled.sampleCount) gl.drawArrays(gl.POINTS,compiled.lineCount,compiled.sampleCount);
            } finally {restore();}
        },
        dispose(){if (disposed)return;disposed=true;compiled=null;arrays.deleteVertexArrayOES(vao);gl.deleteBuffer(buffer);}
    };
}

import assert from 'node:assert/strict';
import test from 'node:test';
import {compileNetworkFibres,createNetworkFibres,pointOnFibre,updateFibreSamples,updateFibreSignals} from '../public/brain-network-fibres.mjs';

const STRIDE=21;
const close=(actual,expected,message,tolerance=2e-6)=>assert.ok(Number.isFinite(actual) && Math.abs(actual-expected)<=tolerance,
    (message ? message+': ' : '')+actual+' differs from '+expected);
const closeVector=(actual,expected,message)=>{
    assert.equal(actual.length,expected.length,message);
    actual.forEach((value,index)=>close(value,expected[index],message));
};
const record=(point,before,after,phase,chartBefore,chartAfter,flow,days)=>[
    ...point,...before,...after,phase,...chartBefore,...chartAfter,flow,...days,
];

// Nonuniform segment lengths make index-based interpolation observably wrong.
// The original semantic graph has four points and exactly two edges; the two
// interior coordinates below are display geometry, never extra source IDs.
function fixture() {
    const points=[[0,0,0],[2,2,0],[-1,0,1],[-1,1,1]].map(Object.freeze);
    const curved={points:new Float64Array([0,0,0, 0,1,0, 2,1,0, 2,2,0]),t:new Float32Array([0,.25,.75,1]),kind:'surface'};
    const chord={points:new Float64Array([...points[2],...points[3]]),t:new Float32Array([0,1]),kind:'chord'};
    const reverse=path=>({points:new Float64Array(Array.from({length:path.t.length},(_,i)=>[
        ...path.points.subarray((path.t.length-i-1)*3,(path.t.length-i)*3),
    ]).flat()),t:new Float32Array([...path.t].reverse().map(t=>1-t)),kind:path.kind});
    const reverseCurved=reverse(curved),reverseChord=reverse(chord);
    const calls=[];
    const router={path(a,b) {
        calls.push([a,b]);
        if (a===points[0] && b===points[1]) return curved;
        if (a===points[1] && b===points[0]) return reverseCurved;
        if (a===points[2] && b===points[3]) return chord;
        if (a===points[3] && b===points[2]) return reverseChord;
        throw new Error('Display compilation requested an invented graph endpoint');
    }};
    const sourceOffset=97,source=new Float32Array(16*STRIDE).fill(-23);
    const write=(local,...values)=>source.set(record(...values),local*STRIDE);
    write(2,points[0],[.125,.25,.375,.5],[.5,.625,.75,1],2.625,[.1,.2,1],[.3,.4,1],.2,[350,120]);
    write(3,points[1],[.875,.75,.625,.25],[.25,.125,0,.5],2.625,[.5,.6,1],[.7,.8,1],.8,[7,240]);
    write(7,points[2],[.2,.3,.4,.5],[.8,.7,.6,.5],-1,[.2,.1,1],[.4,.3,1],-1,[365,366]);
    write(8,points[3],[.6,.5,.4,.3],[.2,.3,.4,.5],-1,[.6,.5,1],[.8,.7,1],-1,[1,2]);
    write(12,points[1],[.25,.5,.75,.5],[.5,.75,1,1],-3,points[0],[.125,2.625,0],-1,[7,240]);
    write(14,points[2],[.75,.5,.25,.5],[1,.75,.5,1],-3,points[3],[.625,-1,0],-1,[365,366]);
    const edges=[{a:0,b:1,first:sourceOffset+2},{a:2,b:3,first:sourceOffset+7}];
    const moving=[[sourceOffset+12,0,1,true],[sourceOffset+14,2,3,false]];
    return {options:{points,edges,moving,source,sourceOffset,router},curved,calls};
}

const curveOnly=data=>({...data.options,edges:data.options.edges.slice(0,1),moving:data.options.moving.slice(0,1)});
const lineRecords=compiled=>Array.from({length:compiled.lineCount},(_,i)=>compiled.vertices.subarray(i*STRIDE,(i+1)*STRIDE));

test('arc-length lookup preserves exact endpoints, nonuniform fractions and the supplied output buffer',()=>{
    const {curved}=fixture(),before=structuredClone(curved),out=[9,9,9];
    for (const [t,expected] of [[-1,[0,0,0]],[0,[0,0,0]],[.125,[0,.5,0]],[.25,[0,1,0]],
        [.5,[1,1,0]],[.875,[2,1.5,0]],[1,[2,2,0]],[2,[2,2,0]]]) {
        assert.strictEqual(pointOnFibre(curved,t,out),out);
        closeVector(out,expected,'fraction '+t);
    }
    assert.deepEqual(curved,before,'Evaluating a moving packet must not rewrite its path or fractions');
});

test('subdivision keeps original edge slots, endpoint colours, reveal phases and source records separate',()=>{
    const data=fixture(),{options}=data,sourceBefore=options.source.slice();
    const graphBefore=JSON.stringify({points:options.points,edges:options.edges,moving:options.moving});
    const compiled=compileNetworkFibres(options),records=lineRecords(compiled);
    assert.equal(compiled.sourceEdges,2);assert.equal(compiled.surfaceEdges,1);assert.equal(compiled.chordEdges,1);
    assert.equal(compiled.sampleCount,2);
    assert.equal(compiled.vertices.length,(compiled.lineCount+2)*STRIDE);
    assert.equal(compiled.signals.length,compiled.lineCount*3);
    const seen=new Set();
    for (let i=0;i<records.length;i++) {
        const row=records[i],[a,b,t]=compiled.signals.subarray(i*3,i*3+3);
        assert.ok(a===99 || a===104,'GPU signal indices refer to original global vertex slots');
        assert.equal(b,a+1);assert.ok(t>=0 && t<=1);
        const offset=(a-options.sourceOffset)*STRIDE;
        for (let component=3;component<11;component++) close(row[component],
            options.source[offset+component]*(1-t)+options.source[offset+STRIDE+component]*t,'endpoint colour/opacity');
        assert.equal(row[11],a===99 ? 2.625 : -1,'Reveal phase stays categorical and belongs to the original edge');
        close(row[18],a===99 ? .2+.6*t : -1,'Original flow direction');
        assert.deepEqual([...row.subarray(19,21)],[0,0],'Render-only curves do not invent fractional calendar days');
        if (t===0) closeVector([...row.subarray(0,3)],options.points[a===99 ? 0 : 2],'original start');
        if (t===1) closeVector([...row.subarray(0,3)],options.points[a===99 ? 1 : 3],'original end');
        seen.add(a+':'+t);
    }
    for (const key of ['99:0','99:0.25','99:0.75','99:1','104:0','104:1']) assert.ok(seen.has(key),key);
    for (let i=0;i<options.moving.length;i++) {
        const [slot]=options.moving[i],offset=(slot-options.sourceOffset)*STRIDE;
        assert.equal(compiled.samples[i].slot,slot);
        assert.deepEqual(compiled.vertices.subarray((compiled.lineCount+i)*STRIDE,(compiled.lineCount+i+1)*STRIDE),
            options.source.subarray(offset,offset+STRIDE),'Each original moving record is copied once and without mixing neighbours');
    }
    assert.deepEqual(options.source,sourceBefore);
    assert.equal(JSON.stringify({points:options.points,edges:options.edges,moving:options.moving}),graphBefore);
});

test('pulse amplitude and trace shading interpolate linearly from the two original endpoint signals',()=>{
    const data=fixture(),compiled=compileNetworkFibres(data.options);
    const original=new Float32Array(2*120);
    original.set([1,.25],99*2);original.set([0,.75],100*2);
    original.set([.2,.8],104*2);original.set([.6,.4],105*2);
    original.set([.65,.35],109*2);original.set([.45,.55],111*2);
    const before=original.slice(),count=compiled.lineCount+compiled.sampleCount;
    const out=new Float32Array(count*2+2).fill(-7);
    assert.strictEqual(updateFibreSignals(compiled,original,out),out);
    const samples=new Map();
    for (let i=0;i<compiled.lineCount;i++) {
        const [a,,t]=compiled.signals.subarray(i*3,i*3+3);
        const expected=a===99 ? [1-t,.25+.5*t] : [.2+.4*t,.8-.4*t];
        closeVector([...out.subarray(i*2,i*2+2)],expected,'interpolated endpoint signal');
        if (a===99) samples.set(t,[...out.subarray(i*2,i*2+2)]);
    }
    closeVector(samples.get(.25),[.75,.375],'quarter-wave intensity is not max(endpoint A, endpoint B)');
    closeVector(samples.get(.75),[.25,.625],'three-quarter trace intensity');
    closeVector([...out.subarray(compiled.lineCount*2,count*2)],[.65,.35,.45,.55],'moving-record signals remain independent');
    assert.deepEqual([...out.subarray(count*2)],[-7,-7],'No write beyond the compiled signal range');
    assert.deepEqual(original,before,'Display interpolation cannot modify original pulse state');
    original.fill(0);updateFibreSignals(compiled,original,out);
    assert.ok(out.subarray(0,count*2).every(value=>value===0),'New frames replace previous pulse values instead of accumulating them');
});

test('one moving point per original sample follows the same arc with unchanged seed, reveal phase and speed',()=>{
    const data=fixture(),compiled=compileNetworkFibres(data.options),original=compiled.vertices.slice();
    assert.equal(compiled.sampleCount,data.options.moving.length);
    // Independent piecewise solution for the reverse L-shaped path (length 4).
    const reverseAt=t=>t<=.25 ? [2,2-4*t,0] : t<=.75 ? [3-4*t,1,0] : [0,4-4*t,0];
    for (const flow of [0,.5,1]) for (const time of [0,.5,2.375,4]) {
        const tail=updateFibreSamples(compiled,time,flow);
        assert.equal(tail.length,2*STRIDE);
        for (let i=0;i<2;i++) {
            const phase=[.125,.625][i]+time*(.33+.15*flow),cursor=phase-Math.floor(phase);
            closeVector([...tail.subarray(i*STRIDE,i*STRIDE+3)],i===0 ? reverseAt(cursor) : [-1,cursor,1],
                'sample '+i+' at time '+time+' and flow '+flow);
            assert.deepEqual(tail.subarray(i*STRIDE+3,(i+1)*STRIDE),
                original.subarray((compiled.lineCount+i)*STRIDE+3,(compiled.lineCount+i+1)*STRIDE),
                'Position is the only mutable field; colour, phase, speed seed and day slots remain original');
        }
        const repeat=tail.slice();
        assert.deepEqual(updateFibreSamples(compiled,time,flow),repeat,'Time is absolute; repeated draws cannot advance a private pulse clock');
    }
    assert.deepEqual(compiled.vertices.subarray(0,compiled.lineCount*STRIDE),original.subarray(0,compiled.lineCount*STRIDE));
});

test('the total display budget includes moving points, with an explicit failure when even endpoints cannot fit',()=>{
    const options=curveOnly(fixture());
    assert.throws(()=>compileNetworkFibres({...options,maxVertices:6}),/budget/,
        'One independent endpoint ribbon needs six vertices plus its one existing moving sample');
    for (const maxVertices of [7,9,10,11,18]) {
        try {
            const compiled=compileNetworkFibres({...options,maxVertices});
            assert.ok(compiled.vertices.length/STRIDE<=maxVertices,'All drawn vertices must fit budget '+maxVertices);
            assert.equal(compiled.sampleCount,1,'A budget must never silently drop or duplicate the original moving point');
        } catch (error) {
            if (error instanceof assert.AssertionError) throw error;
            assert.match(error.message,/budget/,'A too-small budget must fail explicitly');
        }
    }
});

test('budget simplification cannot leave a moving point on a different path from its visible ribbon',()=>{
    const options=curveOnly(fixture());
    for (const maxVertices of [7,9,11,18]) {
        let compiled;
        try { compiled=compileNetworkFibres({...options,maxVertices}); }
        catch (error) {assert.match(error.message,/budget/);continue;}
        const path=[];
        for (const row of lineRecords(compiled)) {
            const point=[...row.subarray(0,3)];
            if (!path.length || point.some((value,axis)=>value!==path.at(-1)[axis])) path.push(point);
        }
        const distanceToSegment=(point,a,b)=>{
            const delta=b.map((value,i)=>value-a[i]),q=point.map((value,i)=>value-a[i]);
            const t=Math.max(0,Math.min(1,q.reduce((total,value,i)=>total+value*delta[i],0)/delta.reduce((total,value)=>total+value*value,0)));
            return Math.hypot(...q.map((value,i)=>value-delta[i]*t));
        };
        for (const time of [0,.35,1.125,2]) {
            const point=[...updateFibreSamples(compiled,time,.5).subarray(0,3)];
            const distance=Math.min(...path.slice(1).map((end,i)=>distanceToSegment(point,path[i],end)));
            assert.ok(distance<2e-6,'Moving point left the actual rendered path by '+distance+' at vertex budget '+maxVertices);
        }
    }
});

test('invalid global record offsets cannot read neighbouring records or unused buffer capacity',()=>{
    const {options}=fixture();
    for (const first of [options.sourceOffset-1,options.sourceOffset+15]) {
        assert.throws(()=>compileNetworkFibres({...options,edges:[{a:0,b:1,first}]}),/outside original vertex buffer/);
    }
    assert.throws(()=>compileNetworkFibres({...options,moving:[[options.sourceOffset+16,0,1,false]]}),/outside original vertex buffer/);
    const empty=compileNetworkFibres({...options,edges:[],moving:[],source:new Float32Array(0),sourceOffset:0,maxVertices:0});
    assert.equal(empty.vertices.length,0);assert.equal(empty.lineCount,0);assert.equal(empty.sampleCount,0);
});

// A deliberately small GL boundary stub exercises adapter ownership and failure
// recovery. Rasterization remains covered by the native WebKit pixel tests.
function driver() {
    const parentVAO={},mainBuffer={},program={},calls=[],uniforms=new Map();
    let boundVAO=parentVAO,boundBuffer=mainBuffer,uploadFailure=false;
    const arrays={VERTEX_ARRAY_BINDING_OES:34229,
        createVertexArrayOES:()=>({}),bindVertexArrayOES:value=>{boundVAO=value;},
        deleteVertexArrayOES:()=>calls.push({kind:'deleteVAO'})};
    const attributes=['pos','before','after','phase','chartBefore','chartAfter','flowAndDays','firing'];
    const gl={ARRAY_BUFFER:34962,DYNAMIC_DRAW:35048,FLOAT:5126,TRIANGLE_STRIP:5,POINTS:0,
        getExtension:name=>name==='OES_vertex_array_object' ? arrays : null,
        getParameter:()=>boundVAO,createBuffer:()=>({}),deleteBuffer:()=>calls.push({kind:'deleteBuffer'}),
        getAttribLocation:(_,name)=>attributes.indexOf(name),getUniformLocation:(_,name)=>name,
        isContextLost:()=>false,bindBuffer:(_,value)=>{boundBuffer=value;},
        bufferData:()=>{if (uploadFailure) throw new Error('Synthetic upload failure');},
        bufferSubData:()=>{},enableVertexAttribArray:()=>{},vertexAttribPointer:()=>{},
        uniform1f:(name,value)=>uniforms.set(name,value),
        drawArrays:(mode,first,count)=>calls.push({kind:'draw',mode,first,count,pass:uniforms.get('fibrePass'),vao:boundVAO,buffer:boundBuffer}),
    };
    return {gl,program,mainBuffer,calls,setUploadFailure:value=>{uploadFailure=value;},
        restored:()=>boundVAO===parentVAO && boundBuffer===mainBuffer && uniforms.get('fibrePass')===0};
}

test('a failed rebuild disables the previous graph, restores parent state and permits a fresh selection',()=>{
    const data=fixture(),gpu=driver(),layer=createNetworkFibres(gpu.gl,gpu.program,gpu.mainBuffer);
    const frame={signals:new Float32Array(240),time:.5,flowAmount:.7};
    layer.build(data.options);assert.equal(layer.ready,true);assert.equal(layer.statistics.sourceEdges,2);
    layer.draw(frame);
    let draws=gpu.calls.filter(call=>call.kind==='draw');
    assert.equal(draws.length,2);assert.deepEqual(draws.map(call=>call.pass),[1,2]);
    assert.equal(draws[1].count,2);assert.ok(gpu.restored());
    assert.throws(()=>layer.build({...data.options,maxVertices:0}),/budget/);
    assert.equal(layer.ready,false);assert.equal(layer.statistics,null);
    layer.draw(frame);
    assert.equal(gpu.calls.filter(call=>call.kind==='draw').length,2,'A failed compile cannot keep drawing the previous data selection');
    const fresh={...data.options,edges:data.options.edges.slice(1),moving:[]};
    layer.build(fresh);assert.equal(layer.statistics.sourceEdges,1);layer.draw(frame);
    draws=gpu.calls.filter(call=>call.kind==='draw');assert.equal(draws.length,3);assert.equal(draws.at(-1).count,6);
    gpu.setUploadFailure(true);
    assert.throws(()=>layer.build(data.options),/Synthetic upload failure/);
    assert.equal(layer.ready,false);assert.ok(gpu.restored(),'Failed uploads restore the original VAO, buffer and pass');
    layer.draw(frame);assert.equal(gpu.calls.filter(call=>call.kind==='draw').length,3);
    layer.dispose();layer.dispose();
    assert.equal(gpu.calls.filter(call=>call.kind==='deleteVAO').length,1);
    assert.equal(gpu.calls.filter(call=>call.kind==='deleteBuffer').length,1);
});

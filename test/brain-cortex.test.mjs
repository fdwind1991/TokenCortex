import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { decodeCortexGeometry, loadCortexGeometry } from '../public/brain-cortex.mjs';
import { loadBrainAnatomy } from '../public/brain-anatomy.mjs';

const POINT_SOURCE='a25b5599d59890b38cda38acf14e20cdb2ad9fbe917efbd1ad456749dfd6e214';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const arrayBuffer=bytes=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
const near=(actual,expected,tolerance=2e-7)=>assert.ok(Number.isFinite(actual) && Math.abs(actual-expected)<=tolerance,
    `${actual} differs from ${expected}`);
let assets;
const readAssets=()=>assets ??= Promise.all(['brain.cortex.json','brain.cortex.bin','brain.points.json']
    .map(name=>readFile(new URL('../public/'+name,import.meta.url))))
    .then(([description,binary,points])=>{
        const metadata=JSON.parse(description), cloud=JSON.parse(points);
        return {metadata,binary,points,cloud,decoded:decodeCortexGeometry(metadata,arrayBuffer(binary))};
    });

function fixture() {
    const metadata={version:1,sourceSha256:POINT_SOURCE,binary:'brain.cortex.bin',byteOrder:'little',vertexStride:10,
        positionScale:2/32767,normalScale:1/127,cavityScale:1/127,
        lods:{high:{vertexOffset:0,vertexCount:3,indexOffset:30,indexCount:3},
            low:{vertexOffset:36,vertexCount:3,indexOffset:66,indexCount:3}}};
    const buffer=new ArrayBuffer(72), data=new DataView(buffer);
    const samples=[[-4096,2048,8192,0,0,127,64],[4096,2048,8192,127,0,0,-64],[0,-4096,4096,0,127,0,0]];
    for (const lod of Object.values(metadata.lods)) for (const [i,sample] of samples.entries()) {
        const at=lod.vertexOffset+i*10;
        for (let axis=0;axis<3;axis++) data.setInt16(at+axis*2,sample[axis],true);
        for (let axis=0;axis<4;axis++) data.setInt8(at+6+axis,sample[axis+3]);
        data.setUint16(lod.indexOffset+i*2,i,true);
    }
    metadata.binarySha256=hash(new Uint8Array(buffer));
    return {metadata,buffer,samples};
}

test('cortex assets preserve the original point cloud, source identities, license and binary digest',async()=>{
    const {metadata,binary,points,cloud}=await readAssets();
    assert.equal(hash(points),POINT_SOURCE,'Adding display detail must not change any original activity vertex');
    assert.equal(metadata.sourceSha256,POINT_SOURCE);
    assert.equal(metadata.binary,'brain.cortex.bin');
    assert.equal(metadata.byteLength,binary.length);
    assert.ok(binary.length>0 && binary.length<=4_000_000);
    assert.equal(hash(binary),metadata.binarySha256);
    assert.equal(metadata.byteOrder,'little');
    assert.equal(metadata.vertexStride,10);
    assert.equal(metadata.positionScale,2/32767);
    assert.equal(metadata.normalScale,1/127);
    assert.equal(metadata.cavityScale,1/127);
    assert.deepEqual(metadata.sources.map(({group,file,sha256})=>({group,file,sha256})),
        cloud.source_files.map((entry,group)=>({group,...entry})));
    for (const key of ['author','source','license','license_url']) assert.equal(metadata.attribution[key],cloud.attribution[key]);
    assert.ok(metadata.sourceArchives.length>0);
    for (const archive of metadata.sourceArchives) {
        assert.ok(archive.file && new URL(archive.url).protocol==='https:');
        assert.match(archive.sha256,/^[a-f0-9]{64}$/);
    }
    const alignment=metadata.alignment;
    assert.equal(alignment.pointToSurface.count,cloud.count);
    assert.ok(alignment.pointToSurface.max<=1.5e-6);
    assert.equal(alignment.groups.length,cloud.source_files.length);
    for (const proof of alignment.groups) {
        assert.equal(proof.file,cloud.source_files[proof.group].file);
        assert.equal(proof.count,cloud.groups.filter(group=>group===proof.group).length);
        assert.equal(proof.reversedNormals,0);
        assert.ok(proof.max<=1.5e-6 && proof.minimumNormalDot>0);
    }
    for (const source of metadata.sources) {
        assert.equal(source.topology.boundaryEdges,0,'The registered original sources must remain closed');
        assert.equal(source.topology.nonManifoldEdges,0);
        assert.equal(source.topology.degenerateFaces,0);
        assert.ok(source.topology.signedVolume>0);
    }
});

test('both real LODs have bounded finite GPU data and never connect different anatomical groups',async()=>{
    const {metadata,binary,decoded,cloud}=await readAssets();
    const ranges=[];
    for (const [name,budget] of [['high',96_000],['low',36_000]]) {
        const lod=metadata.lods[name], {vertices,indices}=decoded[name];
        assert.ok(vertices instanceof Float32Array && indices instanceof Uint16Array);
        assert.equal(vertices.length,lod.vertexCount*9);
        assert.equal(indices.length,lod.indexCount);
        assert.ok(lod.vertexCount>0 && lod.vertexCount<=65535);
        assert.equal(lod.triangleCount,lod.indexCount/3);
        assert.ok(lod.triangleCount>0 && lod.triangleCount<=budget);
        assert.equal(lod.groups.length,cloud.source_files.length);
        for (const [start,end] of [[lod.vertexOffset,lod.vertexOffset+lod.vertexCount*10],
            [lod.indexOffset,lod.indexOffset+lod.indexCount*2]]) {
            assert.ok(Number.isSafeInteger(start) && start>=0 && start%2===0 && end<=binary.length);
            assert.ok(ranges.every(([a,b])=>end<=a || start>=b),'LOD buffers must not overlap');
            ranges.push([start,end]);
        }
        for (let at=0;at<vertices.length;at+=9) {
            for (let axis=0;axis<3;axis++) assert.ok(Number.isFinite(vertices[at+axis]) && Math.abs(vertices[at+axis])<=2);
            near(Math.hypot(vertices[at+3],vertices[at+4],vertices[at+5]),1);
            assert.equal(vertices[at+6],0);assert.equal(vertices[at+7],0);
            assert.ok(Number.isFinite(vertices[at+8]) && Math.abs(vertices[at+8])<=1);
        }
        let nextVertex=lod.vertexOffset,nextIndex=lod.indexOffset;
        for (const [id,group] of lod.groups.entries()) {
            assert.equal(group.id,id);
            assert.equal(group.source,cloud.source_files[id].file);
            assert.equal(group.vertexOffset,nextVertex);
            assert.equal(group.indexOffset,nextIndex);
            const first=(group.vertexOffset-lod.vertexOffset)/10;
            const start=(group.indexOffset-lod.indexOffset)/2;
            assert.equal(group.triangleCount,group.indexCount/3);
            const used=new Set();
            for (let i=start;i<start+group.indexCount;i++) {
                const vertex=indices[i];
                assert.ok(vertex>=first && vertex<first+group.vertexCount,'Triangle crossed an anatomical group boundary');
                used.add(vertex);
            }
            assert.equal(used.size,group.vertexCount,'Packed geometry should not carry orphan vertices');
            nextVertex+=group.vertexCount*10;nextIndex+=group.indexCount*2;
        }
        assert.equal(nextVertex,lod.vertexOffset+lod.vertexCount*10);
        assert.equal(nextIndex,lod.indexOffset+lod.indexCount*2);
    }
    assert.ok(metadata.lods.low.triangleCount<metadata.lods.high.triangleCount);
    assert.equal(Math.max(...ranges.map(([,end])=>end)),binary.length);
});

test('serialized topology matches its reported defects and keeps outward hemispheres',async t=>{
    const {metadata,decoded}=await readAssets();
    const diagnostics=[];
    for (const [name,lod] of Object.entries(metadata.lods)) for (const group of lod.groups) {
        const {vertices:v,indices}=decoded[name], edges=new Map();
        const start=(group.indexOffset-lod.indexOffset)/2;
        let degenerateFaces=0,signedVolume=0;
        for (let i=start;i<start+group.indexCount;i+=3) {
            const ids=[indices[i],indices[i+1],indices[i+2]], [a,b,c]=ids.map(id=>id*9);
            const ab=[v[b]-v[a],v[b+1]-v[a+1],v[b+2]-v[a+2]],ac=[v[c]-v[a],v[c+1]-v[a+1],v[c+2]-v[a+2]];
            const normal=[ab[1]*ac[2]-ab[2]*ac[1],ab[2]*ac[0]-ab[0]*ac[2],ab[0]*ac[1]-ab[1]*ac[0]];
            if (Math.hypot(...normal)<1e-12) degenerateFaces++;
            signedVolume+=(v[a]*normal[0]+v[a+1]*normal[1]+v[a+2]*normal[2])/6;
            for (let j=0;j<3;j++) {
                const from=ids[j],to=ids[(j+1)%3],key=Math.min(from,to)*65536+Math.max(from,to);
                if (!edges.has(key)) edges.set(key,{count:0,direction:0});
                const edge=edges.get(key);
                edge.count++;edge.direction+=from<to ? 1 : -1;
            }
        }
        const counts=[...edges.values()];
        const actual={vertices:group.vertexCount,triangles:group.indexCount/3,edges:edges.size,
            euler:group.vertexCount-edges.size+group.indexCount/3,
            boundaryEdges:counts.filter(edge=>edge.count===1).length,
            nonManifoldEdges:counts.filter(edge=>edge.count>2).length,degenerateFaces};
        for (const [key,value] of Object.entries(actual)) assert.equal(value,group.topology[key],name+'/'+group.source+'/'+key);
        assert.equal(degenerateFaces,0);
        assert.ok(signedVolume>0);
        near(signedVolume,group.topology.signedVolume,2e-7);
        const windingConflicts=counts.filter(edge=>edge.count===2 && edge.direction!==0).length;
        if (group.id<=1) {
            assert.equal(actual.boundaryEdges,0);
            assert.equal(actual.nonManifoldEdges,0);
            assert.equal(windingConflicts,0,'The two closed hemispheres must keep consistent face winding');
        }
        // QEM retains small disclosed defects in the cerebellum and stem. Check
        // the actual counts rather than inventing a closed/manifold guarantee.
        if (actual.boundaryEdges || actual.nonManifoldEdges || windingConflicts) diagnostics.push({
            lod:name,group:group.source,boundaryEdges:actual.boundaryEdges,
            nonManifoldEdges:actual.nonManifoldEdges,windingConflicts});
    }
    t.diagnostic('Measured display-LOD limitations: '+JSON.stringify(diagnostics));
});

test('decoder reads signed packed values at each LOD offset without mutating its input',()=>{
    const {metadata,buffer,samples}=fixture();
    const original=new Uint8Array(buffer).slice(),description=JSON.stringify(metadata);
    const decoded=decodeCortexGeometry(metadata,buffer);
    for (const {vertices,indices} of Object.values(decoded)) {
        assert.deepEqual([...indices],[0,1,2]);
        for (const [i,sample] of samples.entries()) {
            for (let axis=0;axis<3;axis++) near(vertices[i*9+axis],sample[axis]*2/32767);
            for (let axis=0;axis<3;axis++) near(vertices[i*9+3+axis],sample[3+axis]/127);
            assert.equal(vertices[i*9+6],0);assert.equal(vertices[i*9+7],0);
            near(vertices[i*9+8],sample[6]/127);
        }
    }
    assert.deepEqual(new Uint8Array(buffer),original);
    assert.equal(JSON.stringify(metadata),description);
});

test('decoder rejects missing or non-finite scales and malformed buffer boundaries before upload',()=>{
    for (const key of ['positionScale','normalScale','cavityScale']) for (const value of [undefined,NaN,Infinity,'0.5']) {
        const {metadata,buffer}=fixture();
        if (value===undefined) delete metadata[key];else metadata[key]=value;
        assert.throws(()=>decodeCortexGeometry(metadata,buffer),TypeError,key+' must reject '+String(value));
    }
    for (const corrupt of [
        ({metadata})=>{metadata.sourceSha256='0'.repeat(64);},
        ({metadata})=>{metadata.lods.low.vertexOffset=0;},
        ({metadata})=>{metadata.lods.high.vertexCount=65536;},
        ({metadata})=>{metadata.lods.low.indexOffset=70;},
        ({metadata})=>{metadata.lods.high.indexCount=2;},
        ({buffer})=>{new DataView(buffer).setUint16(30,3,true);},
        ({buffer})=>{new DataView(buffer).setInt8(8,0);},
    ]) {
        const data=fixture();corrupt(data);
        assert.throws(()=>decodeCortexGeometry(data.metadata,data.buffer));
    }
    const {metadata,buffer}=fixture();
    assert.throws(()=>decodeCortexGeometry(metadata,buffer.slice(0,-1)),RangeError);
    assert.throws(()=>decodeCortexGeometry(metadata,new ArrayBuffer(4_000_001)),TypeError);
});

test('loader checks the binary digest and requests only its two local assets without credentials',async t=>{
    const {metadata,buffer}=fixture(),controller=new AbortController(),requests=[];
    let damaged=false;
    t.mock.method(globalThis,'fetch',async(url,options)=>{
        const name=new URL(url).pathname.split('/').at(-1);
        requests.push({name,options});
        if (name==='brain.cortex.json') return new Response(JSON.stringify(metadata));
        assert.equal(name,'brain.cortex.bin');
        const bytes=new Uint8Array(buffer).slice();
        if (damaged) bytes[0]^=1;
        return new Response(bytes);
    });
    const decoded=await loadCortexGeometry(controller.signal);
    assert.equal(decoded.high.vertices.length,27);
    assert.deepEqual(requests.map(request=>request.name).sort(),['brain.cortex.bin','brain.cortex.json']);
    for (const {options} of requests) assert.deepEqual(options,
        {credentials:'omit',referrerPolicy:'no-referrer',signal:controller.signal});
    damaged=true;
    await assert.rejects(loadCortexGeometry(controller.signal),/digest differs/);
});

test('a failed optional asset aborts sibling downloads instead of leaving them beyond the owner lifetime',async t=>{
    const controller=new AbortController(),requests=[],cancelled=[];
    t.mock.method(globalThis,'fetch',(url,{signal})=>{
        const name=new URL(url).pathname.split('/').at(-1);
        requests.push({name,signal});
        if (name==='brain.cortex.json') return Promise.reject(new Error('Synthetic metadata failure'));
        return new Promise((resolve,reject)=>{
            signal.addEventListener('abort',()=>{cancelled.push(name);reject(new DOMException('Aborted','AbortError'));},{once:true});
        });
    });
    const gl={isContextLost:()=>false};
    assert.equal(await loadBrainAnatomy(gl,{},controller.signal),null);
    assert.deepEqual(requests.map(request=>request.name).sort(),['brain.cortex.bin','brain.cortex.json','brain.surface.json']);
    assert.ok(requests.every(request=>request.signal.aborted));
    assert.deepEqual(cancelled.sort(),['brain.cortex.bin','brain.surface.json']);
    assert.equal(controller.signal.aborted,false,'Cleanup must not abort the renderer owner');
});

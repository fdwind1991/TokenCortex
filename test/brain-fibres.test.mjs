import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createBrainFibres,prepareCortexContours} from '../public/brain-fibres.mjs';
import {decodeCortexGeometry} from '../public/brain-cortex.mjs';

function cylinder() {
    const vertices=[],positions=[],normals=[],groups=[],indices=[];
    const columns=49,rows=5;
    for (let row=0;row<rows;row++) for (let column=0;column<columns;column++) {
        const theta=-Math.PI/2+Math.PI*column/(columns-1),p=[Math.cos(theta),Math.sin(theta),-.3+.15*row],n=[p[0],p[1],0];
        vertices.push(...p,...n,0,0,.2);positions.push(...p);normals.push(...n);groups.push(0);
    }
    for (let row=0;row<rows-1;row++) for (let column=0;column<columns-1;column++) {
        const a=row*columns+column,b=a+1,c=a+columns,d=c+1;
        indices.push(a,b,d,a,d,c);
    }
    return {mesh:{positions,normals,groups},lod:{vertices:new Float32Array(vertices),indices:new Uint16Array(indices),
        groups:[{id:0,vertexStart:0,count:positions.length/3}]},columns};
}
const triples=values=>Array.from({length:values.length/3},(_,i)=>Array.from(values.slice(i*3,i*3+3)));
const norm=p=>Math.hypot(p[0],p[1]);

// Independent distance check: project onto a face plane, otherwise test its
// three edges. This does not reuse the router's closest-triangle routine.
function surfaceDistance(p,lod,group) {
    const v=lod.vertices,ids=lod.indices,start=group.vertexStart??group.start,end=start+group.count;let best=Infinity;
    const edge=(a,b)=>{
        const x=v[b]-v[a],y=v[b+1]-v[a+1],z=v[b+2]-v[a+2],qx=p[0]-v[a],qy=p[1]-v[a+1],qz=p[2]-v[a+2];
        const t=Math.max(0,Math.min(1,(qx*x+qy*y+qz*z)/(x*x+y*y+z*z||1)));
        return (qx-t*x)**2+(qy-t*y)**2+(qz-t*z)**2;
    };
    for (let at=0;at<ids.length;at+=3) {
        if (ids[at]<start || ids[at]>=end) continue;
        const a=ids[at]*9,b=ids[at+1]*9,c=ids[at+2]*9;
        const ux=v[b]-v[a],uy=v[b+1]-v[a+1],uz=v[b+2]-v[a+2],wx=v[c]-v[a],wy=v[c+1]-v[a+1],wz=v[c+2]-v[a+2];
        const qx=p[0]-v[a],qy=p[1]-v[a+1],qz=p[2]-v[a+2],uu=ux*ux+uy*uy+uz*uz,ww=wx*wx+wy*wy+wz*wz,uw=ux*wx+uy*wy+uz*wz;
        const qu=qx*ux+qy*uy+qz*uz,qw=qx*wx+qy*wy+qz*wz,den=uu*ww-uw*uw;
        const s=(ww*qu-uw*qw)/den,t=(uu*qw-uw*qu)/den;
        if (s>=0 && t>=0 && s+t<=1) best=Math.min(best,(qx-s*ux-t*wx)**2+(qy-s*uy-t*wy)**2+(qz-s*uz-t*wz)**2);
        else best=Math.min(best,edge(a,b),edge(b,c),edge(c,a));
    }
    return Math.sqrt(best);
}

test('existing endpoints bend around a curved surface instead of cutting through its interior',()=>{
    const {mesh,lod,columns}=cylinder(),snapshot=JSON.stringify(mesh),router=createBrainFibres(mesh,lod);
    const a=columns*2+8,b=columns*2+40,result=router.route(a,b),points=triples(result.points);
    assert.equal(result.kind,'surface');
    assert.deepEqual(points[0],mesh.positions.slice(a*3,a*3+3));
    assert.deepEqual(points.at(-1),mesh.positions.slice(b*3,b*3+3));
    assert.ok(points.length<=24 && points.length>=4);
    assert.ok(Math.max(...points.map(p=>p[0]))>.96,'path reaches the outer curved wall; a chord stays near x=.5');
    for (const p of points) assert.ok(norm(p)>.998 && norm(p)<1.000001,'every sample stays on the triangulated cylinder');
    for (let i=1;i<points.length;i++) {
        const midpoint=points[i].map((v,k)=>(v+points[i-1][k])/2);
        assert.ok(norm(midpoint)>.99,'bounded sample spacing keeps line segments near the surface');
        assert.ok(result.t[i]>=result.t[i-1]);
    }
    assert.equal(result.t[0],0);assert.equal(result.t.at(-1),1);
    const lengths=points.slice(1).map((p,i)=>Math.hypot(...p.map((v,k)=>v-points[i][k]))),total=lengths.reduce((a,b)=>a+b,0);
    let length=0;
    for (let i=1;i<points.length;i++) {length+=lengths[i-1];assert.ok(Math.abs(result.t[i]-length/total)<1e-6);}
    assert.equal(JSON.stringify(mesh),snapshot,'display preparation never mutates the source mesh');
});

test('array/index lookups, reverse paths and cache retain source endpoint identity and fractions',()=>{
    const {mesh,lod,columns}=cylinder(),router=createBrainFibres(mesh,lod),a=columns*2+10,b=columns*2+32;
    const forward=router.path(a,b),again=router.route(mesh.positions.slice(a*3,a*3+3),mesh.positions.slice(b*3,b*3+3));
    assert.strictEqual(forward,again);
    const reverse=router.route(b,a),n=forward.t.length;
    for (let i=0;i<n;i++) {
        assert.deepEqual(Array.from(reverse.points.slice(i*3,i*3+3)),Array.from(forward.points.slice((n-i-1)*3,(n-i)*3)));
        assert.ok(Math.abs(reverse.t[i]-(1-forward.t[n-i-1]))<1e-6);
    }
    assert.equal(router.stats.cacheEntries,1);assert.equal(router.stats.cacheHits,2);
    assert.deepEqual(Object.keys(forward).sort(),['kind','points','t'],'samples carry no extra activity or vertex identity');
});

test('group boundaries, unknown points and exhausted search use an explicit original chord',()=>{
    const {mesh,lod,columns}=cylinder();
    const source={...mesh,groups:mesh.groups.slice()};source.groups[columns*2+40]=1;
    const router=createBrainFibres(source,lod),a=columns*2+8,b=columns*2+40;
    const cross=router.route(a,b);
    assert.equal(cross.kind,'chord');assert.equal(cross.t.length,2);
    assert.deepEqual(Array.from(cross.points),[...mesh.positions.slice(a*3,a*3+3),...mesh.positions.slice(b*3,b*3+3)]);
    assert.equal(router.stats.searches,0,'no search fabricates a bridge across anatomy groups');
    assert.equal(router.route([.123,.234,.345],a).kind,'chord');
    const limited=createBrainFibres(mesh,lod,{maxVisited:16});
    assert.equal(limited.route(columns*2,columns*3-1).kind,'chord');
    assert.ok(limited.stats.maxVisited<=16);
});

test('route samples and retained cache memory have hard bounds',()=>{
    const {mesh,lod,columns}=cylinder(),router=createBrainFibres(mesh,lod,{maxSamples:8,maxCacheEntries:2});
    for (let i=8;i<12;i++) assert.ok(router.route(columns*2+i,columns*2+i+20).t.length<=8);
    assert.equal(router.stats.cacheEntries,2);
    assert.ok(router.stats.cacheBytes<=2*8*(3*8+4));
    router.clear();assert.equal(router.stats.cacheEntries,0);assert.equal(router.stats.cacheBytes,0);
    assert.throws(()=>createBrainFibres(mesh,lod,{maxSamples:33}),/budget/);
    assert.throws(()=>createBrainFibres(mesh,lod,{maxVisited:100000}),/budget/);
    assert.throws(()=>createBrainFibres(mesh,{...lod,groups:[{id:0,vertexStart:0,count:2}]}),/Unassigned/);
    const bad=structuredClone(lod);bad.indices[0]=65535;
    assert.throws(()=>createBrainFibres(mesh,bad),/index/);
});

function contourPlanes(contours) {
    const result=new Map(),v=contours.vertices;
    for (let at=0;at<v.length;at+=18) {
        const horizontal=Math.abs(v[at+1]-v[at+10])<1e-6;
        const level=horizontal?v[at+1]:(v[at]+v[at+2])*Math.SQRT1_2;
        const k=`${horizontal?'y':'diagonal'}:${level.toFixed(5)}`;
        result.set(k,(result.get(k)??0)+1);
    }
    return result;
}

test('decorative contours lie on MRI triangles and compact/budget modes retain whole contours',()=>{
    const {lod}=cylinder(),full=prepareCortexContours(lod),compact=prepareCortexContours(lod,{compact:true}),small=prepareCortexContours(lod,{maxSegments:64});
    assert.ok(full.segmentCount>compact.segmentCount && compact.segmentCount>0);
    assert.equal(full.vertices.length,full.segmentCount*18);assert.equal(full.stride,9);
    for (let at=0;at<full.vertices.length;at+=9) {
        const v=full.vertices;
        assert.ok(norm([v[at],v[at+1]])>.999 && norm([v[at],v[at+1]])<1.000001);
        assert.ok(Math.abs(Math.hypot(v[at+3],v[at+4],v[at+5])-1)<1e-6);
        assert.equal(v[at+6],0);assert.equal(v[at+7],0);
    }
    const allPlanes=contourPlanes(full);
    for (const [plane,count] of contourPlanes(compact)) assert.equal(count,allPlanes.get(plane),'compact keeps all segments of each retained plane');
    for (const [plane,count] of contourPlanes(small)) assert.equal(count,allPlanes.get(plane),'budget reduction never creates dashed fragments');
    assert.ok(small.segmentCount<=64);
});

test('real MRI data keeps immutable endpoints, bounded surface routes and independent decorative geometry',async()=>{
    const raw=await readFile(new URL('../public/brain.points.json',import.meta.url)),mesh=JSON.parse(raw);
    const metadata=JSON.parse(await readFile(new URL('../public/brain.cortex.json',import.meta.url)));
    const binary=await readFile(new URL('../public/brain.cortex.bin',import.meta.url));
    const geometry=decodeCortexGeometry(metadata,binary.buffer.slice(binary.byteOffset,binary.byteOffset+binary.byteLength));
    geometry.low.groups??=metadata.lods.low.groups.map(g=>({id:g.id,vertexStart:(g.vertexOffset-metadata.lods.low.vertexOffset)/10,count:g.vertexCount}));
    const router=createBrainFibres(mesh,geometry),points=triples(mesh.positions);let surface=0;
    for (const a of [0,143,823,4192,5311,8450,9250,9660]) {
        let b=-1,best=Infinity;
        for (let i=0;i<points.length;i++) {
            if (i===a || mesh.groups[i]!==mesh.groups[a]) continue;
            const d=Math.hypot(...points[i].map((v,k)=>v-points[a][k]));
            if (d>.05 && d<best) {best=d;b=i;}
        }
        const route=router.route(a,b);surface+=route.kind==='surface';
        assert.deepEqual(Array.from(route.points.slice(0,3)),points[a]);
        assert.deepEqual(Array.from(route.points.slice(-3)),points[b]);
        assert.ok(route.t.length<=24 && [...route.points].every(Number.isFinite));
        if (route.kind==='surface') {
            const samples=triples(route.points),group=geometry.low.groups.find(g=>g.id===mesh.groups[a]);
            for (const point of samples.slice(1,-1)) assert.ok(surfaceDistance(point,geometry.low,group)<1e-6,'internal samples lie on the actual same-group MRI triangles');
            for (let i=1;i<samples.length;i++) {
                const midpoint=samples[i].map((v,k)=>(v+samples[i-1][k])/2);
                assert.ok(surfaceDistance(midpoint,geometry.low,group)<.025,'rendered line segments stay near the cortex between samples');
            }
        }
    }
    assert.ok(surface>=6,'ordinary local MRI connections use the surface, rather than silently reverting all paths');
    const contours=prepareCortexContours(geometry.low,{compact:true,maxSegments:15000});
    assert.ok(contours.segmentCount>1000 && contours.segmentCount<=15000);
    assert.equal(createHash('sha256').update(raw).digest('hex'),'a25b5599d59890b38cda38acf14e20cdb2ad9fbe917efbd1ad456749dfd6e214');
    assert.deepEqual(await readFile(new URL('../public/brain.points.json',import.meta.url)),raw);
});

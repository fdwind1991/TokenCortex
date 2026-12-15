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
    assert.ok(points.length<=32 && points.length>=6);
    assert.ok(Math.max(...points.map(p=>p[0]))>.96,'path reaches the outer curved wall; a chord stays near x=.5');
    for (const p of points) assert.ok(norm(p)>.9955 && norm(p)<1.000001,'local fairing stays within four thousandths of the triangulated cylinder');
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

test('constant-curvature fixtures preserve exact planar contours without inventing a fold field',()=>{
    const {lod}=cylinder(),full=prepareCortexContours(lod),compact=prepareCortexContours(lod,{compact:true}),small=prepareCortexContours(lod,{maxSegments:64});
    assert.equal(full.method,'planar-fixture');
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

let realAssets;
async function realGeometry() {
    return realAssets??=(async()=>{
        const raw=await readFile(new URL('../public/brain.points.json',import.meta.url)),mesh=JSON.parse(raw);
        const metadata=JSON.parse(await readFile(new URL('../public/brain.cortex.json',import.meta.url)));
        const binary=await readFile(new URL('../public/brain.cortex.bin',import.meta.url));
        const geometry=decodeCortexGeometry(metadata,binary.buffer.slice(binary.byteOffset,binary.byteOffset+binary.byteLength));
        return {raw,mesh,geometry};
    })();
}

test('real MRI data keeps immutable endpoints, bounded surface routes and independent decorative geometry',async()=>{
    const {raw,mesh,geometry}=await realGeometry();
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
        assert.ok(route.t.length<=32 && [...route.points].every(Number.isFinite));
        if (route.kind==='surface') {
            const samples=triples(route.points),group=geometry.low.groups.find(g=>g.id===mesh.groups[a]);
            for (const point of samples.slice(1,-1)) assert.ok(surfaceDistance(point,geometry.low,group)<.004001,'fairing remains within its strict local bound around the actual same-group MRI triangles');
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


test('MRI fold strands are smooth, nonplanar, continuous and retained whole under display budgets',async()=>{
    const {geometry}=await realGeometry(),lod=geometry.low;
    const original=Buffer.from(lod.vertices.buffer).toString('base64');
    const full=prepareCortexContours(lod),compact=prepareCortexContours(lod,{compact:true}),small=prepareCortexContours(lod,{maxSegments:6000});
    assert.equal(full.method,'curvature');assert.equal(full.planeCount,0,'real MRI geometry no longer contains plane-cut families');
    assert.ok(full.segmentCount>15000 && full.segmentCount<=24000);
    assert.ok(compact.segmentCount>6000 && compact.segmentCount<=15000);
    assert.ok(small.segmentCount>0 && small.segmentCount<=6000);
    assert.ok(full.curveCount>30 && full.curveCount<300);
    assert.equal(full.vertices.length,full.segmentCount*18);
    assert.equal(full.curveCount,full.curves.length);
    assert.deepEqual(compact.vertices,full.vertices.slice(0,compact.vertices.length),'compact keeps complete source strands, with identical curve samples');
    assert.deepEqual(small.vertices,full.vertices.slice(0,small.vertices.length),'a reduced budget does not create dashed or clipped pieces');
    for (const profile of [full,compact]) {
        assert.deepEqual([...new Set(profile.curves.map(curve=>curve.group))].sort(),lod.groups.map(group=>group.id).sort(),
            'a reduced prefix still covers both hemispheres, the cerebellum and stem');
    }
    const angles=[],directions=[],nonplanar=[];
    const sub=(a,b)=>a.map((value,axis)=>value-b[axis]);
    const unit=a=>{const n=Math.hypot(...a);return a.map(value=>value/n);};
    const dot=(a,b)=>a.reduce((sum,value,axis)=>sum+value*b[axis],0);
    const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
    const v=full.vertices;
    for (const curve of full.curves) {
        const points=[];
        for (let i=0;i<curve.count;i++) {
            const at=(curve.start+i)*18,a=Array.from(v.slice(at,at+3)),b=Array.from(v.slice(at+9,at+12));
            const delta=sub(b,a),length=Math.hypot(...delta);
            assert.ok(length>1e-8 && length<.025,'smooth display segments have bounded spacing and never collapse');
            assert.equal(v[at+6],0);assert.equal(v[at+7],0,'no decorative sample acquires a data identity');
            if (i) assert.deepEqual(a,Array.from(v.slice(at-9,at-6)),'adjacent spans join without a gap');
            points.push(a);directions.push(unit(delta));
        }
        const last=(curve.start+curve.count)*18-9;
        if (curve.closed) assert.deepEqual(points[0],Array.from(v.slice(last,last+3)),'closed folds have a seamless join');
        const spans=points.map((point,i)=>sub(i+1<points.length?points[i+1]:Array.from(v.slice(last,last+3)),point));
        const count=curve.closed?spans.length:spans.length-1;
        for (let i=0;i<count;i++) {
            const a=unit(spans[i]),b=unit(spans[(i+1)%spans.length]);
            angles.push(Math.acos(Math.max(-1,Math.min(1,dot(a,b)))));
        }
        if (points.length>50) {
            const a=points[0],b=points[Math.floor(points.length/3)],c=points[Math.floor(points.length*2/3)];
            const n=unit(cross(sub(b,a),sub(c,a)));
            nonplanar.push(Math.max(...points.map(point=>Math.abs(dot(sub(point,a),n)))));
        }
    }
    angles.sort((a,b)=>a-b);
    assert.ok(angles[Math.floor(angles.length*.95)]<.45,'at least 95% of joins turn less than 26 degrees at the sampled resolution');
    assert.ok(angles[Math.floor(angles.length*.99)]<.85,'tight folds also receive extra cubic samples');
    assert.ok(directions.filter(v=>Math.abs(v[1])<.001).length/directions.length<.02,'horizontal scan bands are absent');
    assert.ok(nonplanar.filter(value=>value>.006).length/nonplanar.length>.85,'whole folds bend out of a global plane');
    // Independent closest-face checks on all five anatomy groups. The spline
    // intentionally has a small amount of freedom from the coarse guide facets.
    let checked=0,maxDistance=0;
    for (const group of lod.groups) {
        const curves=full.curves.filter(curve=>curve.group===group.id);
        for (const curve of [curves[0],curves[Math.floor(curves.length/2)],curves.at(-1)]) {
            for (const fraction of [.1,.45,.8]) {
                const at=(curve.start+Math.floor(curve.count*fraction))*18;
                const d=surfaceDistance(Array.from(v.slice(at,at+3)),lod,group);
                maxDistance=Math.max(maxDistance,d);checked++;
                assert.ok(d<.012,'a rounded strand stays close to its own MRI component, including between original contour knots');
            }
        }
    }
    assert.equal(checked,45);
    assert.equal(Buffer.from(lod.vertices.buffer).toString('base64'),original,'contour preparation never mutates the guide');
});

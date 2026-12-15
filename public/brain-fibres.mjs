// Display geometry only. Endpoint identities, relations, activity and clocks
// belong to the caller. No random field or synthetic connection is introduced.
const MAX_VERTICES=65535, MAX_INDICES=420000, MAX_SAMPLES=32;
const list=value=>Array.isArray(value) || (ArrayBuffer.isView(value) && !(value instanceof DataView));
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
const mix=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t);
const unit=a=>{const n=Math.hypot(...a);return n>1e-12 ? a.map(v=>v/n) : [0,0,0];};
const key=p=>`${p[0]},${p[1]},${p[2]}`;

function bounded(value,fallback,min,max,label) {
    value=value??fallback;
    if (!Number.isInteger(value) || value<min || value>max) throw new RangeError(`Invalid ${label} budget`);
    return value;
}

function checkedLOD(input) {
    const lod=input?.low??input, vertices=lod?.vertices, indices=lod?.indices;
    if (!list(vertices) || vertices.length%9 || !vertices.length || vertices.length/9>MAX_VERTICES ||
        !list(indices) || indices.length%3 || !indices.length || indices.length>MAX_INDICES)
        throw new TypeError('Invalid bounded cortex geometry');
    const count=vertices.length/9;
    for (let i=0;i<vertices.length;i++) if (!Number.isFinite(vertices[i]) || (i%9<3 && Math.abs(vertices[i])>2))
        throw new RangeError('Invalid cortex vertex');
    for (const id of indices) if (!Number.isInteger(id) || id<0 || id>=count) throw new RangeError('Invalid cortex index');
    return {lod,vertices,indices,count};
}

function cuts(vertices,indices,at,normal,level,emit) {
    const ids=[indices[at]*9,indices[at+1]*9,indices[at+2]*9];
    const d=ids.map(i=>vertices[i]*normal[0]+vertices[i+1]*normal[1]+vertices[i+2]*normal[2]-level);
    if (Math.min(...d)>=0 || Math.max(...d)<0) return 0;
    const hits=[];
    for (let edge=0;edge<3;edge++) {
        const next=(edge+1)%3;
        if ((d[edge]<0)===(d[next]<0)) continue;
        const t=d[edge]/(d[edge]-d[next]), a=ids[edge],b=ids[next];
        hits.push([a,b,t]);
    }
    if (hits.length!==2) return 0;
    const positions=hits.map(([a,b,t])=>[0,1,2].map(axis=>vertices[a+axis]+(vertices[b+axis]-vertices[a+axis])*t));
    if (distance(positions[0],positions[1])<1e-8) return 0;
    if (emit) for (let end=0;end<2;end++) {
        const [a,b,t]=hits[end];
        const n=unit([3,4,5].map(axis=>vertices[a+axis]+(vertices[b+axis]-vertices[a+axis])*t));
        emit.push(...positions[end],...n,0,0,vertices[a+8]+(vertices[b+8]-vertices[a+8])*t);
    }
    return 1;
}

/** Complete MRI plane contours, never triangle edges or activity paths.
 *  Compact mode and budget reduction retain whole cutting planes, so no curve
 *  becomes a dashed selection of every second segment. Packed stride stays 9:
 *  position.xyz, normal.xyz, 0, 0, cavity; consecutive pairs are GL.LINES.
 */
export function prepareCortexContours(input,options={}) {
    const {vertices,indices}=checkedLOD(input), compact=Boolean(options.compact);
    const maxSegments=bounded(options.maxSegments,compact?15000:24000,16,32768,'contour');
    const families=[{normal:[0,1,0],step:.035},{normal:[Math.SQRT1_2,0,Math.SQRT1_2],step:.065}];
    const planes=[];
    for (let family=0;family<families.length;family++) {
        const {normal,step}=families[family];let low=Infinity,high=-Infinity;
        const projected=new Float64Array(vertices.length/9);
        for (let i=0;i<vertices.length;i+=9) {
            const value=vertices[i]*normal[0]+vertices[i+1]*normal[1]+vertices[i+2]*normal[2];
            projected[i/9]=value;
            low=Math.min(low,value);high=Math.max(high,value);
        }
        const minima=new Float64Array(indices.length/3),maxima=new Float64Array(minima.length),edgeAtMax=new Uint8Array(minima.length);
        for (let at=0;at<indices.length;at+=3) {
            const a=projected[indices[at]],b=projected[indices[at+1]],c=projected[indices[at+2]],hi=Math.max(a,b,c);
            minima[at/3]=Math.min(a,b,c);maxima[at/3]=hi;edgeAtMax[at/3]=(a===hi)+(b===hi)+(c===hi)>1;
        }
        const spacing=Math.max(step*(compact?2:1),(high-low)/(compact?32:64));
        let ordinal=0;
        for (let level=Math.ceil((low+1e-7)/spacing)*spacing;level<high-1e-7;level+=spacing) {
            let count=0;
            for (let face=0;face<minima.length;face++)
                if (minima[face]<level && (maxima[face]>level || (maxima[face]===level && edgeAtMax[face]))) count++;
            if (count) planes.push({family,ordinal:ordinal++,normal,level,count});
        }
    }
    let every=1,selected=planes;
    while (selected.reduce((sum,p)=>sum+p.count,0)>maxSegments && every<=128) {
        every++;
        selected=planes.filter(p=>p.ordinal%every===Math.floor(every/2));
    }
    // A pathological plane can itself exceed the requested budget. Omit that
    // entire plane instead of returning a clipped or broken contour.
    let remaining=maxSegments;
    selected=selected.filter(p=>p.count<=remaining ? (remaining-=p.count,true) : false);
    const output=[];
    for (const {normal,level} of selected)
        for (let at=0;at<indices.length;at+=3) cuts(vertices,indices,at,normal,level,output);
    return {vertices:new Float32Array(output),stride:9,segmentCount:output.length/18,planeCount:selected.length};
}

function closestTriangle(p,a,b,c) {
    // Ericson's triangle-region test, including edge/vertex regions. Keeping
    // barycentric coordinates also transfers the source normal consistently.
    const ab=b.map((v,i)=>v-a[i]),ac=c.map((v,i)=>v-a[i]),ap=p.map((v,i)=>v-a[i]);
    const d1=dot(ab,ap),d2=dot(ac,ap);
    if (d1<=0 && d2<=0) return {point:a,weights:[1,0,0]};
    const bp=p.map((v,i)=>v-b[i]),d3=dot(ab,bp),d4=dot(ac,bp);
    if (d3>=0 && d4<=d3) return {point:b,weights:[0,1,0]};
    const vc=d1*d4-d3*d2;
    if (vc<=0 && d1>=0 && d3<=0) {const t=d1/(d1-d3);return {point:mix(a,b,t),weights:[1-t,t,0]};}
    const cp=p.map((v,i)=>v-c[i]),d5=dot(ab,cp),d6=dot(ac,cp);
    if (d6>=0 && d5<=d6) return {point:c,weights:[0,0,1]};
    const vb=d5*d2-d1*d6;
    if (vb<=0 && d2>=0 && d6<=0) {const t=d2/(d2-d6);return {point:mix(a,c,t),weights:[1-t,0,t]};}
    const va=d3*d6-d5*d4;
    if (va<=0 && d4-d3>=0 && d5-d6>=0) {
        const t=(d4-d3)/(d4-d3+d5-d6);return {point:mix(b,c,t),weights:[0,1-t,t]};
    }
    const sum=va+vb+vc;
    if (Math.abs(sum)<1e-25) return {point:a,weights:[1,0,0]};
    const v=vb/sum,w=vc/sum;
    return {point:a.map((x,i)=>x+ab[i]*v+ac[i]*w),weights:[1-v-w,v,w]};
}

function arc(points,kind) {
    const packed=new Float64Array(points.flat()),t=new Float32Array(points.length);let length=0;
    for (let i=1;i<points.length;i++) {length+=distance(points[i-1],points[i]);t[i]=length;}
    if (length>0) for (let i=1;i<t.length;i++) t[i]/=length;
    if (t.length>1) t[t.length-1]=1;
    return {points:packed,t,kind};
}

/** Cache surface-following display paths for existing source endpoint pairs.
 *  Pass original point arrays, or original mesh indices (not renderer subset
 *  indices). No internal sample acquires a new data identity. LOD groups are
 *  {id,vertexStart,count}; they partition the decoded vertex buffer.
 */
export function createBrainFibres(mesh,dense,options={}) {
    const {lod,vertices,indices,count}=checkedLOD(dense);
    const {positions,normals,groups}=mesh??{};
    if (!list(positions) || positions.length%3 || !positions.length || positions.length/3>12000 ||
        !list(normals) || normals.length!==positions.length || !list(groups) || groups.length!==positions.length/3)
        throw new TypeError('Invalid source point cloud');
    for (const x of positions) if (!Number.isFinite(x) || Math.abs(x)>2) throw new RangeError('Invalid source position');
    for (const n of normals) if (!Number.isFinite(n)) throw new RangeError('Invalid source normal');
    for (const group of groups) if (!Number.isInteger(group) || group<0 || group>255) throw new RangeError('Invalid source group');
    const maxSamples=bounded(options.maxSamples,24,4,MAX_SAMPLES,'sample');
    const maxVisited=bounded(options.maxVisited,1024,16,4096,'search');
    const maxCache=bounded(options.maxCacheEntries,8192,0,16384,'cache');
    const sourceByPosition=new Map(),sourcePoints=[];
    for (let i=0;i<groups.length;i++) {
        const p=Array.from(positions.slice(i*3,i*3+3));sourcePoints.push(p);
        const k=key(p),prior=sourceByPosition.get(k);
        sourceByPosition.set(k,prior===undefined ? i : groups[prior]===groups[i] ? prior : -1);
    }
    const groupOf=new Int16Array(count).fill(-1);
    const ranges=options.groups??lod.groups;
    if (!Array.isArray(ranges) || !ranges.length || ranges.length>256) throw new TypeError('Cortex anatomical group ranges are required');
    for (const range of ranges) {
        const start=range.vertexStart??range.start,id=range.id,n=range.count;
        if (![start,n,id].every(Number.isInteger) || start<0 || n<=0 || start+n>count || id<0 || id>255)
            throw new RangeError('Invalid cortex anatomical group range');
        for (let i=start;i<start+n;i++) {if (groupOf[i]!==-1) throw new RangeError('Overlapping cortex groups');groupOf[i]=id;}
    }
    if (groupOf.includes(-1)) throw new RangeError('Unassigned cortex vertices');
    const xyz=Array.from({length:count},(_,i)=>Array.from(vertices.slice(i*9,i*9+3)));
    const normal=Array.from({length:count},(_,i)=>unit(Array.from(vertices.slice(i*9+3,i*9+6))));
    const neighbours=Array.from({length:count},()=>new Set()),byGroup=new Map();
    for (let at=0;at<indices.length;at+=3) {
        const a=indices[at],b=indices[at+1],c=indices[at+2],group=groupOf[a];
        if (groupOf[b]!==group || groupOf[c]!==group) throw new RangeError('A cortex face crosses anatomical groups');
        if (!byGroup.has(group)) byGroup.set(group,[]);byGroup.get(group).push(at);
        neighbours[a].add(b).add(c);neighbours[b].add(a).add(c);neighbours[c].add(a).add(b);
    }
    const adjacency=neighbours.map(row=>Uint16Array.from([...row].sort((a,b)=>a-b)));
    function tree(faces) {
        const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
        for (const at of faces) for (let j=0;j<3;j++) for (let axis=0;axis<3;axis++) {
            const v=xyz[indices[at+j]][axis];min[axis]=Math.min(min[axis],v);max[axis]=Math.max(max[axis],v);
        }
        const node={min,max};
        if (faces.length<=8) node.faces=faces;
        else {
            const extent=max.map((v,i)=>v-min[i]),axis=extent.indexOf(Math.max(...extent));
            const center=at=>xyz[indices[at]][axis]+xyz[indices[at+1]][axis]+xyz[indices[at+2]][axis];
            faces.sort((a,b)=>center(a)-center(b)||a-b);
            const middle=faces.length>>1;node.left=tree(faces.slice(0,middle));node.right=tree(faces.slice(middle));
        }
        return node;
    }
    const roots=new Map([...byGroup].map(([group,faces])=>[group,tree(faces)]));
    const boxDistance=(p,node)=>p.reduce((sum,v,i)=>sum+(v<node.min[i]?node.min[i]-v:v>node.max[i]?v-node.max[i]:0)**2,0);
    function nearest(p,group,wantedNormal=null,maxDistance=.1) {
        const root=roots.get(group);if (!root) return null;
        let best=null,best2=maxDistance*maxDistance,checks=0;const stack=[root];
        while (stack.length && checks<512) {
            const node=stack.pop();if (boxDistance(p,node)>best2) continue;
            if (node.faces) for (const at of node.faces) {
                checks++;
                const ids=[indices[at],indices[at+1],indices[at+2]],q=closestTriangle(p,...ids.map(id=>xyz[id]));
                const n=unit([0,1,2].map(axis=>ids.reduce((sum,id,i)=>sum+normal[id][axis]*q.weights[i],0)));
                if (wantedNormal && dot(n,wantedNormal)<-.2) continue;
                const d=distance(p,q.point)**2;
                if (d<best2 || (d===best2 && at<(best?.triangle??Infinity))) {best2=d;best={...q,normal:n,ids,triangle:at,distance:Math.sqrt(d)};}
            } else {
                const a=boxDistance(p,node.left),b=boxDistance(p,node.right);
                if (a<b) {stack.push(node.right,node.left);} else {stack.push(node.left,node.right);}
            }
        }
        return best;
    }
    const cache=new Map(),anchors=new Map();
    const stats={cacheEntries:0,cacheBytes:0,cacheHits:0,surfaceRoutes:0,fallbackRoutes:0,searches:0,maxVisited:0};
    const score=new Float64Array(count),stamp=new Uint32Array(count),closed=new Uint32Array(count),parent=new Int32Array(count);
    const heapId=new Uint16Array(maxVisited*12),heapScore=new Float64Array(heapId.length);let heapSize=0,generation=0;
    function less(a,b) {return heapScore[a]<heapScore[b] || (heapScore[a]===heapScore[b] && heapId[a]<heapId[b]);}
    function swap(a,b) {const id=heapId[a],s=heapScore[a];heapId[a]=heapId[b];heapScore[a]=heapScore[b];heapId[b]=id;heapScore[b]=s;}
    function push(id,f) {
        if (heapSize===heapId.length) return false;
        let at=heapSize++;heapId[at]=id;heapScore[at]=f;
        while (at) {const up=(at-1)>>1;if (!less(at,up)) break;swap(at,up);at=up;}
        return true;
    }
    function pop() {
        const id=heapId[0],f=heapScore[0];heapSize--;
        if (heapSize) {
            heapId[0]=heapId[heapSize];heapScore[0]=heapScore[heapSize];let at=0;
            while (at*2+1<heapSize) {let child=at*2+1;if (child+1<heapSize && less(child+1,child)) child++;if (!less(child,at)) break;swap(at,child);at=child;}
        }
        return {id,f};
    }
    function walk(a,b) {
        stats.searches++;generation++;
        if (generation===0xffffffff) {stamp.fill(0);closed.fill(0);generation=1;}
        heapSize=0;
        for (const id of a.ids) {score[id]=distance(a.point,xyz[id]);stamp[id]=generation;parent[id]=-1;push(id,score[id]+distance(xyz[id],b.point));}
        let goal=-1,best=Infinity,visited=0;
        while (heapSize && visited<maxVisited) {
            const {id,f}=pop();if (closed[id]===generation) continue;if (f>=best) break;
            closed[id]=generation;visited++;
            if (b.ids.includes(id)) {const total=score[id]+distance(xyz[id],b.point);if (total<best) {goal=id;best=total;}}
            for (const next of adjacency[id]) {
                if (closed[next]===generation) continue;
                const value=score[id]+distance(xyz[id],xyz[next]);
                if (stamp[next]===generation && value>=score[next]) continue;
                stamp[next]=generation;score[next]=value;parent[next]=id;
                if (!push(next,value+distance(xyz[next],b.point))) return null;
            }
        }
        stats.maxVisited=Math.max(stats.maxVisited,visited);
        if (goal<0 || best>distance(a.point,b.point)*5+.12) return null;
        const path=[];
        for (let id=goal;id!==-1;id=parent[id]) {path.push(id);if (path.length>maxVisited) return null;}
        return path.reverse();
    }
    function endpoint(value) {
        if (Number.isInteger(value)) {
            if (value<0 || value>=sourcePoints.length) throw new RangeError('Source endpoint outside point cloud');
            return {id:value,point:sourcePoints[value]};
        }
        if (!list(value) || value.length!==3 || !value.every(Number.isFinite)) throw new TypeError('Endpoint must be an existing 3D point or original index');
        return {id:sourceByPosition.get(key(value))??-1,point:Array.from(value)};
    }
    function anchor(end) {
        if (!anchors.has(end.id)) {
            const n=unit(Array.from(normals.slice(end.id*3,end.id*3+3)));
            anchors.set(end.id,nearest(end.point,groups[end.id],n)??nearest(end.point,groups[end.id]));
        }
        return anchors.get(end.id);
    }
    function calculate(a,b) {
        const chord=()=>{stats.fallbackRoutes++;return arc([a.point,b.point],'chord');};
        if (a.id<0 || b.id<0 || groups[a.id]!==groups[b.id] || distance(a.point,b.point)<1e-9) return chord();
        const start=anchor(a),end=anchor(b);if (!start || !end) return chord();
        const path=walk(start,end);if (!path) return chord();
        const raw=[start.point,...path.map(id=>xyz[id]),end.point],rawNormals=[start.normal,...path.map(id=>normal[id]),end.normal];
        // A single corner-rounding pass is projected back to the same group.
        // The small local search cannot jump to the opposite hemisphere.
        const softened=raw.map((p,i)=>i===0 || i===raw.length-1 ? p : p.map((v,k)=>(raw[i-1][k]+2*v+raw[i+1][k])/4));
        const lengths=[0];for (let i=1;i<softened.length;i++) lengths.push(lengths[i-1]+distance(softened[i-1],softened[i]));
        const total=lengths.at(-1),samples=Math.min(maxSamples,Math.max(4,Math.ceil(total/.022)+1));
        if (!(total>0)) return chord();
        const output=[a.point];let segment=1;
        for (let i=1;i<samples-1;i++) {
            const target=total*i/(samples-1);
            while (segment<lengths.length-1 && lengths[segment]<target) segment++;
            const t=(target-lengths[segment-1])/Math.max(1e-12,lengths[segment]-lengths[segment-1]);
            const p=mix(softened[segment-1],softened[segment],t),n=unit(mix(rawNormals[segment-1],rawNormals[segment],t));
            const hit=nearest(p,groups[a.id],n,.08);if (!hit) return chord();
            output.push(hit.point);
        }
        output.push(b.point);stats.surfaceRoutes++;return arc(output,'surface');
    }
    function reversed(path) {
        const n=path.t.length,points=new Float64Array(path.points.length),t=new Float32Array(n);
        for (let i=0;i<n;i++) {points.set(path.points.subarray((n-i-1)*3,(n-i)*3),i*3);t[i]=1-path.t[n-i-1];}
        return {points,t,kind:path.kind};
    }
    function route(from,to) {
        let a=endpoint(from),b=endpoint(to);const flip=a.id>=0 && b.id>=0 && a.id>b.id;
        if (flip) [a,b]=[b,a];
        const id=a.id>=0 && b.id>=0 ? a.id*sourcePoints.length+b.id : null;
        let result=id===null ? null : cache.get(id);
        if (result) {stats.cacheHits++;cache.delete(id);cache.set(id,result);}
        else {
            result=calculate(a,b);
            if (id!==null && maxCache) {
                while (cache.size>=maxCache) {const first=cache.keys().next().value,old=cache.get(first);stats.cacheBytes-=old.points.byteLength+old.t.byteLength;cache.delete(first);}
                cache.set(id,result);stats.cacheBytes+=result.points.byteLength+result.t.byteLength;stats.cacheEntries=cache.size;
            }
        }
        return flip ? reversed(result) : result;
    }
    let contours;
    return {route,path:route,stats,get contours(){return contours??=prepareCortexContours(lod);},
        clear(){cache.clear();anchors.clear();contours=undefined;stats.cacheEntries=stats.cacheBytes=0;}};
}

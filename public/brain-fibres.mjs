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

// A planar fixture has no curvature field to trace. Preserve a simple explicit
// fallback for that geometry, including the production framebuffer probes.
function planarFixtureContours(input,options={}) {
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


// A guide is immutable for a renderer's lifetime. Retaining one bounded set of
// whole strands lets both density profiles share the expensive preparation;
// the WeakMap releases it with the MRI guide after a renderer is disposed.
const contourCache=new WeakMap();

// Nearest-triangle projection alone preserves every low-LOD facet kink. A few
// local fairing passes soften those kinks while keeping a strict distance from
// the guide samples. The guide is invisible, so this small bounded freedom produces
// smooth wires without inventing a filled surface or changing source endpoints.
function fairCurve(points,{closed=false,maxOffset=.004,passes=3}={}) {
    const count=points.length-(closed?1:0),reference=points.slice(0,count).map(p=>p.slice());
    let result=reference.map(p=>p.slice());
    for (let pass=0;pass<passes;pass++) {
        const next=result.map((p,i)=>{
            if (!closed && (i===0 || i===count-1)) return p;
            const a=result[(i+count-1)%count],b=result[(i+1)%count];
            const q=p.map((v,axis)=>.5*v+.25*(a[axis]+b[axis]));
            const offset=q.map((v,axis)=>v-reference[i][axis]),length=Math.hypot(...offset);
            if (length>maxOffset) return reference[i].map((v,axis)=>v+offset[axis]*maxOffset/length);
            return q;
        });
        result=next;
    }
    if (closed) result.push(result[0].slice());
    return result;
}

function foldedStrands(lod,vertices,indices,count) {
    const adjacent=Array.from({length:count},()=>new Set()),used=new Set();
    for (let at=0;at<indices.length;at+=3) {
        const a=indices[at],b=indices[at+1],c=indices[at+2];
        adjacent[a].add(b).add(c);adjacent[b].add(a).add(c);adjacent[c].add(a).add(b);
        used.add(a).add(b).add(c);
    }
    let field=Float64Array.from({length:count},(_,i)=>vertices[i*9+8]);
    const weights=adjacent.map((ids,i)=>[...ids].map(j=>[j,1/Math.max(.003,
        Math.hypot(vertices[i*9]-vertices[j*9],vertices[i*9+1]-vertices[j*9+1],vertices[i*9+2]-vertices[j*9+2]))]));
    // The signed local curvature is already registered to the MRI source.
    // Remove only its mesh-scale variation: no global plane, coordinate noise
    // or artificial wave is used to choose the direction of a visible fibre.
    for (let pass=0;pass<4;pass++) {
        const next=new Float64Array(count);
        for (const i of used) {
            let sum=0,total=0;
            for (const [j,w] of weights[i]) {sum+=field[j]*w;total+=w;}
            next[i]=total ? .55*field[i]+.45*sum/total : field[i];
        }
        field=next;
    }
    let low=Infinity,high=-Infinity;
    for (const id of used) {low=Math.min(low,field[id]);high=Math.max(high,field[id]);}
    if (high-low<.04) return null;
    const xyz=id=>[vertices[id*9],vertices[id*9+1],vertices[id*9+2]];
    const levels=[-.26,.08].filter(level=>level>low && level<high);
    if (!levels.length) levels.push((low+high)*.5);
    const strands=[];
    let cachedSegments=0;
    for (let family=0;family<levels.length;family++) {
        const level=levels[family],byEdge=new Map(),nodes=[],segments=[];
        function crossing(a,b) {
            if (a>b) [a,b]=[b,a];
            // Edge identity, rather than rounded positions, stitches the two
            // adjacent triangles. Separate components never get connected.
            const id=a*count+b;
            let index=byEdge.get(id);
            if (index===undefined) {
                const t=(level-field[a])/(field[b]-field[a]),point=mix(xyz(a),xyz(b),t);
                const normal=unit([0,1,2].map(axis=>vertices[a*9+3+axis]*(1-t)+vertices[b*9+3+axis]*t));
                index=nodes.length;byEdge.set(id,index);
                nodes.push({point,normal,cavity:vertices[a*9+8]*(1-t)+vertices[b*9+8]*t,segments:[]});
            }
            return index;
        }
        for (let face=0;face<indices.length;face+=3) {
            const ids=[indices[face],indices[face+1],indices[face+2]],hits=[];
            for (let edge=0;edge<3;edge++) {
                const a=ids[edge],b=ids[(edge+1)%3];
                if ((field[a]<level)!==(field[b]<level)) hits.push(crossing(a,b));
            }
            if (hits.length!==2 || hits[0]===hits[1] || distance(nodes[hits[0]].point,nodes[hits[1]].point)<1e-9) continue;
            const index=segments.length;segments.push({ends:hits,face});
            for (const id of hits) nodes[id].segments.push(index);
        }
        const visited=new Uint8Array(segments.length);
        function trace(first,start) {
            const ids=[start],faces=[];let edge=first,current=start,closed=false;
            for (let step=0;step<segments.length;step++) {
                if (visited[edge]) break;
                visited[edge]=1;const segment=segments[edge];
                const next=segment.ends[0]===current ? segment.ends[1] : segment.ends[0];
                faces.push(segment.face);ids.push(next);
                if (next===start) {closed=true;break;}
                if (nodes[next].segments.length!==2) break;
                const candidate=nodes[next].segments.find(id=>!visited[id]);
                if (candidate===undefined) break;
                current=next;edge=candidate;
            }
            if (ids.length<4) return;
            const points=ids.map(id=>nodes[id]),lengths=[0];
            for (let i=1;i<points.length;i++) lengths.push(lengths[i-1]+distance(points[i-1].point,points[i].point));
            const length=lengths.at(-1);
            // Tiny curvature islands add visual dust, not a readable fold.
            // Keep the continuous sulcal/gyral strands that describe the form.
            if (length<.14) return;
            const samples=Math.max(closed?8:4,Math.ceil(length/.018));
            if (samples>12000) return; // A pathological contour cannot monopolize a profile.
            const guide=[],normals=[],cavities=[],segmentsCount=points.length-1;
            let segment=0;
            for (let i=0;i<samples+(closed?0:1);i++) {
                const target=length*i/samples;
                while (segment<segmentsCount-1 && lengths[segment+1]<target) segment++;
                const a=points[segment],b=points[segment+1],span=lengths[segment+1]-lengths[segment];
                const t=(target-lengths[segment])/Math.max(1e-12,span);
                // Uniform samples of the stitched contour remain on its exact
                // triangle. Remove the mesh's short/long-edge parameter bias
                // before making the smooth curve, not after it.
                guide.push(mix(a.point,b.point,t));
                normals.push(unit(mix(a.normal,b.normal,t)));
                cavities.push(a.cavity*(1-t)+b.cavity*t);
            }
            if (closed) {guide.push(guide[0].slice());normals.push(normals[0].slice());cavities.push(cavities[0]);}
            const softened=fairCurve(guide,{closed,maxOffset:.006,passes:4}),unique=softened.length-(closed?1:0);
            const tangent=at=>{
                const before=closed?(at+unique-1)%unique:Math.max(0,at-1),after=closed?(at+1)%unique:Math.min(unique-1,at+1);
                return softened[after].map((v,axis)=>(v-softened[before][axis])*.5);
            };
            const tangents=Array.from({length:unique},(_,i)=>tangent(i)),packed=[];
            // Every knot shares its tangent with both adjacent cubic spans.
            // Retaining that C1 curve (rather than projecting every new sample
            // back to a polygon) avoids reintroducing the guide's facet kinks.
            for (let at=0;at<softened.length-1;at++) {
                const a=softened[at],b=softened[at+1],ta=tangents[at],tb=tangents[(at+1)%unique];
                const span=distance(a,b),turn=Math.acos(Math.max(-1,Math.min(1,dot(unit(ta),unit(tb)))));
                const subdivisions=Math.min(10,Math.max(2,Math.ceil(span/.011),Math.ceil(turn/.18)));
                if (packed.length/9+subdivisions>32768) return;
                for (let step=0;step<subdivisions;step++) {
                    const t=step/subdivisions,t2=t*t,t3=t2*t;
                    const p=a.map((value,axis)=>(2*t3-3*t2+1)*value+(t3-2*t2+t)*ta[axis]+
                        (-2*t3+3*t2)*b[axis]+(t3-t2)*tb[axis]);
                    const n=unit(mix(normals[at],normals[at+1],t)),cavity=cavities[at]*(1-t)+cavities[at+1]*t;
                    packed.push(...p,...n,0,0,cavity);
                }
            }
            if (closed) packed.push(...packed.slice(0,9));
            else packed.push(...softened.at(-1),...normals.at(-1),0,0,cavities.at(-1));
            const displaySegments=packed.length/9-1;
            if (cachedSegments+displaySegments>180000) return;
            cachedSegments+=displaySegments;
            const centre=[0,0,0];
            for (const {point} of points) for (let axis=0;axis<3;axis++) centre[axis]+=point[axis]/points.length;
            const firstVertex=indices[faces[0]],group=lod.groups?.find(range=>{
                const start=range.vertexStart??range.start;return firstVertex>=start && firstVertex<start+range.count;
            })?.id??null;
            strands.push({vertices:new Float32Array(packed),
                closed,length,family,group,centre,segments:displaySegments});
        }
        // Open boundaries first, then closed loops. Known small-component
        // nonmanifold edges end a strand instead of fabricating a continuation.
        for (let node=0;node<nodes.length;node++) if (nodes[node].segments.length!==2)
            for (const edge of nodes[node].segments) if (!visited[edge]) trace(edge,node);
        for (let edge=0;edge<segments.length;edge++) if (!visited[edge]) trace(edge,segments[edge].ends[0]);
    }
    if (!strands.length) return null;
    // Round-robin spatial buckets retain large folds across the entire brain,
    // rather than spending the compact budget on one hemisphere first.
    const buckets=new Map();
    for (const strand of strands) {
        const cell=strand.centre.map(v=>Math.floor((v+2)*3)).join(',')+':'+strand.family;
        if (!buckets.has(cell)) buckets.set(cell,[]);buckets.get(cell).push(strand);
    }
    const cells=[...buckets].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,queue])=>{
        queue.sort((a,b)=>b.length-a.length);
        return {key,queue,centre:queue[0].centre,nearest:Infinity};
    });
    // Every prefix must cover both hemispheres and both depth layers. A simple
    // lexical grid traversal would exhaust a mobile budget on the left first.
    // Farthest-first ordering is wholly determined by the source geometry.
    const queues=[];
    let selected=cells.reduce((best,cell)=>!best || cell.queue[0].length>best.queue[0].length ? cell : best,null);
    while (selected) {
        queues.push(selected.queue);selected.used=true;
        let next=null;
        for (const cell of cells) if (!cell.used) {
            cell.nearest=Math.min(cell.nearest,distance(cell.centre,selected.centre));
            if (!next || cell.nearest>next.nearest) next=cell;
        }
        selected=next;
    }
    const ordered=[];
    for (let pass=0;pass<strands.length;pass++) {
        let added=0;for (const queue of queues) if (queue[pass]) {ordered.push(queue[pass]);added++;}
        if (!added) break;
    }
    return ordered;
}

/** Continuous, rounded folds derived from the MRI guide's signed curvature.
 *  These are display strands, not activity or reconstructed neural tracts.
 *  Every density/budget profile retains complete strands. Packed stride stays
 *  9: position.xyz, normal.xyz, 0, 0, cavity; consecutive pairs are GL.LINES.
 */
export function prepareCortexContours(input,options={}) {
    const {lod,vertices,indices,count}=checkedLOD(input),compact=Boolean(options.compact);
    const maxSegments=bounded(options.maxSegments,compact?15000:24000,16,32768,'contour');
    let strands=contourCache.get(lod);
    if (strands===undefined) {strands=foldedStrands(lod,vertices,indices,count);contourCache.set(lod,strands);}
    if (!strands) return {...planarFixtureContours(lod,options),method:'planar-fixture',curveCount:0,curves:[]};
    const output=[],curves=[];
    const budget=Math.min(maxSegments,compact?15000:32768);
    for (let id=0;id<strands.length;id++) {
        const strand=strands[id];
        if (output.length/18+strand.segments>budget) break;
        const start=output.length/18;
        for (let at=0;at<strand.vertices.length-9;at+=9) output.push(...strand.vertices.subarray(at,at+18));
        curves.push({id,start,count:strand.segments,closed:strand.closed,family:strand.family,group:strand.group});
    }
    return {vertices:new Float32Array(output),stride:9,segmentCount:output.length/18,
        planeCount:0,method:'curvature',curveCount:curves.length,curves};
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
    const maxSamples=bounded(options.maxSamples,32,4,MAX_SAMPLES,'sample');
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
        const total=lengths.at(-1),samples=Math.min(maxSamples,Math.max(6,Math.ceil(total/.013)+1));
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
        output.push(b.point);stats.surfaceRoutes++;return arc(fairCurve(output),'surface');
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

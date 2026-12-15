// Compact, display-only MRI cortex. Original activity vertices never enter this
// decoder or acquire new neighbours. See brain.cortex.json for source provenance.
const POINT_SOURCE='a25b5599d59890b38cda38acf14e20cdb2ad9fbe917efbd1ad456749dfd6e214';

export function decodeCortexGeometry(metadata,buffer) {
    if (metadata?.version!==1 || metadata.sourceSha256!==POINT_SOURCE ||
        metadata.byteOrder!=='little' || metadata.vertexStride!==10 ||
        !(buffer instanceof ArrayBuffer) || !buffer.byteLength || buffer.byteLength>4000000 ||
        !['positionScale','normalScale','cavityScale'].every(key=>Number.isFinite(metadata[key])) ||
        Math.abs(metadata.positionScale-2/32767)>1e-12 ||
        Math.abs(metadata.normalScale-1/127)>1e-12 || Math.abs(metadata.cavityScale-1/127)>1e-12) {
        throw new TypeError('Invalid cortex asset contract');
    }
    const data=new DataView(buffer), ranges=[];
    const detail={};
    for (const name of ['high','low']) {
        const lod=metadata.lods?.[name];
        if (!lod || !['vertexOffset','vertexCount','indexOffset','indexCount'].every(key=>Number.isSafeInteger(lod[key]) && lod[key]>=0) ||
            !lod.vertexCount || lod.vertexCount>65535 || !lod.indexCount || lod.indexCount>420000 || lod.indexCount%3 ||
            lod.vertexOffset+lod.vertexCount*10>buffer.byteLength || lod.indexOffset+lod.indexCount*2>buffer.byteLength) {
            throw new RangeError('Cortex LOD exceeds its bounded buffers');
        }
        for (const range of [[lod.vertexOffset,lod.vertexOffset+lod.vertexCount*10],[lod.indexOffset,lod.indexOffset+lod.indexCount*2]]) {
            if (ranges.some(([from,to])=>range[0]<to && range[1]>from)) throw new RangeError('Overlapping cortex buffers');
            ranges.push(range);
        }
        const vertices=new Float32Array(lod.vertexCount*9);
        for (let i=0;i<lod.vertexCount;i++) {
            const at=lod.vertexOffset+i*10,out=i*9;
            for (let axis=0;axis<3;axis++) vertices[out+axis]=data.getInt16(at+axis*2,true)*metadata.positionScale;
            const n=[0,1,2].map(axis=>data.getInt8(at+6+axis)*metadata.normalScale);
            const length=Math.hypot(...n);
            if (length<.5 || length>1.5) throw new RangeError('Invalid cortex surface normal');
            for (let axis=0;axis<3;axis++) vertices[out+3+axis]=n[axis]/length;
            vertices[out+8]=data.getInt8(at+9)*metadata.cavityScale;
        }
        const indices=new Uint16Array(lod.indexCount);
        for (let i=0;i<indices.length;i++) {
            const value=data.getUint16(lod.indexOffset+i*2,true);
            if (value>=lod.vertexCount) throw new RangeError('Cortex triangle outside vertex buffer');
            indices[i]=value;
        }
        const groups=[];
        let nextVertex=0;
        if (lod.groups!==undefined) {
            if (!Array.isArray(lod.groups) || !lod.groups.length || lod.groups.length>256) throw new RangeError('Invalid cortex groups');
            for (const group of lod.groups) {
                const start=(group.vertexOffset-lod.vertexOffset)/10,count=group.vertexCount,id=group.id;
                if (![start,count,id].every(Number.isSafeInteger) || start!==nextVertex || count<=0 ||
                    start+count>lod.vertexCount || id<0 || id>255 || groups.some(other=>other.id===id)) {
                    throw new RangeError('Invalid cortex group bounds');
                }
                groups.push({id,start,vertexStart:start,count});nextVertex+=count;
            }
            if (nextVertex!==lod.vertexCount) throw new RangeError('Incomplete cortex groups');
        }
        detail[name]={vertices,indices,groups};
    }
    return detail;
}

export async function loadCortexGeometry(signal) {
    const options={credentials:'omit',referrerPolicy:'no-referrer',signal};
    const [description,data]=await Promise.all([
        fetch(new URL('./brain.cortex.json',import.meta.url),options),
        fetch(new URL('./brain.cortex.bin',import.meta.url),options)
    ]);
    if (!description.ok || !data.ok) throw new Error('Cortex assets unavailable');
    const [metadata,buffer]=await Promise.all([description.json(),data.arrayBuffer()]);
    if (signal?.aborted) throw new Error('Cortex request cancelled');
    if (globalThis.crypto?.subtle) {
        const digest=await crypto.subtle.digest('SHA-256',buffer);
        const hash=[...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('');
        if (hash!==metadata.binarySha256) throw new Error('Cortex asset digest differs');
    }
    return decodeCortexGeometry(metadata,buffer);
}

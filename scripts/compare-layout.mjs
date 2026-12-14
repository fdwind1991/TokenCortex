#!/usr/bin/env node
// Compare the stable UI images and geometry emitted by capture-layout.mjs.
// PNG decoding uses Node builtins; no image dependency enters the shipped app.
import { inflateSync } from 'node:zlib';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const pngSignature = Buffer.from([137,80,78,71,13,10,26,10]);
const paeth = (left,up,corner) => {
    const estimate = left+up-corner;
    const a = Math.abs(estimate-left), b = Math.abs(estimate-up), c = Math.abs(estimate-corner);
    return a<=b && a<=c ? left : b<=c ? up : corner;
};

export function decodePng(bytes) {
    if (!bytes.subarray(0,8).equals(pngSignature)) throw new Error('Invalid PNG signature.');
    let width, height, channels, alpha, palette, transparency;
    const compressed = [];
    for (let offset=8;offset+12<=bytes.length;) {
        const length = bytes.readUInt32BE(offset);
        const type = bytes.toString('ascii',offset+4,offset+8);
        if (offset+12+length>bytes.length) throw new Error('Truncated PNG chunk.');
        const data = bytes.subarray(offset+8,offset+8+length);
        if (type === 'IHDR') {
            if (length!==13 || data[8]!==8 || data[10]!==0 || data[11]!==0 || data[12]!==0) {
                throw new Error('Expected non-interlaced, 8-bit browser PNG.');
            }
            width = data.readUInt32BE(0); height = data.readUInt32BE(4);
            channels = {0:1,2:3,3:1,4:2,6:4}[data[9]];
            alpha = data[9];
            if (!width || !height || !channels || width*height>100_000_000) throw new Error('Unsupported PNG dimensions or color type.');
        } else if (type === 'IDAT') compressed.push(data);
        else if (type === 'PLTE') palette = data;
        else if (type === 'tRNS') transparency = data;
        else if (type === 'IEND') break;
        offset += length+12;
    }
    if (!width || !compressed.length) throw new Error('PNG has no image data.');
    const stride = width*channels;
    const data = inflateSync(Buffer.concat(compressed),{maxOutputLength:(stride+1)*height});
    if (data.length !== (stride+1)*height) throw new Error('Invalid PNG scanline length.');
    const decoded = Buffer.alloc(stride*height);
    for (let y=0;y<height;y++) {
        const filter = data[y*(stride+1)];
        if (filter>4) throw new Error('Unsupported PNG filter.');
        for (let x=0;x<stride;x++) {
            const index = y*stride+x;
            const left = x>=channels ? decoded[index-channels] : 0;
            const up = y ? decoded[index-stride] : 0;
            const corner = y && x>=channels ? decoded[index-stride-channels] : 0;
            const predictor = [0,left,up,Math.floor((left+up)/2),paeth(left,up,corner)][filter];
            decoded[index] = (data[y*(stride+1)+x+1]+predictor)&255;
        }
    }
    const rgba = Buffer.alloc(width*height*4);
    for (let i=0,j=0;i<decoded.length;i+=channels,j+=4) {
        if (alpha===3) {
            const key = decoded[i];
            if (!palette || key*3+2>=palette.length) throw new Error('PNG palette is missing a color.');
            palette.copy(rgba,j,key*3,key*3+3);
            rgba[j+3] = transparency?.[key] ?? 255;
        } else if (alpha===0 || alpha===4) {
            rgba[j] = rgba[j+1] = rgba[j+2] = decoded[i];
            rgba[j+3] = alpha===4 ? decoded[i+1] :
                transparency && decoded[i]===transparency.readUInt16BE(0) ? 0 : 255;
        } else {
            decoded.copy(rgba,j,i,i+3);
            rgba[j+3] = alpha===6 ? decoded[i+3] : transparency &&
                decoded[i]===transparency.readUInt16BE(0) && decoded[i+1]===transparency.readUInt16BE(2) &&
                decoded[i+2]===transparency.readUInt16BE(4) ? 0 : 255;
        }
    }
    return {width,height,rgba};
}

export function comparePixels(before, after) {
    if (before.width!==after.width || before.height!==after.height) return {
        equal:false,reason:'Image dimensions differ',before:{width:before.width,height:before.height},
        after:{width:after.width,height:after.height},
    };
    let changed = 0, minX=before.width, minY=before.height, maxX=-1, maxY=-1, maxChannelDelta=0;
    for (let i=0;i<before.rgba.length;i+=4) {
        let different = false;
        for (let channel=0;channel<4;channel++) {
            const delta = Math.abs(before.rgba[i+channel]-after.rgba[i+channel]);
            if (delta) different=true;
            maxChannelDelta=Math.max(maxChannelDelta,delta);
        }
        if (!different) continue;
        changed++;
        const pixel=i/4, x=pixel%before.width, y=Math.floor(pixel/before.width);
        minX=Math.min(minX,x); minY=Math.min(minY,y); maxX=Math.max(maxX,x); maxY=Math.max(maxY,y);
    }
    return {equal:changed===0,changedPixels:changed,totalPixels:before.width*before.height,
        changedFraction:changed/(before.width*before.height),maxChannelDelta,
        bounds:changed ? {x:minX,y:minY,width:maxX-minX+1,height:maxY-minY+1} : null};
}

function differences(before, after, path='', results=[]) {
    if (Object.is(before,after)) return results;
    if (before && after && typeof before==='object' && typeof after==='object') {
        for (const key of new Set([...Object.keys(before),...Object.keys(after)])) {
            differences(before[key],after[key],path ? path+'.'+key : key,results);
        }
    } else results.push({path,before:before ?? null,after:after ?? null});
    return results;
}

function comparableGeometry(capture, regionNames) {
    const geometry = capture.geometry;
    return {...geometry,regions:Object.fromEntries(regionNames.map(name=>[name,geometry.regions[name]]))};
}

async function imageIn(directory, name) {
    if (typeof name!=='string') throw new Error('Capture has no UI screenshot path.');
    const path = resolve(directory,name);
    if (relative(directory,path).startsWith('..')) throw new Error('Screenshot path leaves capture directory.');
    return decodePng(await readFile(path));
}

export async function compareLayouts(baseline, candidate, profiles) {
    baseline=resolve(baseline); candidate=resolve(candidate);
    const [before,after] = await Promise.all([baseline,candidate].map(async path=>
        JSON.parse(await readFile(join(path,'manifest.json'),'utf8'))));
    const included = capture => profiles ? profiles.includes(capture.profile) : capture.profile.startsWith('desktop-');
    const key = capture => capture.profile+'/'+capture.state;
    const selectedBefore=before.captures.filter(included), selectedAfter=after.captures.filter(included);
    if (!selectedBefore.length) throw new Error('No matching baseline captures.');
    const index = new Map(selectedAfter.map(capture=>[key(capture),capture]));
    if (index.size!==selectedAfter.length || new Set(selectedBefore.map(key)).size!==selectedBefore.length) {
        throw new Error('Capture manifest contains duplicate profile/state entries.');
    }
    const environmentKeys=['engine','browserVersion','platform','arch'];
    const environmentDifferences=differences(Object.fromEntries(environmentKeys.map(name=>[name,before[name]])),
        Object.fromEntries(environmentKeys.map(name=>[name,after[name]])));
    const report={schemaVersion:1,baseline,candidate,baselineCommit:before.sourceCommit,candidateCommit:after.sourceCommit,
        candidateTrackedChanges:after.trackedChanges,createdAt:new Date().toISOString(),
        policy:{pixels:'Exact decoded RGBA equality; no threshold or excluded rectangles.',
            geometry:'Exact shared-region, visible-control and document geometry; hidden mobile-only regions are outside the desktop baseline.',
            images:'UI captures hide dynamic canvases, wire/rank rendering and volatile build/scan labels. Canvas bounds remain compared.'},
        environmentDifferences,captures:[],missing:[],extra:[]};
    for (const old of selectedBefore) {
        const id=key(old), next=index.get(id);
        if (!next) { report.missing.push(id);continue; }
        index.delete(id);
        const result={profile:old.profile,state:old.state,baselineImage:old.ui,candidateImage:next.ui};
        try {
            if (old.routeError || next.routeError || old.javascriptErrors?.length || next.javascriptErrors?.length) {
                throw new Error('One of the selected captures contains a route or JavaScript error.');
            }
            const [a,b]=await Promise.all([imageIn(baseline,old.ui),imageIn(candidate,next.ui)]);
            result.pixels=comparePixels(a,b);
            const regionNames=Object.keys(old.geometry.regions);
            const changes=differences(comparableGeometry(old,regionNames),comparableGeometry(next,regionNames));
            result.geometry={equal:changes.length===0,differenceCount:changes.length,differences:changes.slice(0,200)};
            result.equal=result.pixels.equal && result.geometry.equal;
        } catch (error) { result.equal=false;result.error=error.message; }
        report.captures.push(result);
    }
    report.extra=[...index.keys()];
    report.summary={compared:report.captures.length,equal:report.captures.filter(item=>item.equal).length,
        pixelEqual:report.captures.filter(item=>item.pixels?.equal).length,
        geometryEqual:report.captures.filter(item=>item.geometry?.equal).length,
        mismatches:report.captures.filter(item=>!item.equal).map(item=>key(item)),
        missing:report.missing.length,extra:report.extra.length};
    report.status=!environmentDifferences.length && !report.missing.length && !report.extra.length &&
        report.summary.equal===report.captures.length ? 'equal' : 'different';
    return report;
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
    const {values}=parseArgs({options:{baseline:{type:'string'},candidate:{type:'string'},report:{type:'string'},
        profiles:{type:'string'},help:{type:'boolean',short:'h'}}});
    if (values.help) console.log('Usage: node scripts/compare-layout.mjs --baseline <directory> --candidate <directory> --report <json> [--profiles desktop-1280x800,desktop-1440x900]\nDefault: compare all desktop states using exact UI pixels and geometry. Exit 1 means different or incomplete evidence.');
    else {
        if (!values.baseline || !values.candidate || !values.report) throw new Error('--baseline, --candidate and --report are required.');
        const report=await compareLayouts(values.baseline,values.candidate,values.profiles?.split(','));
        await mkdir(dirname(resolve(values.report)),{recursive:true});
        await writeFile(values.report,JSON.stringify(report,null,2)+'\n');
        console.log(JSON.stringify({status:report.status,...report.summary,report:resolve(values.report)},null,2));
        if (report.status!=='equal') process.exitCode=1;
    }
}

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../public/codex-usage.js', import.meta.url), 'utf8');
const anatomy = source.match(/^    function cortexAnatomy\([\s\S]*?^    }/m)?.[0];
const buffers = source.match(/^            if \(baseChanged\) \{[\s\S]*?^            }/m)?.[0];
assert.ok(anatomy && buffers, 'Missing anatomy buffer setup');

const staticBuffers = new Function('base','home','focus','split','effort', `
    ${anatomy}
    const baseChanged=true, point=[0,0,0], end=[.1,0,0], triangles=[point], outline=[point,end], points=[point];
    const owner={project:'p',model:'m'};
    const coverage=home ? new Map([[point,owner],[end,split ? {project:'q',model:'n'} : owner]]) : undefined;
    if (home==='partial') coverage.delete(end);
    const anchors=new Map([['p',{routes:new Map([['m',{strength:1}]])}],['q',{routes:new Map([['n',{strength:.5}]])}]]);
    const colors=new Map([['p',[1,0,0,1]],['m',[0,1,0,1]],['q',[0,0,1,1]],['n',[0,1,1,1]]]);
    const effortInk=effort && new Map([[point,[1,0,1,1]]]);
    const lastLayout={focus,physical:{coverage,anchors},colors,effortInk:effortInk || undefined};
    const lastLayoutBefore=null;
    const noChart=[0,0,0], slots=()=>[0,0];
    let staticVertices, staticPoints;
    ${buffers}
    return [staticVertices.slice(0,21),staticVertices.slice(21,42),staticPoints,staticVertices.slice(42,63)];
`);

test('static faces, outlines and unmeasured points have quiet neutral ink in both themes', () => {
    for (const base of [[.23,.25,.27,1],[.81,.82,.83,1]]) {
        const [face,line,point] = staticBuffers(base);
        for (const vertex of [face,line,point]) {
            assert.deepEqual([...vertex.slice(3,6)],base.slice(0,3).map(Math.fround));
            assert.deepEqual(vertex.slice(3,7),vertex.slice(7,11));
            assert.equal(vertex[11],-1.125);
        }
        assert.ok(face[6]>0 && face[6]<.015);
        assert.ok(line[6]>face[6] && line[6]<.11);
        assert.ok(point[6]>line[6] && point[6]<.17);
    }
});

test('hover subdues inactive anatomy while faces remain neutral and soft backdrop light still draws', () => {
    const fade = source.match(/float traceFade=(.*?);/)?.[1];
    const apply = source.match(/alpha\*=attention\*(.*?traceShade.*?);/)?.[1];
    assert.ok(fade && apply,'The shader must apply separate fade to inactive anatomy');
    const opacity = new Function('anatomy','lit','traceShade','morph','yearMix','assembly', `
        const max=Math.max, traceFade=${fade};
        return ${apply};
    `);
    const assembly = {x:0};
    assert.equal(opacity(true,0,0,0,0,assembly),1);
    assert.ok(opacity(true,0,1,0,0,assembly)<.25);
    assert.equal(opacity(false,1,1,0,0,assembly),1);
    assert.equal(opacity(true,0,1,0,0,{x:1}),1);
    const facets = source.match(/if \(anatomy\) \{\s*if \(shape<\.5\) \{([\s\S]*?)\} else \{/)?.[1];
    assert.match(facets,/tint\s*=\s*tone\.rgb/);
    assert.doesNotMatch(facets,/field|surfaceLight/);
    assert.match(source,/gl\.uniform1f\(shape,4\);\s*gl\.drawArrays\(gl\.TRIANGLES,routeOffset,written\/stride\);/);
});

test('Home tints both ends of all lines even at pair boundaries and keeps the faces neutral',()=>{
    const base=[.7,.7,.7,1], neutral=base.slice(0,3).map(Math.fround);
    for (const focus of [0,1]) for (const split of [false,true]) {
        const [face,line,point,end]=staticBuffers(base,true,focus,split);
        const color=focus ? [0,1,0] : [1,0,0];
        assert.deepEqual([...face.slice(7,10)],neutral);
        assert.deepEqual([...line.slice(7,10)],color);
        assert.deepEqual([...end.slice(7,10)],split ? (focus ? [0,1,1] : [0,0,1]) : color);
        if (split) assert.ok(end[10]<line[10]);
        assert.deepEqual([...point.slice(7,10)],color);
        assert.ok(point[10]<.4 && point[10]>.2);
        assert.ok(line[10]<point[10]);
    }
});

test('a filtered boundary only lights the matching end, including its reasoning colour',()=>{
    const base=[.7,.7,.7,1];
    for (const focus of [0,1]) {
        const [face,line,point,end]=staticBuffers(base,'partial',focus,true,true);
        assert.deepEqual([...line.slice(7,10)],[1,0,1]);
        assert.deepEqual([...point.slice(7,10)],[1,0,1]);
        assert.deepEqual([...face.slice(7,10)],base.slice(0,3).map(Math.fround));
        assert.deepEqual([...end.slice(7,10)],base.slice(0,3).map(Math.fround));
        assert.ok(end[10]<.11);
    }
});

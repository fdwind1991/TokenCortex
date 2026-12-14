import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

// Evaluate the graph builder in isolation, with no network or DOM.
const source = readFileSync(new URL('../public/codex-usage.js', import.meta.url), 'utf8');
const start = source.indexOf('function curve(');
const end = source.indexOf('const reduced =', start);
assert.ok(start > 0 && end > start);
const curve = runInNewContext(source.slice(start,end)+';curve', {valid:Number.isFinite});

test('missing days keep their time coordinate and have no solid stroke or fill', () => {
    const chart = curve([10,0,null,5,10], 10);
    assert.deepEqual(Array.from(chart.points, p=>p.x), [0,160,480,640]);
    assert.match(chart.bridge,/^M160 180C.*480 90$/);
    assert.equal(chart.area.split('Z').length-1,2);
    assert.ok(!chart.line.includes('M160 ') && !chart.area.includes('M160 '));
    assert.ok(!chart.line.includes('NaN'));
});

test('a lone measured day remains selectable and generates no synthetic segments', () => {
    const chart = curve([null,0,null],1);
    assert.equal(chart.points.length,1);
    assert.equal(chart.points[0].x,320);
    assert.equal(chart.area+chart.line+chart.bridge,'');
    assert.ok(chart.markers);
    assert.equal(curve([null,null],1).points.length,0);
});

const hoursSource=source.match(/^        function recordedTrendHours\([\s\S]*?^        }/m)[0];
const hours=runInNewContext(hoursSource+';recordedTrendHours');
const agentDays=Array.from([
    {hours:19,codexHours:2.25,tokens:600},
    {hours:14,codexHours:0,tokens:240},
    {hours:8,tokens:100},
    {codexHours:4,tokens:null},
    {hours:-3,codexHours:-1},
    {hours:'2',codexHours:'3'}
],row=>({row}));

test('combined hours use observed Codex readings, including zero and days without tokens', () => {
    assert.deepEqual(Array.from(hours(agentDays,'all')),[2.25,0,null,4,null,null]);
});

test('single-source hours retain Codex readings and never assume hours from other sources', () => {
    assert.deepEqual(Array.from(hours(agentDays,'codex')),[19,14,8,null,null,null]);
    for (const source of ['claude','ollama']) {
        assert.deepEqual(Array.from(hours(agentDays,source)),[null,null,null,null,null,null]);
    }
});

const clockSource=source.match(/^    function playbackPosition\([\s\S]*?^    }/m)[0];
const position=runInNewContext(clockSource+';playbackPosition');

test('playback keeps constant velocity across the day boundary at every speed', () => {
    for (const duration of [775,1550,3100]) {
        let cursor=0;
        for (let i=1;i<=200;i++) {
            const frame=position(cursor,duration/100,duration,3);
            assert.ok(Math.abs(frame.cursor-i/100)<1e-10);
            assert.equal(frame.sample,Math.round(frame.cursor));
            assert.equal(frame.segment+frame.phase,frame.cursor);
            assert.ok(frame.phase>=0 && frame.phase<1);
            cursor=frame.cursor;
        }
    }
});

test('a change in speed preserves the playhead, long frames stop at the exact end', () => {
    const start=position(2,620,1550,5);
    assert.equal(start.cursor,2.4);
    assert.equal(position(start.cursor,0,775,5).cursor,start.cursor);
    const resumed=position(start.cursor,387.5,775,5);
    assert.equal(resumed.cursor,2.9);
    assert.equal(resumed.sample,3);
    const last=position(resumed.cursor,10000,775,5);
    assert.deepEqual([last.cursor,last.segment,last.sample,last.phase],[5,5,5,0]);
});

test('a missing day is a real stop in the observation sequence, never a made-up value', () => {
    const values=[120,null,0,380];
    const observations=[0,0.6,1,1.4,1.9,2,2.6].map(t=>values[position(0,t*1550,1550,3).sample]);
    assert.deepEqual(observations,[120,null,null,null,0,0,380]);
});

test('natural completion keeps the final WebGL phase until the measured scene takes over', () => {
    const calls=[];
    const context={
        playback:{at:0,frame:7,cursor:1.9,segment:1,primed:true},
        playbackDuration:()=>1000,
        selected:2,windowStart:0,dayMs:1,period:[{stamp:0},{stamp:1},{stamp:2}],
        visible:()=>true, motion:()=>true,
        view:'brain', brain:{seek:phase=>calls.push(phase)},
        prepareSegment:()=>{},cancelAnimationFrame:()=>{},
        setPlaying:()=>{},dialog:{classList:{remove:()=>{}}},
        xAt:index=>index,positionCursor:index=>calls.push('cursor '+index),
        projection:'last day',loadScene:scene=>calls.push(scene)
    };
    const start=source.indexOf('        function pausePlayback()');
    const end=source.indexOf('        showRate();',start);
    assert.ok(start>0 && end>start);
    runInNewContext(clockSource+source.slice(start,end)+';playFrame(125)',context);
    assert.deepEqual(calls,[1,'last day','cursor 2']);
    assert.equal(context.playback,null);
});

test('playback and speed flank the timeline in keyboard order, with one metric picker below', () => {
    const html = readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
    const transport = html.slice(html.indexOf('<div class="usage-track">'),html.indexOf('<div class="tool-metrics"'));
    assert.match(transport,/data-play\b[\s\S]*data-trend-scrubber\b[\s\S]*data-speed\b/);
    assert.doesNotMatch(html,/data-trend-unit\b/);
    assert.doesNotMatch(transport,/data-metric=|data-codex-hours/);
    const metrics = html.slice(html.indexOf('data-usage-metrics'));
    for (const key of ['tokens','hours','turns']) {
        assert.equal(metrics.split('data-metric="'+key+'"').length,2);
    }
});

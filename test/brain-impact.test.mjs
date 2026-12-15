import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createBrainImpactField} from '../public/brain-impact.mjs';

const source=readFileSync(new URL('../public/codex-usage.js',import.meta.url),'utf8');
const existing=name=>{
    const fn=source.match(new RegExp('^    function '+name+'\\([\\s\\S]*?^    }','m'));
    assert.ok(fn,'The original pulse function must remain available: '+name);
    return fn[0];
};
const {makePulse,arrival}=runInNewContext(['cortexPulse','waveArrival'].map(existing).join('\n')+
    '\n({makePulse:cortexPulse,arrival:waveArrival})');
const sample=(overrides={})=>({id:3,point:[.12,-.23,.34],color:[.24,.68,.91],
    clock:.31,arrival:arrival(0,0,1),strength:.42,...overrides});
const near=(actual,expected)=>{
    assert.equal(actual.length,expected.length);
    actual.forEach((value,i)=>assert.ok(Math.abs(value-expected[i])<1e-6,
        'Value '+i+' differs: '+value+' / '+expected[i]));
};
function active(field) {
    const result=[];
    for (let at=0;at<field.colors.length;at+=4) if (field.colors[at+3]>0) {
        result.push({position:[...field.positions.slice(at,at+4)],color:[...field.colors.slice(at,at+4)]});
    }
    assert.equal(result.length,field.count);
    return result;
}

test('impacts begin at the incoming contact and expire before release without a second clock',()=>{
    const field=createBrainImpactField(),landing=arrival(0,0,1);
    assert.equal(landing,.272);
    for (const [clock,visible] of [[landing-.001,false],[landing,true],[landing+.04,true],
        [landing+.219,true],[landing+.221,false],[arrival(1,0,1),false],[-.2,false],[1,false]]) {
        field.clear();field.add(sample({clock,arrival:landing}));
        assert.equal(field.count,Number(visible),'Clock '+clock+' must only show an existing incoming arrival');
        if (visible) near(active(field)[0].position,[.12,-.23,.34,clock-landing]);
    }
    // Test the exact upper boundary without decimal-subtraction rounding.
    field.clear();field.add(sample({clock:.22,arrival:0}));
    assert.equal(field.count,0);
});

test('impact buffers preserve original position, route colour and measured strength',()=>{
    const field=createBrainImpactField(),input=sample(),before=JSON.stringify(input);
    assert.ok(field.positions instanceof Float32Array && field.colors instanceof Float32Array);
    assert.equal(field.positions.length,16);assert.equal(field.colors.length,16);
    field.add(input);
    assert.equal(JSON.stringify(input),before,'Display packing must not mutate source activity');
    const event=active(field)[0];
    near(event.position,[...input.point,input.clock-input.arrival]);
    near(event.color,[...input.color,input.strength]);
    input.point[0]=99;input.color[0]=99;
    near(active(field)[0].position,event.position);
    near(active(field)[0].color,event.color);
    const positions=field.positions,colors=field.colors;
    field.clear();
    assert.equal(field.count,0);assert.equal(active(field).length,0);
    assert.equal(field.positions,positions);assert.equal(field.colors,colors);
    field.add(sample({id:8,point:[-.1,.2,-.3],strength:.0002}));
    assert.equal(field.positions,positions);assert.equal(field.colors,colors);
    near(active(field)[0].color,[.24,.68,.91,.0002]);
});

test('the four-slot budget selects actual stronger contacts and combines the same arrival once',()=>{
    const field=createBrainImpactField();
    for (const id of [0,5,2,4,1,3]) field.add(sample({id,point:[id/10,0,0],strength:(id+1)/10}));
    assert.equal(field.count,4);
    near(active(field).map(item=>item.color[3]).sort((a,b)=>a-b),[.3,.4,.5,.6]);
    field.clear();
    field.add(sample({strength:.2}));field.add(sample({strength:.35}));
    assert.equal(field.count,1,'One contact arrival must not become two independent events');
    near(active(field)[0].color,[.24,.68,.91,.55]);
    field.add(sample({id:9,point:[-.3,.2,.1],strength:.15}));
    assert.equal(field.count,2,'Distinct original contacts retain separate positions');
    near(active(field).map(item=>item.color[3]).sort((a,b)=>a-b),[.15,.55]);
});

test('invalid or inactive arrivals cannot poison GPU values or retain obsolete activity',()=>{
    const field=createBrainImpactField();field.add(sample());
    const before={positions:[...field.positions],colors:[...field.colors],count:field.count};
    for (const change of [{strength:0},{strength:-.1},{strength:NaN},{strength:Infinity},
        {clock:NaN},{clock:Infinity},{arrival:NaN},{point:[0,NaN,0]},{point:[0,0]},
        {color:[0,Infinity,0]},{color:[0,0]}]) {
        try {field.add(sample(change));}
        catch(error) {assert.ok(error instanceof TypeError || error instanceof RangeError);}
        assert.deepEqual({positions:[...field.positions],colors:[...field.colors],count:field.count},before);
    }
    field.clear();
    field.add(sample({clock:arrival(1,0,1)}));
    assert.equal(field.count,0);
    assert.ok([...field.positions,...field.colors].every(Number.isFinite));
    assert.equal(active(field).length,0,'The previous selected contact must not linger after clearing');
});

test('sampling existing pulse tours at different frame rates yields identical impact fields',()=>{
    const run=hz=>{
        const lanes=[0,1,2].map(i=>makePulse({tour:[i,i+3,i+6],power:.2+i*.3},i));
        const field=createBrainImpactField(),common=[];
        for (let frame=0;frame<=hz*8;frame++) {
            const seconds=frame/hz;field.clear();
            for (const lane of lanes) {
                lane.step(seconds);
                const snapshot={id:lane.id,previous:lane.previous,turn:lane.turn,clock:lane.clock,
                    travel:lane.travel,mix:lane.mix,reveal:lane.reveal};
                field.add(sample({id:lane.id,point:[lane.id/10,0,0],clock:lane.clock,strength:.3}));
                assert.deepEqual({id:lane.id,previous:lane.previous,turn:lane.turn,clock:lane.clock,
                    travel:lane.travel,mix:lane.mix,reveal:lane.reveal},snapshot);
            }
            if (frame%(hz/10)===0) common.push(active(field));
        }
        assert.ok(common.some(frame=>frame.length>0),'The real tour must include observed impacts');
        assert.ok(common.some(frame=>frame.length===0),'Impact light must also go completely idle');
        return common;
    };
    assert.deepEqual(run(30),run(60));
});

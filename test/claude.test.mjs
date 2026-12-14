import assert from 'node:assert/strict';
import test from 'node:test';
import { claudeCounter, claudeReadings } from '../lib/claude.mjs';

const TIME = new Date(2024,0,9,12).getTime();
const at = (seconds=0) => new Date(TIME+seconds*1000).toISOString();
const DAY = '2024-01-09';
function event({session='fixture-session', msg='fixture-message', req='fixture-request', model='claude-sonnet-4-5-20250929',
    usage, seconds=0, stop=null, extra={}}={}) {
    return {type:'assistant', sessionId:session, requestId:req, timestamp:at(seconds), cwd:'/fixture/private-project',
        message:{id:msg,role:'assistant',model,usage,stop_reason:stop,content:[{type:'text',text:'PRIVATE CONTENT'}]},...extra};
}
function chunk(records, incomplete=false) {
    const reducer=claudeCounter();
    for (const row of records) reducer.recorded(row);
    return reducer.finish(incomplete);
}
function rowOf(result) {
    assert.equal(result.readings.length,1);
    return result.readings[0].days.get(DAY);
}

test('supports additive cache reads and creation with independent, sanitized family vectors',()=>{
    const result=claudeReadings([chunk([
        event({msg:'first',req:'first-request', model:'claude-opus-4-6', stop:'end_turn',
            usage:{input_tokens:4,output_tokens:3,cache_creation_input_tokens:20,cache_read_input_tokens:12,
                cache_creation:{ephemeral_5m_input_tokens:20}}}),
        event({msg:'second',req:'second-request', model:'claude-3-7-sonnet-latest',seconds:1,
            usage:{input_tokens:5,output_tokens:7,cache_creation:{ephemeral_5m_input_tokens:2,ephemeral_1h_input_tokens:3}}}),
    ])]);
    assert.deepEqual(rowOf(result),{tokens:56, ms:null, turns:null,
        models:new Map([['claude-opus',[4,12,3,0,20,0]],['claude-sonnet',[5,0,7,0,5,0]]])});
    assert.equal(result.readings[0].tokenTotal,56);
    assert.equal(result.readings[0].elapsedMs,null);
    assert.equal(result.readings[0].role,'other');
    assert.match(result.readings[0].id,/^[a-f0-9]{64}$/);
    assert.match(result.readings[0].folder,/^[a-f0-9]{64}$/);
    assert.equal(result.partial,false);
});

test('deduplicates message, request-only chunks and repeated forks using cumulative usage',()=>{
    const input={input_tokens:20,cache_creation_input_tokens:5,cache_read_input_tokens:8};
    const first=event({usage:{...input,output_tokens:1}});
    const advanced=event({seconds:1,msg:undefined,usage:{output_tokens:10}});
    delete advanced.message.id;
    const final=event({seconds:2,stop:'tool_use',usage:{output_tokens:12}});
    const fork={...final,sessionId:'different-replay',isSidechain:true};
    const result=claudeReadings([chunk([first,first,advanced]),chunk([final,fork]),chunk([final])]);
    assert.deepEqual(rowOf(result).models,new Map([['claude-sonnet',[20,8,12,0,5,0]]]));
    assert.equal(result.readings[0].tokenTotal,45);
    assert.equal(result.readings[0].last,TIME+2000);
    assert.equal(result.partial,false);
});

test('a later cumulative output-only update advances output and preserves proven input',()=>{
    const result=claudeReadings([chunk([
        event({usage:{input_tokens:8,cache_read_input_tokens:2,output_tokens:2}}),
        event({seconds:1,usage:{output_tokens:9}}),
    ])]);
    assert.deepEqual(rowOf(result).models.get('claude-sonnet'),[8,2,9,0,0,0]);
    assert.equal(result.partial,false);
});

test('an ambiguous request-only record is withheld without collapsing different explicit messages',()=>{
    const requestOnly=event({usage:{input_tokens:77,output_tokens:11}});
    delete requestOnly.message.id;
    const result=claudeReadings([chunk([requestOnly]),chunk([
        event({msg:'m1',usage:{input_tokens:1,output_tokens:2}}),
        event({msg:'m2',seconds:1,usage:{input_tokens:3,output_tokens:4}}),
    ])]);
    assert.equal(rowOf(result).tokens,10);
    assert.equal(result.partial,true);
});

test('keeps measured zero distinct from empty usage and never interpolates elapsed time',()=>{
    const zero=claudeReadings([chunk([event({usage:{input_tokens:0,output_tokens:0}})])]);
    assert.deepEqual(rowOf(zero),{tokens:0,ms:null,turns:null,models:new Map()});
    const empty=claudeReadings([chunk([
        event({usage:{}}), {type:'user',message:{content:'not inspected'}}, {type:'progress',time:100},
    ])]);
    assert.deepEqual(empty,{readings:[],partial:false});
    const incomplete=claudeReadings([chunk([event({usage:{output_tokens:12}})],true)]);
    assert.equal(rowOf(incomplete).tokens,12);
    assert.equal(incomplete.partial,true);
});

test('sanitizes all retained metadata, rejects missing identity evidence and buckets unfamiliar models',()=>{
    const known=event({model:'claude-haiku-4-5-20251001',usage:{input_tokens:5,output_tokens:5},
        extra:{agent_role:'private-role',git:{repository_url:'https://example.invalid/custom-private-origin'}}});
    const unrecognized=event({msg:'another',req:'another-request',model:'private-tuned-model',
        usage:{input_tokens:13,output_tokens:4}});
    const broken=event({msg:null,req:null,usage:{input_tokens:99,output_tokens:98}});
    const data=chunk([known,unrecognized,broken]);
    const result=claudeReadings([data]);
    assert.deepEqual(rowOf(result).models,new Map([['claude-haiku',[5,0,5,0,0,0]],['other',[13,0,4,0,0,0]]]));
    assert.equal(result.partial,true);
    const retained=JSON.stringify(data);
    for(const text of ['PRIVATE CONTENT','private-project','fixture-session','fixture-request','fixture-message',
        'private-role','private-tuned-model','custom-private-origin','claude-haiku-4-5-20251001']) {
        assert.ok(!retained.includes(text), text);
    }
});

test('marks incomplete terminal usage as partial and never normalizes impossible dates', () => {
    const result = claudeReadings([chunk([
        event({usage:{input_tokens:100,output_tokens:5}}),
        event({seconds:1,stop:'end_turn',usage:{input_tokens:100}}),
    ])]);
    assert.equal(result.partial,true);
    assert.equal(rowOf(result).tokens,105);
    const invalid = chunk([event({usage:{input_tokens:100,output_tokens:5},
        extra:{timestamp:'2026-02-30T12:00:00Z'}})]);
    assert.equal(invalid.partial,true);
    assert.deepEqual(invalid.records,[]);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { summarizeBatches, summarizeTools } from '../lib/tool-summary.mjs';

const hash = key => createHash('sha256').update(key).digest('hex');
const call = (key,day,name='Read',owner='session') =>
    ({id:hash(key),day,name,session:owner === null ? null : hash(owner)});

test('counts provider-wide observations once, on the earliest day across files', () => {
    const earliest = call('first','2026-03-10');
    const copy = call('first','2026-03-11','Read','fork');
    const later = call('second','2026-03-12','Read',null);
    const anotherTool = call('third','2026-03-12','Edit');
    function * chunks() {
        yield [copy,later];
        yield [earliest,earliest,anotherTool];
    }
    const result = summarizeTools(chunks(),'2026-03-13');
    assert.deepEqual(result,{
        totals:{Edit:1,Read:2},
        days:{'2026-03-10':{Read:1},'2026-03-12':{Edit:1,Read:1}},
        partial:false,
    });
    const output = JSON.stringify(result);
    for (const {id,session} of [earliest,copy,later,anotherTool]) {
        assert.ok(!output.includes(id));
        if (session) assert.ok(!output.includes(session));
    }
});

test('retains the all-time counts, with a sparse inclusive 365-day window', () => {
    const result = summarizeTools([[
        call('before-start','2024-02-29'),
        call('start','2024-03-01'),
        call('end','2025-02-28'),
        call('after-end','2025-03-01'),
    ]],'2025-02-28');
    assert.deepEqual(result,{
        totals:{Read:4},
        days:{'2024-03-01':{Read:1},'2025-02-28':{Read:1}},
        partial:false,
    });
});

test('quarantines conflicts and reports partial evidence', () => {
    const first = call('ambiguous','2026-01-03');
    const clash = call('ambiguous','2026-01-03','Patch');
    assert.deepEqual(summarizeTools([[first],[clash],[first]],'2026-01-04'),{
        totals:{},days:{},partial:true,
    });
    const badDate = call('invalid-day','2025-02-29');
    const unsafe = {...call('invalid-id','2026-01-03'),id:'unhashed'};
    const good = call('good','2026-01-03','Search');
    assert.deepEqual(summarizeTools([[badDate,unsafe,good]],'2026-01-04'),{
        totals:{Search:1},days:{'2026-01-03':{Search:1}},partial:true,
    });
    assert.equal(summarizeTools([[good]],'2026-01-04',true).partial,true);
});

test('refines generic MCP copies while preserving the original day and quarantining a different service', () => {
    const generic = call('mcp-call','2026-01-03','MCP');
    const service = call('mcp-call','2026-01-04','MCP · GitHub');
    const conflict = call('mcp-call','2026-01-04','MCP · Slack');
    const expected = {totals:{'MCP · GitHub':1},days:{'2026-01-03':{'MCP · GitHub':1}},partial:false};
    assert.deepEqual(summarizeTools([[generic],[service]],'2026-01-04'),expected);
    assert.deepEqual(summarizeTools([[service],[generic]],'2026-01-04'),expected);
    assert.deepEqual(summarizeTools([[generic],[service],[conflict],[generic]],'2026-01-04'),
        {totals:{},days:{},partial:true});
});

test('does not fabricate usage or days when evidence or a time anchor is unavailable', () => {
    assert.equal(summarizeTools([[]],'2026-01-04'),null);
    assert.deepEqual(summarizeTools([[call('tools-only','2026-01-04','Test')]],null),{
        totals:{Test:1},days:{},partial:true,
    });
});

test('processes separate and recursively split SHA groups without losing duplicates', () => {
    const row=(prefix,day,name='Read')=>({id:prefix.padEnd(64,'0'),day,name,session:null});
    const chunks = [
        [row('ab1','2026-03-10'),row('ab2','2026-03-11'),row('c01','2026-03-12','Edit')],
        [row('ab3','2026-03-13'),row('ab1','2026-01-02'),row('ab2','2026-03-11','Patch')],
        [row('ab2','2026-03-11'),{id:'malformed'}],
    ];
    function * stream() { yield* chunks; }
    assert.deepEqual(summarizeBatches(stream(),'2026-03-15',false,2),{
        totals:{Edit:1,Read:2},
        days:{'2026-01-02':{Read:1},'2026-03-12':{Edit:1},'2026-03-13':{Read:1}},
        partial:true,
    });
});

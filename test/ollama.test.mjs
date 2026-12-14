import test from 'node:test';
import assert from 'node:assert/strict';
import { dateKey } from '../lib/counters.mjs';
import { ollamaCounter, ollamaReadings } from '../lib/ollama.mjs';

const response = (overrides = {}) => ({
    created_at:'2026-03-10T12:15:07.213410028Z',
    model:'qwen2.5-coder:7b',
    done:true,
    prompt_eval_count:224,
    eval_count:48,
    ...overrides,
});

const access = (time = '12:00:00', day = '10', verb = 'POST', path = '/api/generate', status = 200) =>
    '[GIN] 2026/03/'+day+' - '+time+' | '+status+' | 400ms | 127.0.0.1 | '+verb+' "'+path+'"';
const pair = (slot=0,task=0) => [
    'slot print_timing: id  '+slot+' | task '+task+' | prompt eval time =    1234.00 ms /   123 tokens ( 10 ms per token )',
    'slot print_timing: id  '+slot+' | task '+task+' |        eval time =     567.00 ms /    45 tokens',
    'slot print_timing: id  '+slot+' | task '+task+' |       total time =    1801.00 ms /   168 tokens',
    'slot      release: id  '+slot+' | task '+task+' | stop processing',
];
function parsed(lines) {
    const counter = ollamaCounter();
    lines.forEach(line => typeof line==='string' ? counter.line(line) : counter.recorded(line));
    return counter.finish();
}

test('accepts distinct, timestamped finals without exposing payload or custom model names', () => {
    const input = response({response:'unpublished',prompt:'private example text',context:[1,2,3]});
    const second = response({created_at:'2026-03-10T12:15:07.213410029Z',model:'private/custom-name:12b'});
    const chunk = parsed([JSON.stringify(input),input,second,response({done:false})]);
    const result = ollamaReadings([chunk,chunk]);
    assert.equal(result.partial,false);
    assert.equal(result.usedTimings,false);
    const [reading] = result.readings;
    assert.equal(reading.evidence,2);
    assert.match(reading.id,/^[0-9a-f]{64}$/);
    assert.equal(reading.tokenTotal,544);
    assert.equal(reading.role,'other');
    assert.equal(reading.folder,null);
    assert.equal(reading.origin,null);
    assert.equal(reading.elapsedMs,null);
    const [row] = reading.days.values();
    assert.deepEqual([...row.models],[['qwen2.5-coder:7b',[224,0,48,0,0,0]],['other',[224,0,48,0,0,0]]]);
    assert.equal(row.ms,null);
    assert.equal(row.turns,null);
    assert.doesNotMatch(JSON.stringify(chunk),/private|unpublished|custom-name/);
});

test('rejects invalid date and count, preserves an explicitly measured zero day', () => {
    const chunk = parsed([
        response({created_at:'2026-02-31T12:15:00Z'}),
        response({created_at:'2026-03-10T24:15:00Z'}),
        response({created_at:'not a date'}),
        response({prompt_eval_count:-1}),
        response({eval_count:1.5}),
        response({prompt_eval_count:Number.MAX_SAFE_INTEGER}),
        response({prompt_eval_count:0,eval_count:0}),
        '{"done":true,"eval_count":',
    ]);
    const result = ollamaReadings([chunk]);
    assert.equal(result.partial,true);
    assert.equal(result.readings[0].evidence,1);
    const [row] = result.readings[0].days.values();
    assert.equal(row.tokens,0);
    assert.equal(row.models.size,0);
});

test('accepts native same-day pairs and deduplicates overlapping rotated chunks', () => {
    const ended = access('12:00:03');
    const original = parsed([access(),...pair(),ended]);
    const rotated = parsed([ended,...pair(0,1),access('12:00:09')]);
    const result = ollamaReadings([original, parsed([access(),...pair(),ended,...pair(0,1),access('12:00:09')]),rotated]);
    assert.equal(result.partial,false);
    assert.equal(result.usedTimings,true);
    const [reading] = result.readings;
    assert.equal(reading.tokenTotal,336);
    assert.equal(reading.evidence,2);
    assert.deepEqual([...reading.days.get('2026-03-10').models],[['other',[246,0,90,0,0,0]]]);
});

test('accepts same-task native graph statistics and a trailing idle notice', () => {
    const [prompt,output,total,release] = pair();
    const prefix = 'slot print_timing: id  0 | task 0 | ';
    const suffix = [
        prefix+'   graphs reused =        124',
        prefix+'  graph reallocs =          0    /     0        (same size) / (changed size)',
    ];
    const task = prefix+'n_gen = 45';
    const idle = 'srv  update_slots: all slots are idle';
    const ending = access('12:00:09');
    const result = ollamaReadings([parsed([access(),task,prompt,output,total,...suffix,release,idle,ending])]);
    assert.equal(result.partial,false);
    assert.equal(result.usedTimings,true);
    assert.equal(result.readings[0].tokenTotal,168);
    const invalid = [
        [task.replace('task 0','task 1'),prompt,output,total,...suffix,release,idle],
        [task,prompt,output,total,suffix[0].replace('id  0','id  1'),release,idle],
        [task,prompt,output,total,suffix[1].replace('task 0','task 1'),release,idle],
        [task,prompt,output,total,release,suffix[0],idle],
        [task,prompt,output,total,idle,release],
    ];
    for (const lines of invalid) {
        const excluded = ollamaReadings([parsed([access(),...lines,ending])]);
        assert.equal(excluded.partial,true);
        assert.deepEqual(excluded.readings,[]);
    }
});

test('refuses unbracketed, midnight, conflicting and unsuccessful timing evidence', () => {
    const cases = [
        [...pair(),access('12:00:03')],
        [access(),...pair()],
        [access(),'[GIN] invalid local timestamp',...pair(),access('12:00:03')],
        [access('23:59:58'),...pair(),access('00:00:03','11')],
        [access(),pair()[0],...pair(1,1),access('12:00:09')],
        [access(),pair()[0],pair(1,0)[1],access('12:00:09')],
        [access(),...pair(),access('12:00:09','10','POST','/api/generate',500)],
        [access(),...pair(),access('12:00:09','10','GET','/api/tags')],
        [access(),...pair(),'time=2026-03-10T12:00:05 level=INFO msg="unrelated"',access('12:00:09')],
        [access(),...pair(),'time=2026-03-10T12:00:05Z level=INFO msg="unrelated"',access('12:00:09')],
    ];
    // Unsuffixed timestamp text is a conflicting marker even if it is not a trusted bracket.
    for (const lines of cases) {
        const result = ollamaReadings([parsed(lines)]);
        assert.deepEqual(result.readings,[],lines.join('\n'));
        assert.equal(result.partial,true);
        assert.equal(result.usedTimings,false);
    }
});

test('final responses win over timing data on the same day', () => {
    const selfTime = new Date(2026,2,10,12,0,0).toISOString();
    assert.equal(dateKey(Date.parse(selfTime)),'2026-03-10');
    const chunk = parsed([
        access(),...pair(),access('12:00:03'),
        access('12:00:00','11'),...pair(),access('12:00:03','11'),
        response({created_at:selfTime}),
    ]);
    const result = ollamaReadings([chunk]);
    assert.equal(result.partial,true);
    assert.equal(result.usedTimings,true);
    assert.equal(result.readings[0].tokenTotal,440);
    assert.equal(result.readings[0].days.get('2026-03-10').tokens,272);
    assert.equal(result.readings[0].days.get('2026-03-11').tokens,168);
});

test('validates throughput markers and the native combined token count', () => {
    const marker = 'slot print_timing: id 0 | task 0 | n_gen = 100, tg = 17.35 t/s, tg_3s = 17.53 t/s';
    const read = (start,lines) => parsed([access(),start,...lines,access('12:00:03')]);
    assert.equal(read(marker,pair()).timings.length,1);
    assert.equal(read(marker.replace('task 0','task 1'),pair()).timings.length,0);
    const wrong = pair();
    wrong[2] = wrong[2].replace('168 tokens','169 tokens');
    const invalid = read(marker,wrong);
    assert.equal(invalid.timings.length,0);
    assert.equal(invalid.partial,true);
});

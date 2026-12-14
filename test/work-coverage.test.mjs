import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { combinedUsage, readUsage } from '../lib/usage.mjs';

const date = '2024-01-09', next = '2024-01-10', empty = '2024-01-08';
const noon = new Date(2024,0,9,12).getTime();
const at = h => new Date(noon + h * 3600000).toISOString();
const task = (turn_id,model,h,duration_ms) => [
    {type:'turn_context',timestamp:at(h),payload:{turn_id,model}},
    {type:'event_msg',timestamp:at(h+.125),payload:{type:'task_complete',turn_id,duration_ms}},
];

test('preserves partial duration with stable tuple indexes without changing exact daily coverage',async t=>{
    for (const reverse of [false,true]) {
        await t.test(reverse ? 'missing measurements first' : 'known measurements first',async t=>{
            const home = await realpath(await mkdtemp(join(tmpdir(),'tokencortex-work-coverage-')));
            t.after(()=>rm(home,{recursive:true,force:true}));
            await mkdir(join(home,'sessions'));
            const tasks = [
                ['positive-known','gpt-6.2-sol',3600000],
                ['zero-known','gpt-5.5',0],
                ['full','gpt-5.4',0],
                ['none','gpt-6.3-astra',undefined],
                ['positive-missing','gpt-6.2-sol',undefined],
                ['zero-missing','gpt-5.5',undefined],
            ];
            if (reverse) tasks.reverse();
            const rows = [
                {type:'session_meta',timestamp:at(0),payload:{id:'fixture-work-coverage',source:'cli',cwd:'/fictional/project'}},
                ...tasks.flatMap(([id,model,duration],index)=>task(id,model,1+index/4,duration)),
                ...task('next-zero','gpt-5.5',25,0),
            ];
            await writeFile(join(home,'sessions','coverage.jsonl'),rows.map(row=>JSON.stringify(row)+'\n').join(''));
            const result = await readUsage(home);
            const day = result.days[date];
            assert.equal(result.hours,1);
            assert.equal(day.hours,null);
            assert.equal(day.turns,6);
            assert.deepEqual(day.work,[
                ['p01','gpt-5.4','main',0,1],
                ['p01','gpt-5.5','main',null,2],
                ['p01','gpt-6.2-sol','main',null,2],
                ['p01','gpt-6.3-astra','main',null,1],
            ]);
            assert.deepEqual(day.workDurations,[[1,0,1],[2,3600000,1]]);
            assert.equal(result.days[next].hours,0);
            assert.equal(result.days[empty].hours,null);
            assert.ok(!Object.hasOwn(result.days[next],'workDurations'));
            assert.ok(!Object.hasOwn(result.days[empty],'workDurations'));

            const combined = combinedUsage({codex:result});
            assert.equal(combined.days[date].codexHours,undefined);
            assert.equal(combined.days[next].codexHours,0);
            assert.equal(combined.days[empty].codexHours,undefined);
            assert.deepEqual(combined.days[date].codexWork,
                day.work.map(([project,model,...rest])=>['codex:'+project,'codex:'+model,...rest]));
            assert.deepEqual(combined.days[date].codexWorkDurations,day.workDurations);
            assert.ok(!Object.hasOwn(combined.days[next],'codexWorkDurations'));
            assert.ok(!Object.hasOwn(combined.days[empty],'codexWorkDurations'));
        });
    }
});

test('combined refuses invalid sparse duration evidence and keeps validated task counts', () => {
    const work = [['p01','gpt-5.5','main',null,2],['p02','gpt-5.5','main',1,1]];
    const invalid = [
        [[0,10,1],[0,20,1]], [[0,10,2]], [[0,10,0]], [[0,10,1.5]],
        [[1,0,1]], [[2,10,1]], [[-1,10,1]], [[0,-1,1]], [[0,null,1]],
        [[0,10,1,'unexpected']], [[0,Number.MAX_SAFE_INTEGER,1]], {'0':[0,10,1]}, null,
    ];
    for (const workDurations of invalid) {
        const codex = {date,tokens:0,days:{[date]:{tokens:null,hours:null,turns:3,work,workDurations}}};
        const result = combinedUsage({codex});
        assert.equal(result.partial,true);
        assert.deepEqual(result.days[date].codexWork,[
            ['codex:p01','codex:gpt-5.5','main',null,2],
            ['codex:p02','codex:gpt-5.5','main',1,1],
        ]);
        assert.ok(!Object.hasOwn(result.days[date],'codexWorkDurations'));
        assert.ok(!Object.hasOwn(result.days[date],'codexHours'));
    }
});

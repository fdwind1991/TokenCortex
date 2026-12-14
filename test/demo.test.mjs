import test from 'node:test';
import assert from 'node:assert/strict';
import { demoUsage } from '../lib/demo.mjs';
import { combinedUsage } from '../lib/usage.mjs';

const sum = numbers => numbers.reduce((a,b) => a+b,0);

function addVector(total, vector) {
    assert.equal(vector.length,6);
    vector.forEach((value,i) => {
        assert.ok(Number.isSafeInteger(value) && value>=0);
        total[i] += value;
    });
    return total;
}

test('demo has a reproducible year, useful peaks, gaps and observed zero days', () => {
    const data = demoUsage();
    assert.deepEqual(demoUsage(),data);
    assert.ok(!Object.hasOwn(data,'profile'));
    assert.equal(data.date,'2026-12-31');
    const days = Object.entries(data.days);
    assert.equal(days.length,365);
    for (const [i,[date]] of days.entries()) {
        assert.equal(date,new Date(Date.UTC(2026,0,i+1)).toISOString().slice(0,10));
    }
    const rows = days.map(([,row]) => row);
    assert.ok(rows.some(row => row.tokens===null && row.turns===null && row.hours===null));
    assert.ok(rows.some(row => row.tokens===0 && row.turns===0 && row.hours===0));
    assert.ok(rows.filter(row => row.tokens>0).length>170);
    assert.ok(data.days[data.date].tokens>1e9);
    assert.ok(JSON.stringify(data).length<512*1024);
    assert.ok(data.partial);
});

test('the opening 30 days have uninterrupted activity and tool calls', () => {
    const data = demoUsage();
    const end = Date.parse(data.date);
    for (let offset = 0; offset < 30; offset++) {
        const date = new Date(end - offset * 86400000).toISOString().slice(0,10);
        const row = data.days[date];
        assert.ok(row.tokens > 0 && row.hours > 0 && row.turns > 0, date);
        assert.ok(Object.keys(row.agents).length && Object.keys(row.models).length, date);
        assert.ok(sum(Object.values(data.tools.days[date])) > 0, date);
    }
});

test('project vectors, model vectors, roles and totals reconcile exactly', () => {
    const data = demoUsage(), projects = new Set(), seenModels = new Set(), seenRoles = new Set();
    assert.equal(Object.keys(data.projectContext).length,5);
    for (const row of Object.values(data.days)) {
        const models = {};
        for (const [project,entries] of Object.entries(row.projects)) {
            assert.match(project,/^p0[1-5]$/);
            assert.ok(project in data.projectContext);
            projects.add(project);
            for (const [model,parts] of Object.entries(entries)) {
                seenModels.add(model);
                const byRole = row.agents[project][model];
                assert.ok(Object.keys(byRole).length);
                let combined = [0,0,0,0,0,0];
                for (const [role,vector] of Object.entries(byRole)) {
                    seenRoles.add(role);
                    if (model==='guardian_unreported') assert.equal(role,'guardian');
                    assert.ok(data.roles[role]>0);
                    addVector(combined,vector);
                }
                assert.deepEqual(combined,parts);
                addVector(models[model] ??= [0,0,0,0,0,0],parts);
            }
        }
        assert.deepEqual(models,row.models);
        assert.equal(sum(Object.values(models).flat()),row.tokens ?? 0);
    }
    assert.equal(projects.size,5);
    assert.equal(seenModels.size,5);
    assert.deepEqual([...seenRoles].sort(),Object.keys(data.roles).sort());
    assert.equal(data.tokens,sum(Object.values(data.days).map(row => row.tokens ?? 0)));
    const dayHours = sum(Object.values(data.days).map(row => row.hours ?? 0));
    assert.ok(Math.abs(data.hours-dayHours)<1e-9);
});

test('recorded work reconciles with daily hours and tasks without filling gaps', () => {
    const data = demoUsage();
    let totalMs = 0;
    for (const [date,row] of Object.entries(data.days)) {
        if (row.tokens === null) {
            assert.equal(Object.hasOwn(row,'work'),false,date);
            continue;
        }
        const keys = new Set();
        let dayMs = 0, turns = 0;
        for (const tuple of row.work) {
            assert.equal(tuple.length,5,date);
            const [project,model,role,ms,tasks] = tuple;
            assert.ok(Object.hasOwn(row.agents[project][model],role),date);
            const key = JSON.stringify([project,model,role]);
            assert.ok(!keys.has(key),date);
            keys.add(key);
            assert.ok(Number.isSafeInteger(ms) && ms>0 && ms%60000===0,date);
            assert.ok(Number.isSafeInteger(tasks) && tasks>0,date);
            dayMs += ms;
            turns += tasks;
        }
        const groups = Object.values(row.agents).flatMap(models => Object.values(models));
        assert.equal(keys.size,sum(groups.map(roles => Object.keys(roles).length)),date);
        assert.equal(turns,row.turns,date);
        assert.equal(dayMs / 3600000,row.hours,date);
        if (row.tokens===0) assert.deepEqual(row.work,[],date);
        totalMs += dayMs;
    }
    assert.equal(totalMs / 3600000,data.hours);
});

test('December 28 has three recorded model flows and the same visible totals', () => {
    const row = demoUsage().days['2026-12-28'];
    assert.deepEqual([row.tokens,row.hours,row.turns],[619275285,392/60,271]);
    assert.deepEqual(row.work,[
        ['p05','gpt-5.5','frontend_specialist',9300000,97],
        ['p05','gpt-6.2-sol','main',5880000,75],
        ['p05','gpt-5.5','test_executor',3120000,27],
        ['p04','gpt-5.3-codex','main',5220000,72],
    ]);
});

test('recorded effort counts stay within their exact project, model and role reasoning', () => {
    const data = demoUsage();
    const allowed = new Set(['low','medium','high','ultra']);
    for (const [date,row] of Object.entries(data.days)) {
        if (row.tokens === null || row.tokens === 0) assert.equal(Object.hasOwn(row,'efforts'),false,date);
        for (const [project,models] of Object.entries(row.efforts ?? {})) {
            for (const [model,roles] of Object.entries(models)) {
                for (const [role,levels] of Object.entries(roles)) {
                    for (const [level,count] of Object.entries(levels)) {
                        assert.ok(allowed.has(level) && Number.isSafeInteger(count) && count>0,date);
                    }
                    assert.ok(sum(Object.values(levels))<=row.agents[project][model][role][3],date);
                }
            }
        }
    }

    const row = data.days[data.date];
    const model = 'gpt-5.3-codex';
    const totals = {};
    for (const models of Object.values(row.efforts)) {
        for (const levels of Object.values(models[model] ?? {})) {
            for (const [level,count] of Object.entries(levels)) totals[level] = (totals[level] ?? 0)+count;
        }
    }
    assert.deepEqual(totals,{low:12241166, high:11758504, ultra:1065394, medium:2026000});
    assert.equal(row.models[model][3]-sum(Object.values(totals)),518616,'partial effort must remain unrecorded');
});

test('provider-qualified work reconciles with unrounded duration on every active day', () => {
    const data=demoUsage();
    const combined=combinedUsage({codex:data});
    for (const [date,row] of Object.entries(data.days)) if (row.turns) {
        const qualified=combined.days[date];
        assert.equal(qualified.codexHours,row.hours,date);
        assert.deepEqual(qualified.codexWork,row.work.map(([id,model,...values])=>
            ['codex:'+id,'codex:'+model,...values]),date);
    }
});

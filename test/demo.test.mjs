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
    assert.equal(data.date,'2026-12-14');
    const days = Object.entries(data.days);
    assert.equal(days.length,365);
    for (const [i,[date]] of days.entries()) {
        assert.equal(date,new Date(Date.UTC(2025,11,15+i)).toISOString().slice(0,10));
    }
    const rows = days.map(([,row]) => row);
    assert.ok(rows.some(row => row.tokens===null && row.turns===null && row.hours===null));
    assert.ok(rows.some(row => row.tokens===0 && row.turns===0 && row.hours===0));
    assert.equal(rows.filter(row => row.tokens>0).length,161);
    assert.equal(rows.filter(row => row.tokens!==null).length,163);
    assert.equal(Math.max(...rows.map(row=>row.tokens)),12664000000);
    assert.equal(data.tokens,191952115793);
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
    assert.equal(Object.keys(data.projectContext).length,176);
    for (const metadata of Object.values(data.projectContext)) {
        assert.deepEqual(Object.keys(metadata).sort(),['kind','size']);
        assert.ok(['repository','folder','web','mobile','service','tooling'].includes(metadata.kind));
        assert.ok(['xs','s','m','l','xl'].includes(metadata.size));
    }
    const projectsByVolume={}, modelsByVolume={}, totals=[0,0,0,0,0,0];
    for (const row of Object.values(data.days)) {
        const models = {};
        for (const [project,entries] of Object.entries(row.projects)) {
            assert.match(project,/^p\d{3}$/);
            assert.ok(project in data.projectContext);
            projects.add(project);
            for (const [model,parts] of Object.entries(entries)) {
                seenModels.add(model);
                projectsByVolume[project]=(projectsByVolume[project]??0)+sum(parts);
                modelsByVolume[model]=(modelsByVolume[model]??0)+sum(parts);
                addVector(totals,parts);
                const byRole = row.agents[project][model];
                assert.ok(Object.keys(byRole).length);
                let combined = [0,0,0,0,0,0];
                for (const [role,vector] of Object.entries(byRole)) {
                    seenRoles.add(role);
                    if (!model.startsWith('gpt-')) assert.equal(vector[3],0);
                    if (!model.startsWith('claude-')) assert.equal(vector[4],0);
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
    assert.equal(projects.size,176);
    assert.equal(seenModels.size,22);
    assert.deepEqual(totals,[3490547189,187904441438,303387710,218558964,23449016,11731476]);
    assert.deepEqual(Object.values(projectsByVolume).sort((a,b)=>b-a).slice(0,4),
        [61188000000,41344000000,26163000000,7986000000]);
    assert.equal(modelsByVolume['gpt-6.1-sol'],83003593844);
    assert.equal(modelsByVolume['gpt-6.2-sol'],52709000000);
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

test('the final demo day retains eight model flows and their distinct recorded work', () => {
    const row = demoUsage().days['2026-12-14'];
    assert.deepEqual([row.tokens,row.hours,row.turns],[7910000000,6715/60,5327]);
    assert.equal(Object.keys(row.models).length,8);
    assert.equal(row.work.length,36);
    assert.deepEqual(row.work.slice(0,3),[
        ['p008','gpt-5.4','frontend_specialist',13020000,98],
        ['p001','gpt-6.2-sol','developer',10200000,275],
        ['p001','gpt-5.6-sol','developer',16800000,240],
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
    const model = 'gpt-6.1-sol';
    const totals = {};
    for (const models of Object.values(row.efforts)) {
        for (const levels of Object.values(models[model] ?? {})) {
            for (const [level,count] of Object.entries(levels)) totals[level] = (totals[level] ?? 0)+count;
        }
    }
    assert.deepEqual(totals,{low:187146, high:1505800, ultra:1722348, medium:505347});
    assert.equal(row.models[model][3]-sum(Object.values(totals)),1374779,'partial effort must remain unrecorded');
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

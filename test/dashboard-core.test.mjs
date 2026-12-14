import assert from 'node:assert/strict';
import test from 'node:test';
import {activityStatus, createRendererLifecycle, sourceStatus, usageBounds} from '../public/dashboard-core.mjs';

const source=(status,extra={})=>({id:'codex',roots:1,files:4,tokens:status==='ready'?0:null,status,...extra});

test('measurement status keeps empty stores, unreadable sources and measured zero distinct',()=>{
    assert.equal(activityStatus({unavailable:true,sources:[source('empty')]}).label,'No activity');
    assert.equal(activityStatus({unavailable:true,sources:[source('error')]}).label,'Reading failed');
    assert.equal(activityStatus({sources:[source('ready')]}).label,'Local history');
    const partial=activityStatus({source:'codex',sources:[source('partial',{tokens:30})]});
    assert.equal(partial.label,'Partial history');
    assert.equal(partial.incomplete,true);
    const separate=activityStatus({source:'codex',sources:[source('ready'),source('error',{id:'claude'})]});
    assert.equal(separate.incomplete,false);
    assert.equal(separate.attention,true);
    assert.equal(separate.label,'Source needs attention');
});

test('diagnostic display uses only safe counts and known labels, never paths or parser messages',()=>{
    const result=sourceStatus(source('error',{diagnostics:{parseErrors:2,readErrors:1,changedFiles:-1,
        discoveryErrors:'2',path:'/private/example',message:'sensitive log content'},privatePath:'/secret'}));
    assert.deepEqual(result.diagnostics.map(({key,count})=>[key,count]),[['parseErrors',2],['readErrors',1]]);
    assert.doesNotMatch(JSON.stringify(result),/private|secret|sensitive|example/);
});

test('demo and invalid metadata cannot claim a local scan or invent a version',()=>{
    const data={partial:true,version:'1.3.8',scannedAt:'2026-12-14T20:01:02.000Z'};
    assert.equal(activityStatus(data).version,'1.3.8');
    assert.equal(activityStatus(data).scannedAt,data.scannedAt);
    const demo=activityStatus(data,true);
    assert.equal(demo.label,'Synthetic demo');
    assert.equal(demo.incomplete,false);
    assert.equal(demo.scannedAt,null);
    assert.equal(activityStatus({version:'unknown',scannedAt:'not a date'}).version,null);
    assert.equal(activityStatus({version:'unknown',scannedAt:'not a date'}).scannedAt,null);
});

function calendar() {
    const first=Date.parse('2025-03-16T00:00:00Z');
    const days=Object.fromEntries(Array.from({length:365},(_,i)=>[
        new Date(first+i*86400000).toISOString().slice(0,10),{tokens:null,hours:null,turns:null}]));
    return {tokens:0,hours:null,roles:{},days,date:Object.keys(days).at(-1)};
}

test('calendar bounds accept a complete UTC year and reject shifted, missing and malformed days',()=>{
    const data=calendar(), bounds=usageBounds(data,true);
    assert.equal(bounds.dates.length,365);
    assert.equal(bounds.end-bounds.first,364*86400000);
    assert.equal(usageBounds(data),null);
    data.hours=0;
    assert.ok(usageBounds(data));
    const moved=structuredClone(data);
    moved.days['2025-03-32']=moved.days['2025-03-20'];
    delete moved.days['2025-03-20'];
    assert.equal(usageBounds(moved),null);
    const missing=structuredClone(data);
    delete missing.days['2025-03-20'];
    assert.equal(usageBounds(missing),null);
    data.days['2025-03-20']=null;
    assert.equal(usageBounds(data),null);
});

test('one renderer request serves concurrent views and a lost context releases it exactly once',async()=>{
    const owner=createRendererLifecycle();
    let creates=0, disposals=0;
    const resource={dispose(){disposals++;}};
    const create=()=>{creates++;return resource;};
    const a=owner.load(create), b=owner.load(create);
    assert.equal(a,b);
    assert.equal(await a,resource);
    assert.equal(owner.state,'ready');
    assert.equal(await owner.load(create),resource);
    assert.equal(creates,1);
    owner.reset('lost');
    assert.equal(disposals,1);
    assert.equal(await owner.load(create),null);
    assert.equal(creates,1);
    owner.reset();
    await owner.load(create);
    assert.equal(creates,2);
    owner.dispose();
    owner.dispose();
    assert.equal(disposals,2);
    assert.equal(await owner.load(create),null);
    assert.equal(owner.state,'disposed');
});

test('a late mesh request cannot replace a recovered renderer and is disposed when it arrives',async()=>{
    const owner=createRendererLifecycle();
    let complete, signal, oldDisposed=0, newDisposed=0;
    const pending=owner.load(input=>{
        signal=input;
        return new Promise(resolve=>{complete=resolve;});
    });
    await Promise.resolve();
    owner.reset('lost');
    assert.equal(signal.aborted,true);
    owner.reset();
    const replacement={dispose(){newDisposed++;}};
    await owner.load(()=>replacement);
    complete({dispose(){oldDisposed++;}});
    assert.equal(await pending,null);
    assert.equal(oldDisposed,1);
    assert.equal(owner.current,replacement);
    assert.equal(owner.state,'ready');
    owner.dispose();
    assert.equal(newDisposed,1);
});

test('failed or unavailable graphics wait for an explicit retry and page teardown cancels unfinished work',async()=>{
    const owner=createRendererLifecycle();
    assert.equal(await owner.load(()=>{throw new Error('mesh unavailable');}),null);
    assert.equal(owner.state,'failed');
    let retries=0;
    await owner.load(()=>{retries++;return {};});
    assert.equal(retries,0);
    owner.reset();
    assert.equal(await owner.load(()=>null),null);
    assert.equal(owner.state,'failed');
    owner.reset();
    let signal, finish, disposed=0;
    const late=owner.load(input=>{signal=input;return new Promise(resolve=>{finish=resolve;});});
    await Promise.resolve();
    owner.dispose();
    assert.equal(signal.aborted,true);
    finish({dispose(){disposed++;}});
    await late;
    assert.equal(disposed,1);
    assert.equal(owner.current,null);
    assert.equal(owner.state,'disposed');
});

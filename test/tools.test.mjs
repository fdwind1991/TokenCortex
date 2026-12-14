import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dateKey, sha } from '../lib/counters.mjs';
import { summarizeTools } from '../lib/tool-summary.mjs';
import { toolCounter } from '../lib/tools.mjs';

const at = '2026-12-14T12:00:00Z';
const day = dateKey(Date.parse(at));
const row = (type, payload, timestamp = at) => ({type, timestamp, payload});
const call = (type, call_id, details = {}, timestamp = at) => row('response_item', {type, call_id, ...details}, timestamp);
const count = (provider, events, projectNames = false) => {
    const counter = toolCounter(provider, projectNames);
    events.forEach(counter.recorded);
    return counter.finish();
};

test('Codex uses started call records with stable provider and session hashes', () => {
    const events = [
        row('session_meta', {id:'private-session'}),
        call('function_call', 'a', {namespace:'functions', name:'exec', arguments:'run this private command'}),
        call('function_call_output', 'a', {output:'private output'}),
        call('function_call', 'a', {name:'functions.exec', arguments:'second copy'}),
        call('custom_tool_call', 'b', {name:'apply_patch', input:'private patch'}),
        call('web_search_call', 'c', {status:'completed', action:{query:'private query'}}),
        call('web_search_call', 'd', {status:'pending'}),
        call('function_call', 'e', {name:'X-secret-private-custom-tool'}),
        call('function_call', 'f', {name:'exec', namespace:'private-namespace'}),
        call('function_call', undefined, {name:'Read'}),
        call('function_call', 'z', {name:'Read'}, '2026-02-31T12:00:00Z'),
    ];
    const expectedNames = ['Functions Exec', 'Apply patch', 'Web search', 'Other tool', 'Other tool'];
    const entries = count('codex', events);
    assert.deepEqual(entries.map(entry => entry.name), expectedNames);
    assert.deepEqual(entries.map(entry => entry.id), ['a','b','c','e','f'].map(id => sha('tokencortex:tool:codex:' + id)));
    assert.ok(entries.every(entry => entry.day === day && entry.session === sha('private-session')));
    assert.ok(entries.every(entry => Object.keys(entry).sort().join(',') === 'day,id,name,session'));
    assert.equal(count('codex', events.slice(1,2))[0].id, entries[0].id);
    assert.deepEqual(count('ollama', events), []);
});

test('MCP discloses only allowlisted service labels in either display mode', () => {
    const events = [
        call('function_call', 'a', {name:'mcp__codex_apps__github_find_issue'}),
        call('function_call', 'b', {name:'external_search', namespace:'mcp__secret_server'}),
        call('function_call', 'c', {name:'private_operation', namespace:'mcp__slack'}),
        call('mcp_call', 'd', {server_label:'figma', name:'private_operation'}),
        row('event_msg', {type:'mcp_tool_call_begin', call_id:'e', invocation:{server:'my_secret_endpoint'}}),
        row('event_msg', {type:'mcp_tool_call_end', call_id:'irrelevant', invocation:{server:'figma'}}),
        call('function_call', 'e', {name:'mcp__my_secret_endpoint__private_operation'}),
    ];
    assert.deepEqual(count('codex', events).map(entry => entry.name),
        ['MCP · GitHub', 'MCP', 'MCP · Slack', 'MCP · Figma', 'MCP']);
    assert.deepEqual(count('codex', events, true), count('codex', events));
    assert.ok(count('codex', events).every(entry => entry.session === null));
});

test('Codex counts persisted MCP lifecycle evidence once and keeps MCP separate from native tools', () => {
    const later = '2026-12-15T12:00:00Z';
    const item = (type,id,status,server,tool,timestamp = at) => row('event_msg', {
        type, item:{type:'McpToolCall',id,status,server,tool,arguments:{private:'SECRET'}},
    }, timestamp);
    const legacy = (call_id, server, tool, timestamp = at) => row('event_msg', {
        type:'mcp_tool_call_end',call_id,invocation:{server,tool,arguments:{private:'SECRET'}},result:{private:'SECRET'},
    }, timestamp);
    const events = [
        item('item_completed','record-1','completed','codex_apps','github_find_issue',later),
        legacy('record-1','codex_apps','github_find_issue'),
        call('function_call','record-1',{namespace:'mcp__codex_apps__github',name:'find_issue'}),
        legacy('record-2','terminal','private-operation'),
        item('item_completed','record-3','failed','secret-host','private-operation'),
        item('item_completed','pending','inProgress','figma','private-operation'),
        item('item_started','record-4','inProgress','codex_document_control','private-operation'),
        item('item_completed','record-4','completed','codex_document_control','private-operation'),
        call('function_call','native',{namespace:'functions',name:'exec_command'}),
    ];
    const entries = count('codex', events);
    assert.deepEqual(entries.map(entry=>entry.name),[
        'MCP · GitHub','MCP · Terminal','MCP','MCP · Document control','Terminal',
    ]);
    assert.equal(entries[0].day,day);
    assert.deepEqual(count('codex',events.slice().reverse()).find(entry=>entry.name==='MCP · GitHub'),entries[0]);
    assert.doesNotMatch(JSON.stringify(entries), /SECRET|private-operation|find_issue|secret-host|record-1/);
});

test('Codex counts confirmed skill tools and independently recorded MCP calls without inspecting wrapper scripts', () => {
    const events = [
        call('custom_tool_call','wrapper',{namespace:'exec',name:'exec',input:
            'if (0) tools.mcp__codex_apps__slack_send(); tools.skills__read({package:"private-skill"});'}),
        row('event_msg',{type:'item_completed',item:{type:'McpToolCall',id:'actual-mcp',status:'completed',
            server:'codex_apps',tool:'github_find_issue'}}),
        call('function_call','read',{namespace:'skills',name:'read',arguments:'{"package":"private-skill"}'}),
        call('function_call','list',{name:'skills.list'}),
        call('function_call','locations',{namespace:'skills',name:'installations'}),
        call('function_call','other-skill',{namespace:'unrelated',name:'skills.read'}),
        row('event_msg',{type:'user_message',message:'$private-skill'}),
        row('response_item',{type:'message',role:'assistant',content:[{type:'text',text:'skills.read'}]}),
    ];
    assert.deepEqual(count('codex',events).map(entry=>entry.name),[
        'Functions Exec','MCP · GitHub','Read skill','List skills','Skill installations','Other tool',
    ]);
});

test('conflicting tool labels within one rollout use the same quarantine as conflicts across files', () => {
    const first = row('event_msg',{type:'mcp_tool_call_begin',call_id:'duplicate',invocation:{server:'github',tool:'search'}});
    const clash = call('function_call','duplicate',{name:'mcp__slack__search'});
    const generic = call('function_call','refine',{name:'mcp__unlisted__search'});
    const refined = call('function_call','refine',{name:'mcp__github__search'});
    const independent = call('function_call','unlisted',{name:'mcp__unlisted__search'});
    const events = [first,generic,clash,refined,first,independent];
    const expected = {totals:{MCP:1,'MCP · GitHub':1},days:{[day]:{MCP:1,'MCP · GitHub':1}},partial:true};
    assert.deepEqual(summarizeTools([count('codex',events)],day),expected);
    assert.deepEqual(summarizeTools([count('codex',events.slice().reverse())],day),expected);
    assert.deepEqual(summarizeTools(events.map(event=>count('codex',[event])),day),expected);
});

test('locally numbered Codex MCP item IDs deduplicate only within their verified session', () => {
    const later = '2026-12-15T12:00:00Z';
    const laterDay = dateKey(Date.parse(later));
    const start = (server, timestamp) => row('event_msg',{type:'item_started',
        item:{type:'McpToolCall',id:'item_0',status:'inProgress',server,tool:'search'}},timestamp);
    const records = (sessionId, server, timestamp) => [
        row('session_meta',{id:sessionId},timestamp),
        start(server,timestamp),
        call('function_call','item_0',{namespace:'mcp__'+server,name:'search'},timestamp),
        row('event_msg',{type:'mcp_tool_call_end',call_id:'item_0',invocation:{server,tool:'search'}},timestamp),
    ];
    const first = count('codex',records('private-session-a','github',at));
    const same = count('codex',records('private-session-b','github',later));
    const different = count('codex',records('private-session-b','figma',later));
    assert.equal(first.length,1);
    assert.notEqual(first[0].id,same[0].id);
    assert.deepEqual(count('codex',[start('github',at)]),[]);
    assert.deepEqual(summarizeTools([first,first,same],laterDay),{
        totals:{'MCP · GitHub':2},days:{[day]:{'MCP · GitHub':1},[laterDay]:{'MCP · GitHub':1}},partial:false,
    });
    assert.deepEqual(summarizeTools([first,first,different],laterDay),{
        totals:{'MCP · Figma':1,'MCP · GitHub':1},days:{[day]:{'MCP · GitHub':1},[laterDay]:{'MCP · Figma':1}},partial:false,
    });
});

test('Codex fork counts only calls during observed owned turns', () => {
    const before = '2026-12-13T12:00:00Z';
    const later = '2026-12-14T13:00:01Z';
    const events = [
        row('session_meta', {id:'child', forked_from_id:'parent'}),
        row('event_msg', {type:'task_started', turn_id:'old'}, before),
        call('function_call', 'duplicate', {name:'Read'}, before),
        call('function_call', 'pre-start', {name:'Read'}, later),
        row('event_msg', {type:'task_started', turn_id:'new'}, '2026-12-14T13:00:00Z'),
        call('function_call', 'unknown-turn', {turn_id:'unmatched', name:'Read'}, later),
        call('function_call', 'duplicate', {name:'Read'}, later),
        call('function_call', 'new', {turn_id:'new', name:'Read'}, later),
        row('event_msg', {type:'task_completed', turn_id:'new'}, later),
        call('function_call', 'after', {name:'Read'}, later),
    ];
    assert.deepEqual(count('codex', events).map(entry => entry.id),
        ['duplicate','new'].map(id => sha('tokencortex:tool:codex:' + id)));
    assert.ok(count('codex', events).every(entry => entry.day === day && entry.session === sha('child')));
    const linked = [row('session_meta', {id:'child', parent_thread_id:'parent'}), ...events.slice(1)];
    assert.deepEqual(count('codex', linked), count('codex', events));
});

test('Claude counts explicit assistant call blocks once, independent of token usage', () => {
    const assistant = (content, overrides = {}) => ({type:'assistant', sessionId:'session', timestamp:at,
        message:{role:'assistant', content}, ...overrides});
    const message = assistant([
        {type:'text', text:'private text mentioning Bash'},
        {type:'tool_use', id:'a', name:'Bash', input:{command:'SECRET'}},
        {type:'server_tool_use', id:'b', name:'WebSearch'},
        {type:'tool_use', id:'c', name:'mcp__secret_host__private_call'},
        {type:'mcp_tool_use', id:'d', server_name:'github', name:'private_operation'},
        {type:'tool_use', id:'d', name:'mcp__github__private_operation'},
        {type:'mcp_tool_result', tool_use_id:'result-only-mcp', content:'secret result'},
        {type:'tool_use', id:'e', name:'Skill', input:{skill:'private-skill'}},
        {type:'tool_result', tool_use_id:'result-only', content:'secret result'},
        {type:'tool_use', name:'Read'},
    ]);
    const entries = count('claude', [message, assistant(message.message.content),
        assistant(message.message.content, {type:'user'}), assistant(message.message.content, {timestamp:'invalid'}),
        assistant([{type:'tool_use',id:'spoof',name:'Read'}], {message:{role:'user', content:[{type:'tool_use',id:'spoof',name:'Read'}]}})]);
    assert.deepEqual(entries.map(entry => entry.name), ['Bash', 'Web search', 'MCP', 'MCP · GitHub', 'Skill']);
    assert.ok(entries.every(entry => entry.day === day && entry.session === sha('claude:session:session')));
    assert.equal(entries[0].id, sha('tokencortex:tool:claude:a'));
    assert.notEqual(entries[0].id, count('codex', [call('function_call', 'a', {name:'Bash'})])[0].id);
    assert.doesNotMatch(JSON.stringify(entries), /SECRET|private|secret_host|command/);
});

test('Codex wrapper and agent calls have fixed labels from the call name', () => {
    const labels = [
        ['exec','Functions Exec'], ['wait','Wait'], ['functions.wait','Wait'],
        ['request_user_input_async', 'Ask user'], ['send_message_to_user_async', 'Message user'],
        ['list_agent_models', 'List agent models'], ['collaboration.followup_task', 'Assign follow-up'],
        ['collaboration.list_agents', 'List agents'], ['collaboration.interrupt_agent', 'Interrupt agent'],
        ['clock.sleep', 'Sleep'],
    ];
    const events = labels.map(([name], index) =>
        call('custom_tool_call', 'tool-' + index, {name,input:'malformed private input'}));
    assert.deepEqual(count('codex', events).map(entry => entry.name), labels.map(([,label]) => label));
});

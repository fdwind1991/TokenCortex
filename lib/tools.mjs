import { dateKey, safeTime, sha } from './counters.mjs';

const DIRECT = new Map([
    ['functions.exec', 'Functions Exec'], ['exec.exec', 'Functions Exec'], ['exec', 'Functions Exec'],
    ['functions.wait', 'Wait'], ['wait', 'Wait'], ['clock.sleep', 'Sleep'], ['functions.exec_command', 'Terminal'],
    ['functions.write_stdin', 'Terminal input'], ['functions.apply_patch', 'Apply patch'],
    ['functions.view_image', 'View image'], ['functions.request_user_input', 'Ask user'],
    ['exec_command', 'Terminal'], ['write_stdin', 'Terminal input'], ['apply_patch', 'Apply patch'],
    ['view_image', 'View image'], ['request_user_input', 'Ask user'],
    ['request_user_input_async', 'Ask user'], ['functions.request_user_input_async', 'Ask user'],
    ['send_message_to_user_async', 'Message user'], ['functions.send_message_to_user_async', 'Message user'],
    ['list_agent_models', 'List agent models'], ['functions.list_agent_models', 'List agent models'],
    ['spawn_agent', 'Start agent'], ['send_input', 'Send to agent'], ['wait_agent', 'Wait for agent'],
    ['send_message', 'Send to agent'], ['close_agent', 'Close agent'],
    ['collaboration.spawn_agent', 'Start agent'], ['collaboration.wait_agent', 'Wait for agent'],
    ['collaboration.followup_task', 'Assign follow-up'], ['followup_task', 'Assign follow-up'],
    ['collaboration.list_agents', 'List agents'], ['list_agents', 'List agents'],
    ['collaboration.interrupt_agent', 'Interrupt agent'], ['interrupt_agent', 'Interrupt agent'],
    ['collaboration.send_message', 'Send to agent'], ['collaboration.close_agent', 'Close agent'],
    ['web.run', 'Web'], ['web.search', 'Web search'], ['image_gen.imagegen', 'Image generation'],
    ['skills.read', 'Read skill'], ['skills.list', 'List skills'], ['skills.installations', 'Skill installations'],
    ['Bash', 'Bash'], ['Read', 'Read file'], ['Edit', 'Edit file'], ['Write', 'Write file'],
    ['Glob', 'Find files'], ['Grep', 'Search text'], ['WebSearch', 'Web search'], ['WebFetch', 'Web fetch'],
    ['Agent', 'Start agent'], ['Task', 'Start agent'], ['Skill', 'Skill'], ['TodoWrite', 'Task list'],
    ['NotebookEdit', 'Edit notebook'], ['AskUserQuestion', 'Ask user'], ['ToolSearch', 'Find tools'],
]);
const MCP_SERVICES = new Map([
    ['github', 'GitHub'], ['figma', 'Figma'], ['slack', 'Slack'], ['playwright', 'Playwright'],
    ['filesystem', 'Filesystem'], ['browser', 'Browser'], ['firecrawl', 'Firecrawl'],
    ['terminal', 'Terminal'], ['linear', 'Linear'], ['notion', 'Notion'], ['blender', 'Blender'],
    ['node_repl', 'Node REPL'], ['cua_repl', 'Computer'],
    ['code_review', 'Code review'], ['codex_document_control', 'Document control'],
    ['plugin_management', 'Plugin management'], ['search_service', 'Search'], ['sites', 'Sites'],
    ['chatgpt_space', 'ChatGPT Space'],
]);
const NATIVE = new Map([
    ['local_shell_call', 'Terminal'], ['shell_call', 'Terminal'], ['web_search_call', 'Web search'],
    ['file_search_call', 'Search files'], ['computer_call', 'Computer'], ['image_generation_call', 'Image generation'],
    ['code_interpreter_call', 'Code interpreter'], ['apply_patch_call', 'Apply patch'],
    ['tool_search_call', 'Find tools'],
]);
const MCP_PREFIXES = [...MCP_SERVICES.keys()];
const MCP_ITEM_STATES = new Map([
    ['item_started', new Set(['inProgress'])],
    ['item_completed', new Set(['completed', 'failed'])],
]);
const NON_START = new Set(['queued', 'pending', 'planned', 'requested', 'cancelled', 'canceled']);
const DONE = new Set(['task_complete', 'task_completed', 'turn_aborted', 'turn_completed']);

const validId = value => typeof value === 'string' && /^[A-Za-z0-9_:.\-]{1,2048}$/.test(value);
const idOf = value => validId(value) ? sha(value) : null;

export function reconcileToolLabel(first, second) {
    if (first === second) return first;
    if (first === 'MCP' && second.startsWith('MCP · ')) return second;
    if (second === 'MCP' && first.startsWith('MCP · ')) return first;
    return null;
}

function mcpLabel(server, operation) {
    if (server === 'codex_apps' && typeof operation === 'string') {
        server = MCP_PREFIXES.find(key => operation.startsWith(key + '_'));
    }
    const label = MCP_SERVICES.get(server);
    return label ? 'MCP · ' + label : 'MCP';
}

function qualifiedMcpLabel(name) {
    const qualified = name.slice('mcp__'.length);
    const [server,...operation] = qualified.includes('__') ? qualified.split('__') : qualified.split('.',2);
    return mcpLabel(server,operation.join('_'));
}

function toolLabel(name, namespace) {
    if (typeof name !== 'string' || (namespace != null && typeof namespace !== 'string')) return 'Other tool';
    if (typeof namespace === 'string' && namespace.startsWith('mcp__')) return qualifiedMcpLabel(namespace + '__' + name);
    if (!namespace && name.startsWith('mcp__')) return qualifiedMcpLabel(name);
    return DIRECT.get(namespace ? namespace + '.' + name : name) ?? 'Other tool';
}

export function toolCounter(provider) {
    // Naming is deliberately the same in both project display modes.
    const calls = new Map(), turnStarts = new Map();
    let session, activeTurn;

    function started(callId, at, name, sessionId, owned = false) {
        if (!validId(callId) || at == null) return;
        const sessionScoped = provider === 'codex' && /^item[_:-]\d+$/.test(callId);
        if (sessionScoped && !sessionId) return;
        const id = sessionScoped ? sha('tokencortex:session-tool:' + provider + ':' + sessionId + ':' + callId) :
            sha('tokencortex:tool:' + provider + ':' + callId);
        let previous = calls.get(id);
        if (session?.linked && previous && owned !== previous.owned) {
            if (!owned) return;
            previous = null;
        }
        if (previous?.conflict) return;
        const label = previous ? reconcileToolLabel(previous.name,name) : name;
        if (!previous || at < previous.at || label !== previous.name || (owned && !previous.owned)) {
            calls.set(id, {at:Math.min(previous?.at ?? at, at), name:label ?? previous.name,
                session:previous?.session ?? sessionId, owned:owned || !!previous?.owned,
                conflict:label === null ? name : null});
        }
    }

    function codex(event, at) {
        const p = event?.payload;
        if (!p || typeof p !== 'object') return;
        if (event.type === 'session_meta') {
            if (!session && validId(p.id)) {
                session = {id:idOf(p.id), at:safeTime(p.timestamp)?.at ?? at, fork:validId(p.forked_from_id),
                    linked:validId(p.parent_thread_id)};
            }
            return;
        }
        // Some linked sessions copy pre-creation history without a fork marker.
        if (session?.linked && session.at != null && at != null && at < session.at) session.fork = true;
        const turn = idOf(p.turn_id);
        if (event.type === 'event_msg' && p.type === 'task_started') {
            activeTurn = turn;
            const start = safeTime(p.started_at)?.at ?? at;
            if (turn && start != null) turnStarts.set(turn, start);
            return;
        }
        if (event.type === 'event_msg' && DONE.has(p.type)) {
            if (!turn || turn === activeTurn) activeTurn = null;
            return;
        }
        if (NON_START.has(p.status) || at == null) return;
        let label, callId = p.call_id ?? p.id;
        if (event.type === 'event_msg' && p.type === 'mcp_tool_call_begin') {
            label = mcpLabel(p.invocation?.server,p.invocation?.tool);
        } else if (event.type === 'event_msg' && p.type === 'mcp_tool_call_end' && typeof p.invocation?.tool === 'string') {
            label = mcpLabel(p.invocation.server,p.invocation.tool);
        } else if (event.type === 'event_msg' && p.item?.type === 'McpToolCall' &&
            MCP_ITEM_STATES.get(p.type)?.has(p.item.status) && typeof p.item.tool === 'string') {
            label = mcpLabel(p.item.server,p.item.tool);
            callId = p.item.id;
        } else if (event.type === 'response_item') {
            if (p.type === 'function_call' || p.type === 'custom_tool_call') label = toolLabel(p.name, p.namespace);
            else if (p.type === 'mcp_call') label = mcpLabel(p.server_label,p.name);
            else label = NATIVE.get(p.type);
        }
        if (!label) return;
        const turnStart = turnStarts.get(turn ?? activeTurn);
        const owned = session?.at != null && turnStart != null && turnStart >= session.at && at >= turnStart;
        if (session?.fork && !owned) return;
        started(callId, at, label, session?.id ?? null, owned);
    }

    function recorded(event) {
        const at = safeTime(event?.timestamp)?.at;
        if (provider === 'codex') {
            codex(event, at);
            return;
        }
        if (provider !== 'claude' || event?.type !== 'assistant' ||
            (event.message?.role != null && event.message.role !== 'assistant') ||
            !Array.isArray(event.message?.content)) return;
        const sessionId = validId(event.sessionId) ? sha('claude:session:' + event.sessionId) : null;
        for (const block of event.message.content) {
            if (block?.type === 'mcp_tool_use') {
                started(block.id, at, mcpLabel(block.server_name,block.name), sessionId);
            } else if (block?.type === 'tool_use' || block?.type === 'server_tool_use') {
                started(block.id, at, toolLabel(block.name), sessionId);
            }
        }
    }

    function finish() {
        const readings = [];
        for (const [id,entry] of calls) {
            if (session?.fork && !entry.owned) continue;
            const observation = {id, day:dateKey(entry.at), name:entry.name, session:entry.session};
            readings.push(observation);
            // Send conflicting evidence to the same quarantine used across separate files.
            if (entry.conflict) readings.push({...observation,name:entry.conflict});
        }
        return readings;
    }

    return {recorded, finish};
}

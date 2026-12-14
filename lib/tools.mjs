import { dateKey, safeTime, sha } from './counters.mjs';

const DIRECT = new Map([
    ['functions.exec', 'Functions Exec'], ['exec', 'Functions Exec'],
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
    ['Bash', 'Bash'], ['Read', 'Read file'], ['Edit', 'Edit file'], ['Write', 'Write file'],
    ['Glob', 'Find files'], ['Grep', 'Search text'], ['WebSearch', 'Web search'], ['WebFetch', 'Web fetch'],
    ['Agent', 'Start agent'], ['Task', 'Start agent'], ['Skill', 'Skill'], ['TodoWrite', 'Task list'],
    ['NotebookEdit', 'Edit notebook'], ['AskUserQuestion', 'Ask user'], ['ToolSearch', 'Find tools'],
]);
const MCP_SERVICES = new Map([
    ['github', 'GitHub'], ['figma', 'Figma'], ['slack', 'Slack'], ['playwright', 'Playwright'],
    ['filesystem', 'Filesystem'], ['browser', 'Browser'], ['firecrawl', 'Firecrawl'],
    ['terminal', 'Terminal'], ['linear', 'Linear'], ['notion', 'Notion'], ['blender', 'Blender'],
    ['node_repl', 'Node REPL'],
]);
const NATIVE = new Map([
    ['local_shell_call', 'Terminal'], ['shell_call', 'Terminal'], ['web_search_call', 'Web search'],
    ['file_search_call', 'Search files'], ['computer_call', 'Computer'], ['image_generation_call', 'Image generation'],
    ['code_interpreter_call', 'Code interpreter'], ['apply_patch_call', 'Apply patch'],
    ['tool_search_call', 'Find tools'],
]);
const MCP_PREFIXES = [...MCP_SERVICES.keys()];
const NON_START = new Set(['queued', 'pending', 'planned', 'requested', 'cancelled', 'canceled']);
const DONE = new Set(['task_complete', 'task_completed', 'turn_aborted', 'turn_completed']);

const validId = value => typeof value === 'string' && /^[A-Za-z0-9_:.\-]{1,2048}$/.test(value);
const idOf = value => validId(value) ? sha(value) : null;

function mcpLabel(value) {
    if (typeof value !== 'string') return 'MCP';
    const [, service, operation] = value.split('__', 3);
    const server = service === 'codex_apps' && typeof operation === 'string'
        ? MCP_PREFIXES.find(key => operation.startsWith(key + '_'))
        : service;
    return MCP_SERVICES.get(server) ?? 'MCP';
}

function toolLabel(name, namespace) {
    if (typeof name !== 'string') return 'Other tool';
    if (name.startsWith('mcp__')) return mcpLabel(name);
    if (typeof namespace === 'string' && namespace.startsWith('mcp__')) return mcpLabel(namespace + '__' + name);
    return DIRECT.get(namespace ? namespace + '.' + name : name) ?? 'Other tool';
}

export function toolCounter(provider) {
    // Naming is deliberately the same in both project display modes.
    const calls = new Map(), turnStarts = new Map();
    let session, activeTurn;

    function started(callId, at, name, sessionId, owned = false) {
        if (!validId(callId) || at == null) return;
        const id = sha('tokencortex:tool:' + provider + ':' + callId);
        let previous = calls.get(id);
        if (session?.linked && previous && owned !== previous.owned) {
            if (!owned) return;
            previous = null;
        }
        const generic = label => label === 'Other tool' || label === 'MCP';
        const label = previous && !generic(previous.name) ? previous.name : name;
        if (!previous || at < previous.at || label !== previous.name || (owned && !previous.owned)) {
            calls.set(id, {at:Math.min(previous?.at ?? at, at), name:label,
                session:previous?.session ?? sessionId, owned:owned || !!previous?.owned});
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
        let label;
        if (event.type === 'event_msg' && p.type === 'mcp_tool_call_begin') {
            label = MCP_SERVICES.get(p.invocation?.server) ?? 'MCP';
        } else if (event.type === 'response_item') {
            if (p.type === 'function_call' || p.type === 'custom_tool_call') label = toolLabel(p.name, p.namespace);
            else if (p.type === 'mcp_call') label = MCP_SERVICES.get(p.server_label) ?? 'MCP';
            else label = NATIVE.get(p.type);
        }
        if (!label) return;
        const turnStart = turnStarts.get(turn ?? activeTurn);
        const owned = session?.at != null && turnStart != null && turnStart >= session.at && at >= turnStart;
        if (session?.fork && !owned) return;
        started(p.call_id ?? p.id, at, label, session?.id ?? null, owned);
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
            if (block?.type !== 'tool_use' && block?.type !== 'server_tool_use') continue;
            started(block.id, at, toolLabel(block.name), sessionId);
        }
    }

    function finish() {
        return [...calls.entries()].filter(([, entry]) => !session?.fork || entry.owned)
            .map(([id, entry]) => ({id, day:dateKey(entry.at), name:entry.name, session:entry.session}));
    }

    return {recorded, finish};
}

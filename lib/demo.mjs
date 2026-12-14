const DAY_MS = 86400000;
const START = Date.UTC(2026, 0, 1);
const DAY_COUNT = 365;
const ACTIVE_DAYS = 30;
const DEMO_EFFORTS = ['low', 'high', 'ultra', null, 'medium'];

// These are fictional project descriptions and fixed, self-contained profiles.
const PROJECTS = [
    { kind: 'tooling', size: 's', purpose: 'developer_tool', models: ['gpt-5.3-codex', 'gpt-5.4'], roles: ['developer', 'explorer', 'test_executor'] },
    { kind: 'web', size: 'm', purpose: 'visualization', models: ['gpt-5.5', 'gpt-6.2-sol'], roles: ['frontend_specialist', 'developer', 'independent_reviewer'] },
    { kind: 'web', size: 'xs', purpose: 'publishing', models: ['gpt-5.4', 'gpt-5.5'], roles: ['content_manager', 'explorer', 'independent_reviewer'] },
    { kind: 'service', size: 'l', purpose: 'automation', models: ['gpt-6.2-sol', 'gpt-5.3-codex'], roles: ['architect', 'orchestrator', 'security_specialist'] },
    { kind: 'mobile', size: 'm', purpose: 'mobile', models: ['gpt-5.5', 'gpt-6.2-sol'], roles: ['engine_specialist', 'frontend_specialist', 'test_executor'] },
];

const ROLE_ORDER = [
    'main', 'guardian', 'architect', 'orchestrator', 'developer', 'explorer',
    'independent_reviewer', 'test_executor', 'security_specialist',
    'frontend_specialist', 'engine_specialist', 'content_manager',
];

const projectId = index => 'p0' + (index + 1);
const dateAt = index => new Date(START + index * DAY_MS).toISOString().slice(0, 10);

// Fixed seeds keep the scenario independent of the machine, clock and user.
function generator(state) {
    return () => {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        return (state >>> 0) / 4294967296;
    };
}

function addParts(target, key, parts) {
    const vector = target[key] ??= [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < vector.length; i++) vector[i] += parts[i];
}

function splitTokens(total, session, role, day, random) {
    // Guardian traffic is reported without a known breakdown in this scenario.
    if (role === 'guardian') return [0, 0, 0, 0, 0, total];

    const output = Math.floor(total * (.015 + .045 * random()));
    const reasoning = Math.floor(total * (.009 + .035 * random()));
    const cacheWrite = Math.floor(total * (.003 + .025 * random()));
    const cacheRead = Math.floor(total * (.38 + .4 * random() + .06 * (session % 6 === 0)));
    const unclassified = day % 19 === 0 ? Math.floor(total * .015) : 0;
    const input = total - output - reasoning - cacheWrite - cacheRead - unclassified;
    return [input, cacheRead, output, reasoning, cacheWrite, unclassified];
}

/** Generate the fictional payload for the demo. This does not read local usage. */
export function demoUsage() {
    const scenario = generator(0x7bc2d915);
    // Keep existing sessions and launch peaks stable when filling the opening view.
    const extraSessions = generator(0x7e35bcaf);
    const days = {};
    const tools = {totals:{},days:{},partial:false};
    const roles = Object.fromEntries(ROLE_ORDER.map(role => [role, 0]));
    const projectContext = Object.fromEntries(PROJECTS.map(({kind,size,purpose},i) =>
        [projectId(i), {kind,size,purpose}]));
    let tokens = 0;
    let minutes = 0;

    for (let i = 0; i < DAY_COUNT; i++) {
        const date = dateAt(i);
        const row = days[date] = {hours:null, tokens:null, turns:null, models:{}, projects:{}, agents:{}};
        const launch = [68, 141, 215, 287, 351, 363, 364].includes(i);
        const workday = (i + 3) % 7 < 5; // Jan 1, 2026 is Thursday.
        const summerBreak = i >= 187 && i < 194;
        const missing = !launch && (summerBreak || scenario() > (workday ? .76 : .24));
        const quiet = !launch && i % 47 === 0;
        const recent = i >= DAY_COUNT - ACTIVE_DAYS;
        if (missing && !recent) continue;

        row.tokens = 0;
        row.turns = 0;
        row.hours = 0;
        row.work = [];
        if (quiet && !recent) continue; // An observed zero, separate from a missing day.
        const random = missing || quiet ? extraSessions : scenario;

        const phase = i < 74 ? 0 : i < 146 ? 1 : i < 213 ? 2 : i < 292 ? 3 : 4;
        const secondProject = (phase + (i % 3 === 0 ? 2 : 1)) % PROJECTS.length;
        const sessions = launch ? 36 + Math.floor(random() * 18) : 3 + Math.floor(random() * 18);
        const work = new Map();
        const effortSamples = recent ? new Map() : null;
        let dayMinutes = 0;
        for (let j = 0; j < sessions; j++) {
            // Major projects stay active for weeks, with side projects and short release peaks.
            const side = random();
            const p = i === DAY_COUNT-1 && j < PROJECTS.length ? j :
                side < .69 ? phase : side < .93 ? secondProject : Math.floor(random() * PROJECTS.length);
            const project = PROJECTS[p], id = projectId(p);
            const roleSeed = random();
            const role = i === DAY_COUNT-1 && j < ROLE_ORDER.length ? ROLE_ORDER[j] :
                roleSeed < .22 ? 'main' : roleSeed < .29 ? 'guardian' :
                    project.roles[Math.floor(random() * project.roles.length)];
            const model = role === 'guardian' ? 'guardian_unreported' : project.models[random() < .72 ? 0 : 1];
            const volume = Math.round((12e6 + random() ** 2 * 217e6) * (launch ? 1.59 : 1));
            const parts = splitTokens(volume,j,role,i,random);

            addParts(row.models,model,parts);
            addParts(row.projects[id] ??= {},model,parts);
            const byModel = row.agents[id] ??= {};
            addParts(byModel[model] ??= {},role,parts);
            if (effortSamples && parts[3]>0) {
                // A fixture schedule records effort independently of token volume and RNG.
                const sample = effortSamples.get(model) ?? 0;
                effortSamples.set(model,sample+1);
                const level = DEMO_EFFORTS[sample % DEMO_EFFORTS.length];
                if (level) {
                    const byProject = (row.efforts ??= {})[id] ??= {};
                    const levels = ((byProject[model] ??= {})[role] ??= {});
                    levels[level] = (levels[level] ?? 0)+parts[3];
                }
            }
            row.tokens += volume;
            const tasks = 4 + Math.round(volume / 2.4e6 * (.6 + random() * .8));
            const duration = 7 + Math.round(volume / 2.2e6 * (.75 + random() * .75));
            row.turns += tasks;
            dayMinutes += duration;
            const key = id+'|'+model+'|'+role;
            if (!work.has(key)) work.set(key,[id,model,role,0,0]);
            const tuple = work.get(key);
            tuple[3] += duration * 60000;
            tuple[4] += tasks;
            roles[role]++;
        }
        row.work = [...work.values()];
        // Separate deterministic call series, without changing the existing token fixture.
        const actions = tools.days[date] = {};
        for (const [index,name] of ['Terminal','Read file','Apply patch','Search text','Web search',
            'MCP · GitHub','Start agent','MCP · Playwright','Wait for agent','View image','Read skill','List skills'].entries()) {
            const volume = Math.round(sessions * (1.2 + Math.sin(i*.27+index)) * 14 / (index+1)**1.45);
            if (!volume) continue;
            actions[name] = volume;
            tools.totals[name] = (tools.totals[name] ?? 0) + volume;
        }
        row.hours = dayMinutes / 60;
        tokens += row.tokens;
        minutes += dayMinutes;
    }

    return {
        date: dateAt(DAY_COUNT-1),
        tokens,
        hours: minutes / 60,
        roles,
        tools,
        days,
        partial: true,
        projectContext,
    };
}

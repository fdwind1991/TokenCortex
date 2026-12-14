// Static calibration only. No local files, dates of activity, project identities,
// tool arguments or original project-to-model associations enter the demo.
const DAY_MS = 86400000;
const START = Date.UTC(2025, 11, 15);
const DAY_COUNT = 365;
const PROJECT_COUNT = 176;
const MIX = [3490547189, 187904441438, 303387710, 218558964, 23449016, 11731476];
const sum = values => values.reduce((a,b) => a+b,0);
const TOTAL = sum(MIX);
const DEMO_EFFORTS = ['low', 'high', 'ultra', null, 'medium'];
const MODELS = [
    ['gpt-6.1-sol', 83003593844],
    ['gpt-6.2-sol', 52709000000],
    ['gpt-5.5', 19109000000],
    ['gpt-5.6-sol', 9541900000],
    ['codex-auto-review', 8211200000],
    ['gpt-6-sol', 5264600000],
    ['gpt-5.4', 4051000000],
    ['gpt-6.2-astra', 2816900000],
    ['gpt-6.3-astra', 2697300000],
    ['gpt-6.1-terra', 1810300000],
    ['gpt-reserve', 594440000],
    ['gpt-5.3-codex', 425890000],
    ['gpt-6-astra', 397770000],
    ['claude-opus', 333030000],
    ['gpt-6-luna', 326930000],
    ['claude-sonnet', 310280000],
    ['gpt-5.3-codex-spark', 223690000],
    ['claude-haiku', 109830000],
    ['gpt-5.6-terra', 10375000],
    ['turn_gap', 4834900],
    ['other', 235630],
    ['qwen2.5-coder:7b', 16419],
];

const ROLE_ORDER = [
    'main', 'guardian', 'architect', 'orchestrator', 'developer', 'explorer',
    'independent_reviewer', 'test_executor', 'security_specialist',
    'frontend_specialist', 'engine_specialist', 'content_manager',
];

const projectId = index => 'p' + String(index + 1).padStart(3, '0');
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

function shuffle(items, random) {
    for (let i=items.length-1;i>0;i--) {
        const j=Math.floor(random()*(i+1));
        [items[i],items[j]]=[items[j],items[i]];
    }
    return items;
}

// Round cumulative boundaries so that every integer token is assigned once.
function distribute(total, weights) {
    const scale=total/sum(weights);
    let cumulative=0, previous=0;
    return weights.map((weight,index)=>{
        cumulative+=weight;
        const end=index===weights.length-1 ? total : Math.round(cumulative*scale);
        const value=end-previous;
        previous=end;
        return value;
    });
}

// Split shuffled synthetic sessions at each budget boundary. This preserves
// both margins without exporting a real session, connection or time series.
function assign(sessions, key, budgets) {
    const output=[];
    let i=0, left=budgets[0][1];
    for (const session of sessions) {
        let volume=session.volume;
        while (volume>0) {
            const take=Math.min(volume,left);
            output.push({...session,[key]:budgets[i][0],volume:take});
            volume-=take;
            left-=take;
            if (!left) left=budgets[++i]?.[1];
        }
    }
    if (i!==budgets.length || !output.every(s=>Number.isSafeInteger(s.volume))) throw new Error('Unbalanced demo');
    return output;
}

function calendar(random) {
    // Invent the calendar afresh, including an uninterrupted last month and
    // two explicit zero days. No day is copied from the original history.
    const early=shuffle(Array.from({length:DAY_COUNT-32},(_,i)=>i),random).slice(0,131);
    const active=[...early,...Array.from({length:30},(_,i)=>DAY_COUNT-30+i)];
    const featured=[12664000000, 9380000000, 7910000000, 6470000000];
    const peakDays=[DAY_COUNT-8,DAY_COUNT-3,DAY_COUNT-1,DAY_COUNT-15];
    const regular=active.filter(i=>!peakDays.includes(i));
    const weights=regular.map(i=>(.035+random()**2)*(.16+2.6*(i/DAY_COUNT)**4));
    const amounts=distribute(TOTAL-sum(featured),weights);
    const budgets=regular.map((i,n)=>[dateAt(i),amounts[n]]);
    peakDays.forEach((i,n)=>budgets.push([dateAt(i),featured[n]]));
    const days={};
    for (let i=0;i<DAY_COUNT;i++) {
        const zero=i===DAY_COUNT-32 || i===DAY_COUNT-31;
        const value=zero ? 0 : null;
        const row=days[dateAt(i)]={hours:value,tokens:value,turns:value,models:{},projects:{},agents:{}};
        if (zero) row.work=[];
    }
    return {days,budgets};
}

function sampleProjects(random) {
    const projectContext={}, sessions=[];
    const largest=[61188000000,41344000000,26163000000,7986000000];
    const weights=Array.from({length:PROJECT_COUNT-largest.length},(_,i)=>1/(i+6)**1.85);
    const amounts=[...largest,...distribute(TOTAL-sum(largest),weights)];
    // The kinds and sizes are fictional. The viewer supplies stable letter
    // suffixes for these broad categories, with no names or original IDs.
    const kinds=['repository','repository','folder','repository','service','tooling','web','mobile'];
    amounts.forEach((total,i)=>{
        const id=projectId(i);
        const kind=kinds[i%kinds.length];
        const size=['s','m','l','xl','xs'][Math.floor(random()*5)];
        projectContext[id]={kind,size};
        const weights=Array.from({length:Math.ceil(total/205e6)},()=>.2+random());
        for (const volume of distribute(total,weights)) sessions.push({id,volume});
    });
    return {projectContext,sessions};
}

function tokenMix(sessions, random) {
    const parts=sessions.map(({volume})=>[0,volume,0,0,0,0]);
    for (const index of [0,2,3,4,5]) {
        const weights=sessions.map(({volume,model})=>{
            if (index===3 && !model.startsWith('gpt-')) return 0;
            if (index===4 && !model.startsWith('claude-')) return 0;
            return volume*(.35+random());
        });
        distribute(MIX[index],weights).forEach((value,i)=>{
            parts[i][index]=value;
            parts[i][1]-=value;
        });
    }
    return parts;
}

/** A reproducible, fictional year calibrated to a rounded model distribution. */
export function demoUsage() {
    const random=generator(0x7bc2d915);
    const {days,budgets}=calendar(random);
    const {projectContext,sessions}=sampleProjects(random);
    const routes=assign(shuffle(sessions,random),'model',MODELS);
    const samples=assign(shuffle(routes,random),'date',budgets);
    const parts=tokenMix(samples,random);
    const tools={totals:{},days:{},partial:false};
    const roles=Object.fromEntries(ROLE_ORDER.map(role=>[role,0]));
    let minutes=0;

    samples.forEach(({date,id,model,volume},i)=>{
        const row=days[date];
        if (row.tokens===null) {
            row.tokens=row.turns=row.hours=0;
            row.work=[];
        }
        const role=random()<.22 ? 'main' : ROLE_ORDER[Math.floor(random()*ROLE_ORDER.length)];
        const vector=parts[i];
        addParts(row.models,model,vector);
        addParts(row.projects[id] ??= {},model,vector);
        const byModel=row.agents[id] ??= {};
        addParts(byModel[model] ??= {},role,vector);
        const effort=DEMO_EFFORTS[i%DEMO_EFFORTS.length];
        if (effort && vector[3]>0) {
            const byProject=(row.efforts ??= {})[id] ??= {};
            const levels=((byProject[model] ??= {})[role] ??= {});
            levels[effort]=(levels[effort] ?? 0)+vector[3];
        }
        const tasks=1+Math.round(volume/1.35e6*(.45+random()));
        const duration=1+Math.round(volume/1.1e6*(.45+random()));
        let group=row.work.find(([p,m,r])=>p===id && m===model && r===role);
        if (!group) row.work.push(group=[id,model,role,0,0]);
        group[3]+=duration*60000;
        group[4]+=tasks;
        roles[role]++;
        row.tokens+=volume;
        row.turns+=tasks;
        minutes+=duration;
    });
    for (const [index,[date,row]] of Object.entries(days).entries()) {
        if (!row.tokens) continue;
        row.hours=sum(row.work.map(tuple=>tuple[3]))/3600000;
        const actions=tools.days[date]={};
        for (const [n,name] of ['Terminal','Read file','Apply patch','Search text','Web search',
            'MCP · GitHub','Start agent','MCP · Playwright','Wait for agent','View image','Read skill','List skills'].entries()) {
            const count=Math.round(row.turns*(1.3+Math.sin(index*.27+n))*2.4/(n+1)**1.25);
            if (!count) continue;
            actions[name]=count;
            tools.totals[name]=(tools.totals[name] ?? 0)+count;
        }
    }
    return {date:dateAt(DAY_COUNT-1),tokens:TOTAL,hours:minutes/60,roles,tools,days,partial:true,projectContext};
}

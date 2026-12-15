import {activityStatus, createRendererLifecycle, usageBounds} from './dashboard-core.mjs';
import {createMobileLayout, MOBILE_QUERY} from './mobile-layout.mjs';
import {loadBrainAnatomy} from './brain-anatomy.mjs';
import {createNetworkFibres} from './brain-network-fibres.mjs';
import {createBrainImpactField} from './brain-impact.mjs';
import {brainProjectionGLSL,projectBrainPoint,frameBrain} from './brain-projection.mjs';
import {createBrainCamera} from './brain-camera.mjs';

(() => {
    const root = document.querySelector('[data-usage]');
    if (!root || root.dataset.usageReady) return;
    root.dataset.usageReady = '1';
    const standalone = root.hasAttribute('data-standalone');
    const demoAssembly = standalone && document.documentElement.hasAttribute('data-hosted-demo');
    const meshURL = root.dataset.mesh || new URL('brain.points.json',import.meta.url);
    const dialog = root.querySelector('dialog');
    const opener = root.querySelector('[data-open]');
    const get = selector => dialog.querySelector(selector);
    const all = selector => [...dialog.querySelectorAll(selector)];
    const copy = key => get('[data-copy="' + key + '"]').textContent.trim();
    const locale = root.lang;
    const number = new Intl.NumberFormat(locale, {maximumFractionDigits:2});
    const usd = new Intl.NumberFormat(locale, {style:'currency', currency:'USD', currencyDisplay:'code', maximumFractionDigits:2});
    const compact = new Intl.NumberFormat(locale, {notation:'compact', maximumFractionDigits:2});
    const percent = new Intl.NumberFormat(locale, {style:'percent', maximumFractionDigits:1});
    const percentage = { format: value => value > 0 && value < .001 ? '<' + percent.format(.001) : percent.format(value) };
    const shortDate = new Intl.DateTimeFormat(locale, {day:'numeric', month:'short', timeZone:'UTC'});
    const fullDate = new Intl.DateTimeFormat(locale, {dateStyle:'long', timeZone:'UTC'});
    const monthName = new Intl.DateTimeFormat(locale, {month:'short', timeZone:'UTC'});
    const units = {
        day:new Intl.NumberFormat(locale, {style:'unit', unit:'day'}),
        hour:new Intl.NumberFormat(locale, {style:'unit', unit:'hour'})
    };
    const metrics = ['tokens','hours','turns'];
    const mixKeys = ['freshInput','cacheRead','output','reasoning','cacheWrite','uncategorized'];
    const roles = ['main','subs','guardian','other'];

    const dayMs = 86400000;
    const valid = value => Number.isFinite(value) && value >= 0;
    const epoch = date => Date.parse(date + 'T00:00:00Z');
    const iso = timestamp => new Date(timestamp).toISOString().slice(0,10);
    const format = (value, metric = 'tokens') => {
        if (!valid(value)) return '—';
        if (metric==='cache') return percentage.format(value);
        if ((metric==='hoursPerTask' || metric==='hours') && value>0 && value<.01) return '<'+number.format(.01);
        return (metric==='tokens'||metric==='efficiency' ? compact : metric==='cost'||metric==='costPerTask' ? usd : number).format(value);
    };
    function workAmount(value,metric,partial) {
        if (!partial || !valid(value)) return format(value,metric);
        // A rounded-up duration would overstate the known lower bound.
        if (metric==='hours') {
            if (value>0 && value<.01) return '> 0';
            value=Math.floor(Math.round(value*3600000)/36000)/100;
        }
        return '≥ '+format(value,metric);
    }
    const sum = values => values.reduce((total, value) => total + value, 0);
    const metricName = key => key==='cache'?copy('mCache'):key==='efficiency'?copy('mEfficiency'):
        get('[data-metric="' + key + '"] > span > span').textContent.trim();
    const button = (text, value) => Object.assign(document.createElement('button'), {textContent:text, type:'button', value});
    const readLink = () => /^#codex-usage(?:-(\d{4}-\d{2}-\d{2}))?$/.exec(location.hash);

    function totals(rows) {
        const models = new Map();
        for (const {models:chartModels} of rows) {
            for (const [model, vector] of Object.entries(chartModels ?? {})) {
                if (!Array.isArray(vector) || vector.length !== mixKeys.length || !vector.every(valid)) continue;
                const current = models.get(model) ?? mixKeys.map(() => 0);
                vector.forEach((value, index) => { current[index] += value; });
                models.set(model, current);
            }
        }
        return models;
    }

    function estimate(models) {
        const estimates = [...models].map(([model, vector]) => window.codexApiEstimate?.(model, vector))
            .filter(value => value && valid(value.usd) && valid(value.pricedTokens) && value.pricedTokens > 0);
        return {usd:sum(estimates.map(value => value.usd)), pricedTokens:sum(estimates.map(value => value.pricedTokens))};
    }


    // Keep an explicit choice on quiet days. Break equal token volumes in stable roster order.
    function overviewRole(roster,totals,focus,limit=1) {
        if (focus) return [focus];
        return roster.filter(key=>totals.get(key)>0).sort((a,b)=>totals.get(b)-totals.get(a)).slice(0,limit);
    }

    function matchesFilter(selection, key) {
        return selection == null || (Array.isArray(selection) ? selection.includes(key) : selection === key);
    }

    function projectBreakdown(days, filters, source, knownRoles, limit = 2, includeQuiet = false) {
        const [, modelFilter, mixFilter, roleFilter = null] = filters;
        const projects = new Map();
        const combined = source === 'all';
        const combineRoles = (row, project, model, mix, value) => {
            if (!project.startsWith('codex:') || !model.startsWith('codex:')) return [];
            const parts = row.codexAgents?.[project]?.[model];
            if (!parts) return [];
            const index = mixKeys.indexOf(mix);
            const roles = Object.entries(parts).map(([role, vector]) => [role, vector?.[index]]);
            // Attribution is useful only when the recorded role slices fit this exact token bucket.
            if (roles.some(([, n]) => !Number.isSafeInteger(n) || n < 0) ||
                roles.reduce((total, [, n]) => total+n, 0) > value) return [];
            return roles;
        };
        const add = (ranking, name, value) => ranking.set(name, (ranking.get(name) ?? 0)+value);
        for (const {row, records} of days) {
            for (const {keys:[project, model, mix, role], value} of records) {
                const inMix = mixFilter == null || mix === mixFilter;
                if (!matchesFilter(modelFilter,model) || (!includeQuiet && !inMix)) continue;
                const roles = combined ? combineRoles(row, project, model, mix, value) : role == null ? [] : [[role,value]];
                const selected = roles.filter(([key]) => matchesFilter(roleFilter,key));
                const tokens = roleFilter === null ? value : selected.reduce((total, [, n]) => total+n, 0);
                if (!tokens) continue;
                if (!projects.has(project)) projects.set(project,{tokens:0, models:new Map(), roles:new Map(), attributed:0});
                if (!inMix) continue;
                const summary = projects.get(project);
                summary.tokens += tokens;
                add(summary.models, model, tokens);
                for (const [key, count] of selected) {
                    if (!count || !knownRoles.has(key)) continue;
                    add(summary.roles, key, count);
                    summary.attributed += count;
                }
            }
        }
        const top = ranking => [...ranking].sort(([a,x],[b,y]) => y-x || a.localeCompare(b)).slice(0,limit);
        return new Map([...projects].map(([key,{tokens,models,roles,attributed}]) =>
            [key,{tokens, models:top(models), roles:top(roles), unattributed:tokens-attributed}]));
    }

    function projectReport(days, filters, source, knownRoles, dimension = 0) {
        const [project = null, model = null,, role = null] = filters;
        const scope = typeof (dimension === 1 ? model : project) === 'string' ? days : [];
        const inProject = id => matchesFilter(project,id);
        const tokenProjects = new Map(), tokenModels = new Map(), tokenRoles = new Map();
        const accumulate = (target,entries) => {
            for (const [key,count] of entries) target.set(key,(target.get(key) ?? 0) + count);
        };
        const rank = counts => [...counts].sort(([a,x],[b,y]) => y-x || a.localeCompare(b));
        let tokens = null, unattributed = 0;
        for (const [id,summary] of projectBreakdown(scope,filters,source,knownRoles,Infinity,true)) {
            if (!inProject(id)) continue;
            tokens = (tokens ?? 0) + summary.tokens;
            unattributed += summary.unattributed;
            if (summary.tokens) tokenProjects.set(id,summary.tokens);
            accumulate(tokenModels,summary.models);
            accumulate(tokenRoles,summary.roles);
        }
        // A recorded empty day is distinguishable from a work-only day.
        if (tokens===null && scope.length && scope.every(({row})=>row.tokens===0)) tokens=0;
        const emptyWork = () => ({turns:null, ms:null, partialHours:false});
        const work = emptyWork(), byProject = new Map(), byModel = new Map(), byRole = new Map();
        let timedTurns=0, mixed=false;
        const add = (bucket, ms, count, timed) => {
            bucket.turns = (bucket.turns ?? 0) + count;
            if (timed>0) bucket.ms = (bucket.ms ?? 0) + ms;
            if (timed<count) bucket.partialHours = true;
        };
        const addTo = (ranking, key, ms, count, timed) => {
            if (!ranking.has(key)) ranking.set(key,emptyWork());
            add(ranking.get(key),ms,count,timed);
        };
        const reading = ({turns,ms,partialHours}) => ({turns,hours:ms === null ? null : ms/3600000,partialHours});
        const combined = source === 'all';
        const workField = combined ? 'codexWork' : 'work';
        for (const {row} of scope) {
            if (!Array.isArray(row[workField])) continue;
            // Exact five-field tuples stay unchanged. Optional duration
            // coverage refers to the original row index, before filtering.
            const durations=new Map();
            const coverageRows=row[workField+'Durations'];
            if (Array.isArray(coverageRows)) for (const entry of coverageRows) {
                if (!Array.isArray(entry) || entry.length!==3) continue;
                const [index,known,timed]=entry;
                if (!Number.isSafeInteger(index) || index<0 || !Number.isSafeInteger(known) || known<0 ||
                    !Number.isSafeInteger(timed) || timed<=0 || timed>=row[workField][index]?.[4]) continue;
                durations.set(index,durations.has(index) ? null : {known,timed});
            }
            for (const [index,tuple] of row[workField].entries()) {
                if (!Array.isArray(tuple) || tuple.length !== 5) continue;
                const [id, modelId, roleId, ms, count] = tuple;
                if (typeof id !== 'string' || !inProject(id) || typeof modelId !== 'string' || typeof roleId !== 'string' ||
                    (combined && (!id.startsWith('codex:') || !modelId.startsWith('codex:'))) ||
                    !matchesFilter(model,modelId) || !matchesFilter(role,roleId) ||
                    !Number.isSafeInteger(count) || count <= 0) continue;
                const coverage=ms===null && durations.get(index);
                const known=coverage ? coverage.known : ms;
                const timed=coverage ? coverage.timed : Number.isSafeInteger(ms) && ms>=0 ? count : 0;
                if (coverage) mixed=true;
                timedTurns+=timed;
                add(work,known,count,timed);
                addTo(byProject,id,known,count,timed);
                addTo(byModel,modelId,known,count,timed);
                addTo(byRole,roleId,known,count,timed);
            }
        }
        return {
            tokens,
            projects:rank(tokenProjects),
            models:rank(tokenModels),
            roles:rank(tokenRoles),
            unattributed,
            ...reading(work),
            ...(mixed ? {timedTurns} : {}),
            workProjects:new Map([...byProject].sort(([a,x],[b,y]) => y.turns-x.turns || a.localeCompare(b))
                .map(([key,bucket])=>[key,reading(bucket)])),
            workModels:new Map([...byModel].map(([key,bucket])=>[key,reading(bucket)])),
            workRoles:new Map([...byRole].map(([key,bucket])=>[key,reading(bucket)])),
        };
    }

    // Only the coarse kinds, purposes and tiers from the validated feed reach the page.
    function describeProjects(context, vocabulary, copy, useNames = false) {
        const projects=new Map();
        const groups=new Map();
        for (const id of Object.keys(context).sort()) {
            const {kind,size,purpose}=context[id];
            const base=copy('kind'+kind[0].toUpperCase()+kind.slice(1));
            const name=(useNames ? context[id].name : null) ?? vocabulary.get(purpose+'_'+kind) ?? vocabulary.get(purpose) ?? base;
            if (!groups.has(name)) groups.set(name,[]);
            groups.get(name).push(id);
            const measured = ['xs','s','m','l','xl'].includes(size);
            projects.set(id,{name,base,size:measured ? size : null, sizeEvidence:size});
        }
        // Sort by persistent alias, never by today's changing volume or the visible subset.
        for (const ids of groups.values()) {
            if (ids.length<2) continue;
            ids.forEach((id,index)=>{
                let suffix='';
                for (let i=index+1;i>0;i=Math.floor((i-1)/26)) suffix=String.fromCharCode(65+(i-1)%26)+suffix;
                projects.get(id).name+=' '+suffix;
            });
        }
        return projects;
    }


    function usageIndex(data) {
        const mixIndex = new Map(mixKeys.map((key, index) => [key, index]));
        const hasRoles = Object.values(data.days ?? {}).some(day => day.agents != null);
        const days = Object.entries(data.days ?? {}).map(([date, row]) => {
            const records = [];
            let reasoningShare=0;
            if (valid(row.tokens)) {
                let attributed = 0;
                const projects = row.projects ?? {unknown:row.models ?? {}};
                for (const [project, models] of Object.entries(projects)) {
                    for (const [model, vector] of Object.entries(models)) {
                        const slices = row.agents?.[project]?.[model];
                        for (const [role, parts] of slices ? Object.entries(slices) : [[null,vector]]) {
                            const start=attributed;
                            for (let index = 0; index < mixKeys.length; index++) {
                                const value = parts[index];
                                if (!valid(value) || value === 0) continue;
                                const keys = [project,model,mixKeys[index]];
                                if (role !== null) keys.push(role);
                                records.push({keys,value});
                                attributed += value;
                            }
                            const amount=parts[mixIndex.get('reasoning')];
                            if (valid(amount) && amount>0 && attributed>start) {
                                reasoningShare=Math.max(reasoningShare,amount/(attributed-start));
                            }
                        }
                    }
                }
                // Totals in the legacy feed can precede both project and model attribution.
                if (row.projects == null && attributed < row.tokens) {
                    records.push({keys:['unknown', 'other', 'uncategorized'], value:row.tokens - attributed});
                }
            }
            return {stamp:epoch(date), row, records, reasoningShare};
        }).sort((a,b) => a.stamp - b.stamp);

        function aggregate(daysArray, filters) {
            const [project, model, mix, role = null] = filters;
            const groups = Array.from({length:hasRoles?4:3}, () => new Map());
            const models = new Map();
            const records = [];
            let tokens = 0;
            let measured = 0;
            // A legacy record without a role only affects a matching project, model and token type.
            const roleGaps = new Set();
            for (const day of daysArray) {
                if (valid(day.row.tokens)) measured++;
                for (const record of day.records) {
                    const {keys, value} = record;
                    if (!matchesFilter(project,keys[0]) || !matchesFilter(model,keys[1]) ||
                        (mix !== null && keys[2] !== mix)) continue;
                    if (!matchesFilter(role,keys[3])) {
                        if (keys[3] == null) roleGaps.add(day.row);
                        continue;
                    }
                    records.push(record);
                    tokens += value;
                    const modelKey = keys[1];
                    let vector = models.get(modelKey);
                    if (!vector) {
                        vector = Array(mixKeys.length).fill(0);
                        models.set(modelKey, vector);
                    }
                    vector[mixIndex.get(keys[2])] += value;
                    for (let index = 0; index < groups.length; index++) {
                        const group = groups[index];
                        const key = keys[index];
                        group.set(key, (group.get(key) ?? 0) + value);
                    }
                }
            }
            measured -= roleGaps.size;
            return {tokens:tokens || (measured && !roleGaps.size ? 0 : null), models, groups, records, measured, roleGaps};
        }

        return {days, aggregate, hasRoles};
    }

    // Work belongs to the completion day. A task may have no token reading
    // that day, and there is no duration or count for an individual token type.
    function workIndex(days) {
        const readings=new WeakMap();
        const keys=[new Set(),new Set(),null,new Set()];
        for (const day of days) {
            const {work}=day.row;
            if (!Array.isArray(work)) continue;
            const samples={hours:[],turns:[]};
            for (const [project,model,role,ms,count] of work) {
                if (!Number.isSafeInteger(count) || count<=0) continue;
                const route=[project,model,null,role];
                samples.turns.push({keys:route,value:count});
                samples.hours.push({keys:route,value:Number.isSafeInteger(ms) && ms>=0 ? ms/3600000 : null});
                for (const i of [0,1,3]) keys[i].add(route[i]);
            }
            readings.set(day,{samples,activeHours:valid(day.row.hours) ? samples.hours.filter(record=>record.value>0) : []});
        }
        const records=(day,mode)=>{
            const reading=readings.get(day);
            return (mode==='hours' ? reading?.activeHours : valid(day.row.turns) ? reading?.samples.turns : null) ?? [];
        };
        function select(span,mode,filters,except=-1) {
            const groups=[new Map(),new Map(),null,new Map()];
            const known=[new Set(),new Set(),null,new Set()];
            const gaps=[new Set(),new Set(),null,new Set()];
            const selected=[];
            let total=0, measured=0, partial=false;
            const [project,model,,role]=filters;
            for (const day of span) {
                const dayTotal=day.row[mode];
                const samples=readings.get(day)?.samples;
                if (!samples || (!samples.turns.length && dayTotal>0)) {
                    if (dayTotal===0) measured++;
                    else if (valid(dayTotal)) return null;
                    continue;
                }
                let matched=false, observed=false;
                for (const record of samples[mode]) {
                    const {keys,value}=record;
                    if ((except!==0 && !matchesFilter(project,keys[0])) ||
                        (except!==1 && !matchesFilter(model,keys[1])) ||
                        (except!==3 && !matchesFilter(role,keys[3]))) continue;
                    matched=true;
                    if (value===null || !valid(dayTotal)) {
                        partial=true;
                        for (const i of [0,1,3]) gaps[i].add(keys[i]);
                        continue;
                    }
                    observed=true;
                    for (const i of [0,1,3]) known[i].add(keys[i]);
                    if (!value) continue;
                    selected.push(record);
                    total+=value;
                    for (const i of [0,1,3]) groups[i].set(keys[i],(groups[i].get(keys[i]) ?? 0)+value);
                }
                if (observed || (!matched && valid(dayTotal))) measured++;
            }
            const reading=(dim,key)=>{
                const incomplete=gaps[dim].has(key);
                const value=measured && (!incomplete || known[dim].has(key)) ? groups[dim].get(key) ?? 0 : null;
                return {value,partial:incomplete};
            };
            return {groups,records:selected,total:measured ? total : null,measured,partial,reading};
        }
        return {records,keys,select};
    }

    function yearGPU(gl) {
        const instanced=gl.getExtension('ANGLE_instanced_arrays');
        const arrays=gl.getExtension('OES_vertex_array_object');
        if (!instanced || !arrays) return null;

        const program=gl.createProgram();
        function attach(kind,source) {
            const shader=gl.createShader(kind);
            gl.shaderSource(shader,source);
            gl.compileShader(shader);
            gl.attachShader(program,shader);
            gl.deleteShader(shader);
        }
        attach(gl.VERTEX_SHADER,`
            attribute vec3 corner;
            attribute vec3 block;
            attribute vec3 amountOpacityMarker;
            uniform vec4 projection;
            uniform vec4 screen;
            uniform float unit, unfold;
            varying mediump vec2 uv;
            varying mediump float side, amount, ground, flatMark;

            void main() {
                uv=corner.xy;
                side=corner.z;
                amount=amountOpacityMarker.x;
                ground=amountOpacityMarker.y;
                flatMark=amountOpacityMarker.z;
                float hi=.42*smoothstep(.50,.80,unfold);
                float lo=-hi;
                float c=projection.x;
                float s=projection.y;
                float a=projection.z;
                float b=projection.w;
                vec3 p;
                if (side<.5) {
                    p=vec3(s>0. ? hi : lo,mix(lo,hi,uv.x),uv.y*block.z);
                } else if (side<1.5) {
                    p=vec3(mix(lo,hi,uv.x),c>0. ? hi : lo,uv.y*block.z);
                } else {
                    p=vec3(mix(lo,hi,uv.x),mix(lo,hi,uv.y),block.z);
                }
                p.z*=smoothstep(.65,1.,unfold);
                p.xy+=block.xy;
                vec2 at=screen.xy+unit*vec2(p.x*c-p.y*s,(p.x*s+p.y*c)*a-p.z*b);
                gl_Position=vec4(2.*at.x/screen.z-1.,1.-2.*at.y/screen.w,0.,1.);
            }`);
        attach(gl.FRAGMENT_SHADER,`
            precision mediump float;
            uniform vec3 ink, accent;
            uniform float outline, opacity;
            varying mediump vec2 uv;
            varying mediump float side, amount, ground, flatMark;

            void main() {
                if (flatMark>.5) {
                    float edge=min(min(uv.x,1.-uv.x),min(uv.y,1.-uv.y));
                    if (side<1.5 || edge>outline) discard;
                    float crisp=1.-smoothstep(outline*.58,outline,edge);
                    gl_FragColor=vec4(ink*crisp,crisp)*opacity;
                } else if (ground>0.) {
                    gl_FragColor=vec4(ink*ground,ground)*opacity;
                } else {
                    vec3 shade=accent;
                    if (side<.5) shade*=.62;
                    else if (side<1.5) shade*=.82;
                    else shade=mix(accent,vec3(1.),.24*(1.-amount));
                    gl_FragColor=vec4(shade,1.)*opacity;
                }
            }`);
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program,gl.LINK_STATUS)) {
            gl.deleteProgram(program);
            return null;
        }
        const projection=gl.getUniformLocation(program,'projection');
        const screen=gl.getUniformLocation(program,'screen');
        const unit=gl.getUniformLocation(program,'unit');
        const unfold=gl.getUniformLocation(program,'unfold');
        const ink=gl.getUniformLocation(program,'ink');
        const accent=gl.getUniformLocation(program,'accent');
        const outline=gl.getUniformLocation(program,'outline');
        const opacity=gl.getUniformLocation(program,'opacity');
        const vao=arrays.createVertexArrayOES();
        const vertexBuffer=gl.createBuffer();
        const valuesBuffer=gl.createBuffer();
        const corners=[[0,0],[1,0],[1,1],[0,0],[1,1],[0,1]];
        const geometry=new Float32Array([0,1,2].flatMap(side=>corners.flatMap(([u,v])=>[u,v,side])));
        const previousVAO=gl.getParameter(arrays.VERTEX_ARRAY_BINDING_OES);
        const previousArray=gl.getParameter(gl.ARRAY_BUFFER_BINDING);
        arrays.bindVertexArrayOES(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER,vertexBuffer);
        gl.bufferData(gl.ARRAY_BUFFER,geometry,gl.STATIC_DRAW);
        const corner=gl.getAttribLocation(program,'corner');
        gl.enableVertexAttribArray(corner);
        gl.vertexAttribPointer(corner,3,gl.FLOAT,false,12,0);
        gl.bindBuffer(gl.ARRAY_BUFFER,valuesBuffer);
        for (const [name,offset] of [['block',0],['amountOpacityMarker',12]]) {
            const location=gl.getAttribLocation(program,name);
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location,3,gl.FLOAT,false,24,offset);
            instanced.vertexAttribDivisorANGLE(location,1);
        }
        arrays.bindVertexArrayOES(previousVAO);
        gl.bindBuffer(gl.ARRAY_BUFFER,previousArray);

        const sceneProgram=gl.getParameter(gl.CURRENT_PROGRAM);
        let pool=new Float32Array(0), lastGrid, instances=0, disposed=false;
        const draw=(grid,frame) => {
            if (disposed || gl.isContextLost() || !frame.w || !frame.h || !(frame.unit>0)) return false;
            const progress=frame.unfold ?? 1;
            if (!grid.length || progress<=.50) return true;
            const required=(grid.length+1)*6;
            const grow=required>pool.length;
            if (grow) pool=new Float32Array(2**Math.ceil(Math.log2(required)));
            let cursor=0, selected;
            function instance(point,mark) {
                pool[cursor++]=point.x;
                pool[cursor++]=point.y;
                pool[cursor++]=point.height;
                pool[cursor++]=Math.min(1,(point.tokens || 0)/Math.max(frame.peak,.000001));
                pool[cursor++]=point.height ? 0 : point.tokens===null ? .065 : .16;
                pool[cursor++]=mark;
            }
            const upload=grid!==lastGrid;
            if (upload) {
                for (const point of grid) {
                    instance(point,0);
                    if (point.stamp===frame.selected) selected=point;
                }
                // The final instance paints only the selected outline, even over foreground blocks.
                if (selected) instance(selected,1);
                instances=cursor/6;
            }
            try {
                arrays.bindVertexArrayOES(vao);
                gl.bindBuffer(gl.ARRAY_BUFFER,valuesBuffer);
                if (grow) gl.bufferData(gl.ARRAY_BUFFER,pool.byteLength,gl.DYNAMIC_DRAW);
                if (upload) {
                    gl.bufferSubData(gl.ARRAY_BUFFER,0,pool.subarray(0,cursor));
                    lastGrid=grid;
                }
                gl.useProgram(program);
                gl.uniform4f(projection,frame.c,frame.s,frame.a,frame.b);
                gl.uniform4f(screen,frame.origin[0],frame.origin[1],frame.w,frame.h);
                gl.uniform1f(unit,frame.unit);
                gl.uniform1f(unfold,progress);
                gl.uniform1f(opacity,Math.min(1,(progress-.50)/.26));
                gl.uniform3fv(ink,frame.ink);
                gl.uniform3fv(accent,frame.accent);
                gl.uniform1f(outline,Math.max(.06,Math.min(.24,.86/(frame.unit*Math.max(.34,frame.a)))));
                instanced.drawArraysInstancedANGLE(gl.TRIANGLES,0,18,instances);
                return true;
            } finally {
                arrays.bindVertexArrayOES(previousVAO);
                gl.bindBuffer(gl.ARRAY_BUFFER,previousArray);
                gl.useProgram(sceneProgram);
            }
        };
        draw.dispose=()=>{
            if (disposed) return;
            disposed=true;
            arrays.deleteVertexArrayOES(vao);
            gl.deleteBuffer(vertexBuffer);
            gl.deleteBuffer(valuesBuffer);
            gl.deleteProgram(program);
            pool=new Float32Array(0);
            lastGrid=null;
        };
        return draw;
    }


    function terrain(scene, points, choose, selection, drawYear, preview, committed, signal) {
        const canvas = scene.querySelector('canvas');
        const ctx = canvas.getContext('2d');
        let yaw, pitch, drag, frame, hoverFrame, hits = [];
        function reset() {
            yaw = -.24;
            pitch = .80;
            requestDraw();
        }
        function requestDraw() {
            if (!scene.hidden && !frame) frame = requestAnimationFrame(draw);
        }
        function draw() {
            const peak = Math.max(.000001,...points.map(p => p.tokens || 0));
            frame = null;
            const w = canvas.clientWidth, h = canvas.clientHeight;
            if (!w || !h) return;
            const ratio = Math.min(3,devicePixelRatio || 1);
            if (canvas.width !== Math.round(w * ratio)) canvas.width = Math.round(w * ratio);
            if (canvas.height !== Math.round(h * ratio)) canvas.height = Math.round(h * ratio);
            ctx.resetTransform();
            ctx.clearRect(0,0,canvas.width,canvas.height);
            const style = getComputedStyle(scene);
            const accent = getComputedStyle(canvas).color;
            const ink = style.color;
            const c = Math.cos(yaw), s = Math.sin(yaw), a = Math.sin(pitch), b = Math.cos(pitch);
            const wrap = w < 600 ? 27 : 53;
            const grid = points.map(p => {
                const x = p.week % wrap, y = p.day + Math.floor(p.week / wrap) * 15;
                return {...p,x,y,depth:x*s + y*c, height:p.tokens ? .1 + 6*p.tokens/peak : 0};
            }).sort((u,v) => u.depth - v.depth);
            const project = (x,y,z) => [x*c-y*s,(x*s+y*c)*a-z*b];
            const corners = grid.flatMap(p => [project(p.x,p.y,p.height),project(p.x,p.y,0)]);
            const xs = corners.map(v => v[0]), ys = corners.map(v => v[1]);
            const left = Math.min(...xs), top = Math.min(...ys);
            const width = Math.max(...xs)-left, height = Math.max(...ys)-top;
            const unit = Math.min((w-26)/(width+1.6),(h-38)/(height+1.6));
            ctx.setTransform(ratio,0,0,ratio,0,0);
            const screen = (x,y,z) => {
                const [u,v] = project(x,y,z);
                return [w/2 + (u-left-width/2)*unit, h/2 + (v-top-height/2)*unit];
            };
            const rgb=color=>color.match(/[\d.]+/g).slice(0,3).map(v=>Number(v)/255);
            // Same projection for picking, month labels, the GPU mesh and the 2D fallback.
            const gpu=drawYear(grid,{c,s,a,b,unit,wrap,weekday:points[0].day,origin:screen(0,0,0),w,h,peak,
                selected:selection(),ink:rgb(ink),accent:rgb(accent)});
            const path = vertices => {
                const poly = new Path2D();
                vertices.forEach(([x,y],i) => i ? poly.lineTo(x,y) : poly.moveTo(x,y));
                poly.closePath();
                return poly;
            };
            function fill(poly,color,alpha) {
                if (gpu) return;
                ctx.globalAlpha = alpha;
                ctx.fillStyle = color;
                ctx.fill(poly);
            }
            hits = [];
            let marker;
            for (const p of grid) {
                const face = z => [[-.42,-.42],[.42,-.42],[.42,.42],[-.42,.42]]
                    .map(([dx,dy]) => screen(p.x+dx,p.y+dy,z));
                const cap = face(p.height), base = face(0);
                if (p.height) {
                    for (const edge of [s > 0 ? 1 : 3,c > 0 ? 2 : 0]) {
                        const next = (edge+1)%4;
                        const side = path([base[edge],base[next],cap[next],cap[edge]]);
                        fill(side,accent,1);
                        fill(side,'black',edge%2 ? .38 : .18);
                        hits.push([side,p]);
                    }
                }
                const lid = path(cap);
                fill(lid,p.height ? accent : ink,p.height ? 1 : p.tokens === null ? .065 : .16);
                if (p.height) fill(lid,'white',.24 * (1-p.tokens/peak));
                hits.push([lid,p]);
                if (p.stamp === selection()) marker = lid;
            }
            ctx.globalAlpha = 1;
            ctx.strokeStyle = ink;
            ctx.lineWidth = 1.6;
            if (marker && !gpu) ctx.stroke(marker);
            ctx.font = '11px ' + style.fontFamily;
            ctx.textAlign = 'center';
            ctx.fillStyle = ink;
            ctx.globalAlpha = .68;
            const labels = [];
            for (const p of grid) {
                if (!p.label) continue;
                const gap=wrap===27 ? 1.78 : 2.45;
                const [x,y] = screen(p.x,p.y+(c >= 0 ? gap : -6-gap),0);
                if (labels.some(([u,v]) => Math.abs(u-x)<34 && Math.abs(v-y)<15)) continue;
                labels.push([x,y]);
                ctx.fillText(p.label,Math.max(14,Math.min(w-14,x)),Math.max(11,Math.min(h-3,y+4)));
            }
        }
        function hit(x,y) {
            if (canvas.closest('[hidden],[inert]')) return null;
            const rect=canvas.getBoundingClientRect();
            ctx.save();
            ctx.resetTransform();
            const match=hits.findLast(([path])=>ctx.isPointInPath(path,x-rect.left,y-rect.top));
            ctx.restore();
            return match?.[1].stamp ?? null;
        }
        canvas.addEventListener('pointerdown',event=>{
            if (!event.isPrimary || event.button!==0) return;
            cancelAnimationFrame(hoverFrame);
            canvas.setPointerCapture(event.pointerId);
            drag={id:event.pointerId,x:event.clientX,y:event.clientY,yaw,pitch,before:committed()};
            if (event.pointerType!=='mouse') preview(hit(drag.x,drag.y));
        });
        canvas.addEventListener('pointermove',event=>{
            if (!drag) {
                if (event.pointerType!=='mouse' || event.buttons) return;
                cancelAnimationFrame(hoverFrame);
                hoverFrame=requestAnimationFrame(()=>preview(hit(event.clientX,event.clientY)));
                return;
            }
            if (drag.id!==event.pointerId) return;
            const dx=event.clientX-drag.x, dy=event.clientY-drag.y;
            if (!drag.moved && Math.hypot(dx,dy)<5) return;
            if (!drag.moved) preview(drag.before);
            drag.moved=true;
            yaw=drag.yaw+dx*.009;
            pitch=Math.max(.25,Math.min(1.48,drag.pitch+dy*.008));
            requestDraw();
        });
        canvas.addEventListener('pointerleave',()=>{
            cancelAnimationFrame(hoverFrame);
            if (!drag) preview(committed());
        });
        canvas.addEventListener('pointerup',event=>{
            if (drag?.id!==event.pointerId) return;
            const moved=drag.moved;
            drag=null;
            if (!moved) {
                const stamp=hit(event.clientX,event.clientY);
                if (stamp!==null) choose(stamp);
            }
        });
        canvas.addEventListener('pointercancel',event=>{
            if (event.pointerId!==drag?.id) return;
            preview(drag.before);
            drag=null;
        });
        canvas.addEventListener('lostpointercapture',event=>{
            if (event.pointerId===drag?.id) drag=null;
        });
        get('[data-reset-view]').addEventListener('click',reset);
        const observer=new ResizeObserver(requestDraw);
        observer.observe(canvas);
        signal.addEventListener('abort',()=>{
            observer.disconnect();
            cancelAnimationFrame(frame);
            cancelAnimationFrame(hoverFrame);
        },{once:true});
        reset();
        return requestDraw;
    }

    // Keep x on calendar time. Monotone cubic segments cannot overshoot either
    // endpoint. A gap uses a separate dashed chord and has no selectable value.
    function curve(values, ceiling) {
        const points = values.flatMap((v,i) => valid(v) ? [{
            i, x:values.length === 1 ? 320 : 640*i/(values.length-1), y:180-180*v/ceiling
        }] : []);
        let line = '', bridge = '', area = '', markers = '';
        const slope = (a,b) => (b.y-a.y)/(b.x-a.x);
        const tangent = i => {
            const prev = points[i-1], p = points[i], next = points[i+1];
            if (!prev || !next) return 0;
            const a = slope(prev,p), b = slope(p,next);
            return a*b <= 0 ? 0 : 2*a*b/(a+b);
        };
        points.forEach(({x,y,i},n) => {
            const prev = points[n-1];
            if (values.length <= 45 || !prev || i-prev.i>1 || points[n+1]?.i !== i+1)
                markers += 'M' + x + ' ' + y + 'h.01';
            if (!prev) return;
            const start = 'M' + prev.x + ' ' + prev.y;
            const d = (x-prev.x)/3;
            const segment = 'C' + [prev.x+d,prev.y+d*tangent(n-1),x-d,y-d*tangent(n),x,y].join(' ');
            if (i-prev.i === 1) {
                line += start + segment;
                area += start + segment + 'V180H' + prev.x + 'Z';
            } else bridge += start + segment;
        });

        points.forEach((point,i)=>{ point.tangent=tangent(i); });
        return {points,line,bridge,area,markers};
    }

    const reduced = matchMedia('(prefers-reduced-motion: reduce)');

    // Spatial correspondence only. The calendar reads its actual values from the daily series.
    // Split the narrow layout into two bands before sorting columns to avoid long crossing paths.
    function calendarSlots(points,wrap,weekday) {
        const slots=new Map();
        const sorted=points.slice().sort((a,b)=>b[1]-a[1]);
        const offset=day=>Math.ceil(Math.min(365,day)*points.length/365);
        for (let start=0; start<365;) {
            const end=Math.min(365,start ? start+wrap*7 : wrap*7-weekday);
            const band=sorted.slice(offset(start),offset(end)).sort((a,b)=>a[0]-b[0]);
            for (let day=start; day<end;) {
                const next=Math.min(end,day+7-(day+weekday)%7);
                const column=band.slice(offset(day)-offset(start),offset(next)-offset(start));
                column.sort((a,b)=>b[1]-a[1]);
                column.forEach((point,i)=>slots.set(point,Math.floor((offset(day)+i)*365/points.length)));
                day=next;
            }
            start=end;
        }
        return slots;
    }

    // Anatomical surface sampled from the site's Blender asset (Anderson Winkler, CC BY-SA 3.0).
    function cortexBridges(points,anchors,graph) {
        const owner=new Int32Array(points.length).fill(-1);
        const parent=new Int32Array(points.length);
        const sizes=new Int32Array(points.length).fill(1);
        const groups=[...anchors].sort(([a],[b])=>a<b ? -1 : a>b ? 1 : 0);
        const members=groups.map(([key,{active}],index)=>{
            const ids=[...active].sort((a,b)=>a-b);
            for (const id of ids) {
                owner[id]=index;
                parent[id]=id;
            }
            return ids;
        });
        function root(id) {
            while (id!==parent[id]) {
                parent[id]=parent[parent[id]];
                id=parent[id];
            }
            return id;
        }
        // Existing measured edges have zero additional cost.
        for (const {a,b,key} of graph.values()) {
            const group=owner[a];
            if (group===-1 || group!==owner[b] || groups[group]?.[0]!==key) continue;
            let x=root(a), y=root(b);
            if (x===y) continue;
            if (sizes[x]<sizes[y]) [x,y]=[y,x];
            parent[y]=x;
            sizes[x]+=sizes[y];
        }

        const bridges=[];
        function earlier(a,b,from,to) {
            return a<from || (a===from && b<to);
        }
        for (const [index,ids] of members.entries()) {
            if (ids.length<2) continue;
            const key=groups[index][0];
            const byRoot=new Map();
            for (const id of ids) {
                const component=root(id);
                if (!byRoot.has(component)) byRoot.set(component,[]);
                byRoot.get(component).push(id);
            }
            const parts=[...byRoot.values()], count=parts.length;
            if (count<2) continue;
            const inTree=new Uint8Array(count);
            const distances=new Float64Array(count).fill(Infinity);
            const starts=new Int32Array(count).fill(-1);
            const ends=new Int32Array(count).fill(-1);
            let current=0;

            // Prim on the contracted graph. Compute each cross-component point pair
            // once, keeping only the best connection for each unconnected component.
            for (let joined=1;joined<count;joined++) {
                inTree[current]=1;
                const attached=parts[current];
                let next=-1;
                for (let i=0;i<count;i++) {
                    if (inTree[i]) continue;
                    let best=distances[i], from=starts[i], to=ends[i];
                    for (const u of attached) {
                        const [x,y,z]=points[u];
                        for (const v of parts[i]) {
                            const p=points[v];
                            const dx=x-p[0], dy=y-p[1], dz=z-p[2];
                            const distance=dx*dx+dy*dy+dz*dz;
                            if (distance>best) continue;
                            const a=Math.min(u,v), b=Math.max(u,v);
                            if (distance===best && !earlier(a,b,from,to)) continue;
                            best=distance;
                            from=a;
                            to=b;
                        }
                    }
                    distances[i]=best;
                    starts[i]=from;
                    ends[i]=to;
                    if (next<0 || best<distances[next] ||
                        (best===distances[next] && earlier(from,to,starts[next],ends[next]))) next=i;
                }
                bridges.push({a:starts[next],b:ends[next],key});
                current=next;
            }
        }
        return bridges;
    }

    // The full unfiltered snapshot sets the available space. Reserve room for
    // both short bursts and long-running projects, even on days they are quiet.
    function projectProfile(days,recordsFor=day=>day.records,primary=0) {
        const totals=new Map(), peaks=new Map();
        const pairTotals=new Map(), pairPeaks=new Map();
        function byKey(map,key) {
            if (!map.has(key)) map.set(key,new Map());
            return map.get(key);
        }
        let maximum=0, sum=0;
        for (const day of days) {
            const records=recordsFor(day);
            const daily=new Map(), dailyPairs=new Map();
            let volume=0;
            for (const {keys,value} of records) {
                const key=keys[primary];
                daily.set(key,(daily.get(key) ?? 0)+value);
                volume+=value;
                const other=keys[1-primary];
                if (other!=null && value>0) {
                    const pairs=byKey(dailyPairs,key);
                    pairs.set(other,(pairs.get(other) ?? 0)+value);
                }
            }
            for (const [key,dayPairs] of dailyPairs) {
                const totals=byKey(pairTotals,key), peaks=byKey(pairPeaks,key);
                for (const [other,value] of dayPairs) {
                    totals.set(other,(totals.get(other) ?? 0)+value);
                    peaks.set(other,Math.max(value,peaks.get(other) ?? 0));
                }
            }
            for (const [key,value] of daily) {
                totals.set(key,(totals.get(key) ?? 0)+value);
                peaks.set(key,Math.max(peaks.get(key) ?? 0,value));
            }
            maximum=Math.max(maximum,volume);
            sum+=volume;
        }
        // Peaks on different days need headroom, but treating every burst as
        // simultaneous crowds sustained routes out of the annual view. Allocate
        // three parts by volume and one by relative peak. Each pair is then
        // checked against its own capacity before drawing.
        const share=(volume,peak)=>(3*volume+peak)/4;
        const weights=new Map();
        for (const [key,value] of totals) if (value>0)
            weights.set(key,share(value/sum,peaks.get(key)/maximum));
        const pairs=new Map();
        for (const [key,shares] of pairTotals) {
            const capacity=byKey(pairs,key);
            for (const [other,value] of shares) {
                capacity.set(other,share(value/totals.get(key),pairPeaks.get(key).get(other)/peaks.get(key)));
            }
        }
        return {weights,peaks,pairs,pairPeaks};
    }

    // The full-day or full-period project/model matrix is independent of
    // presentation order, active ports and model visibility.
    function modelPlan(records,model,primary=0,subset=null,pairProfile=null,pairPeaks=null) {
        const projects=new Map();
        for (const {keys,value} of records) {
            if (!(value>0)) continue;
            const key=keys[primary], id=keys[1-primary];
            if (!projects.has(key)) projects.set(key,{total:0,volumes:new Map()});
            const group=projects.get(key);
            group.total+=value;
            group.volumes.set(id,(group.volumes.get(id) ?? 0)+value);
        }
        // A token type or role can illuminate only part of each pair. The
        // complete matrix still determines where that pair lives.
        if (subset) {
            for (const group of projects.values()) group.selected=new Map();
            for (const {keys,value} of subset) {
                const group=projects.get(keys[primary]), id=keys[1-primary];
                if (group && value>0) group.selected.set(id,(group.selected.get(id) ?? 0)+value);
            }
        }
        const byName=([a],[b])=>String(a).localeCompare(String(b));
        const focus=Array.isArray(model) ? model.slice().sort() : model;
        const signature=JSON.stringify([focus,[...projects].sort(byName).map(([key,{volumes,selected}])=>
            [key,[...volumes].sort(byName).map(([id,value])=>[id,value,pairPeaks?.get(key)?.get(id)]),
                selected ? [...selected].sort(byName) : null])]);
        return {projects,model,signature,pairProfile,pairPeaks};
    }

    function cortexMesh(positions) {
        const points = [], cells = new Map(), outline = [], triangles = [];
        const step = .105, radius = .32;
        const key = (x,y,z) => (x+32)*4096+(y+32)*64+z+32;
        const distance = (a,b) => (a[0]-b[0])**2+(a[1]-b[1])**2+(a[2]-b[2])**2;
        for (let i=0;i<positions.length;i+=3) {
            const point = positions.slice(i,i+3);
            const id = key(...point.map(v => Math.floor(v/step)));
            if (!cells.has(id)) {
                cells.set(id,points.length);
                points.push(point);
            }
        }
        const neighbours = points.map((point,index) => {
            const [x,y,z] = point.map(v => Math.floor(v/step));
            const near = [];
            for (let i=x-3;i<=x+3;i++) for (let j=y-3;j<=y+3;j++) for (let k=z-3;k<=z+3;k++) {
                const other = cells.get(key(i,j,k));
                if (other !== undefined && other !== index) {
                    const d = distance(point,points[other]);
                    if (d<radius*radius) near.push({other,d});
                }
            }
            near.sort((a,b) => a.d-b.d || a.other-b.other);
            for (const {other} of near.slice(0,4)) if (other>index) outline.push(point,points[other]);
            if (near.length>2 && distance(points[near[0].other],points[near[1].other])<.038)
                triangles.push(point,points[near[0].other],points[near[1].other]);
            return near.slice(0,22);
        });

        function seed(value) {
            let hash = 2166136261;
            for (const char of value) hash = Math.imul(hash ^ char.charCodeAt(0),16777619);
            return hash >>> 0;
        }
        const ranking = new Map();
        function anchorRank(id) {
            if (!ranking.has(id)) {
                const code = seed(id);
                const x = (code % 997)/997*1.72-.86;
                const y = ((code >>> 10) % 491)/491*1.05-.49;
                const z = ((code >>> 19) % 173)/173*1.43-.72;
                const origin = [x,y,z];
                const distances = points.map(p => distance(p,origin));
                const ranked = points.map((_,i) => i).sort((a,b) => distances[a]-distances[b]);
                ranking.set(id,{ranked,distances,code});
            }
            return ranking.get(id);
        }

        // Plan one disjoint territory per project for the entire loaded history.
        // Spatial cuts use the original 3D points, never a camera or a day's rank.
        // Cut on diagonals through the two hemispheres. A large first split
        // should not sequester one side of the brain behind a single label.
        const axes=points.map(([x,y,z])=>[(x-z)*Math.SQRT1_2,y,(x+z)*Math.SQRT1_2]);
        const territories=new WeakMap();
        function mapProjects(weights) {
            if (territories.has(weights)) return territories.get(weights);
            const atlas=territoriesOf(weights,points.map((_,i)=>i),3,new Float32Array(points.length));
            territories.set(weights,atlas);
            return atlas;
        }
        // Split each parent in 3D, including its project/model subregions.
        // Sorting by absolute distance along one axis joined opposite sides
        // of a fold and produced long, misleading links across other routes.
        function territoriesOf(weights,vertices,reserve,distances) {
            const atlas=new Map();
            const ranked=Array.from(weights,([key,weight])=>({key,weight,hash:seed(String(key))}))
                .filter(group=>group.weight>0)
                .sort((a,b)=>b.weight-a.weight || a.hash-b.hash || String(a.key).localeCompare(String(b.key)));
            const groups=ranked.slice(0,vertices.length);
            const minimum=Math.min(reserve,Math.floor(vertices.length/Math.max(1,groups.length)));
            const extra=vertices.length-minimum*groups.length;
            const sum=groups.reduce((n,g)=>n+g.weight,0);
            let assigned=0, cumulative=0;
            for (const group of groups) {
                cumulative+=group.weight;
                const end=Math.round(extra*cumulative/sum);
                group.size=minimum+end-assigned;
                assigned=end;
            }
            // Stable key order keeps a rank change from permuting the two halves.
            groups.sort((a,b)=>a.hash-b.hash || String(a.key).localeCompare(String(b.key)));
            function divide(groups,ids) {
                if (groups.length===1) {
                    const {key,hash}=groups[0];
                    const centre=[0,0,0];
                    for (const i of ids) for (let d=0;d<3;d++) centre[d]+=points[i][d]/ids.length;
                    // Sticking to a real vertex avoids a hollow centre on a folded surface.
                    const core=ids.reduce((a,b)=>distance(centre,points[a])<=distance(centre,points[b]) ? a : b);
                    if (distances) {
                        for (const id of ids) distances[id]=distance(points[core],points[id]);
                        ids.sort((a,b)=>distances[a]-distances[b] || a-b);
                    } else ids.sort((a,b)=>distance(points[core],points[a])-distance(points[core],points[b]) || a-b);
                    atlas.set(key,{ids,distances,hash});
                    return;
                }
                let axis=0, widest=-1;
                for (let d=0;d<3;d++) {
                    let lo=Infinity, hi=-Infinity;
                    for (const i of ids) { lo=Math.min(lo,axes[i][d]); hi=Math.max(hi,axes[i][d]); }
                    if (hi-lo>widest) { widest=hi-lo; axis=d; }
                }
                ids.sort((a,b)=>axes[a][axis]-axes[b][axis] || a-b);
                let cut=groups[0].size, at=1;
                while (at<groups.length-1 && 2*cut+groups[at].size<ids.length) cut+=groups[at++].size;
                divide(groups.slice(0,at),ids.slice(0,cut));
                divide(groups.slice(at),ids.slice(cut));
            }
            if (groups.length) divide(groups,vertices);
            // More keys than vertices can still share a stable contact.
            if (vertices.length) for (const {key,hash} of ranked.slice(vertices.length)) {
                atlas.set(key,{ids:[vertices[hash%vertices.length]],distances,hash,shared:true});
            }
            return atlas;
        }

        // Every prefix starts at the same nucleus. Attach each new point to an
        // earlier neighbour, interleaving short cross-links as the front expands.
        function growProject({ids,hash},key) {
            const lines=[], inside=new Set([ids[0]]);
            function link(a,b) {
                if (a>b) [a,b]=[b,a];
                return {a,b,key,id:a*points.length+b,rank:lines.length};
            }
            // An atlas cut may split off part of a fold. Defer points that
            // have no short parent until the front reaches them. Disconnected
            // islands stay dark instead of drawing a chord through the brain.
            const queue=ids.slice(1);
            let deferred=0;
            for (let i=0;i<queue.length;i++) {
                const a=queue[i], earlier=neighbours[a].filter(({other})=>inside.has(other));
                let parent=earlier[0]?.other;
                if (parent===undefined) {
                    let best=radius*radius;
                    for (const b of inside) {
                        const d=distance(points[a],points[b]);
                        if (d<best) { best=d; parent=b; }
                    }
                }
                if (parent===undefined) {
                    queue.push(a);
                    if (++deferred===queue.length-i-1) break;
                    continue;
                }
                deferred=0;
                lines.push(link(a,parent));
                if (earlier.length>1 && inside.size%3===0 && i<queue.length-1) {
                    const offset=1+((Math.imul(a+1,1580030173)^hash)>>>0)%Math.min(4,earlier.length-1);
                    lines.push(link(a,earlier[offset].other));
                }
                inside.add(a);
            }
            return lines;
        }

        // A paired scene supplies the resolution of the original measurement.
        // Each route then fits its own unfiltered peak to its available lines.
        // Unpaired breakdowns retain the single project scale.
        const unitFloors=new WeakMap();
        function projectUnit(weights,peaks,unit,plan) {
            if (plan?.pairPeaks && plan.pairProfile) {
                if (!plan.effortScale) return unit;
                // Keep the nominal unit as well: the one-token minimum makes
                // recovering it from the detail unit ambiguous.
                plan.parentUnit=unit;
                return Math.max(1,unit*plan.effortScale);
            }
            if (unitFloors.get(peaks)?.weights!==weights) {
                const atlas=mapProjects(weights);
                let floor=0;
                for (const [key,value] of peaks) {
                    const area=atlas.get(key);
                    if (!area || !value) continue;
                    const capacity=(area.lines ??= growProject(area,key)).length;
                    if (capacity) floor=Math.max(floor,value/capacity);
                }
                unitFloors.set(peaks,{weights,floor});
            }
            return Math.max(unit,unitFloors.get(peaks).floor);
        }

        // Allocate once against a complete primary territory, using the
        // historical pair weights rather than the visible day or filter.
        const pairAreas=new WeakMap();
        function modelAreas(area,models) {
            if (!pairAreas.has(area)) pairAreas.set(area,new WeakMap());
            const cache=pairAreas.get(area);
            if (cache.has(models)) return cache.get(models);
            const routes=models.size===1 ? new Map([[models.keys().next().value,area]]) :
                territoriesOf(models,area.ids.slice(),1);
            cache.set(models,routes);
            return routes;
        }

        // Find distinct existing contacts for as many measured model/level
        // colours as possible. A stronger level can move to another eligible
        // contact to make room for a level recorded on fewer routes.
        function effortAreas(entries) {
            const colors=new Map(), reserved=new Map(), owners=new Map();
            for (const entry of entries) {
                for (const id of entry.route.active) if (!owners.has(id)) owners.set(id,entry);
                for (const [level,value] of entry.levels) {
                    const key=JSON.stringify([entry.model,level]);
                    if (!colors.has(key)) colors.set(key,{key,level,total:0,choices:[]});
                    const color=colors.get(key);
                    color.total+=value;
                    color.choices.push({entry,value});
                }
            }
            function match(color,seen) {
                for (const {entry} of color.choices) for (const id of entry.route.active) {
                    if (seen.has(id)) continue;
                    seen.add(id);
                    const prior=reserved.get(id);
                    if (prior && !match(prior.color,seen)) continue;
                    reserved.set(id,{color,entry});
                    return true;
                }
                return false;
            }
            const ranked=[...colors.values()].sort((a,b)=>b.total-a.total || a.key.localeCompare(b.key));
            for (const color of ranked) {
                color.choices.sort((a,b)=>b.value-a.value);
                match(color,new Set());
            }
            for (const [id,{entry,color}] of reserved) {
                owners.set(id,entry);
                entry.required.set(color.level,id);
            }
            for (const entry of entries) {
                const {route,required,levels}=entry;
                const members=[...route.active].filter(id=>owners.get(id)===entry);
                if (!members.length) continue;
                const weights=new Map([...levels].sort((a,b)=>Number(required.has(b[0]))-Number(required.has(a[0])) ||
                    b[1]-a[1] || a[0].localeCompare(b[0])).slice(0,members.length));
                const areas=territoriesOf(weights,members,1);
                const parts=new Map([...areas].map(([level,{ids}])=>[level,{active:new Set(ids),value:levels.get(level)}]));
                // Preserve territory sizes, swapping only when needed to give
                // a level the contact guaranteed by the matching.
                for (const [level,id] of required) {
                    const target=parts.get(level).active;
                    if (target.has(id)) continue;
                    const current=[...parts.values()].find(part=>part.active.has(id)).active;
                    const substitute=[...target].find(other=>!reserved.has(other));
                    const movable=substitute ?? [...target][0];
                    target.delete(movable);
                    target.add(id);
                    current.delete(id);
                    current.add(movable);
                }
                route.efforts=parts;
            }
        }

        function projectLayout(nodes,unit,weights,plan) {
            const atlas=mapProjects(weights);
            const regions=new Int32Array(points.length).fill(-1);
            const graph=new Map(), counts=new Map(), anchors=new Map(), effortEntries=[];
            // Keep the full territory of each matching pair across filters.
            // Only measured prefixes enter the graph and pulse paths.
            const coverage=plan?.nodes ? new Map() : undefined;
            nodes.forEach(({key,value},index)=>{
                const area=atlas.get(key);
                if (!area || !(value>0)) return;
                const models=plan?.projects.get(key);
                const {distances}=area;
                const active=new Set(), routes=models ? new Map() : undefined;
                let measured=0;
                function grow(route,amount,members,peak=0,parent=amount,channel) {
                    if (!(amount>0)) return;
                    members.add(route.ids[0]);
                    const lines=route.lines ??= growProject(route,key);
                    if (!lines.length) return;
                    // Reserve headroom up to this pair’s peak, even if it is
                    // filtered today. A crowded pair must never coarsen the
                    // resolution of unrelated projects. Reasoning inherits
                    // the very same limit at its fixed detail magnification.
                    const budget=(value,nominal,maximum)=>{
                        const quota=value/Math.max(nominal,maximum/lines.length);
                        return Math.min(lines.length,Math.round(quota+4*Number.EPSILON*quota));
                    };
                    const baseUnit=plan?.parentUnit ?? unit;
                    let count=budget(parent,baseUnit,peak);
                    // Each additional filter narrows the existing prefix. A
                    // small token type is compared to its own peak, without
                    // allocating any edges outside either parent selection.
                    for (const slice of plan?.limits ?? []) {
                        const value=slice.projects.get(key)?.volumes.get(channel) ?? 0;
                        const maximum=slice.pairPeaks.get(key)?.get(channel) ?? 0;
                        count=Math.min(count,budget(value,baseUnit,maximum));
                    }
                    const maximum=plan?.slicePeaks?.get(key)?.get(channel) ?? peak*(plan?.effortScale ?? 1);
                    count=Math.min(count,budget(amount,unit,maximum));
                    for (let i=0;i<count;i++) {
                        const edge=lines[i];
                        graph.set(edge.id,edge);
                        members.add(edge.a);
                        members.add(edge.b);
                    }
                    measured+=count;
                }
                if (!models) grow(area,value,active);
                else {
                    const areas=modelAreas(area,plan.pairProfile?.get(key) ?? models.volumes);
                    const selected=plan.model==null ? null : new Set(Array.isArray(plan.model) ? plan.model : [plan.model]);
                    for (const [other,total] of [...models.volumes].sort(([a],[b])=>String(a).localeCompare(String(b)))) {
                        if (selected && !selected.has(other)) continue;
                        const amount=models.selected ? Math.min(total,models.selected.get(other) ?? 0) : total;
                        if (!(amount>0)) continue;
                        const route=areas.get(other) ?? {ids:[area.ids[seed(String(other))%area.ids.length]],lines:[]};
                        const members=new Set();
                        const peak=plan.pairPeaks?.get(key)?.get(other);
                        grow(route,amount,members,peak,total,other);
                        if (coverage && !area.shared && !route.shared && areas.has(other)) {
                            const owner={project:key,model:other};
                            for (const id of route.ids) coverage.set(points[id],owner);
                        }
                        const strength=Math.sqrt(Math.min(1,amount/(peak || total)));
                        const reading={active:members,share:amount/models.total,value:amount,strength};
                        routes.set(other,reading);
                        const raw=plan.efforts?.get(other)?.get(key);
                        if (raw?.size) {
                            const levels=new Map([...raw].filter(([,n])=>n>0));
                            if ([...levels.values()].reduce((sum,n)=>sum+n,0)===amount) {
                                effortEntries.push({route:reading,model:other,levels,required:new Map()});
                            }
                        }
                        for (const point of members) active.add(point);
                    }
                }
                if (!active.size) return;
                // Choose among the permanently reserved pair nuclei. An
                // expanding outer edge must never move the cluster marker.
                let core=active.values().next().value;
                if (routes) for (const route of routes.values()) {
                    const id=route.active.values().next().value;
                    if (distances[id]<distances[core] || (distances[id]===distances[core] && id<core)) core=id;
                }
                for (const id of active) regions[id]=index;
                anchors.set(key,{core,active,distances,nearby:[core],routes});
                counts.set(key,measured);
            });
            if (effortEntries.length) effortAreas(effortEntries);
            return {regions,graph,counts,anchors,coverage};
        }

        // The two labels of a route identify the same piece of tissue. Model
        // focus only changes the lookup used by colour, hit testing and ports.
        function focusLayout(physical,nodes,focus) {
            // Keep the strongest measured contacts as fixed landmarks. A model
            // used across several projects must never light an empty midpoint.
            if (!physical.landmarks) {
                const ranked=[];
                for (const [project,anchor] of physical.anchors) for (const [model,route] of anchor.routes) {
                    if (route.efforts) {
                        for (const [level,{active,value}] of route.efforts) {
                            ranked.push({key:active.values().next().value,project,model,value,active,level});
                        }
                    } else {
                        const core=route.active.values().next().value;
                        ranked.push({key:core,project,model,value:route.value,active:route.active});
                    }
                }
                physical.landmarks=ranked.sort((a,b)=>b.value-a.value || a.key-b.key).slice(0,ranked.some(r=>r.level) ? 8 : 4);
            }
            if (!focus) return {...physical,physical,focus};
            const index=new Map(nodes.map(({key},i)=>[key,i]));
            const regions=new Int32Array(points.length).fill(-1);
            const anchors=new Map(), graph=new Map(), counts=new Map();
            for (const [project,{routes,distances}] of physical.anchors) {
                for (const [model,route] of routes) {
                    const i=index.get(model);
                    if (i===undefined) continue;
                    if (!anchors.has(model)) {
                        const core=route.active.values().next().value;
                        anchors.set(model,{core,active:new Set(),nearby:[core],distances,routes:new Map()});
                        counts.set(model,0);
                    }
                    const anchor=anchors.get(model);
                    anchor.routes.set(project,route);
                    for (const id of route.active) {
                        anchor.active.add(id);
                        regions[id]=i;
                    }
                }
            }
            for (const [id,edge] of physical.graph) {
                const key=nodes[regions[edge.a]].key;
                graph.set(id,{...edge,key});
                counts.set(key,counts.get(key)+1);
            }
            return {regions,graph,counts,anchors,physical,focus};
        }

        function partition(nodes,total,unit,weights,plan,physical) {
            if (weights && plan?.nodes) {
                const shared=physical ?? projectLayout(total>0 ? plan.nodes : [],unit,weights,plan);
                return focusLayout(shared,nodes,plan.focus);
            }
            if (weights) return projectLayout(total>0 ? nodes : [],unit,weights,plan);
            const regions = new Int16Array(points.length).fill(-1);
            const groups = nodes.map(({key,value},index) => ({
                key,value,index,quota:value>0 && total>0 ? Math.max(Math.round(value/unit) ? 2 : 1,Math.floor(value/total*points.length)) : 0,
                rank:anchorRank(String(key)),ids:[]
            })).filter(g => g.quota);
            if (!groups.length) return {regions,graph:new Map(),counts:new Map(),anchors:new Map()};
            const allocated = groups.reduce((sum,g) => sum+g.quota,0);
            groups.sort((a,b) => a.quota-b.quota || String(a.key).localeCompare(String(b.key)));
            groups.at(-1).quota += points.length-allocated;

            // Reserve compact regions around each smaller group's stable centre first.
            for (const group of groups) {
                for (const id of group.rank.ranked) {
                    if (regions[id] !== -1) continue;
                    regions[id] = group.index;
                    group.ids.push(id);
                    if (group.ids.length===group.quota) break;
                }
            }

            const graph = new Map(), counts = new Map(), anchors = new Map();
            for (const group of groups) {
                const {key,index,ids,rank,value} = group;
                // Keep both a stable centre and a few outer candidates for useful leaders when turning.
                const nearby = ids.slice(0,20);
                const stride = Math.max(1,Math.floor((ids.length-nearby.length)/24));
                for (let i=nearby.length;i<ids.length;i+=stride) nearby.push(ids[i]);
                const active=new Set();
                anchors.set(key,{nearby,distances:rank.distances,active});
                const target = Math.round(value/unit);
                const candidates = [];
                const visited = new Set();
                function consider(a,b,d) {
                    if (a>b) [a,b] = [b,a];
                    const id = a*points.length+b;
                    if (visited.has(id)) return;
                    visited.add(id);
                    // Stable distributed ordering keeps existing links visible when activity grows.
                    const hash = (Math.imul(a+1,1580030173) ^ Math.imul(b+1,3812015801) ^ rank.code) >>> 0;
                    const phase = Math.min(1,Math.sqrt(Math.min(rank.distances[a],rank.distances[b]))/1.65);
                    const order = hash/4294967296+.65*d;
                    candidates.push({a,b,key,id,phase,order});
                }
                if (target) {
                    for (const a of ids) for (const {other:b,d} of neighbours[a]) {
                        if (regions[b]===index) consider(a,b,d);
                    }
                    // Gaps in the sampling can leave a small group with too few short pairs.
                    // Consider its closest additional pairs, with a bound on geometric distance.
                    if (candidates.length<target) {
                        for (let i=0;i<ids.length;i++) {
                            for (let j=i+1;j<ids.length;j++) {
                                const a=ids[i], b=ids[j], d=distance(points[a],points[b]);
                                if (d<.25) consider(a,b,d+1);
                            }
                        }
                    }
                    candidates.sort((a,b) => a.order-b.order || a.id-b.id);
                }
                const actual = Math.min(target,candidates.length);
                for (let i=0;i<actual;i++) {
                    const edge=candidates[i];
                    graph.set(edge.id,edge);
                    active.add(edge.a); active.add(edge.b);
                }
                // A tiny measured group has one coloured, pickable dot.
                if (!actual && ids.length) active.add(Math.min(...ids));
                counts.set(key,actual);
            }
            return {regions,graph,counts,anchors};
        }

        return {points,outline,triangles,partition,projectUnit};
    }

    function strongestKey(group) {
        let key=null, maximum=0;
        for (const [id,n] of group) if (id!=null && n>maximum) { key=id; maximum=n; }
        return key;
    }

    // Camera navigation follows a measured branch without silently adding any filters.
    function networkBranch(scope,filters,upper,layer) {
        const parent=upper===null ? null : filters[upper] ?? strongestKey(scope.groups[upper]);
        let targets=scope.groups[layer];
        if (parent && !filters[upper] && !filters[layer]) {
            targets=new Map();
            for (const {keys,value} of scope.records) if (keys[upper]===parent && keys[layer]!=null) {
                targets.set(keys[layer],(targets.get(keys[layer])||0)+value);
            }
        }
        const key=filters[layer] ?? strongestKey(targets);
        return [[upper,parent],[layer,key]].filter(([,id])=>id!=null);
    }

    // Tool calls are observations in a source's own calendar, independent of token filters.
    function toolActivity(buckets,focus=null) {
        const sums=new Map();
        let total=0, peak=0;
        const values=buckets.map(day=>{
            let count=0, selected=0;
            for (const [name,n] of Object.entries(day ?? {})) {
                if (!Number.isSafeInteger(n) || n<=0) continue;
                sums.set(name,(sums.get(name) ?? 0)+n);
                count+=n;
                if (name===focus) selected=n;
            }
            total+=count;
            peak=Math.max(peak,count);
            return (focus ? selected : count) || null;
        });
        return {sums,values,total,peak,count:focus ? sums.get(focus) ?? 0 : total};
    }

    function recordedSplit(groups) {
        const value=key=>groups.get(key) ?? 0;
        const input=value('freshInput')+value('cacheRead')+value('cacheWrite');
        const output=value('output')+value('reasoning');
        const unclassified=value('uncategorized');
        // A missing breakdown is never evidence for a zero reading.
        return {input:input || (unclassified ? null : 0),output:output || (unclassified ? null : 0),unclassified};
    }

    const effortNames={none:'None',minimal:'Minimal',low:'Low',medium:'Medium',high:'High',xhigh:'Extra high',ultra:'Ultra'};

    function displayRGB(value) {
        const match=value.match(/[\d.]+(?:e[+-]?\d+)?/gi);
        const scale=value.startsWith('color(srgb ') ? 1 : 255;
        return match ? match.slice(0,3).map(v=>Number(v)/scale) : [.7,.7,.7];
    }

    function effortColor(key,base='var(--pin)') {
        const tint={none:'#b7bfdb',minimal:'#8bafff',low:'#50ebd2',medium:'#98baff',high:'#ff9f56',xhigh:'#ff79b5',ultra:'#db81ff'}[key];
        return tint ? 'color-mix(in srgb,'+base+' 24%,'+tint+')' : 'var(--muted)';
    }

    // The branch describes its parent model even when the token mix is narrowed.
    // Effort is a setting recorded on the turn, never inferred from token volume.
    function modelReasoning(span,filters,scope,source,weights=null) {
        const [project,model,,role]=filters;
        const mix=scope.groups[2];
        const {output,unclassified}=recordedSplit(mix);
        const measured=mix.get('reasoning') ?? 0;
        const provider=source==='all' ? model.split(':')[0] : source;
        const complete=scope.tokens>0 && !scope.roleGaps.size && !unclassified;
        const count=measured || (complete && provider==='codex' ? 0 : null);
        const levels=new Map();
        const configured=new Set();
        const residual=new Map();
        if (weights) {
            weights.clear();
            for (const {keys:[id,,mix],value} of scope.records) {
                if (mix==='reasoning' && matchesFilter(project,id)) residual.set(id,(residual.get(id) ?? 0)+value);
            }
        }
        for (const {row} of span) {
            if (measured) for (const [id,models] of Object.entries(row.efforts ?? {})) {
                if (!matchesFilter(project,id)) continue;
                for (const [name,efforts] of Object.entries(models[model] ?? {})) {
                    if (!matchesFilter(role,name)) continue;
                    for (const [key,n] of Object.entries(efforts)) {
                        if (!Object.hasOwn(effortNames,key) || !Number.isSafeInteger(n) || n<=0) continue;
                        levels.set(key,(levels.get(key) ?? 0)+n);
                        if (!weights) continue;
                        if (!weights.has(key)) weights.set(key,new Map());
                        const projects=weights.get(key);
                        projects.set(id,(projects.get(id) ?? 0)+n);
                        residual.set(id,(residual.get(id) ?? 0)-n);
                    }
                }
            }
            for (const [id,models] of Object.entries(row.effortSettings ?? {})) {
                if (!matchesFilter(project,id)) continue;
                for (const [name,settings] of Object.entries(models[model] ?? {})) {
                    if (!matchesFilter(role,name) || !Array.isArray(settings)) continue;
                    for (const key of settings)
                        if (typeof key==='string' && Object.hasOwn(effortNames,key)) configured.add(key);
                }
            }
        }
        if (weights) {
            for (const [id,n] of residual) if (n<=0) residual.delete(id);
            if (residual.size) weights.set('unknown',residual);
        }
        const entries=Object.keys(effortNames).filter(key=>levels.has(key) || configured.has(key))
            .map(key=>[key,levels.get(key) ?? null]);
        return {count,share:count!==null && output>0 ? count/output : null,
            partial:!complete && !!measured,entries};
    }

    function networkStats(span, summary, dim, scoped = false) {
        const days = span.length;
        const tokens = valid(summary.tokens) ? summary.tokens : null;
        const groupedTokens = valid(tokens) ? new Map(summary.groups[dim]) : new Map();
        const groupedCache = new Map([...groupedTokens.keys()].map(key => [key, 0]));
        const groupedCost = new Map();
        const groupedModels = new Map();
        const coverage = {tokens:0, hours:0, turns:0, cost:0};
        const match = new Set(summary.records);
        const cacheIndex = mixKeys.indexOf('cacheRead');
        const mixIndex = new Map(mixKeys.map((key, index) => [key, index]));
        let hours = 0;
        let turns = 0;
        let cache = 0;

        function addRecord(models, model, component, value) {
            let vector = models.get(model);
            if (!vector) {
                vector = Array(mixKeys.length).fill(0);
                models.set(model, vector);
            }
            vector[component] += value;
        }

        for (const {row, records} of span) {
            if (valid(row.hours)) {
                hours += row.hours;
                coverage.hours++;
            }
            if (valid(row.turns)) {
                turns += row.turns;
                coverage.turns++;
            }
            if (!valid(row.tokens)) continue;
            const attributed = !summary.roleGaps?.has(row);
            if (attributed) coverage.tokens++;
            let dayTokens = 0;
            const dayModels = new Map();
            for (const record of records) {
                if (!match.has(record)) continue;
                const {keys, value} = record;
                const model = keys[1];
                const component = mixIndex.get(keys[2]);
                const group = keys[dim];
                dayTokens += value;
                addRecord(dayModels, model, component, value);
                if (component === cacheIndex) cache += value;
                if (!groupedTokens.has(group)) continue;
                if (component === cacheIndex) groupedCache.set(group, groupedCache.get(group) + value);
                let models = groupedModels.get(group);
                if (!models) groupedModels.set(group, models = new Map());
                addRecord(models, model, component, value);
            }
            if (attributed && (dayTokens === 0 || estimate(dayModels).pricedTokens > 0)) coverage.cost++;
        }
        for (const [group, amount] of groupedTokens) {
            const price = estimate(groupedModels.get(group) ?? new Map());
            groupedCost.set(group, amount === 0 ? 0 : price.pricedTokens > 0 ? price.usd : null);
        }

        const price = estimate(summary.models);
        const cost = tokens === 0 ? 0 : valid(tokens) && price.pricedTokens > 0 ? price.usd : null;
        const pricedShare = tokens > 0 && !summary.roleGaps?.size ? price.pricedTokens / tokens : null;
        const metricHours = coverage.hours ? hours : null;
        const metricTurns = coverage.turns ? turns : null;
        const effortComparable = !scoped && days > 0 && coverage.turns === days && turns > 0;
        return {
            metrics:{
                tokens,
                cache:tokens > 0 && !summary.roleGaps?.size ? cache / tokens : null,
                cost,
                hours:metricHours,
                turns:metricTurns,
                efficiency:effortComparable && coverage.tokens === days && valid(tokens) ? tokens / turns : null,
                costPerTask:effortComparable && coverage.tokens === days && coverage.cost === days &&
                    (tokens === 0 || pricedShare === 1) && valid(cost) ? cost / turns : null,
                hoursPerTask:effortComparable && coverage.hours === days ? hours / turns : null,
            },
            groups:{tokens:groupedTokens, cache:groupedCache, cost:groupedCost},
            coverage,
            days,
            pricedShare,
        };
    }

    function networkDelta(a, b) {
        if (!valid(a) || !valid(b)) return {absolute:null, relative:null, status:'missing'};
        const absolute = a - b;
        const relative = b > 0 ? absolute / b : null;
        const status = absolute === 0 ? 'same' : b === 0 ? 'new' : absolute > 0 ? 'up' : 'down';
        return {absolute, relative, status};
    }
    // end network analytics

    // A continuous day coordinate. Only the nearest real sample owns text and selection.
    function playbackPosition(position, elapsed, duration, last) {
        const cursor=Math.min(last,position+Math.max(0,elapsed)/duration);
        const segment=Math.floor(cursor);
        return {cursor,segment,sample:Math.round(cursor),phase:cursor-segment};
    }

    // Keep a stable, legible path scale across the visible period, including small local histories.
    function pathUnit(maximum, discrete, budget=1900) {
        const raw=Math.max(discrete ? 1 : 1e-12, maximum/budget);
        const base=10**Math.floor(Math.log10(raw));
        const step=[1,2,2.5,5,10].find(n => n*base>=raw);
        return discrete ? Math.ceil(step*base) : step*base;
    }

    // Constrain the actual rotated silhouette until the user deliberately enters detail zoom.
    // The projected bounds share the vertex shader's perspective and the picker's camera.
    function frameCortex(points,yaw,pitch,fit,camera,xy) {
        return frameBrain(points,yaw,pitch,fit,camera,xy);
    }

    // Allocate each port pair once. The same vertex ID belongs to both
    // directions, including after camera motion and a change of partition.
    function cortexContacts(points,anchors,edges,records,layer,vertical,ceiling) {
        const ports=[new Map(),new Map()];
        const ids=new Map(), regions=new Map(), modelGroups=new Map();
        const efforts=new Map(), projectPairs=new Map(), pairSeeds=new Map();
        for (const edge of edges) {
            ids.set(edge,new Set());
            if (!edge.effort) {
                ports[edge.dim].set(edge.key,edge);
                continue;
            }
            if (edge.dim!==1) continue;
            const ranked=[...(edge.weights ?? [])].filter(([,n])=>Number.isFinite(n) && n>0)
                .sort(([a,x],[b,y])=>y-x || String(a).localeCompare(String(b)));
            if (!ranked.length) continue;
            efforts.set(edge,ranked);
            if (!projectPairs.has(edge.key)) projectPairs.set(edge.key,new Map());
            const projects=projectPairs.get(edge.key);
            for (const [key] of ranked) if (!projects.has(key)) projects.set(key,new Set());
        }
        for (const {keys,value} of records) {
            const region=keys[layer], project=keys[0], anchor=anchors.get(region);
            if (!(value>0) || !anchor) continue;
            const source=ports[0].get(project) ?? ports[0].get(null);
            const sink=ports[1].get(keys[1]) ?? ports[1].get(null);
            if (!source || !sink) continue;
            if (!regions.has(region)) regions.set(region,[]);
            const group=regions.get(region);
            if (layer===1 && anchor.routes && !modelGroups.has(region)) modelGroups.set(region,new Map());
            const projects=modelGroups.get(region);
            let pair=projects ? projects.get(project) : group.find(item=>item.source===source && item.sink===sink);
            if (!pair) {
                pair={source,sink,weight:0,tips:0};
                if (anchor.routes) pair.project=project;
                if (projects) projects.set(project,pair);
                group.push(pair);
            }
            pair.weight+=value;
            // Effort levels inherit only contacts attributed to this measured project.
            const matches=projectPairs.get(sink.key)?.get(project);
            if (matches) {
                matches.add(pair);
                if (!pairSeeds.has(pair)) pairSeeds.set(pair,new Set());
            }
        }
        const contacts=new Map(), paths=new Map();
        function connectPair(pair,id) {
            ids.get(pair.source).add(id);
            ids.get(pair.sink).add(id);
            pairSeeds.get(pair)?.add(id);
            pair.tips++;
        }
        for (const [region,group] of regions) {
            group.sort((a,b)=>b.weight-a.weight);
            const total=group.reduce((sum,pair)=>sum+pair.weight,0);
            const power=routeScale(total,ceiling);
            const routes=(layer===0 || layer===1) && anchors.get(region).routes;
            if (routes) {
                // Both ports use the same deterministic tour, even when the
                // project moves in or out of the overflow port on selection.
                const tips=new Set();
                for (const pair of group) {
                    const route=routes.get(layer===1 ? pair.project : pair.sink.key);
                    if (!route) continue;
                    pair.area=route.active;
                    const strength=routeScale(pair.weight,ceiling);
                    const quota=1+Math.round(route.share*(vertical?9:12));
                    const lanes=new Map();
                    if (route.efforts) {
                        // Each level follows its own portion of this measured
                        // pair. No extra tokens or pulse energy are introduced.
                        for (const [level,part] of route.efforts) {
                            const local=new Map();
                            const count=Math.max(1,Math.round(quota*part.value/pair.weight));
                            cortexTargets(points,new Map([[level,part]]),new Map([[level,part.value]]),
                                vertical,false,.5,strength,1,local,count);
                            for (const [id,path] of local) lanes.set(id,{...path,level});
                        }
                    } else {
                        cortexTargets(points,new Map([[region,route]]),new Map([[region,pair.weight]]),
                            vertical,false,.5,strength,1,lanes,quota);
                    }
                    for (const id of lanes.keys()) {
                        if (!paths.has(id)) paths.set(id,lanes.get(id));
                        (paths.get(id).pairs ??= []).push(pair);
                        tips.add(id);
                        connectPair(pair,id);
                    }
                }
                if (tips.size) contacts.set(region,[...tips]);
                continue;
            }
            const slot=group.reduce((sum,pair)=>sum+(pair.source.slot+pair.sink.slot)*pair.weight,0)/(2*total);
            const weight=new Map([[region,total]]);
            const shared=cortexTargets(points,anchors,weight,vertical,false,slot,power,group.length,paths);
            if (!shared.length) continue;
            contacts.set(region,shared);
            for (const pair of group) pair.area=group.length===1 ? anchors.get(region).active : new Set();
            // Represent each observed pair first, then apportion spare terminals
            // by weight. A single-vertex region is a shared junction.
            for (let i=0;i<Math.max(group.length,shared.length);i++) {
                const pair=group[i] ?? group.reduce((a,b)=>a.weight/(a.tips+.5)>=b.weight/(b.tips+.5)?a:b);
                const id=shared[i%shared.length];
                const path=paths.get(id);
                (path.pairs ??= []).push(pair);
                if (group.length>1) for (const vertex of path.tour) pair.area.add(vertex);
                connectPair(pair,id);
            }
        }
        if (efforts.size) {
            const levels=[...efforts.keys()].sort((a,b)=>String(a.key).localeCompare(String(b.key)) ||
                String(a.effort).localeCompare(String(b.effort)));
            const choices=new Map();
            for (const edge of levels) {
                const candidates=new Set(), projects=projectPairs.get(edge.key);
                for (const [key] of efforts.get(edge)) {
                    const seeds=[];
                    for (const pair of projects.get(key)) seeds.push(...pairSeeds.get(pair));
                    for (const id of seeds.sort((a,b)=>a-b)) {
                        const level=paths.get(id)?.level;
                        if (!level || level===edge.effort) candidates.add(id);
                    }
                }
                choices.set(edge,candidates);
            }
            const owners=new Map(), assigned=new Map();
            function assign(edge,seen) {
                const candidates=choices.get(edge);
                for (const id of candidates) if (!seen.has(id) && !owners.has(id)) {
                    owners.set(id,edge);
                    assigned.set(edge,id);
                    return true;
                }
                // Move an earlier level to another eligible contact when that
                // lets both levels keep separate endpoints on the same model.
                for (const id of candidates) {
                    if (seen.has(id)) continue;
                    seen.add(id);
                    if (!assign(owners.get(id),seen)) continue;
                    owners.set(id,edge);
                    assigned.set(edge,id);
                    return true;
                }
                return false;
            }
            for (const edge of levels) assign(edge,new Set());
            for (const edge of levels) {
                const id=assigned.get(edge) ?? choices.get(edge).values().next().value;
                if (id!==undefined) ids.get(edge).add(id);
            }
        }
        return {ids,contacts,paths};
    }


    function currentWeights(dim,key,layer,records) {
        const weights=new Map();
        for (const {keys,value} of records) {
            if (keys[dim]!==key || keys[layer]==null || !(value>0)) continue;
            const region=keys[layer];
            weights.set(region,(weights.get(region)||0)+value);
        }
        return weights;
    }

    // Sample existing coloured vertices across the volume of each region.
    // Work in mesh coordinates so rotating the camera never reassigns a tip.
    function cortexTargets(points,anchors,weights,vertical,outward,slot,power,minimum=0,paths=null,limit=Infinity) {
        const groups=[];
        for (const [key,weight] of weights) {
            const ids=anchors.get(key)?.active;
            if (weight>0 && ids?.size) groups.push({ids,weight,used:0,slots:[]});
        }
        const targets=new Set();
        const count=power>0 ? Math.min(limit,Math.max(minimum,1+Math.round(power**1.65*(vertical ? 9 : 12)))) : 0;
        const axis=vertical ? 1 : 0, cross=1-axis;
        const sign=(outward ? 1 : -1)*(vertical ? -1 : 1);
        for (let j=0;j<count;j++) {
            // Weighted fair sampling keeps the most important relationship first.
            let group;
            for (const item of groups) if (item.used<item.ids.size &&
                (!group || item.weight/(item.used+.5)>group.weight/(group.used+.5))) group=item;
            if (!group) break;
            const band=count===1 ? 0 : (j%2?1:-1)*Math.ceil(j/2)/Math.floor(count/2);
            const aim=(slot-.5)*(vertical?1.32:-.97)+band*power*(vertical ? .62:.5);
            const depth=minimum ? .82*((j*.618)%1-.5) : .27+.43*((j*.618)%1);
            let best=Infinity, id;
            for (const candidate of group.ids) {
                if (targets.has(candidate)) continue;
                const p=points[candidate];
                const score=(p[axis]-sign*depth)**2+2.7*(p[cross]-aim)**2+.21*(p[2]-.26)**2;
                if (score<best) { best=score; id=candidate; }
            }
            if (id===undefined) break;
            group.slots.push(targets.size);
            targets.add(id);
            group.used++;
        }
        const result=[...targets];
        if (!paths) return result;
        // Give each tip a disjoint tour through its own region. Even if two
        // pulses overtake each other, they can never compete for a vertex.
        const rank=id=>Math.imul(id,0x9e3779b1)>>>0;
        for (const {ids,used,slots} of groups) {
            if (!used) continue;
            const tours=slots.map(index=>[result[index]]);
            const rest=Array.from(ids).filter(id=>!targets.has(id)).sort((a,b)=>rank(a)-rank(b));
            rest.forEach((id,i)=>tours[i%used].push(id));
            for (const tour of tours) paths.set(tour[0],{tour,power,area:ids});
        }
        return result;
    }

    // Both ends read the same oscillator. A bounded variation in travel time
    // keeps successive journeys distinct without frame-dependent randomness.
    function cortexPulse({tour,power,pairs},index,previous,start=0) {
        const seed=(Math.imul(tour[0]+1,0x85ebca6b)>>>0)/4294967296;
        // Give the outgoing strand a full afterglow, without shortening the
        // trip or resetting the stagger between neighbouring pulses.
        const handoff=.32;
        const offset=previous?.offset ?? .19+.81*((.47+index*.618033989)%1);
        const rate=(.183+.103*power)*(.84+.32*seed);
        const angle=seed*2*Math.PI;
        const origin=Math.sin(angle);
        const initial=previous?.travel ?? 0;
        // A reweighted tour may have gained or lost points. Keep the current
        // destination through its discharge if it still belongs to this lane.
        const held=previous ? tour.indexOf(previous.id) : -1;
        const shift=held<0 ? 0 : (held+tour.length-previous.turn%tour.length)%tour.length;
        const priorTurn=previous?.turn, priorTip=previous?.previous;
        let retired=previous?.retired;
        if (held<0 && previous) {
            const tips=new Map();
            for (const [id,strength] of retired ?? []) tips.set(id,strength*(1-previous.reveal));
            const retain=(id,strength)=>tips.set(id,(tips.get(id) ?? 0)+strength*previous.reveal);
            retain(previous.id,previous.mix);
            retain(priorTip,1-previous.mix);
            // Repeat scrubbing can touch another layout during a handoff.
            retired=[...tips].filter(([,strength])=>strength>.001).sort((a,b)=>b[1]-a[1]).slice(0,4);
        }
        const retirementStart=retired?.length && held<0 ? start : previous?.retirementStart;
        return {
            pairs,offset,focus:previous?.focus ?? 1,retired,retirementStart,
            step(seconds,animate=true) {
                // Integrate speed from the last layout handoff. A change of
                // rank or volume must never rescale the entire time history.
                const travel=this.travel=initial+(seconds-start)*rate;
                // Three complete charge / release cycles per slow modulation.
                // A pulse owns one contact on both sides until it has drained.
                const cycles=3*travel;
                const sway=Math.sin(angle+cycles*2.39);
                const position=offset+cycles+.032*(sway-origin);
                const turn=this.turn=Math.floor(position), fraction=position-turn;
                const i=(turn+shift)%tour.length;
                if (this.id!==tour[i]) this.fronts=null;
                this.id=tour[i];
                this.previous=held>=0 && turn===priorTurn ? priorTip : tour[(i+tour.length-1)%tour.length];
                // Change only this tip after its discharge, with both ends
                // physically attached throughout the crossfade.
                const t=this.id===this.previous ? 1 : Math.min(1,fraction/handoff);
                this.mix=t*t*(3-2*t);
                const reveal=animate && this.retired?.length ? Math.min(1,(seconds-retirementStart)/.24) : 1;
                this.reveal=reveal*reveal*(3-2*reveal);
                if (reveal===1) this.retired=null;
                this.clock=(fraction-handoff)/(1-handoff);
                this.sway=sway;
            },
            packet(turns) {
                // A faster, independently spaced train inside the broad wave.
                // Keep the unwrapped distance until *after* applying its rate.
                return (turns*(.78+.44*seed)+seed+.12*this.sway+1)%1;
            }
        };
    }


    // A wave can only advance along fibres that the current partition
    // actually drew. Build each set of fronts once, then reuse it on every frame.
    function waveFronts(links,tips,area=null) {
        const seen=new Set(tips), fronts=[[...seen]];
        while (fronts.at(-1).length) {
            const next=[];
            for (const id of fronts.at(-1)) for (const peer of links.get(id) ?? []) {
                if (seen.has(peer) || area && !area.has(peer)) continue;
                seen.add(peer);
                next.push(peer);
            }
            if (!next.length) break;
            fronts.push(next);
        }
        return fronts;
    }

    // The asymmetric envelope lets one pulse build up, then drain before
    // its next journey. Other pulses continue independently.
    function waveLevel(clock,arrival,spread=1) {
        const distance=(clock-arrival)/(spread*(clock<arrival ? .064 : Math.min(.137,1-arrival)));
        const t=Math.max(0,1-distance*distance);
        return t*t;
    }

    // Both sides share a measured power budget. Branching divides the budget
    // among a pair's terminals, while effort uses the parent's existing wave.
    function cortexCharge(path,ceiling,edge,previous) {
        const parts=path.pairs ?? [null];
        return parts.map(pair=>{
            const key=pair ? JSON.stringify([pair.project ?? pair.source.key,pair.sink.key]) : edge;
            const area=pair ? pair.area : path.area;
            const power=pair ? routeScale(pair.weight,ceiling) : path.power;
            const target=flowProfile(power).pulse/(pair?.tips ?? 1);
            const prior=previous?.waves?.find(wave=>wave.key===key);
            return {key,pair,area,target,energy:prior?.energy ?? 0};
        });
    }

    function waveArrival(dim,index,count) {
        // Even the longest path finishes charging before its return starts.
        const hop=.15*index/Math.max(3,count-1);
        return dim===0 ? .272+hop : .694-hop;
    }

    function waveDirection(clock,spread) {
        const inbound=waveArrival(0,0,1), charged=waveArrival(0,3,4);
        if (clock>=inbound-spread*.064 && clock<=charged+spread*.137) return 0;
        const outbound=waveArrival(1,0,1), released=waveArrival(1,3,4);
        if (clock>=released-spread*.064 && clock<=outbound+spread*.137) return 1;
        return -1;
    }

    // Incoming and outgoing packets meet the neural wave at the same phase.
    // Width and spacing change with measured volume, independent of frame rate.
    function routeScale(value,ceiling) {
        if (!(value>0 && ceiling>0)) return 0;
        return Math.sqrt(Math.min(1,value/ceiling));
    }


    // Power is sqrt(share). A second square root used to compress a 25:1
    // contrast down to just over 2:1 at the synapses. Keep a fine, readable
    // minimum stroke but let large transfers carry most of the light.
    function flowProfile(power) {
        const load=power**1.72;
        return {
            width:.39+5.25*load,
            opacity:.63+.37*power,
            pulse:load,
            // A visible travelling highlight is separate from energy delivered
            // to the mesh. It can reveal a tiny route but never invent a reading.
            carrier:power>0 ? .98-.46*power : 0,
            rate:.56+3.46*load,
            density:.78+2.78*load,
        };
    }

    // Cap the painted radius independently of the volume-driven speed and
    // energy. A collapsed Projects port can feed dozens of sources at once.
    function streamInk(span,count,device,grouped) {
        const lanes=Math.max(1,count);
        const size=Math.min(1.05,device);
        const width=Math.max(.31,2.36*size*Math.tanh(span/4.1))*(grouped ? .48 : 1);
        // Keep the outside of each fibre inside the shared stroke at the bend.
        // Taper before splitting, so the shoulder cannot form a second bulb.
        const neck=width*(.69+.31/lanes);
        const strand=Math.min(neck,Math.max(.32,Math.min(.86*size,width/Math.sqrt(lanes))));
        // Share one stroke at the junction, then let individual wave fronts
        // brighten as they separate. Never drop or resample a measured pair.
        const base=(grouped ? .4 : 1)/(1+(lanes-1)*(grouped ? .32 : .145));
        return {
            width,
            neck,strand,
            base,
            crest:Math.min(1,base+(grouped ? .65 : 1.6)/Math.sqrt(lanes))
        };
    }

    function streamEase(distance,length) {
        const t=Math.max(0,Math.min(1,distance/length));
        return t*t*(3-2*t);
    }

    function streamDistance(index,steps,length,shared,trunk) {
        // Use the same four sample intervals on both sides of the common stem.
        const jointSteps=4;
        const freeSteps=steps-jointSteps, freeLength=length-shared;
        if (trunk) return index<=freeSteps ? freeLength*index/freeSteps :
            freeLength+shared*(index-freeSteps)/jointSteps;
        if (index<=jointSteps) return shared*index/jointSteps;
        const t=(index-jointSteps)/freeSteps;
        return shared+freeLength*t*(.55+.45*t);
    }

    // Four local lights keep shading independent of how many labels happen
    // to fit on screen. Only vertices that carry this reading can emit light.
    function cortexLights(nodes,anchors,points,total,selected) {
        const lights=[];
        if (!(total>0)) return lights;
        for (const {key,value,color} of nodes) {
            if (!(value>0) || selected!=null && selected!==key) continue;
            const ids=anchors.get(key)?.active;
            if (!ids?.size) continue;
            const centre=[0,0,0];
            for (const id of ids) {
                for (let i=0;i<3;i++) centre[i]+=points[id][i];
            }
            for (let i=0;i<3;i++) centre[i]/=ids.size;
            const weight=Math.sqrt(Math.min(1,value/total));
            lights.push({key,centre,color,weight,radius:.52+.58*weight});
            if (lights.length===4) break;
        }
        return lights;
    }

    function cortexAnatomy(paper) {
        return paper ? [.009,.089,.151] : [.012,.103,.168];
    }

    function tracePathMatches(trace,layer,region,pairs,weights=null) {
        const models=trace.get(region);
        return models && pairs?.some(pair=>{
            const projects=models.get(pair.sink.key ?? (layer===1 ? region : null));
            if (!projects) return false;
            const project=pair.project ?? (layer===0 ? region : pair.source.key);
            if (project!==null && project!==undefined) {
                return projects.get(project)===pair.source.pin && (!weights || weights.get(project)>0);
            }
            for (const [key,source] of projects) {
                if (source===pair.source.pin && (!weights || weights.get(key)>0)) return true;
            }
            return false;
        });
    }

    async function brainRenderer(surface,weekday,region=surface,signal) {
        if (signal?.aborted) return null;
        const gl = surface.getContext('webgl',{alpha:true,antialias:true,depth:false});
        if (!gl || gl.isContextLost()) return null;
        const download=new AbortController();
        const cancelDownload=()=>download.abort();
        const timeout=setTimeout(cancelDownload,6000);
        signal?.addEventListener('abort',cancelDownload,{once:true});
        let mesh;
        try {
            const response = await fetch(meshURL,
                {credentials:'omit',referrerPolicy:'no-referrer',signal:download.signal});
            if (!response.ok) return null;
            mesh = await response.json();
        } finally {
            clearTimeout(timeout);
            signal?.removeEventListener('abort',cancelDownload);
        }
        if (signal?.aborted || gl.isContextLost()) return null;
        const {name,positions} = mesh;
        if (name!=='brain' || !Array.isArray(positions) || positions.length!==29400 ||
            !positions.every(v => Number.isFinite(v) && Math.abs(v)<=2)) return null;
        const {points,outline,triangles,partition,projectUnit} = cortexMesh(positions);
        let wideSlots=calendarSlots(points,53,weekday), narrowSlots=calendarSlots(points,27,weekday);
        const slots=p=>[wideSlots.get(p) ?? 0,narrowSlots.get(p) ?? 0];
        const program = gl.createProgram();

        function shader(kind,source) {
            const stage = gl.createShader(kind);
            gl.shaderSource(stage,source);
            gl.compileShader(stage);
            gl.attachShader(program,stage);
            gl.deleteShader(stage);
        }
        shader(gl.VERTEX_SHADER,`
            attribute vec3 pos;
            attribute vec4 before;
            attribute vec4 after;
            attribute float phase;
            attribute vec3 chartBefore, chartAfter;
            attribute vec3 flowAndDays;
            uniform vec4 calendarBasis, calendarGrid;
            uniform vec2 angle, fit;
            uniform vec3 camera;
            uniform float progress, ratio, ambientTime, living, morph, flowAmount, pointQuality, yearMix;
            uniform mediump float paper;
            uniform float charge;
            uniform float traceShade;
            uniform vec4 lamp[4], radiance[4];
            uniform vec4 impactPosition[4], impactColor[4];
            uniform vec2 assembly;
            attribute vec2 firing;
            varying mediump vec4 stream;
            varying mediump vec4 junction;
            varying mediump float sharedInk;
            uniform mediump float shape;
            uniform mediump float fibrePass;
            uniform float fibreReady;
            uniform vec2 fibreViewport;
            varying vec4 pigment;
            varying float energy;
            uniform vec3 probe;
            varying mediump float cortexDepth;
            varying mediump vec2 fibreCoverage;
            ${brainProjectionGLSL}

            void main() {
                stream=vec4(0.);
                junction=vec4(1.,0.,0.,0.);
                sharedInk=0.;
                cortexDepth=0.;
                fibreCoverage=vec2(0.);
                if (shape>2.5) {
                    gl_Position=vec4(pos.xy,0.,1.);
                    pigment=before;
                    stream=vec4(pos.z,after.xyz);
                    energy=after.w;
                    if (shape<3.5) {
                        junction=vec4(phase,chartBefore);
                        sharedInk=chartAfter.x;
                    }
                    return;
                }
                // A moving sample rides a measured edge. Its second endpoint uses
                // the chart slot because these samples fade out before a chart morph.
                bool samplePoint = phase < -2.5;
                bool curvedLine = fibrePass>.5 && fibrePass<1.5;
                float cursor = fract(chartAfter.x + ambientTime * (.33+.15*flowAmount));
                vec3 p = samplePoint && fibrePass<1.5 ? mix(pos,chartBefore,cursor) : pos;
                p.xz = mat2(cos(angle.x),sin(angle.x),-sin(angle.x),cos(angle.x))*p.xz;
                p.yz = mat2(cos(angle.y),sin(angle.y),-sin(angle.y),cos(angle.y))*p.yz;
                float depth = smoothstep(-.77,.8,p.z);
                // The advancing edge of a project is staggered from its core
                // outwards. Existing fibres keep their colour and full opacity.
                float easing = progress;
                float front=samplePoint ? chartAfter.y : phase;
                if (front>=2.) {
                    float delay=(front-2.)*.55;
                    easing=smoothstep(delay,delay+.45,progress);
                }
                vec4 tone = mix(before,after,easing);
                float wave = 0.;
                if (phase>=2. && after.a>before.a) {
                    wave=.72*easing*(1.-easing)*(after.a-before.a);
                } else if (phase>=0. && after.a>before.a && progress<1.) {
                    float change = abs(progress-(.14+phase*.66));
                    wave = (1.-smoothstep(.0,.21,change))*min(.36,(after.a-before.a)*.55);
                }
                // Only measured source/sink groups assign a direction to a surface wave.
                float flowPhase=flowAndDays.x;
                float ridge = fract(flowPhase-ambientTime*.21);
                float current = flowAmount*step(0.,flowPhase)*(1.-smoothstep(.01,.20,abs(ridge-.52)));
                float ripple = sin(dot(pos,vec3(3.1,-1.8,1.3))-ambientTime*.73);
                float drift = living*(.28*ripple+current*.72)*smoothstep(.42,.82,tone.a);
                vec3 chartPoint = curvedLine ? vec3(0.) : mix(chartBefore,chartAfter,easing);
                float alpha = min(1.,(tone.a*(1.+.23*drift)+wave)*(.38+depth*.62));
                float chartOnly = samplePoint ? 0. : step(phase,-1.5);
                alpha *= mix(1.-chartOnly,chartPoint.z,morph);
                // Narrow the neural strands into a clean trace with slow travelling highlights.
                float beam = fract(chartPoint.x*.8+chartPoint.y*.52-ambientTime*.23);
                float spark = living * (1.-smoothstep(0.,.09,abs(beam-.5)));
                float stroke = mix(.13+.33*spark,1.,chartOnly);
                alpha *= mix(1.,stroke,morph);
                // Crisp near fibres and sparse luminous junctions. On ivory, let ink carry the depth.
                float lit = smoothstep(.25,.78,tone.a);
                float activity = lit*(1.-morph);
                float point = step(1.5,shape);
                float jewel = smoothstep(.82,.995,fract(dot(pos,vec3(74.3,25.9,37.7))))*point;
                // Wide screens need a brighter fibre core. Keep the rear anatomy subdued.
                vec2 projected = projectBrain(p,fit,camera);
                cortexDepth=.5+.25*p.z;
                float proximity = probe.z*(1.-smoothstep(.035,.31,length((projected-probe.xy)/fit)));
                float band = .5+.5*sin(dot(pos,vec3(6.2,-4.4,2.5))-ambientTime*1.34);
                float crest = living * mix(.65*smoothstep(.72,1.,band),current,step(0.,flowPhase));
                // Only vertices of the active partition receive a packet. The
                // same value lights the coloured point and its incident fibres.
                float impulse=firing.x*(1.-morph)*(1.-yearMix);
                if (front>=2.) impulse*=smoothstep(.0,.45,tone.a);
                float reservoir=charge*activity*(1.-yearMix)*(.42+.58*flowAmount);
                float glow = clamp(crest+.84*proximity+impulse,0.,1.);
                float core = mix(.91-.16*paper,1.,point)*(.82+.18*flowAmount);
                // Separate the rear hemisphere and the brighter, camera-facing crests.
                core *= mix(.86,1.,depth);
                alpha *= mix(1.,core*(1.+.50*(1.-depth)+.36*glow),activity);
                // Keep the luminous centre small and let the coloured halo breathe.
                energy = activity*(1.-yearMix)+2.2*impulse+.43*reservoir;
                alpha*=1.+reservoir*.29;
                alpha = min(alpha+(shape>.5 ? .95 : .025)*impulse*(.35+.65*depth),1.);
                float shine = .23*morph*spark + activity*(1.-paper)*(.28*glow+jewel*.49);
                if (samplePoint) {
                    alpha *= living*lit*smoothstep(0.,.16,cursor)*(1.-smoothstep(.75,1.,cursor));
                    alpha *= 1.-smoothstep(0.,.23,max(morph,yearMix));
                    shine = .78*(1.-paper);
                }
                vec2 bars = vec2(chartPoint.x*2.-1.,1.-chartPoint.y*2.);
                vec2 xy = mix(projected,bars,morph);
                // The same mesh vertices, including both endpoints of every fibre, gather
                // at the projected bases of the columns. Reversing uses the identical path.
                float travel=0.;
                if (yearMix>0. && !curvedLine) {
                    float day = (calendarGrid.w<53. ? flowAndDays.z : flowAndDays.y)+calendarGrid.z;
                    float week=floor(day/7.);
                    float x=mod(week,calendarGrid.w);
                    float y=mod(day,7.)+15.*floor(week/calendarGrid.w);
                    vec2 cell=calendarGrid.xy+x*calendarBasis.xy+y*calendarBasis.zw;
                    travel=smoothstep(.02+.075*(1.-depth),.71,yearMix);
                    xy=mix(xy,cell,travel);
                    xy.y+=.36*travel*(1.-travel)*p.z;
                    if (shape>1.5) {
                        if (!samplePoint) alpha=mix(alpha,.52,smoothstep(.17,.55,yearMix)*(1.-chartOnly));
                        alpha*=1.-smoothstep(.64,.82,yearMix);
                    } else {
                        alpha*=1.-smoothstep(.08,shape<.5 ? .32 : .54,yearMix);
                    }
                }
                float flash=clamp(.21*reservoir+1.45*impulse,0.,1.);
                vec3 tint=mix(tone.rgb,vec3(.99),min(1.,shine+flash*(1.-paper)));
                // A short, spatially local strike at the original incoming
                // landing. The caller supplies its phase; there is no second
                // oscillator or synthetic event in this visual response.
                float contactHeat=0.;
                for (int i=0;i<4;i++) {
                    float age=impactPosition[i].w;
                    float alive=step(0.,age)*(1.-step(.22,age));
                    vec3 delta=pos-impactPosition[i].xyz;
                    float heat=(1.-exp(-12.*sqrt(max(0.,impactColor[i].a))))*alive*
                        exp(-age*24.)*exp(-dot(delta,delta)*1250.);
                    contactHeat+=heat;
                }
                contactHeat=min(1.,contactHeat)*lit*(1.-max(morph,yearMix))*(1.-assembly.x);
                energy+=6.8*contactHeat;
                alpha=min(1.,alpha+.82*contactHeat);
                tint=mix(tint,vec3(1.),.88*contactHeat*(1.-paper));
                // Diffuse spill is evaluated on the anatomy in object space.
                // The grazing reflection follows the camera, so the back of a
                // lobe can be in shadow even if it overlaps a lit one on screen.
                bool anatomy=phase == -1.125;
                if (morph<1. && yearMix<1. && assembly.x<1.) {
                    vec3 field=vec3(0.);
                    float light=0.;
                    for (int i=0;i<4;i++) {
                        vec3 delta=pos-lamp[i].xyz;
                        float falloff=max(0.,1.-dot(delta,delta)*lamp[i].w);
                        float beam=falloff*falloff*radiance[i].a;
                        field+=beam*radiance[i].rgb;
                        light+=beam;
                    }
                    float facing=.48+.52*depth;
                    float rim=1.-smoothstep(.0,.48,abs(p.z-.12));
                    float surfaceLight=clamp(light*(facing+.22*rim),0.,1.);
                    float response=(1.-morph)*(1.-yearMix)*(1.-assembly.x);
                    if (anatomy) {
                        if (shape<.5) {
                            // Keep anatomical faces neutral. Route lighting
                            // belongs to the fibres and the soft backdrop.
                            tint=tone.rgb;
                            alpha*=mix(1.,.68+.18*depth,response);
                        } else {
                            float shade=mix(.35+.22*flowAmount,.49,paper)+.52*surfaceLight;
                            alpha*=mix(1.,shade,response);
                            tint=mix(tint,field/max(.001,light),response*min(.14,.96*surfaceLight));
                        }
                    } else {
                        float reflection=response*activity*surfaceLight;
                        tint=mix(tint,field/max(.001,light),.17*reflection);
                        tint+=vec3(.16,.18,.21)*rim*reflection*(1.-paper);
                        energy+=.38*reflection;
                    }
                }
                float dim=firing.y*(1.-max(morph,yearMix));
                float attention=1.-.88*dim;
                float traceFade=anatomy ? .91 : .25*(1.-lit);
                alpha*=attention*(1.-traceFade*traceShade*(1.-max(morph,yearMix))*(1.-assembly.x));
                energy*=attention;
                pigment=vec4(tint*(1.-.3*flash*paper),alpha);
                float unfolding=smoothstep(.0,.18,max(morph,yearMix));
                if (fibrePass>.5) pigment.a*=fibreReady*(1.-unfolding);
                else if (shape>.5 && shape<1.5) pigment.a*=mix(1.-fibreReady,1.,unfolding);
                else if (samplePoint) pigment.a*=1.-fibreReady;
                if (curvedLine) {
                    // Expand the actual surface path in screen space. The
                    // existing packet energy changes only its fine light core.
                    vec3 tangent=rotateBrain(chartBefore,angle);
                    vec2 along=(projectBrain(p+tangent,fit,camera)-projected)*fibreViewport;
                    vec2 across=vec2(-along.y,along.x)/max(.00001,length(along));
                    float width=ratio*(.48+.24*min(1.,impulse)+.18*contactHeat)*(.88+.12*sqrt(camera.z));
                    float extent=width*3.4+ratio*.7;
                    xy=projected+across*(extent*2.)/fibreViewport*chartAfter.x;
                    fibreCoverage=vec2(chartAfter.x*extent,width);
                }
                float perspectiveW=mix(brainW(p.z),1.,max(morph,yearMix));
                gl_Position = vec4(xy*perspectiveW,0.,perspectiveW);
                float size = 6.+depth*4.+wave*8.+jewel*(7.+drift*2.)+glow*4.;
                if (samplePoint) size = 12.+depth*6.;
                gl_PointSize = ratio*(shape>1.5 ? mix(2.1,size,lit) : 1.4+depth);
                gl_PointSize = mix(gl_PointSize,ratio*(shape>1.5 ? 7.5 : 1.4+depth)*(.52+.48*chartOnly),morph);
                gl_PointSize = mix(gl_PointSize,ratio*10.,travel);
                gl_PointSize = (gl_PointSize+ratio*(impulse*19.+contactHeat*55.+reservoir*4.))*pointQuality*(1.-.40*dim);
                gl_PointSize *= mix(clamp(sqrt(camera.z)/brainW(p.z),.60,1.8),1.,max(morph,yearMix));

                // Build the same resting anatomy as the file cursor advances.
                // No project colours or flow packets exist before the first reading.
                if (assembly.x>0. && anatomy) {
                    float seed=fract(dot(pos,vec3(83.1,43.2,71.7)));
                    float order=clamp(.5+.41*pos.x+.10*pos.y+.09*pos.z+.11*(seed-.5),.03,.97);
                    float gap=assembly.y-order;
                    float joined=smoothstep(-.046,.028,gap);
                    float front=(1.-smoothstep(.0,.115,abs(gap)))*smoothstep(.0,.055,assembly.y);
                    float trace=fract(order-.21*ambientTime);
                    float pulse=living*joined*(1.-smoothstep(.0,.12,abs(trace-.5)));
                    float spark=step(.78,seed);
                    float brightness=clamp(front+.53*pulse+.24*joined*spark,0.,1.);
                    vec3 violet=mix(vec3(.69,.58,1.),vec3(.29,.17,.74),paper);
                    vec3 mint=mix(vec3(.38,.93,.88),vec3(.02,.43,.45),paper);
                    vec3 tint=mix(violet,mint,smoothstep(-.65,.58,pos.y+.4*pos.z));
                    tint=mix(tint,vec3(1.,.91,.73),brightness*(.94-.76*paper));
                    float base=shape<.5 ? .008 : (shape<1.5 ? .084 : .31);
                    float ink=shape<.5 ? .055 : (shape<1.5 ? .39 : .69);
                    float opacity=(base+ink*(joined+.84*front+.29*pulse))*(.48+.52*depth);
                    pigment=mix(pigment,vec4(tint,min(1.,opacity)),assembly.x);
                    // The unreached points gather into their own slots. Their
                    // underlying fibres stay in place as a faint silhouette.
                    if (shape>1.5) {
                        vec2 offset=vec2(.12+.26*seed,.16*sin(94.*seed+ambientTime));
                        gl_Position.xy+=offset*fit*assembly.x*(1.-joined)*spark*living;
                        gl_PointSize=mix(gl_PointSize,ratio*(3.3+4.*joined+brightness*(9.+spark*11.)),assembly.x);
                        energy=mix(energy,.3+joined*.6+brightness,assembly.x);
                    }
                }
            }`);
        shader(gl.FRAGMENT_SHADER,`
            precision mediump float;
            uniform mediump float shape;
            uniform mediump float fibrePass;
            varying vec4 pigment;
            varying float energy;
            varying mediump vec2 fibreCoverage;

            varying mediump vec4 stream, junction;
            varying mediump float sharedInk;
            uniform mediump float paper;
            uniform sampler2D depthMap;
            uniform vec4 depthViewport;
            uniform float depthStrength;
            varying mediump float cortexDepth;
            void main() {
                if (shape>2.5) {
                    if (shape>3.5) {
                        float falloff=max(0.,1.-dot(stream.yz,stream.yz));
                        float a=pigment.a*falloff*falloff*falloff;
                        gl_FragColor=vec4(pigment.rgb*a,a);
                        return;
                    }
                    float d=abs(stream.x);
                    float u=fract((junction.z<1. ? stream.y : junction.y)+.1);
                    float carrier=junction.z<1. ? stream.w : junction.w;
                    float peak=(1.-smoothstep(.01,.095,abs(u-.1)))*carrier;
                    float tail=smoothstep(.02,.1,u)*(1.-smoothstep(.1,.72,u))*carrier;
                    if (junction.z>0. && junction.z<1.) {
                        float branch=fract(junction.y+.1);
                        float tipPeak=(1.-smoothstep(.01,.095,abs(branch-.1)))*junction.w;
                        float tipTail=smoothstep(.02,.1,branch)*(1.-smoothstep(.1,.72,branch))*junction.w;
                        peak=mix(peak,tipPeak,junction.z);
                        tail=mix(tail,tipTail,junction.z);
                    }
                    // A dense moving core and a softer, wider bow at the front
                    // of the wave. In light mode preserve a coloured ink edge.
                    float small=1.-smoothstep(.34,1.15,stream.z);
                    float pulse=min(1.,peak+.38*tail+.74*energy);
                    float width=stream.z+(.15+.36*small)*pulse;
                    float line=1.-smoothstep(width-.5,width+.5,d);
                    float core=1.-smoothstep(.0,.69*width+.48,d);
                    float halo=1.-smoothstep(.0,min(6.6,stream.z*2.35+1.6),d);
                    float ridge=smoothstep(.35,.7,width)*(1.-smoothstep(.0,.33*width+.18,abs(d-.74*width)));
                    float shine=min(1.,.51*tail+.93*peak+1.35*energy);
                    float a=line*(.65+.22*core+.15*shine)+halo*halo*(.11+.30*shine+.19*energy);
                    vec3 ink=mix(pigment.rgb,vec3(.99),min(.86,core*(.09+.82*shine)+.16*ridge*shine)*(1.-.82*paper));
                    ink*=1.-.28*paper*small*shine;
                    a=clamp(a,0.,1.);
                    // Coincident strips divide optical depth while they share the stem.
                    float own=a*pigment.a;
                    if (junction.z<1.) {
                        float bonded=a*sharedInk;
                        if (junction.x<1.) bonded=1.-pow(max(.0001,1.-bonded),junction.x);
                        own=mix(bonded,own,junction.z);
                    }
                    a=own;
                    gl_FragColor=vec4(ink*a,a);
                    return;
                }
                float a=pigment.a;
                if (fibrePass>.5 && fibrePass<1.5) {
                    float distance=abs(fibreCoverage.x),width=max(.12,fibreCoverage.y);
                    float feather=max(.5,width*.65);
                    float core=1.-smoothstep(max(0.,width-feather),width+feather,distance);
                    float halo=.09*min(1.7,energy)*exp(-distance*distance/(width*width*4.8));
                    a*=min(1.,core+halo);
                }
                if (shape>1.5) {
                    float d=length(gl_PointCoord-.5);
                    float halo=(.105+.065*energy)*(1.-smoothstep(.05,.5,d));
                    float centre=min(1.,energy);
                    a*=min(1.,halo+1.-smoothstep(.065+.042*centre,.16+.038*centre,d));
                }
                if (depthStrength>.001) {
                    vec2 uv=(gl_FragCoord.xy-depthViewport.xy)/depthViewport.zw;
                    vec4 front=texture2D(depthMap,uv);
                    float depth=dot(front.rg,vec2(1.,1./255.));
                    float hidden=front.a*smoothstep(.004,.070,depth-cortexDepth);
                    // Only a soft depth cue: both sides of the wire brain
                    // remain visible through its empty interior.
                    a*=mix(1.,.16+.20*min(1.,energy),hidden*depthStrength);
                }
                gl_FragColor=vec4(pigment.rgb*a,a);
            }`);
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program,gl.LINK_STATUS)) {
            gl.deleteProgram(program);
            return null;
        }
        gl.useProgram(program);
        const uniform = key => gl.getUniformLocation(program,key);
        const angle = uniform('angle'), fitUniform = uniform('fit'), ratio = uniform('ratio');
        const shape = uniform('shape'), progress = uniform('progress');
        const paper = uniform('paper');
        const ambientTime = uniform('ambientTime'), livingUniform = uniform('living'), morphUniform = uniform('morph');
        const cameraUniform=uniform('camera'), flowUniform=uniform('flowAmount'), qualityUniform=uniform('pointQuality');
        const probeUniform=uniform('probe');
        const depthUniform=uniform('depthMap'), depthViewportUniform=uniform('depthViewport'), depthStrengthUniform=uniform('depthStrength');
        const fibrePassUniform=uniform('fibrePass'),fibreReadyUniform=uniform('fibreReady'),fibreViewportUniform=uniform('fibreViewport');
        let probeX=0,probeY=0,probeWeight=0,hovering=false,coastX=0,coastY=0,routeKey;
        const yearUniform=uniform('yearMix');
        const calendarBasis=uniform('calendarBasis'), calendarGrid=uniform('calendarGrid');
        const stride=21;
        const buffer = gl.createBuffer();
        const rendererEvents=new AbortController();
        let disposed=false, finishIntroduction;
        let anatomy=null, cameraControl=null;
        const emptyDepth=gl.createTexture();
        gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,emptyDepth);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(4));
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
        gl.uniform1i(depthUniform,1);gl.activeTexture(gl.TEXTURE0);
        gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
        for (const [attribute,width,offset] of [['pos',3,0],['before',4,12],['after',4,28],['phase',1,44],['chartBefore',3,48],['chartAfter',3,60],['flowAndDays',3,72]]) {
            const loc = gl.getAttribLocation(program,attribute);
            gl.enableVertexAttribArray(loc);
            gl.vertexAttribPointer(loc,width,gl.FLOAT,false,stride*4,offset);
        }
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
        const networkFibres=createNetworkFibres(gl,program,buffer);
        let curveEdges=[],curveCompact=false;

        const cameraMobile=matchMedia(MOBILE_QUERY);
        const defaultYaw=-.29, defaultPitch=-.18;
        let yaw=defaultYaw, pitch=defaultPitch, drag, frame=null, running=false;
        let fit=[0,0], changed=0, linesLength=0, pointsLength=0;
        let poseCallback, pose=new Map(), lastPoseAt=-Infinity;
        let chartMode=false, morphOrigin=0, morphStart=0, paintedMorph=0, paintedProgress=1;
        let bars=new Map(), previousBars=new Map();
        let viewYaw=yaw, viewPitch=pitch, time=0, lastDraw=0, capacity=0, living=0;
        let lastLayout, lastNodes=[], lastUnit, lastBase, focusKey, target=new Map(), rendered=new Map();
        let staticVertices, staticPoints, surfaceTransition=false, transformVertices=new Float32Array(0), dirty=true;
        let level=0, centroid=null, centroidKey=null, camera=[0,0,1,0,0];
        let lastRigAt=0, viewCamera=camera, intensity=0, luminance=0, compare=false, flows=new Map();
        let lastFrame=0, averageFrame=16.7, journey=null;
        let renderYear, yearData, inYear=false, yearMix=0, yearAt=0;
        function returningFromYear(returning) {
            if (dialog.classList.toggle('is-year-return',returning)!==region.inert) region.inert=returning;
        }
        const scales=[1,1.17,1.34,1.71];
        const clamp=(n,lo,hi) => Math.max(lo,Math.min(hi,n));
        const transparent = [0,0,0,0];
        const noChart = [.5,.5,0];
        function morphValue(now) {
            if (reduced.matches || !running || !morphStart) return Number(chartMode);
            const t=Math.max(0,Math.min(1,(now-morphStart)/720));
            const ease=t*t*(3-2*t);
            return morphOrigin+(Number(chartMode)-morphOrigin)*ease;
        }
        function barAt(key,progress) {
            const to=bars.get(key), from=previousBars.get(key);
            if (!to && !from) return null;
            return {
                x:(from ?? to).x+((to ?? from).x-(from ?? to).x)*progress,
                y:(from ?? to).y+((to ?? from).y-(from ?? to).y)*progress
            };
        }
        function chartVertex(bar,within,offset,other) {
            if (!bar) return other ? [.06+other.x*.05,other.y+offset,0] : noChart;
            return [.06+(bar.x-.06)*within,bar.y+offset,1];
        }
        const noise = value => (Math.imul(value+61,123458211) >>> 0)/4294967296;
        const tone = (css,alpha) => [...displayRGB(getComputedStyle(css).color),alpha];
        function schedule() {
            if (!disposed && frame===null) frame=requestAnimationFrame(draw);
        }
        function fraction(now) {
            if (journey) return journey.phase;
            return reduced.matches || !running || !changed ? 1 : 1-(1-clamp((now-changed)/780,0,1))**2;
        }
        function projected(point,yaw,pitch) {
            return projectBrainPoint(point,yaw,pitch,fit);
        }

        function aim(now,active) {
            const scale=dialog.classList.contains('is-inspecting') ? Math.min(scales[level],1.17) : scales[level];
            const [x,y,z]=centroid ?? [0,0,0];
            const yawOffset=level && centroid ? clamp(x*.26-z*.10,-.28,.28) : 0;
            const pitchOffset=level && centroid ? clamp(-y*.31,-.23,.23) : 0;
            const [u,v]=projected([x,y,z],yaw+yawOffset,pitch+pitchOffset);
            const nudge=scale<=1.17 ? (level ? .32 : 0) : [.0,.32,.73,.92][level];
            const goal=[clamp(-u*scale*nudge,-.72,.72),clamp(-v*scale*nudge,-.58,.58),scale,yawOffset,pitchOffset];
            const ease=active && lastRigAt ? 1-Math.exp(-Math.min(now-lastRigAt,45)/142) : 1;
            lastRigAt=now;
            let moving=false;
            camera=goal.map((value,i) => {
                if (Math.abs(value-camera[i])<.001) return value;
                moving=true;
                return camera[i]+(value-camera[i])*ease;
            });
            return moving && active;
        }

        function setCentroid(anchorKey) {
            const region=lastLayout.anchors.get(anchorKey);
            if (!region || !region.nearby.length) return;
            let weight=0;
            const centre=[0,0,0];
            for (const id of region.nearby.slice(0,20)) {
                const relevance=1/(.14+region.distances[id]);
                weight+=relevance;
                for (let i=0;i<3;i++) centre[i]+=points[id][i]*relevance;
            }
            const location=centre.map(v => v/weight);
            // Keep the remembered centre when a missing observation or another view cannot resolve the key.
            centroid=centroidKey===anchorKey && centroid ?
                location.map((value,i) => centroid[i]+(value-centroid[i])*.35) : location;
            centroidKey=anchorKey;
        }

        // Reserve for the common eight labels, growing only on layout changes.
        const segments=32, twigs=22;
        let routeStrip=new Float32Array(8*(segments+2+13*(twigs+2))*2*stride);
        function routeLayout(layout,state) {
            const {edges,vertical,records,layer,ceiling}=state;
            const continuing=layout.vertical===vertical && layout.edges?.length===edges.length &&
                edges.every((edge,i)=>layout.edges[i]===edge);
            if (continuing && layout.records===records && layout.ceiling===ceiling && layout.layer===layer) return;
            layout.routes=new Map();
            layout.layer=layer;
            layout.edges=edges;
            layout.records=records;
            layout.ceiling=ceiling;
            layout.vertical=vertical;
            const shared=records && cortexContacts(points,layout.anchors,edges,records,layer,vertical,ceiling);
            layout.contacts=shared?.contacts;
            const paths=shared?.paths ?? new Map();
            layout.paths=paths;
            const pulses=layout.pulses=new Map();
            if (!layout.links) {
                const links=layout.links=new Map();
                for (const {a,b} of layout.fibres.values()) {
                    if (!links.has(a)) links.set(a,[]);
                    if (!links.has(b)) links.set(b,[]);
                    links.get(a).push(b);
                    links.get(b).push(a);
                }
            }
            let size=0;
            for (const edge of edges) {
                const ids=shared ? [...shared.ids.get(edge)] :
                    cortexTargets(points,layout.anchors,edge.weights,vertical,edge.dim===1,edge.slot,edge.target,0,paths);
                const route=ids.map(id=>{
                    if (!pulses.has(id)) {
                        const region=layout.keys[layout.regions[id]];
                        const prior=lastPulses?.get(id);
                        const keep=prior && (layout.physical || prior.region===region && prior.layer===layer);
                        const path=paths.get(id);
                        const waves=cortexCharge(path,ceiling,edge,keep ? prior : null);
                        const matches=keep && waves.some(wave=>prior.waves.some(before=>before.key===wave.key));
                        const pulse=cortexPulse(path,pulses.size,matches ? prior : null,streamTime);
                        pulse.waves=waves;
                        pulse.region=region;
                        pulse.layer=layer;
                        pulses.set(id,pulse);
                    }
                    return pulses.get(id);
                });
                layout.routes.set(edge,route);
                // Reserve overlap once. A change of tip never reallocates the GPU buffer.
                const tips=route.reduce((n,pulse)=>n+2+(pulse.retired?.length ?? 0),0);
                size+=(segments+2+tips*(twigs+2))*2*stride;
            }
            if (size>routeStrip.length) {
                routeStrip=new Float32Array(2**Math.ceil(Math.log2(size)));
                const needed=(routeOffset*stride+routeStrip.length+routeOffset*2)*4;
                if (needed>capacity) {
                    capacity=2**Math.ceil(Math.log2(needed));
                    gl.bufferData(gl.ARRAY_BUFFER,capacity,gl.DYNAMIC_DRAW);
                    gl.bufferSubData(gl.ARRAY_BUFFER,0,staticVertices);
                    gl.bufferSubData(gl.ARRAY_BUFFER,staticVertices.byteLength,transformVertices.subarray(0,routeOffset*stride-staticVertices.length));
                }
            }
        }
        const firing=gl.getAttribLocation(program,'firing'), chargeUniform=uniform('charge'), traceUniform=uniform('traceShade');
        const assemblyUniform=uniform('assembly');
        let introduction=null, handoff=null;
        let streamTime=0,lastPulses;
        let signals=new Float32Array(0);
        const vertexSlots=new Map();
        let movingSlots=[];
        const traceDimming=new Float32Array(points.length);
        let traceFocus=null, traceAmount=0, traceRoutes=null;
        const tracedPoints=new Set(), tracedPulses=new Set(), tracedEdges=new Set();
        function setTraceLayout(layout) {
            const routes=traceFocus && layout?.routes;
            if (routes===traceRoutes) return;
            traceRoutes=routes;
            tracedPoints.clear();
            tracedPulses.clear();
            tracedEdges.clear();
            if (!routes) return;
            for (const [id,path] of layout.paths) {
                const pulse=layout.pulses.get(id);
                if (!pulse || !tracePathMatches(traceFocus,layout.layer,pulse.region,path.pairs)) continue;
                tracedPulses.add(pulse);
                for (const point of path.tour) tracedPoints.add(point);
            }
            for (const [edge,pulses] of routes) {
                if (edge.effort && !edge.weights?.size) continue;
                if (pulses.some(pulse=>tracedPulses.has(pulse) && (!edge.effort ||
                    tracePathMatches(traceFocus,layout.layer,pulse.region,pulse.pairs,edge.weights)))) tracedEdges.add(edge);
            }
        }
        function shadeTrace(elapsed,active) {
            const wasTracing=traceAmount>0;
            const target=Number(tracedPoints.size>0);
            const blend=active ? 1-Math.exp(-elapsed/95) : 1;
            const ease=(from,to)=>Math.abs(to-from)<.006 ? to : from+(to-from)*blend;
            traceAmount=ease(traceAmount,target);
            gl.uniform1f(traceUniform,traceAmount);
            if (!traceAmount) {
                if (wasTracing) traceDimming.fill(0);
                return;
            }
            for (const [id,slots] of vertexSlots) {
                const dim=traceDimming[id]=ease(traceDimming[id],target && !tracedPoints.has(id) ? 1 : 0);
                for (const slot of slots) signals[slot*2+1]=dim;
            }
            for (const [slot,a,b] of movingSlots) signals[slot*2+1]=Math.max(traceDimming[a],traceDimming[b]);
        }
        function register(id,index) {
            if (!vertexSlots.has(id)) vertexSlots.set(id,[]);
            vertexSlots.get(id).push(index);
        }
        const projectedXY=new Float32Array(points.length*2);
        const viewport=[0,0,1,1];
        let channelState, routeOffset=0, fullWidth=1, fullHeight=1;
        const samples=new Float32Array((segments+1)*3);
        function fire(id,strength) {
            const slots=vertexSlots.get(id);
            if (slots) for (const slot of slots) signals[slot*2]=Math.max(signals[slot*2],strength);
        }
        const lampUniform=uniform('lamp[0]'), radianceUniform=uniform('radiance[0]');
        const impactPositionUniform=uniform('impactPosition[0]'),impactColorUniform=uniform('impactColor[0]');
        const impactField=createBrainImpactField();
        const lamp=new Float32Array(16), radiance=new Float32Array(16);
        const startLamp=new Float32Array(16), startRadiance=new Float32Array(16);
        const pool=Array.from({length:4},()=>({key:null,light:null,peak:0,tip:null,response:0}));
        const spill=new Float32Array(4*6*stride);
        const corners=[-1,-1,1,-1,1,1,-1,-1,1,1,-1,1];
        function lightScene(sources) {
            if (journey) {
                startLamp.set(lamp);
                startRadiance.set(radiance);
            }
            // Keep the same emitter through ranking changes. Unused slots fade in place.
            for (const slot of pool) slot.light=sources.find(item=>item.key===slot.key);
            for (const item of sources) {
                if (pool.some(slot=>slot.light===item)) continue;
                const slot=pool.find(slot=>!slot.light);
                slot.light=item;
                slot.key=item.key;
                slot.response=0;
            }
        }
        function illuminate(elapsed,active) {
            const blend=active ? 1-Math.exp(-elapsed/140) : 1;
            const phase=journey ? paintedProgress : blend;
            const sourceLamp=journey ? startLamp : lamp;
            const sourceRGB=journey ? startRadiance : radiance;
            const show=(1-paintedMorph)*(1-yearMix);
            const paper=lastBase[0]<.5;
            let written=0;
            for (let i=0;i<4;i++) {
                const slot=pool[i], target=slot.light, k=i*4;
                slot.response=active ? slot.response+(slot.peak-slot.response)*(1-Math.exp(-elapsed/78)) : 0;
                // The brightest contact nudges the reflection in object space.
                // Playback already interpolates whole regions between readings.
                const pull=active && !journey ? .15*slot.peak : 0;
                slot.peak=0;
                const match=typeof slot.key==='number' ? tracedPoints.has(slot.key) : traceFocus?.has(slot.key);
                const traceLight=tracedPoints.size && !match ? .08 : 1;
                const amplitude=target ? (.52+.48*target.weight)*(.44+.56*luminance)*
                    (.84+.56*slot.response)*traceLight : 0;
                const fade=sourceRGB[k+3]<.002 ? 1 : phase;
                if (target) {
                    for (let j=0;j<3;j++) {
                        const centre=target.centre[j];
                        const aim=pull ? centre+(slot.tip[j]-centre)*pull : centre;
                        lamp[k+j]=sourceLamp[k+j]+(aim-sourceLamp[k+j])*fade;
                        radiance[k+j]=sourceRGB[k+j]+(target.color[j]-sourceRGB[k+j])*fade;
                    }
                    lamp[k+3]=sourceLamp[k+3]+(1/(target.radius*target.radius)-sourceLamp[k+3])*fade;
                }
                radiance[k+3]=sourceRGB[k+3]+(amplitude-sourceRGB[k+3])*phase;
                if (show*radiance[k+3]<.002) continue;
                // Cast a soft pool behind the same projected centre, across the
                // full canvas so there is no rectangular cutoff at the brain.
                const [u,v,z]=projected(lamp.subarray(k,k+3),viewYaw,viewPitch);
                const x=viewport[0]+viewport[2]*(1+viewCamera[0]+viewCamera[2]*u)/2;
                const y=viewport[1]+viewport[3]*(1+viewCamera[1]+viewCamera[2]*v)/2;
                const radius=Math.min(viewport[2],viewport[3])*(.22+.16/Math.sqrt(lamp[k+3]));
                const amount=show*radiance[k+3]*(paper ? .045 : .095)*clamp(.85+.45*z,.48,1);
                for (let j=0;j<corners.length;j+=2) {
                    spill[written]=2*(x+radius*corners[j])/pixelWidth-1;
                    spill[written+1]=2*(y+radius*corners[j+1])/pixelHeight-1;
                    for (let c=0;c<3;c++) spill[written+3+c]=radiance[k+c];
                    spill[written+6]=amount;
                    spill[written+7]=corners[j];
                    spill[written+8]=corners[j+1];
                    written+=stride;
                }
            }
            gl.uniform4fv(lampUniform,lamp);
            gl.uniform4fv(radianceUniform,radiance);
            if (!written) return;
            // Reuse the reserved tail of the stream buffer before its route upload.
            gl.bufferSubData(gl.ARRAY_BUFFER,routeOffset*stride*4,spill.subarray(0,written));
            gl.viewport(0,0,pixelWidth,pixelHeight);
            gl.uniform1f(shape,4);
            gl.drawArrays(gl.TRIANGLES,routeOffset,written/stride);
            gl.viewport(...viewport);
        }
        // When an entire channel disappears, retain its last emitted light
        // for one short decay. Never keep obsolete data in the live route plan.
        let previousEdges=null, afterglow=null, fadeTime=0;
        function fadingChannels(next,active) {
            if (!active) afterglow=null;
            if (previousEdges===next) return;
            if (previousEdges && active) {
                const remaining=new Set(next);
                const retired=previousEdges.filter(edge=>!remaining.has(edge) && edge.end>edge.begin);
                if (retired.length) {
                    const length=retired.reduce((n,edge)=>n+edge.end-edge.begin,0);
                    afterglow=new Float32Array(length);
                    let cursor=0;
                    for (const edge of retired) {
                        afterglow.set(routeStrip.subarray(edge.begin,edge.end),cursor);
                        cursor+=edge.end-edge.begin;
                    }
                    fadeTime=0;
                }
            }
            previousEdges=next;
        }
        function drawCurrents(elapsed,active,drawSurface) {
            signals.fill(0,0,routeOffset*2);
            impactField.clear();
            let written=0;
            const state=channelState?.();
            const flowing=state && !yearData && !chartMode && paintedMorph<.1;
            fadingChannels(flowing ? state.edges : null,active && !yearData && !chartMode);
            const layout=flowing ? (journey && journey.phase<.5 ? journey.layout : lastLayout) : null;
            if (layout) routeLayout(layout,state);
            setTraceLayout(layout);
            shadeTrace(elapsed,active);
            const highlighting=tracedPoints.size>0;
            const envelope=flowing && active ? living*luminance : 0;
            if (envelope>0) streamTime+=elapsed*.001;
            let charge=0;
            if (flowing) {
                const {geometry,edges,vertical}=state;
                const {dx,dy}=geometry;
                // Project through the live viewport, also during the loader handoff.
                const left=viewport[0]*fullWidth/pixelWidth, w=viewport[2]*fullWidth/pixelWidth;
                const top=(pixelHeight-viewport[1]-viewport[3])*fullHeight/pixelHeight, h=viewport[3]*fullHeight/pixelHeight;
                const device=Math.min(1.35,Math.max(.78,Math.min(w,h)/420));
                const blend=active ? 1-Math.exp(-elapsed/175) : 1;
                lastPulses=layout.pulses;
                for (const pulse of layout.pulses.values()) {
                    pulse.step(streamTime,active);
                    const lit=(!highlighting || tracedPulses.has(pulse)) &&
                        (!pulse.pairs || pulse.pairs.some(({source,sink})=>source.lit && sink.lit));
                    pulse.focus+=(Number(lit)-pulse.focus)*blend;
                    let reflected=0,impactGain=0;
                    const spread=.54, dim=waveDirection(pulse.clock,spread);
                    for (const wave of pulse.waves) {
                        const {pair,area}=wave;
                        const eligible=pair ? pair.source.lit && pair.sink.lit : wave.key.lit;
                        wave.energy+=((eligible ? wave.target : 0)-wave.energy)*blend;
                        const gain=wave.energy*pulse.focus*pulse.reveal*living*(1-paintedMorph*10);
                        // A small positive arrival is still an arrival. Keep
                        // its measured gain in the impact field even below
                        // the original network propagation's rendering cutoff.
                        if (active && gain>0 && (pair || wave.key.dim===0)) impactGain+=gain;
                        if (!active || gain<=.004) continue;
                        reflected+=gain*waveLevel(pulse.clock,.502);
                        if (dim<0 || !pair && wave.key.dim!==dim) continue;
                        const cache=pulse.fronts ??= new Map();
                        let fronts=cache.get(area);
                        if (!fronts) {
                            fronts=waveFronts(layout.links,[pulse.id],area);
                            cache.set(area,fronts);
                        }
                        for (let i=0;i<fronts.length;i++) {
                            const at=waveArrival(dim,i,fronts.length);
                            const strength=gain*waveLevel(pulse.clock,at,spread)/(1+.14*i);
                            if (strength>.004) for (const id of fronts[i]) fire(id,strength);
                        }
                    }
                    if (impactGain>0) impactField.add({id:pulse.id,point:points[pulse.id],
                        color:(layout.tints?.get(pulse.id) ?? layout.colors.get(pulse.region))?.slice(0,3),
                        clock:pulse.clock,arrival:waveArrival(0,0,1),strength:impactGain});
                    charge+=reflected;
                    if (reflected>0) for (const slot of pool) {
                        const matches=slot.light?.area ? slot.light.area.has(pulse.id) : slot.key===pulse.region;
                        if (matches && reflected>slot.peak) {
                            slot.peak=reflected;
                            slot.tip=points[pulse.id];
                        }
                    }
                }
                // Only a soft reflection of local activity reaches the whole mesh.
                charge/=Math.max(1,layout.pulses.size);
                for (const edge of edges) {
                    edge.begin=edge.end=written;
                    const {pin,dim}=edge;
                    const route=layout.routes.get(edge);
                    if (!Number.isFinite(pin.x) || !Number.isFinite(pin.y) || !edge.rgb || !route.length) continue;
                    const x0=pin.x+dx, y0=pin.y+dy;
                    const sign=dim===0 ? 1 : -1;
                    const dimmed=highlighting && !tracedEdges.has(edge);
                    const targetAlpha=dimmed ? .06 : !edge.lit ? .16 : highlighting ? 1 : .96;
                    edge.alpha+=(targetAlpha-edge.alpha)*blend;
                    edge.power+=(edge.target-edge.power)*blend;
                    const power=edge.power;
                    const alpha=edge.alpha*(1-paintedMorph*10)*(edge.effort && vertical ? .36 : 1);
                    // Integrate speed instead of multiplying an absolute clock by
                    // a changing speed, which would jump on every new reading.
                    const {rate,density,opacity,pulse,carrier,width:span}=flowProfile(power);
                    if (active) edge.phase+=elapsed*.001*rate;
                    const packet=active && edge.lit ? living*Math.min(1,edge.alpha/.96) : 0;
                    const force=packet*alpha*pulse;
                    const landing=waveArrival(dim,0,1);
                    const pitch=(vertical ? 73 : 171)*device/density;
                    const rgb=edge.rgb;
                    // A larger trunk separates sooner into a wider fan. Its ends
                    // rotate with the exact vertices that already carry this activity.
                    const branches=[];
                    const limit=vertical ? h*.112 : w*.23;
                    let nearest=limit, count=0;
                    for (const lane of route) {
                        if (lane.mix<1) addTip(lane.previous,(1-lane.mix)*lane.reveal,lane);
                        if (lane.mix>0) addTip(lane.id,lane.mix*lane.reveal,lane);
                        if (lane.retired) for (const [id,visibility] of lane.retired) addTip(id,visibility*(1-lane.reveal),lane);
                    }
                    function addTip(id,visibility,lane) {
                        if (!visibility) return;
                        const px=viewCamera[0]+viewCamera[2]*projectedXY[id*2];
                        const py=viewCamera[1]+viewCamera[2]*projectedXY[id*2+1];
                        if (Math.abs(px)>1 || Math.abs(py)>1) return;
                        const x=left+w*(1+px)/2, y=top+h*(1-py)/2;
                        const distance=sign*(vertical ? y-y0 : x-x0);
                        if (distance<1) return;
                        const rim=Math.min(1,(1-Math.max(Math.abs(px),Math.abs(py)))/.05,(distance-1)/12);
                        visibility*=rim*rim*(3-2*rim);
                        if (!visibility) return;
                        nearest=Math.min(nearest,limit+(distance-limit)*visibility);
                        count+=visibility;
                        branches.push({id,x,y,visibility,lane});
                    }
                    if (!branches.length) continue;
                    const ink=streamInk(span,count,device,pin.rest);
                    const {width,strand}=ink;
                    const reach=nearest*(.72-.42*power);
                    const forkX=vertical ? x0 : x0+sign*reach;
                    const forkY=vertical ? y0+sign*reach : y0;
                    const overlap=Math.min(reach*.49,3+width*4,(nearest-reach)*.65);
                    const shoulder=Math.max(9,overlap*1.35,width*5);
                    const extension=sign*overlap;
                    const trunkInk=(pin.rest ? .64 : 1)*Math.min(1,count)*opacity*alpha;
                    const trunkPhase=edge.phase%1;
                    const trunkCarrier=packet*carrier;
                    const tipWidth=(.31+.25*power)*Math.min(1.1,device);
                    const forkArrival=landing-sign*.77*.205;
                    let forkCrest=0;
                    for (const lane of route) forkCrest=Math.max(forkCrest,lane.focus*waveLevel(lane.clock,forkArrival,.46));
                    forkCrest*=force;
                    // Both ends of the route occupy the same strip at the split.
                    // The fan opens only after the trunk has handed over its ink.
                    ribbon(x0,y0,forkX+(vertical?0:extension),forkY+(vertical?extension:0),segments,null);
                    for (const {id,x,y,visibility,lane} of branches) {
                        ribbon(forkX,forkY,x,y,twigs,id,visibility,lane);
                    }

                    edge.end=written;
                    function ribbon(ax,ay,bx,by,steps,vertex,visibility=1,lane=null) {
                        const trunk=vertex===null;
                        const branchPhase=trunk ? 0 : lane.packet(edge.phase);
                        const branchCarrier=trunk ? 0 : trunkCarrier*lane.focus*(.94-.59*power);
                        const region=trunk ? null : layout.tints?.get(vertex) ?? layout.colors.get(lane.region);
                        const tint=region || rgb;
                        const axis=vertical ? by-ay : bx-ax;
                        const forward=Math.abs(axis), direction=Math.sign(axis) || sign;
                        const straight=trunk ? overlap : Math.min(overlap,forward*.55);
                        // Express pulse phase in travelled pixels, including bends.
                        let length=0;
                        for (let j=0;j<=steps;j++) {
                            const k=j*3;
                            const advance=streamDistance(j,steps,forward,straight,trunk);
                            const along=forward ? advance/forward : j/steps;
                            const across=trunk ? 0 : forward ? streamEase(advance-straight,forward-straight) : streamEase(j,steps);
                            const x=ax+(bx-ax)*(vertical?across:along);
                            const y=ay+(by-ay)*(vertical?along:across);
                            if (j) length+=Math.hypot(x-samples[k-3],y-samples[k-2]);
                            samples[k]=x; samples[k+1]=y; samples[k+2]=length;
                        }
                        // Duplicate the outer vertices between neighbouring strips
                        // to keep disconnected routes in one draw without joins.
                        for (let j=0;j<=steps;j++) {
                            const k=j*3, hi=Math.min(k+3,steps*3), lo=Math.max(k-3,0);
                            const t=j/steps;
                            const distance=samples[k+2];
                            const axial=vertical ? samples[k+1]-forkY : samples[k]-forkX;
                            const beyond=trunk ? sign*axial : forward ? Math.abs(axial) : distance;
                            const bonded=trunk || forward>0 && beyond<=straight+.0001;
                            const vx=bonded ? (vertical ? 0 : direction) : samples[hi]-samples[lo];
                            const vy=bonded ? (vertical ? direction : 0) : samples[hi+1]-samples[lo+1];
                            const join=streamEase(beyond,overlap);
                            const opening=trunk ? 0 : streamEase(beyond-straight,Math.min(shoulder,Math.max(.001,forward ? forward-straight : length)));
                            const share=trunk ? 1-join : join*visibility/count;
                            const taper=width+(strand+(tipWidth-strand)*t-width)*opening;
                            const cap=Math.min(1,(trunk ? distance : reach+beyond)/(width*2.7));
                            const fromLabel=trunk ? .23*Math.min(1,distance/reach) : .23+.77*distance/Math.max(.001,length);
                            const tintMix=opening*t*t*(3-2*t);
                            const at=landing-sign*(1-fromLabel)*.205;
                            const sharedInk=trunkInk*cap;
                            let surge=forkCrest, coverage=sharedInk;
                            if (trunk && beyond<0) {
                                let crest=0;
                                for (const lane of route) crest=Math.max(crest,lane.focus*waveLevel(lane.clock,at,.46));
                                surge=crest*force;
                            } else if (opening>0) {
                                const crest=force*lane.focus*waveLevel(lane.clock,at,.46);
                                const exposure=ink.base+crest*(ink.crest-ink.base);
                                const immersion=Math.min(1,.30+.7*(1-t)**2+.52*crest);
                                const quiet=.2-.12*traceAmount;
                                coverage=exposure*visibility*opacity*alpha*(quiet+(1-quiet)*lane.focus)*immersion;
                                surge+=(visibility*crest-surge)*opening;
                            }
                            const extent=taper*3.3+2;
                            const norm=extent/Math.max(.001,Math.hypot(vx,vy));
                            const travel=sign*(trunk ? reach-distance : -distance)/pitch;
                            for (let side=-1;side<=1;side+=2) {
                                const a=written;
                                routeStrip[a]=2*(samples[k]-side*vy*norm)/fullWidth-1;
                                routeStrip[a+1]=1-2*(samples[k+1]+side*vx*norm)/fullHeight;
                                routeStrip[a+2]=side*extent;
                                for (let c=0;c<3;c++) routeStrip[a+3+c]=rgb[c]+(tint[c]-rgb[c])*tintMix;
                                routeStrip[a+6]=coverage;
                                routeStrip[a+7]=trunkPhase+travel;
                                routeStrip[a+8]=taper;
                                routeStrip[a+9]=trunkCarrier;
                                routeStrip[a+10]=surge;
                                routeStrip[a+11]=share;
                                routeStrip[a+12]=branchPhase+travel;
                                routeStrip[a+13]=opening;
                                routeStrip[a+14]=branchCarrier;
                                routeStrip[a+15]=sharedInk;
                                written+=stride;
                                if ((!j && side===-1) || (j===steps && side===1)) {
                                    routeStrip.copyWithin(written,a,a+stride);
                                    written+=stride;
                                }
                            }
                        }
                    }
                }
            }
            illuminate(elapsed,active);
            gl.uniform4fv(impactPositionUniform,impactField.positions);
            gl.uniform4fv(impactColorUniform,impactField.colors);
            drawSurface?.();
            gl.uniform1f(chargeUniform,envelope*charge);
            const start=routeOffset*stride*4;
            if (afterglow) {
                const fade=t=>1-t*t*(3-2*t);
                const prior=fade(fadeTime);
                fadeTime=Math.min(1,fadeTime+elapsed/340);
                if (fadeTime===1) afterglow=null;
                else {
                    const decay=fade(fadeTime)/prior;
                    // Independent alpha for the split strands and shared stem.
                    for (let i=0;i<afterglow.length;i+=stride) {
                        afterglow[i+6]*=decay;
                        afterglow[i+15]*=decay;
                    }
                    gl.bufferSubData(gl.ARRAY_BUFFER,start,afterglow);
                    gl.viewport(0,0,pixelWidth,pixelHeight);
                    gl.uniform1f(shape,3);
                    gl.drawArrays(gl.TRIANGLE_STRIP,routeOffset,afterglow.length/stride);
                    gl.viewport(...viewport);
                }
            }
            if (!flowing) return;
            if (written) {
                gl.bufferSubData(gl.ARRAY_BUFFER,start,routeStrip.subarray(0,written));
                gl.viewport(0,0,pixelWidth,pixelHeight);
                gl.uniform1f(shape,3);
                gl.drawArrays(gl.TRIANGLE_STRIP,routeOffset,written/stride);
                gl.viewport(...viewport);
            }
            // Zoom can hide all direct tips. The internal wave continues along
            // the mapped fibres visible through the camera, including mid-cycle.
            const signalStart=start+routeStrip.byteLength;
            gl.bufferSubData(gl.ARRAY_BUFFER,signalStart,signals.subarray(0,routeOffset*2));
            gl.vertexAttribPointer(firing,2,gl.FLOAT,false,0,signalStart);
            gl.enableVertexAttribArray(firing);
        }

        // The scan borrows the live camera, program, buffer and static mesh.
        // Leave the actual partition empty until the reader returns a dataset.
        function beginAssembly(status) {
            const events=new AbortController();
            const {signal}=events;
            const repaint=()=>resize();
            const resetClock=()=>{
                introduction.tick=0;
                repaint();
            };
            introduction={status,level:0,tick:0};
            const stage=surface.parentElement;
            stage.tabIndex=0;
            bindRotation(stage,signal);
            load([],0);
            status.addEventListener('assembly-progress',repaint,{signal});
            document.addEventListener('visibilitychange',resetClock,{signal});
            reduced.addEventListener('change',resetClock,{signal});
            finishIntroduction=success=>{
                if (events.signal.aborted) return;
                events.abort();
                if (drag && stage.hasPointerCapture(drag.id)) stage.releasePointerCapture(drag.id);
                drag=null;
                coastX=coastY=0;
                stage.removeAttribute('tabindex');
                if (success && introduction.tick && !reduced.matches) {
                    handoff={box:surface.getBoundingClientRect(),level:introduction.level,start:0};
                }
                introduction=null;
                cameraControl?.setPose({yaw,pitch});
                gl.uniform2f(assemblyUniform,0,0);
                if (frame!==null) cancelAnimationFrame(frame);
                frame=null;
                dirty=true;
            };
            return finishIntroduction;
        }
        function assemble(now) {
            if (document.hidden || gl.isContextLost() || !surface.clientWidth || !surface.clientHeight) return;
            const active=!reduced.matches;
            const elapsed=introduction.tick ? now-introduction.tick : 0;
            if (!dirty && !drag && active && elapsed<15) return schedule();
            const value=Number(introduction.status.dataset.fraction);
            const level=Number.isFinite(value) ? clamp(value,0,1) : introduction.level;
            introduction.level+=active && elapsed && !demoAssembly ? (level-introduction.level)*(1-Math.exp(-elapsed/175)) : level-introduction.level;
            introduction.tick=now;
            if (dirty) fitSurface(surface);
            dirty=false;
            if (active) {
                time+=elapsed/1000;
                // One full turn every 30 seconds, independent of file progress.
                // Move the drag origin too, so pointer events add to the spin.
                const turn=elapsed*(2*Math.PI/30000);
                yaw+=turn;
                if (drag) drag.yaw+=turn;
            }
            viewYaw=yaw;
            viewPitch=pitch;
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.uniform2f(angle,viewYaw,viewPitch);
            gl.uniform3f(cameraUniform,...frameCortex(points,viewYaw,viewPitch,fit,camera));
            gl.uniform1f(paper,0); // The standalone loader always uses the dark palette.
            gl.uniform1f(ambientTime,time);
            gl.uniform1f(livingUniform,active ? 1 : 0);
            gl.uniform2f(assemblyUniform,1,introduction.level);
            gl.uniform1f(depthStrengthUniform,0);
            gl.uniform1f(fibreReadyUniform,0);gl.uniform1f(fibrePassUniform,0);
            gl.uniform1f(shape,0);
            gl.uniform1f(shape,1);
            gl.drawArrays(gl.LINES,triangles.length,outline.length);
            gl.uniform1f(shape,2);
            gl.drawArrays(gl.POINTS,triangles.length+outline.length,points.length);
            if (active) schedule();
        }

        function sceneVisible() {
            return !dialog.dataset.mobileDrawer && (yearData || getComputedStyle(region).visibility!=='hidden' &&
                !dialog.classList.contains('covers-network'));
        }
        function draw(now) {
            frame=null;
            if (disposed) return;
            if (introduction) return assemble(now);
            if (!region.clientWidth || !region.clientHeight || !dialog.open || document.hidden || !sceneVisible() || !lastLayout || gl.isContextLost()) {
                lastDraw=lastFrame=lastRigAt=0;
                return;
            }
            if (lastFrame && now-lastFrame<75) averageFrame+=((now-lastFrame)-averageFrame)*.08;
            lastFrame=now;
            const compact=region.clientWidth<640 || averageFrame>25;
            const t=fraction(now);
            const morph=morphValue(now);
            const morphing=morph!==Number(chartMode);
            const active=running && !reduced.matches;
            const targetLiving=active && (lastLayout.total>0 || journey?.layout.total>0) ? 1 : 0;
            const elapsed=lastDraw ? Math.min(64,now-lastDraw) : 33;
            // Lower idle GPU work on compact or busy displays and use the screen rate on interaction.
            if (!yearData && (t===1 || journey?.held) && !morphing && targetLiving===1 && elapsed<(averageFrame>25 ? 46 : compact ? 31 : 15) && !drag && !cameraControl?.interacting && !dirty) {
                schedule();
                return;
            }
            lastDraw=now;
            let opening=0;
            if (handoff) {
                if (!handoff.start) handoff.start=now;
                opening=active && !drag && !yearData && !chartMode ? clamp(1-(now-handoff.start)/640,0,1) : 0;
                opening=opening*opening*(3-2*opening);
                gl.uniform2f(assemblyUniform,opening,1-(1-handoff.level)*opening**3);
                if (!opening) handoff=null;
            }
            fitSurface(region,opening);
            if (anatomy?.fibres && curveCompact!==cameraMobile.matches) rebuildNetworkFibres();
            dirty=false;
            if (yearData) {
                const delta=Number(inYear)-yearMix;
                const step=yearAt ? Math.min(120,now-yearAt)/980 : 0;
                yearAt=now;
                yearMix+=active ? clamp(delta,-step,step) : delta;
                if (!inYear && yearMix<=.48) returningFromYear(false);
                const {unit,c,s,a,w,h,origin,weekday,wrap}=yearData.frame;
                gl.uniform4f(calendarBasis,2*unit*c/w,-2*unit*s*a/h,-2*unit*s/w,-2*unit*c*a/h);
                gl.uniform4f(calendarGrid,2*origin[0]/w-1,1-2*origin[1]/h,weekday,wrap);
                if (yearMix===0 && !inYear) yearData=null;
            }
            gl.uniform1f(yearUniform,yearMix);
            gl.clear(gl.COLOR_BUFFER_BIT);
            if (yearMix===1 && inYear) {
                renderYear(yearData.grid,yearData.frame);
                return;
            }
            if (active) {
                time+=elapsed/1000;
                living+=(targetLiving-living)*Math.min(1,elapsed/240);
                if (Math.abs(targetLiving-living)<.005) living=targetLiving;
            } else {
                living=0;
            }
            const manualMoving=cameraControl?.tick(elapsed) ?? false;
            const manual=cameraControl?.state ?? {yaw,pitch,zoomFactor:1,panNDC:[0,0]};
            yaw=manual.yaw;pitch=manual.pitch;
            probeWeight+=(((hovering || routeKey) && active && !drag && !cameraControl?.interacting ? 1 : 0)-probeWeight)*(1-Math.exp(-elapsed/110));
            const hotspot=pose.get(routeKey);
            gl.uniform3f(probeUniform,hotspot ? 2*hotspot.x-1 : probeX,hotspot ? 1-2*hotspot.y : probeY,probeWeight);
            const rigMoving=aim(now,active);
            const sway=(compare ? .30 : 1)*(1-opening)*(cameraControl?.interacting ? 0 : 1);
            viewYaw=yaw+camera[3]+.041*Math.sin(time*.49)*living*sway;
            viewPitch=pitch+camera[4]+.028*Math.sin(time*.37+.7)*living*sway;
            const framed=frameCortex(points,viewYaw,viewPitch,fit,camera,projectedXY);
            const manualAmount=1-Math.max(morph,yearMix,opening);
            const manualZoom=1+(manual.zoomFactor-1)*manualAmount;
            viewCamera=[framed[0]*manualZoom+manual.panNDC[0]*manualAmount,
                framed[1]*manualZoom+manual.panNDC[1]*manualAmount,framed[2]*manualZoom];
            cameraReadout.textContent=Math.round(manual.zoomFactor*100)+'%';
            gl.uniform3f(cameraUniform,...viewCamera.slice(0,3));
            gl.uniform2f(angle,viewYaw,viewPitch);
            gl.uniform1f(paper,lastBase[0]<.5 ? 1 : 0);
            gl.uniform1f(ambientTime,time);
            gl.uniform1f(livingUniform,living*sway);
            luminance=journey ? journey.intensity+(intensity-journey.intensity)*t :
                active ? luminance+(intensity-luminance)*(1-Math.exp(-elapsed/175)) : intensity;
            gl.uniform1f(flowUniform,luminance);
            const sizeFactor=clamp(Math.sqrt(Math.min(region.clientWidth,region.clientHeight)/415),.82,1.55);
            gl.uniform1f(qualityUniform,sizeFactor*(averageFrame>35 ? .92 : 1));
            gl.uniform1f(progress,t);
            gl.uniform1f(morphUniform,morph);
            paintedMorph=morph;
            paintedProgress=t;
            const anatomyFade=Math.max(0,1-morph/.32)*Math.max(0,1-yearMix/.23)*(1-opening)*(1-.42*traceAmount);
            const anatomyView={angle:[viewYaw,viewPitch],fit,camera:viewCamera,viewport,
                paper:lastBase[0]<.5,opacity:anatomyFade,compact:region.clientWidth<640 || cameraMobile.matches,slow:averageFrame>38,
                pixelRatio:pixelWidth/fullWidth};
            const depth=anatomyFade>.001 ? anatomy?.prepare(anatomyView) : null;
            surface.dataset.depthState=depth ? 'ready' : anatomy ? 'inactive' : 'fallback';
            gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,depth?.texture ?? emptyDepth);gl.activeTexture(gl.TEXTURE0);
            gl.uniform4f(depthViewportUniform,...viewport);
            gl.uniform1f(depthStrengthUniform,depth ? anatomyFade*(depth.strength ?? .20) : 0);
            gl.uniform1f(fibreReadyUniform,networkFibres?.ready ? 1-opening : 0);
            gl.uniform2f(fibreViewportUniform,viewport[2],viewport[3]);
            // Compute each existing pulse once, then shade the surface using
            // those same emitters before drawing its measured fibres and nodes.
            drawCurrents(elapsed,active,depth ? ()=>anatomy.draw({...anatomyView,lamp,radiance,
                impactPosition:impactField.positions,impactColor:impactField.colors}) : null);
            gl.uniform1f(shape,1);
            if (yearMix<.54) gl.drawArrays(gl.LINES,triangles.length,outline.length+linesLength);
            if (Math.max(morph,yearMix)<.18) networkFibres?.draw({signals,time,flowAmount:luminance});
            gl.uniform1f(shape,2);
            if (yearMix<.82) gl.drawArrays(gl.POINTS,triangles.length+outline.length+linesLength,points.length+pointsLength);
            gl.disableVertexAttribArray(firing);
            const settling=poseCallback && updatePose(now,active);
            if (yearData) renderYear(yearData.grid,{...yearData.frame,unfold:yearMix});
            if (handoff || yearData || (!journey && t<1) || morphing || targetLiving>0 || living>0 || settling || rigMoving || manualMoving) schedule();
        }

        // A single backing store covers the dialog. Only the camera viewport moves
        // when an overlay changes size. The same rectangle is used for picking and wires.
        function resize() {
            dirty=true;
            schedule();
        }
        let pixelWidth=0, pixelHeight=0;
        function fitSurface(plane=region,opening=0) {
            const full=surface.getBoundingClientRect();
            const rect=plane.getBoundingClientRect();
            if (opening) {
                const from=handoff.box;
                for (const key of ['x','y','width','height']) rect[key]+=(from[key]-rect[key])*opening;
            }
            if (!full.width || !full.height || !rect.width || !rect.height) return;
            if (dirty || !pixelWidth) {
                const w=surface.clientWidth, h=surface.clientHeight;
                const dpr=Math.min(w<640 ? 1.75 : 1.85,devicePixelRatio||1,Math.sqrt(3000000/(w*h)));
                pixelWidth=Math.max(1,Math.round(w*dpr));
                pixelHeight=Math.max(1,Math.round(h*dpr));
                if (surface.width!==pixelWidth) surface.width=pixelWidth;
                if (surface.height!==pixelHeight) surface.height=pixelHeight;
            }
            fullWidth=full.width; fullHeight=full.height;
            const sx=pixelWidth/full.width, sy=pixelHeight/full.height;
            const width=Math.max(1,Math.round(rect.width*sx));
            const height=Math.max(1,Math.round(rect.height*sy));
            const size=Math.min(width*.95,height*1.13);
            fit=[size/width,size/height];
            viewport[0]=Math.round((rect.left-full.left)*sx); viewport[1]=Math.round((full.bottom-rect.bottom)*sy);
            viewport[2]=width; viewport[3]=height;
            gl.viewport(...viewport);
            gl.uniform2f(fitUniform,...fit);
            gl.uniform1f(ratio,Math.sqrt(sx*sy));
        }
        const viewportObserver=new ResizeObserver(resize);
        viewportObserver.observe(surface);
        if (surface!==region) viewportObserver.observe(region);

        function screenProjector() {
            return point => {
                const [u,v,depth]=projected(point,viewYaw,viewPitch);
                return {
                    x:.5*(1+u*viewCamera[2]+viewCamera[0]),
                    y:.5*(1-v*viewCamera[2]-viewCamera[1]),
                    depth
                };
            };
        }

        function updatePose(now,smooth) {
            if (!lastLayout) return false;
            const elapsed=now-lastPoseAt;
            const manipulating=drag || cameraControl?.interacting;
            if (smooth && !manipulating && elapsed<31) return true;
            const next=new Map(), project=screenProjector();
            const blend=smooth ? 1-Math.exp(-elapsed/(manipulating ? 18 : 80)) : 1;
            const clamp=value => Math.max(0,Math.min(1,value));
            let settling=false;
            const layout=journey && journey.phase<.5 ? journey.layout : lastLayout;
            for (const [key,{nearby,distances,active,core}] of layout.anchors) {
                // A project marker stays at the nucleus while its pulses travel.
                const shared=core===undefined && layout.contacts?.get(key);
                const tips=key===focusKey && String(key).startsWith('tool:') && active?.size ? active : nearby;
                let score=-Infinity, anchor, marker, opacity=1;
                for (const seed of shared || tips) {
                    const lane=shared && layout.pulses.get(seed);
                    const i=lane ? (lane.mix<.5 ? lane.previous : lane.id) : seed;
                    const point=project(points[i]);
                    if (point.x<0 || point.x>1 || point.y<0 || point.y>1) continue;
                    const visibility=.67*point.depth-distances[i];
                    // Track one visible lane. Other arrivals must not pull the
                    // region marker across the screen while it is still lit.
                    const retain=lane && pose.get(key)?.marker===seed;
                    if (retain || visibility>score) {
                        anchor=point;
                        score=visibility;
                        marker=seed;
                        opacity=lane ? Math.abs(2*lane.mix-1) : 1;
                        if (retain) break;
                    }
                }
                if (!anchor && shared) {
                    for (const id of nearby) {
                        const point=project(points[id]);
                        if (point.x>=0 && point.x<=1 && point.y>=0 && point.y<=1) { anchor=point; break; }
                    }
                }
                if (!anchor && !shared && nearby.length) anchor=project(points[nearby[0]]);
                if (!anchor) continue;
                if (chartMode && !bars.has(key)) continue;
                const targetX=clamp(anchor.x), targetY=clamp(anchor.y);
                const previous=pose.get(key), bar=barAt(key,paintedProgress);
                const chartMix=bar ? paintedMorph : 0;
                const smoothPose=previous && !chartMix && !shared && core===undefined;
                const anatomyX=smoothPose ? previous.x+(targetX-previous.x)*blend : targetX;
                const anatomyY=smoothPose ? previous.y+(targetY-previous.y)*blend : targetY;
                if (!chartMix && Math.hypot(targetX-anatomyX,targetY-anatomyY)>.0005) settling=true;
                next.set(key,{
                    x:anatomyX*(1-chartMix)+(bar?.x ?? 0)*chartMix,
                    y:anatomyY*(1-chartMix)+(bar?.y ?? 0)*chartMix,
                    marker,opacity:handoff ? 0 : marker===undefined && shared ? .35 : opacity
                });
            }
            if (!chartMode && layout.physical) for (const {key} of layout.physical.landmarks) {
                const point=project(points[key]);
                next.set(key,{...point,opacity:handoff ? 0 : 1});
            }
            pose=next;
            lastPoseAt=now;
            poseCallback?.(pose);
            return settling;
        }

        function pick(event) {
            if (!lastLayout) return;
            const bounds=region.getBoundingClientRect();
            const x=event.clientX-bounds.left, y=event.clientY-bounds.top;
            const source=journey && journey.phase<.5 ? journey : null;
            const nodes=source?.nodes ?? lastNodes;
            const regions=(source?.layout ?? lastLayout).regions;
            if (paintedMorph>=.65) {
                for (const [key] of bars) {
                    const bar=barAt(key,paintedProgress);
                    if (Math.abs(y/bounds.height-bar.y)>.055 || x/bounds.width<.035 || x/bounds.width>bar.x+.045) continue;
                    nodes.find(node => node.key===key)?.activate();
                    return;
                }
                return;
            }
            const project=screenProjector();
            const radius=event.pointerType==='touch' ? 22 : 15;
            let best=-Infinity, picked=-1;
            points.forEach((point,i) => {
                const region=regions[i];
                if (region<0) return;
                const u=project(point);
                const depth=u.depth;
                const d=(u.x*bounds.width-x)**2+(u.y*bounds.height-y)**2;
                if (d<=radius*radius) {
                    // With several overlapping samples, prefer the nearby surface facing the viewer.
                    const score=depth-d/(radius*radius)*1.5;
                    if (score>best) { best=score; picked=region; }
                }
            });
            if (picked!==-1) nodes[picked]?.activate();
        }
        // The loader and the dashboard share camera angles and sensitivity.
        // Only a gesture on the dashboard can pick a node or start momentum.
        function bindRotation(control,signal,chartOnly=false) {
            const interactive=control===region;
            const on=(type,fn)=>control.addEventListener(type,fn,{signal});
            on('pointerdown',event=>{
                if (chartOnly && paintedMorph<.65) return;
                if (!event.isPrimary || event.button!==0 || drag) return;
                control.setPointerCapture(event.pointerId);
                coastX=coastY=0;
                drag={id:event.pointerId,x:event.clientX,y:event.clientY,yaw,pitch,moved:false,
                    time:event.timeStamp,sensitivity:clamp(4/control.clientWidth,.0042,.012)};
            });
            on('pointermove',event=>{
                if (chartOnly && !drag) return;
                if (drag?.id!==event.pointerId) {
                    if (interactive && !drag && event.pointerType==='mouse' && paintedMorph<.1) {
                        hovering=true;
                        probeX=2*event.offsetX/control.clientWidth-1;
                        probeY=1-2*event.offsetY/control.clientHeight;
                    }
                    return;
                }
                const x=event.clientX-drag.x, y=event.clientY-drag.y;
                if (!drag.moved && Math.hypot(x,y)<7) return;
                drag.moved=true;
                if (paintedMorph<.65) {
                    const lastYaw=yaw,lastPitch=pitch,dt=Math.max(10,event.timeStamp-drag.time);
                    yaw=drag.yaw+x*drag.sensitivity;
                    pitch=clamp(drag.pitch+y*drag.sensitivity*.78,-1.3,1.3);
                    drag.time=event.timeStamp;
                    if (interactive) {
                        coastX=.52*coastX+.48*clamp((yaw-lastYaw)/dt,-.002,.002);
                        coastY=.52*coastY+.48*clamp((pitch-lastPitch)/dt,-.0015,.0015);
                    }
                }
                schedule();
            });
            if (interactive) on('pointerleave',()=>{hovering=false;});
            on('pointerup',event=>{
                if (drag?.id!==event.pointerId) return;
                if (interactive && !drag.moved) pick(event);
                if (!drag?.moved || event.timeStamp-drag.time>85) coastX=coastY=0;
                drag=null;
                schedule();
            });
            function cancel(event) {
                if (drag?.id!==event.pointerId) return;
                drag=null;
                coastX=coastY=0;
            }
            on('pointercancel',cancel);
            on('lostpointercapture',cancel);
            on('keydown',event=>{
                if (chartOnly) return;
                if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home'].includes(event.key)) return;
                event.preventDefault();
                coastX=coastY=0;
                if (event.key==='Home') { yaw=defaultYaw; pitch=defaultPitch; }
                yaw+=event.key==='ArrowLeft'?-.18:event.key==='ArrowRight'?.18:0;
                pitch=clamp(pitch+(event.key==='ArrowUp'?-.13:event.key==='ArrowDown'?.13:0),-1.3,1.3);
                dirty=true;
                schedule();
            });
        }
        const cameraToolbar=document.createElement('div');
        cameraToolbar.className='usage-camera-controls';
        cameraToolbar.dataset.cameraControls='';
        cameraToolbar.setAttribute('role','group');cameraToolbar.setAttribute('aria-label','Brain camera');
        cameraToolbar.innerHTML='<span class="usage-camera-label">Camera</span><button type="button" data-camera-zoom="out" aria-label="Zoom camera out" title="Zoom out (−)">−</button><output aria-label="Camera zoom">100%</output><button type="button" data-camera-zoom="in" aria-label="Zoom camera in" title="Zoom in (+)">+</button><button type="button" data-camera-reset aria-label="Reset camera" title="Reset camera (Home or double tap)">↺</button>';
        region.parentElement.append(cameraToolbar);
        const cameraReadout=cameraToolbar.querySelector('output');
        cameraControl=createBrainCamera(region,{
            signal:rendererEvents.signal,initial:{yaw,pitch},
            enabled:()=>!introduction && sceneVisible() && paintedMorph<.1 && !yearData && dialog.open,
            reducedMotion:()=>reduced.matches,
            onChange:()=>{dirty=true;schedule();},onPick:pick,
            onHover:({x,y,active})=>{probeX=x;probeY=y;hovering=active;}
        });
        for (const button of cameraToolbar.querySelectorAll('[data-camera-zoom]')) button.addEventListener('click',()=>
            cameraControl.zoomBy(button.dataset.cameraZoom==='in' ? 1.24 : 1/1.24),{signal:rendererEvents.signal});
        cameraToolbar.querySelector('[data-camera-reset]').addEventListener('click',()=>cameraControl.reset(),{signal:rendererEvents.signal});
        // Rankings retain their existing click/pick route without enabling orbit.
        bindRotation(region,rendererEvents.signal,true);
        const sceneObserver=new MutationObserver(()=>{
            if (!sceneVisible()) { cameraControl.cancel();if (frame!==null) cancelAnimationFrame(frame);frame=null;lastDraw=lastFrame=lastRigAt=0; }
            else { dirty=true;schedule(); }
        });
        sceneObserver.observe(dialog,{attributes:true,attributeFilter:['class','data-mobile-drawer','data-mobile-view']});

        function load(nodes,total,options={}) {
            const unit=options.unit>0 ? options.unit : 1e7;
            const selected=options.focusKey ?? null;
            const nextFlows=options.directions instanceof Map ? options.directions : new Map();
            const sameFlow=nextFlows.size===flows.size && [...nextFlows].every(([key,value]) => flows.get(key)===value);
            const nextLevel=Number.isInteger(options.zoom) ? clamp(options.zoom,0,3) : level;
            const anchorKey=options.anchorKey ?? selected;
            const cameraChanged=nextLevel!==level || (anchorKey!==centroidKey && nextLevel>0);
            // Only keep the two adjacent datasets. Never synthesize an observation.
            const generation=performance.now();
            const progress=options.sweep ? 1 : fraction(generation);
            const previous=journey;
            journey=options.sweep && lastLayout ?
                {nodes:lastNodes,layout:lastLayout,intensity,phase:0} : null;
            const nextIntensity=clamp(Number(options.intensity)||0,0,1);
            const nextCompare=Boolean(options.compare);
            const motionChanged=nextIntensity!==intensity || nextCompare!==compare;
            level=nextLevel;
            intensity=nextIntensity;
            compare=nextCompare;
            flows=new Map(nextFlows);
            const colors=new Map(nodes.map(node => [node.key,tone(node.swatch,selected===null || selected===node.key ? .96 : .055)]));
            const {projectMap,plan}=options;
            const lastLayoutBefore=lastLayout;
            const priorLayout=projectMap && projectMap===lastLayout?.projectMap ? lastLayout : null;
            const priorColors=priorLayout?.colors;
            const samePlan=lastLayout && lastLayout.projectMap===projectMap && lastLayout.signature===plan?.signature &&
                lastUnit===unit && lastLayout.parentUnit===plan?.parentUnit && total===lastLayout.total;
            const sameLayout=samePlan && lastLayout.focus===plan?.focus && lastNodes.length===nodes.length &&
                nodes.every((node,i) => node.key===lastNodes[i].key && node.value===lastNodes[i].value);
            const base=tone(dialog,1);
            const sameTheme=lastBase?.every((value,i) => value===base[i]) &&
                nodes.every(node => colors.get(node.key).every((value,i) => lastNodes.find(n => n.key===node.key)?.color[i]===value));
            lastNodes=nodes.map(node => ({...node,color:colors.get(node.key)}));
            if (!sameLayout) {
                const shared=samePlan ? lastLayout.physical : null;
                lastLayout={...partition(lastNodes,total,unit,projectMap,plan,shared),signature:plan?.signature,parentUnit:plan?.parentUnit,projectMap,total,keys:lastNodes.map(node=>node.key)};
                // Structural fibres stitch a region together but never increase
                // the number of measured lines, group quotas or token totals.
                const {anchors,graph}=lastLayout;
                const nuclei=lastLayout.nuclei=new Map();
                if (projectMap) for (const [key,anchor] of anchors) {
                    if (anchor.routes) {
                        for (const route of anchor.routes.values()) nuclei.set(route.active.values().next().value,key);
                    } else nuclei.set(anchor.core,key);
                }
                const fibres=lastLayout.fibres=new Map(graph);
                // Paired fibres are connected within each route already. Joining
                // disjoint routes by display label would invent new links on switch.
                if (!lastLayout.physical) for (const bridge of cortexBridges(points,anchors,graph)) {
                    const id=bridge.a*points.length+bridge.b;
                    fibres.set(id,{...bridge,bridge:true,phase:-1});
                }
            }
            const priorTints=priorLayout?.tints;
            let tints;
            if (plan?.efforts) {
                tints=new Map();
                const palette=new Map();
                for (const [project,anchor] of lastLayout.physical.anchors) for (const [model,route] of anchor.routes) {
                    const alpha=colors.get(plan.focus ? model : project)?.[3] ?? .96;
                    for (const [level,part] of route.efforts ?? []) {
                        const swatch=options.effortSwatch(model,level);
                        if (!palette.has(swatch)) palette.set(swatch,tone(swatch,alpha));
                        for (const id of part.active) tints.set(id,palette.get(swatch));
                    }
                }
            }
            lastLayout.tints=tints;
            // Under reasoning, tint the surrounding tissue from the nearest
            // measured level on this pair. No additional effort is assigned.
            lastLayout.effortInk=undefined;
            if (tints?.size && lastLayout.physical.coverage) {
                const ink=lastLayout.effortInk=new Map();
                for (const [id,color] of tints) ink.set(points[id],color);
                for (const [p,{project,model}] of lastLayout.physical.coverage) {
                    if (ink.has(p)) continue;
                    const route=lastLayout.physical.anchors.get(project).routes.get(model);
                    let best=Infinity;
                    for (const {active} of route.efforts?.values() ?? []) {
                        const id=active.values().next().value, q=points[id];
                        const d=(p[0]-q[0])**2+(p[1]-q[1])**2+(p[2]-q[2])**2;
                        if (d<best) { best=d; ink.set(p,tints.get(id)); }
                    }
                }
            }
            lastLayout.colors=colors;
            if (anchorKey==='all') { centroid=null; centroidKey=anchorKey; }
            else if (anchorKey!==null && cameraChanged && !options.keepPivot) setCentroid(anchorKey);
            // Completing a sweep must leave the existing target on screen. Uploading it
            // again starts an unnecessary fade and resets the progress uniform to zero.
            if (sameLayout && sameTheme && selected===focusKey && sameFlow && (!previous || previous.phase===1)) {
                if (previous || journey) {
                    journey=null;
                    changed=0;
                    schedule();
                }
                if (cameraChanged || motionChanged) { dirty=true; schedule(); }
                return lastLayout.counts;
            }
            lastUnit=unit;
            focusKey=selected;

            // Snapshot the current fade before rapid scrubbing replaces its target.
            previousBars=new Map([...bars].map(([key]) => [key,barAt(key,progress)]));
            const leading=lastNodes.filter(node => node.value>0)
                .sort((a,b) => b.value-a.value || String(a.key).localeCompare(String(b.key))).slice(0,5);
            const emitters=selected==null ? leading : lastNodes.filter(node=>node.key===selected);
            if (lastLayout.physical) {
                const lamps=lastLayout.physical.landmarks.map(contact=>({
                    ...contact,color:tints?.get(contact.key) ?? colors.get(lastLayout.focus ? contact.model : contact.project)
                }));
                const areas=new Map(lamps.map(contact=>[contact.key,contact]));
                const lights=cortexLights(lamps,areas,points,total,null);
                for (const light of lights) light.area=areas.get(light.key).active;
                lightScene(lights);
            } else lightScene(cortexLights(emitters,lastLayout.anchors,points,total,selected));
            bars=new Map(leading.map((node,i) => [node.key,{
                x:.06+.88*node.value/leading[0].value,
                y:(i+.5)/leading.length
            }]));
            const coverage=lastLayout.physical?.coverage;
            const baseChanged=lastBase?.join(',')!==base.join(',') ||
                surfaceTransition || Boolean(coverage || lastLayoutBefore?.physical?.coverage);
            surfaceTransition=Boolean(lastLayoutBefore?.physical?.coverage && !coverage);
            if (baseChanged) {
                const [faceInk,lineInk,pointInk]=cortexAnatomy(base[0]<.5);
                // The two ends of an anatomical line may belong to different
                // routes. Interpolate their own colours across the boundary
                // without adding a connection to either measured route.
                const ink=(layout,p,alpha,kind)=>{
                    const owner=kind && layout.physical?.coverage?.get(p);
                    const color=owner && (layout.effortInk?.get(p) ?? layout.colors.get(layout.focus ? owner.model : owner.project));
                    if (!color) return [...base.slice(0,3),alpha];
                    const route=layout.physical.anchors.get(owner.project).routes.get(owner.model);
                    const gain=.52+.48*route.strength;
                    return [...color.slice(0,3),gain*(kind==='line' ? .37 : .39)];
                };
                const fixed=(p,alpha,kind)=>{
                    const to=ink(lastLayout,p,alpha,kind);
                    const from=lastLayoutBefore ? ink(lastLayoutBefore,p,alpha,kind) : to;
                    return [...p,...from,...to,-1.125,...noChart,...noChart,-1,...slots(p)];
                };
                staticVertices=new Float32Array([
                    ...triangles.flatMap(p => fixed(p,faceInk)),
                    ...outline.flatMap(p => fixed(p,lineInk,'line'))
                ]);
                staticPoints=new Float32Array(points.flatMap(p => fixed(p,pointInk,'point')));
            }
            lastBase=base;
            const seen=new Set(), activeVertices=[], activeDots=[], next=new Map(), nextRendered=new Map();
            const pairs=lastLayout.fibres;
            vertexSlots.clear();
            movingSlots=[];
            curveEdges=[];
            const dotSlots=[];
            const staticCount=staticVertices.length/stride;
            function direction(key,vertex) {
                const sign=flows.get(key), distances=lastLayout.anchors.get(key)?.distances;
                if ((sign!==1 && sign!==-1) || !distances) return -1;
                const distance=clamp(Math.sqrt(distances[vertex])/1.65,0,1);
                return sign<0 ? 1-distance : distance;
            }
            // Draw the nucleus independently of the first edge, including the
            // transition between a single measured point and a growing region.
            if (projectMap) {
                const nuclei=new Set([...(priorLayout?.nuclei.keys() ?? []),...lastLayout.nuclei.keys()]);
                for (const id of nuclei) {
                    const oldKey=priorLayout?.nuclei.get(id), key=lastLayout.nuclei.get(id);
                    const from=priorTints?.get(id) ?? priorColors?.get(oldKey), to=tints?.get(id) ?? colors.get(key);
                    if (!from && !to) continue;
                    seen.add(id);
                    dotSlots.push([id,activeDots.length/stride]);
                    activeDots.push(...points[id],...(from ?? [...to.slice(0,3),0]),...(to ?? [...from.slice(0,3),0]),-1,
                        ...chartVertex(previousBars.get(oldKey),1,0,bars.get(key)),
                        ...chartVertex(bars.get(key),1,0,previousBars.get(oldKey)),-1,...slots(points[id]));
                }
            }
            for (const id of new Set([...pairs.keys(),...rendered.keys()])) {
                const old=rendered.get(id), nextEdge=pairs.get(id);
                // Sample the same edge transition as GLSL if a scrub interrupts it.
                const t=old?.phase>=2 ? clamp((progress-(old.phase-2)*.55)/.45,0,1) : progress;
                const fade=old?.phase>=2 ? t*t*(3-2*t) : t;
                const from=old ? old.before.map((v,i) => v+(old.after[i]-v)*fade) : transparent;
                if (!nextEdge && from[3]<.006) continue;
                const edge=nextEdge ?? old.edge;
                const color=nextEdge && (tints?.get(edge.a) ?? colors.get(edge.key));
                const to=!color ? [...from.slice(0,3),0] : edge.bridge ? [...color.slice(0,3),.54*color[3]] : color;
                const before=old ? from : [...to.slice(0,3),0];
                const previousEnd=old?.endBefore ? old.endBefore.map((v,i)=>v+(old.endAfter[i]-v)*fade) : null;
                const endAfter=nextEdge ? tints?.get(edge.b) ?? to : previousEnd ? [...previousEnd.slice(0,3),0] : to;
                const endBefore=previousEnd ?? (old || endAfter===to ? before : [...endAfter.slice(0,3),0]);
                // A mere change of focus has a fade. Newly allocated lines also carry the pulse.
                let phase=nextEdge && !target.has(id) && changed && !compare && !journey ? edge.phase ?? -1 : -1;
                if (priorLayout && priorLayout.focus===lastLayout.focus && !compare && edge.rank!==undefined && !chartMode) {
                    const start=priorLayout.counts.get(edge.key) ?? 0;
                    const end=lastLayout.counts.get(edge.key) ?? 0;
                    if (edge.rank>=Math.min(start,end) && edge.rank<Math.max(start,end)) {
                        // Retraction visits the outermost fibres first.
                        phase=2+(edge.rank+.5-start)/(end-start);
                    }
                }
                const barBefore=previousBars.get(old?.edge.key ?? edge.key), barAfter=bars.get(edge.key);
                const segment=.10+noise(id*37)*.25;
                const start=noise(id*71)*(1-segment), notch=(noise(id*193)-.5)*.014;
                const first=staticCount+activeVertices.length/stride;
                curveEdges.push({a:edge.a,b:edge.b,first});
                register(edge.a,first);
                register(edge.b,first+1);
                activeVertices.push(...points[edge.a],...before,...to,phase,
                    ...chartVertex(barBefore,start,notch,barAfter),...chartVertex(barAfter,start,notch,barBefore),direction(edge.key,edge.a),...slots(points[edge.a]),
                    ...points[edge.b],...endBefore,...endAfter,phase,
                    ...chartVertex(barBefore,start+segment,notch,barAfter),...chartVertex(barAfter,start+segment,notch,barBefore),direction(edge.key,edge.b),...slots(points[edge.b]));
                // Stable sampling keeps the glow tied to real fibres during history playback.
                if (!edge.bridge && noise(id*113)<.22) {
                    const reverse=direction(edge.key,edge.a)>direction(edge.key,edge.b);
                    const start=points[reverse?edge.b:edge.a], end=points[reverse?edge.a:edge.b];
                    movingSlots.push([activeDots.length/stride,edge.a,edge.b,reverse]);
                    activeDots.push(...start,...before,...to,-3,...end,noise(id*97),phase,0,-1,...slots(start));
                }
                nextRendered.set(id,endAfter===to && endBefore===before ? {before,after:to,edge,phase} :
                    {before,after:to,endBefore,endAfter,edge,phase});
                if (nextEdge) next.set(id,nextEdge);
                for (const vertex of [edge.a,edge.b]) {
                    if (seen.has(vertex)) continue;
                    seen.add(vertex);
                    const dash=noise(vertex*11), jitter=(noise(vertex*173)-.5)*.034;
                    dotSlots.push([vertex,activeDots.length/stride]);
                    activeDots.push(...points[vertex],...(vertex===edge.b ? endBefore : before),...(vertex===edge.b ? endAfter : to),phase,
                        ...chartVertex(barBefore,dash,jitter,barAfter),...chartVertex(barAfter,dash,jitter,barBefore),direction(edge.key,vertex),...slots(points[vertex]));
                }
            }
            // Positive groups below one line still have a precise pickable point in their region.
            const dotsByRegion=new Map();
            lastLayout.regions.forEach((region,i) => {
                if (!projectMap && region>=0 && !dotsByRegion.has(region)) dotsByRegion.set(region,i);
            });
            for (const [region,i] of dotsByRegion) {
                const node=lastNodes[region];
                if (!lastLayout.counts.get(node.key)) {
                    const color=colors.get(node.key);
                    dotSlots.push([i,activeDots.length/stride]);
                    activeDots.push(...points[i],...color,...color,-1,
                        ...chartVertex(previousBars.get(node.key),1,0,bars.get(node.key)),
                        ...chartVertex(bars.get(node.key),1,0,previousBars.get(node.key)),direction(node.key,i),...slots(points[i]));
                }
            }
            // Each ranked bar adds a precise centre line and an endpoint for its callout.
            for (const key of new Set([...previousBars.keys(),...bars.keys()])) {
                const before=previousBars.get(key), after=bars.get(key);
                const source=colors.get(key) ?? lastNodes.find(node => node.key===key)?.color ?? base;
                const from=[...source.slice(0,3),before ? source[3] : 0];
                const to=[...source.slice(0,3),after ? source[3] : 0];
                const at=lastLayout.anchors.get(key)?.nearby[0];
                const origin=at===undefined ? [0,0,0] : points[at];
                const add=(out,within,offset) => out.push(...origin,...from,...to,-2,
                    ...chartVertex(before,within,offset,after),...chartVertex(after,within,offset,before),-1,...slots(origin));
                add(activeVertices,0,0);
                add(activeVertices,1,0);
                add(activeDots,1,0);
            }
            linesLength=activeVertices.length/stride;
            pointsLength=activeDots.length/stride;
            // Contiguous lines and points keep the anatomy at three draw calls. The shell
            // stays resident. Only copy the cached points when the active layout changes.
            const dynamicLength=activeVertices.length+staticPoints.length+activeDots.length;
            routeOffset=(staticVertices.length+dynamicLength)/stride;
            const dotsStart=staticCount+linesLength+points.length;
            for (const [id,i] of dotSlots) register(id,dotsStart+i);
            for (const slot of movingSlots) slot[0]+=dotsStart;
            if (signals.length<routeOffset*2) signals=new Float32Array(2**Math.ceil(Math.log2(routeOffset*2)));
            const needed=(staticVertices.length+dynamicLength+routeStrip.length+routeOffset*2)*4;
            if (dynamicLength>transformVertices.length)
                transformVertices=new Float32Array(2**Math.ceil(Math.log2(dynamicLength)));
            transformVertices.set(activeVertices);
            transformVertices.set(staticPoints,activeVertices.length);
            transformVertices.set(activeDots,activeVertices.length+staticPoints.length);
            const grow=needed>capacity;
            if (grow) {
                capacity=2**Math.ceil(Math.log2(needed));
                gl.bufferData(gl.ARRAY_BUFFER,capacity,gl.DYNAMIC_DRAW);
            }
            if (grow || baseChanged) gl.bufferSubData(gl.ARRAY_BUFFER,0,staticVertices);
            if (dynamicLength) gl.bufferSubData(gl.ARRAY_BUFFER,staticVertices.byteLength,transformVertices.subarray(0,dynamicLength));
            changed=generation;
            target=next;
            rendered=nextRendered;
            rebuildNetworkFibres();
            resize();
            return lastLayout.counts;
        }
        function rebuildNetworkFibres() {
            if (!networkFibres || !anatomy?.fibres || !staticVertices) return;
            curveCompact=cameraMobile.matches;
            try {
                networkFibres.build({points,edges:curveEdges,moving:movingSlots,source:transformVertices,
                    sourceOffset:staticVertices.length/stride,router:anatomy.fibres,
                    maxVertices:Math.max(curveCompact ? 90000 : 180000,curveEdges.length*6+movingSlots.length)});
                surface.dataset.fibreState='ready';
                const stats=networkFibres.statistics;
                surface.dataset.fibreEdges=stats.sourceEdges;
                surface.dataset.fibreCurvedEdges=stats.surfaceEdges;
                surface.dataset.fibreVertices=stats.lineVertices;
            } catch {
                surface.dataset.fibreState='fallback';
            }
        }
        surface.dataset.anatomyState='loading';
        loadBrainAnatomy(gl,mesh,rendererEvents.signal).then(layer=>{
            if (disposed || signal?.aborted || gl.isContextLost()) { layer?.dispose(); return; }
            anatomy=layer;
            rebuildNetworkFibres();
            surface.dataset.anatomyState=layer ? 'ready' : 'fallback';
            dirty=true;
            schedule();
        });
        return {
            year(grid,projection,returning=false) {
                returningFromYear(returning && yearMix>.48 && running && !reduced.matches);
                if (inYear!==Boolean(grid)) yearAt=0;
                if (!grid) {
                    if (inYear) { inYear=false; resize(); }
                    return false;
                }
                if (renderYear===undefined) renderYear=yearGPU(gl);
                if (!renderYear) return false;
                yearData={grid,frame:projection};
                inYear=true;
                resize();
                return true;
            },
            run(active) {
                if (disposed) return;
                if (running!==active) lastDraw=lastFrame=lastRigAt=0;
                running=active;
                if (!active) changed=0;
                resize();
            },
            load,
            projectUnit,
            beginAssembly,
            resize,
            traceRoute(key,focus=null) {
                routeKey=key;
                if (traceFocus!==focus) {
                    traceFocus=focus;
                    traceRoutes=null;
                    tracedPoints.clear();
                    tracedPulses.clear();
                    tracedEdges.clear();
                }
                dirty=true;
                schedule();
            },
            layoutChanged(resetChannels=false) {
                // A reflow changes screen coordinates, not the measured route or
                // its clock. Old screen-space trails must not cross the new UI.
                if (resetChannels) previousEdges=afterglow=null;
                schedule();
            },
            rebind(firstWeekday) {
                if (weekday!==firstWeekday) {
                    weekday=firstWeekday;
                    wideSlots=calendarSlots(points,53,weekday);
                    narrowSlots=calendarSlots(points,27,weekday);
                    lastBase=null;
                }
                cameraControl?.cancel();
                routeKey=null;
                traceFocus=null;
                hovering=false;
                drag=null;
                coastX=coastY=0;
                region.inert=false;
                inYear=false;
                if (yearData) yearAt=performance.now();
            },
            seek(phase,held=false) {
                if (!journey) return;
                journey.phase=phase;
                journey.held=held;
                schedule();
            },
            reset() {
                cameraControl?.reset();
                coastX=coastY=0;
                yaw=defaultYaw;
                pitch=defaultPitch;
                resize();
            },
            chart(value) {
                const mode=Boolean(value);
                if (mode===chartMode) return;
                const now=performance.now();
                morphOrigin=morphValue(now);
                chartMode=mode;
                morphStart=now;
                dirty=true;
                schedule();
            },
            landmarks() {
                return lastLayout?.physical?.landmarks;
            },
            anchors() {
                if (!poseCallback) updatePose(performance.now(),false);
                return new Map(pose);
            },
            onPose(callback,channels) {
                channelState=channels;
                poseCallback=typeof callback==='function' ? callback : null;
                lastPoseAt=-Infinity;
                dirty=true;
                schedule();
                return () => { if (poseCallback===callback) poseCallback=null; };
            },
            dispose() {
                if (disposed) return;
                finishIntroduction?.(false);
                disposed=true;
                running=false;
                rendererEvents.abort();
                cameraControl?.dispose();cameraToolbar.remove();sceneObserver.disconnect();
                if (drag && region.hasPointerCapture(drag.id)) region.releasePointerCapture(drag.id);
                drag=null;
                poseCallback=channelState=null;
                viewportObserver.disconnect();
                if (frame!==null) cancelAnimationFrame(frame);
                frame=null;
                renderYear?.dispose?.();
                anatomy?.dispose();
                networkFibres?.dispose();
                anatomy=null;
                gl.deleteTexture(emptyDepth);
                gl.deleteBuffer(buffer);
                gl.deleteProgram(program);
            }
        };
    }



    let releaseView, renderer, rendererFeedback;
    const rendererOwner=createRendererLifecycle();
    const gpuSurface=get('[data-cortex]');
    function requestRenderer(surface,weekday,region) {
        const attempt=rendererOwner.load(signal=>brainRenderer(surface,weekday,region,signal));
        renderer=attempt;
        root.dataset.rendererState=rendererOwner.state;
        attempt.then(()=>{ root.dataset.rendererState=rendererOwner.state; });
        return attempt;
    }
    function resetRenderer(state='idle') {
        rendererOwner.reset(state);
        renderer=null;
        root.dataset.rendererState=rendererOwner.state;
    }
    gpuSurface.addEventListener('webglcontextlost',event=>{
        event.preventDefault();
        resetRenderer('lost');
        rendererFeedback?.('lost');
    });
    gpuSurface.addEventListener('webglcontextrestored',()=>{
        resetRenderer();
        rendererFeedback?.('restored');
    });
    window.addEventListener('pagehide',event=>{
        if (event.persisted) return;
        releaseView?.();
        rendererOwner.dispose();
    });
    function usagePeriod(data) {
        return usageBounds(data,standalone);
    }

    function renderHealth(data) {
        if (!standalone) return;
        const health=activityStatus(data,demoAssembly);
        const stamp=health.scannedAt ? new Date(health.scannedAt) : null;
        const scan=demoAssembly ? 'Synthetic activity · no local files read.' : stamp ?
            'Last scan · '+new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short'}).format(stamp) :
            'Scan time unavailable. Reload to read the current files.';
        const badge=get('[data-data-status]');
        if (badge) {
            badge.hidden=false;
            badge.textContent=health.label+(stamp ? ' · '+new Intl.DateTimeFormat(locale,{hour:'2-digit',minute:'2-digit'}).format(stamp) : '');
            badge.title=health.label+' · '+scan;
            badge.setAttribute('aria-label',health.label+'. '+scan+' Open source status.');
            badge.toggleAttribute('data-incomplete',health.incomplete || health.attention);
        }
        const mobileStatus=get('[data-mobile-status]');
        if (mobileStatus) {
            mobileStatus.hidden=!(health.incomplete || health.attention);
            mobileStatus.textContent=health.label+' · View sources ↗';
            mobileStatus.setAttribute('aria-label',health.label+'. Open source status.');
        }
        for (const field of document.querySelectorAll('[data-scan-stamp]')) field.textContent=scan;
        const build=get('[data-build-info]');
        if (build) { build.hidden=!health.version; build.textContent=health.version ? 'TokenCortex '+health.version : ''; }
        const pricing=get('[data-pricing-info]');
        const rateDate=window.codexPricingMetadata?.checkedAt;
        if (pricing) {
            pricing.hidden=!rateDate;
            pricing.textContent=rateDate ? 'Bundled API rates · '+rateDate+' · USD, short context. Actual charges can differ.' : '';
        }
        for (const reload of all('[data-reload]')) reload.textContent=demoAssembly ? 'Reload demo' : 'Rescan local activity';
        for (const holder of document.querySelectorAll('[data-diagnostics]')) {
            holder.hidden=!health.sources.length;
            const list=document.createElement('dl');
            for (const source of health.sources) {
                const row=document.createElement('div'), title=document.createElement('dt'), description=document.createElement('dd');
                row.dataset.sourceStatus=source.status;
                row.dataset.sourceId=source.id;
                title.textContent=source.label+' · '+source.description;
                const details=[];
                if (source.files!==null) details.push(number.format(source.files)+' files checked');
                if (source.roots!==null) details.push(number.format(source.roots)+' '+(source.roots===1?'location':'locations'));
                description.textContent=details.join(' · ');
                for (const issue of source.diagnostics) {
                    const line=document.createElement('div');
                    line.textContent=issue.label+': '+number.format(issue.count);
                    description.append(line);
                }
                row.append(title,description);
                list.append(row);
            }
            holder.replaceChildren(list);
        }
    }

    function render(data,retained={},bounds=usagePeriod(data)) {
        if (!bounds) return;
        renderHealth(data);
        const {dates,first,end}=bounds;
        // Source changes keep the live GPU surface. Release only bindings which outlive
        // the replaced source labels (document, retained controls and observers).
        const lifetime=new AbortController(), {signal}=lifetime;
        let mobile=null;
        const listen=(target,type,fn,options={})=>target.addEventListener(type,fn,{...options,signal});
        const observe=(node,fn)=>{
            const observer=new ResizeObserver(fn);
            observer.observe(node);
            signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
        };
        const calendarStart = end - 364 * dayMs;
        const dayRows = dates.map(date => data.days[date]);
        const recorded = dayRows.filter(row => metrics.some(key => valid(row[key])));
        const active = recorded.filter(row => metrics.some(key => valid(row[key]) && row[key] > 0));
        const profile = get('[data-profile]');
        const accountStats = all('[data-stat]');
        const hasProfile = data.profile && accountStats.every(el => valid(data.profile[el.dataset.stat]));
        const stamp = get('time');
        if (hasProfile) {
            stamp.previousElementSibling.hidden=true;
            get('[data-account-date]').hidden=false;
        }
        stamp.dateTime = hasProfile ? data.profile.date : data.date;
        stamp.textContent = fullDate.format(epoch(stamp.dateTime));
        root.querySelector('[data-total="hours"]').textContent = format(data.hours,'hours');
        get('[data-hours]').textContent = format(data.hours,'hours');
        const accountTokens = root.querySelector('[data-total="tokens"]');
        accountTokens.parentElement.hidden = !hasProfile;
        if (hasProfile) accountTokens.textContent = format(data.profile.billions * 1e9);
        profile.hidden = !hasProfile;
        if (hasProfile) for (const el of accountStats) {
            const key = el.dataset.stat;
            const value = data.profile[key];
            if (key === 'taskHours') {
                const days = Math.floor(value / 24);
                el.textContent = (days ? units.day.format(days) + ' ' : '') + units.hour.format(value % 24);
            } else if (key.endsWith('Days')) {
                el.textContent = units.day.format(value);
            } else {
                el.textContent = format(value * 1e9);
            }
        }

        const counts = {...data.roles};
        counts.subs = sum(Object.entries(counts).filter(([role]) => !roles.includes(role)).map(([,value]) => value));
        for (const list of all('.usage-roles')) {
            const ordered = [...list.children].filter(row => counts[row.dataset.role])
                .sort((a,b) => counts[b.dataset.role] - counts[a.dataset.role]);
            const total = sum(ordered.map(row => counts[row.dataset.role]));
            list.parentElement.hidden = !total;
            for (const row of ordered) {
                const count = counts[row.dataset.role];
                row.querySelector('b').textContent = number.format(count);
                row.querySelector('small').textContent = percentage.format(count / total);
                row.style.setProperty('--share', (100 * count / total) + '%');
                const dt = row.querySelector('dt');
                const role = button('',row.dataset.role);
                role.append(...dt.childNodes);
                dt.append(role);
                const output = list.parentElement.querySelector('output');
                role.setAttribute('aria-pressed','false');
                role.addEventListener('click',() => {
                    for (const other of list.querySelectorAll('button')) other.setAttribute('aria-pressed',String(other === role));
                    output.hidden = false;
                    output.textContent = role.textContent + ' · ' + number.format(count) + ' / ' + number.format(total) + ' · ' + percentage.format(count/total);
                });
                row.hidden = false;
                list.append(row);
            }
        }
        const allModels = totals(dayRows);
        const priceAvailable = estimate(allModels).pricedTokens > 0;
        get('[data-metric="cost"]').hidden = !priceAvailable;
        get('[data-metric="turns"]').hidden = !dayRows.some(row => valid(row.turns));
        const modelLabels = {
            other:'otherModel',guardian_unreported:'guardianUnreported',unlisted:'privateModel',
            turn_gap:'turnGap','codex-auto-review':'autoReview','gpt-reserve':'reserveRoute'
        };
        const projectLabels = {
            rest:'restGroup',unknown:'unknown',scratch:'projectScratch',registered:'projectRegistered',
            local_folder:'projectFolder',git_context:'projectGit',worktree:'projectWorktree',standalone:'projectStandalone'
        };
        const providerNames={codex:'Codex',claude:'Claude',ollama:'Ollama'};
        const localKey=key=>data.source==='all' && typeof key==='string' ? key.slice(key.indexOf(':')+1) : key;
        const stats = {
            localTokens:format(data.tokens),
            sessions:number.format(sum(roles.map(role => counts[role] ?? 0))),
            activeDays:number.format(active.length),
            modelCount:allModels.size ? number.format([...allModels.keys()].filter(model => !Object.hasOwn(modelLabels,localKey(model))).length) : '—'
        };
        for (const [name,value] of Object.entries(stats)) get('[data-overview="' + name + '"] dd').textContent = value;
        get('[data-partial]').hidden = !data.partial;


        // The entire instrument shares one calendar cursor, one time window and a common set of filters.
        const {days,aggregate,hasRoles} = usageIndex(data);
        const none = Array(hasRoles ? 4 : 3).fill(null);
        const filters = [...none];
        const vocabulary=new Map(all('[data-project-copy]').map(el=>[el.dataset.projectCopy,el.textContent.trim()]));
        const projects=describeProjects(data.projectContext ?? {},vocabulary,copy,standalone);
        const palette = ['iris','moss','lagoon','fjord','ochre','rose'];
        const work=workIndex(days);
        const selectionKeys=value=>value==null ? [] : Array.isArray(value) ? value : [value];
        const single=value=>Array.isArray(value) ? null : value;
        let primary=retained.primary ?? 0;
        try { primary=localStorage.getItem('tokencortex.cluster')==='models' ? 1 : 0; } catch {}
        // Reserve stable territories for every recorded pair, including
        // completions on days with no token measurement. Compare shares only,
        // never raw hours, counts and tokens with each other.
        const atlasProfile=(()=>{
            const {weights,pairs}=projectProfile(days);
            const merge=(map,source)=>{
                for (const [key,weight] of source) map.set(key,Math.max(map.get(key) ?? 0,weight));
            };
            for (const mode of ['turns','hours']) {
                const profile=projectProfile(days,day=>work.records(day,mode));
                merge(weights,profile.weights);
                for (const [key,shares] of profile.pairs) {
                    if (!pairs.has(key)) pairs.set(key,new Map());
                    merge(pairs.get(key),shares);
                }
            }
            return {weights,pairs};
        })();
        // Non-network charts can also display an unpaired model breakdown.
        let modelWeights;
        const keys = aggregate(days,none).groups.map(group => [...group.keys()].sort());
        for (const dim of [0,1,3]) if (keys[dim]) {
            const known=new Set(keys[dim]);
            for (const key of work.keys[dim]) if (!known.has(key)) keys[dim].push(key);
        }
        const roleNames = new Map(all('[data-role]').map(row => [row.dataset.role,row.querySelector('dt').textContent.trim()]));
        // The entire roster stays available in the role chart, even on quiet days.
        const roleOrder=[...roleNames.keys()].filter(k=>k!=='subs' && counts[k]>0);
        const hue = (dim,key) => {
            if (['unknown','guardian_unreported','other','rest','turn_gap','unlisted'].includes(localKey(key))) return 'var(--muted)';
            const index=dim===2 ? [1,0,2,3,5,4][mixKeys.indexOf(key)] : keys[dim].indexOf(key);
            const base=palette[(index+dim*3)%6];
            return 'var(--'+base+(index>=6?'-alt':'')+')';
        };
        const label = (dim,key) => {
            if (dim===3) return roleNames.get(key) ?? copy('roleNotRecorded');
            if (dim===2) return copy(key);
            if (data.source==='all') {
                const colon=key.indexOf(':');
                const provider=providerNames[key.slice(0,colon)];
                const id=localKey(key);
                const labels=dim===1 ? modelLabels : projectLabels;
                const name=Object.hasOwn(labels,id) ? copy(labels[id]) : dim===1 ? id :
                    (projects.get(key)?.name ?? copy('kindUnknown'));
                return provider ? name+' · '+provider : name;
            }
            if (dim===1) return Object.hasOwn(modelLabels,key) ? copy(modelLabels[key]) : key;
            if (Object.hasOwn(projectLabels,key)) return copy(projectLabels[key]);
            return projects.get(key)?.name ?? (copy('kindUnknown')+' '+key.slice(1));
        };
        const toggle = (attr,value) => {
            for (const el of all('[data-'+attr+']')) el.setAttribute('aria-pressed',String(el.getAttribute('data-'+attr)===String(value)));
        };
        const bind = (attr,fn) => {
            for (const el of all('[data-'+attr+']')) el.addEventListener('click',() => fn(el.getAttribute('data-'+attr)));
        };
        const text = (node,value) => { if (node.textContent!==String(value)) node.textContent=value; };
        // Crossfade real readings. Numeric interpolation would suggest unsampled values.
        function glideText(el,next) {
            if (el.textContent===next) return;
            if (el.textContent && !playback && visible() && motion()) {
                el.getAnimations().filter(a=>a.id==='usage-read').forEach(a=>a.cancel());
                el.animate([{opacity:.42,translate:'0 .2rem'},{opacity:1,translate:'0 0'}],
                    {id:'usage-read',duration:410,easing:'cubic-bezier(.16,.67,.23,1)'});
            }
            text(el,next);
        }
        const calendar = get('[data-calendar]'), scene = get('[data-scene]');
        const play = get('[data-play]');
        const scrubber = get('[data-trend-scrubber]'), custom = get('[data-custom]');
        const linkedDay = link => {
            const stamp=link?.[1] && epoch(link[1]);
            return stamp>=calendarStart && stamp<=end && iso(stamp)===link[1] ? stamp : end;
        };
        const currentLink=readLink();
        let selected=linkedDay(currentLink);
        const stacked=(data.source==='all' || demoAssembly) && !currentLink;
        let view='brain', layer=primary, depth=false, zoomPreview=null, branch=[];
        let filterOpener, chartOrigin, keepPivot=false;
        const share=get('[data-share]'), handoff=get('[data-handoff]');
        let windowStart, windowEnd, period, readings, peakDay, measured, playback, whole=stacked;
        let metric='tokens', series='daily', brain=retained.brain, loading;
        let historyByGroup, context, filtered, comparison, perDay, allReadings, animateFrame, lastActive;
        const motion = () => !reduced.matches;
        const visible = () => !signal.aborted && dialog.open && !document.hidden;
        const dayAt = stamp => days[(stamp-first)/dayMs];
        const visibleDays = () => whole ? period : [dayAt(selected)];
        const noOwn = () => filters.map((key,i) => i===layer ? null : key);
        const colorFor = () => {
            if (metric==='cache'||globalModes.has(metric)) return 'var(--iris)';
            const dim = filters[layer] ? layer : filters.findIndex(Boolean);
            return dim<0 || Array.isArray(filters[dim]) ? 'var(--iris)' : hue(dim,filters[dim]);
        };
        const transition = (el,show) => {
            if (!show && el.hidden) { el.inert=true; return; }
            if (show===!el.hidden && el.inert===!show) return;
            el.inert=!show;
            const prev = el.getAnimations().filter(a => a.id==='usage-swap');
            const from = el.hidden ? 0 : Number(getComputedStyle(el).opacity);
            const transform=prev.length ? getComputedStyle(el).transform : null;
            prev.forEach(a => a.cancel());
            if (!motion() || !visible()) { el.hidden=!show; return; }
            el.hidden=false;
            // Moving the interaction plane would offset 3D picking from the GPU projection.
            const fixed=view==='year' && el.matches('.usage-sheet,.usage-year,[data-scene]');
            const a = el.animate([{opacity:from,transform:fixed?'none':transform || 'translateY('+(1-from)*6+'px)'},{opacity:+show,transform:show||fixed?'none':'translateY(-5px)'}],
                {id:'usage-swap',duration:(show?300:175)*Math.max(.35,Math.abs(+show-from)),easing:'cubic-bezier(.2,.72,.24,1)'});
            a.onfinish=() => { el.hidden=el.inert; };
        };
        // Stable labels and the projected flow use the same project / model / token tuples
        // as the WebGL surface. Endpoints follow its camera including during a drag.
        const space=get('.usage-space'), surface=get('[data-cortex]'), wires=get('[data-wires]');
        const cortex=get('[data-brain-hit]') ?? surface;
        const compactScene=matchMedia('(max-width:760px) and (min-height:576px), (max-width:760px) and (orientation:portrait)');
        const mobileScene=matchMedia(MOBILE_QUERY);
        const phoneScene=()=>standalone && mobileScene.matches;
        const verticalScene=()=>phoneScene() || compactScene.matches;
        const pathBudget=()=>compactScene.matches || innerHeight<576 ? 990 : 1900;
        const wideScene=matchMedia('(min-width:1000px) and (min-height:576px)');
        const svgTag=tag=>document.createElementNS(wires.namespaceURI,tag);
        const anchors=new Map(), activeAnchors=new Set(), wirePool=new Map(), pins=none.map(()=>new Map());
        const rails=all('[data-orbit]');
        if (!hasRoles) rails.pop().hidden=true;
        else text(get('[data-role-count]'),'('+roleOrder.length+')');
        space.classList.toggle('has-roles',hasRoles);
        const recovery=get('.usage-recovery');
        rails[0].querySelector('.usage-nodes').append(recovery);
        const shortMix={freshInput:'shortInput',cacheRead:'shortRead',cacheWrite:'shortWrite',reasoning:'shortReason',uncategorized:'shortUnknown'};
        function shortLabel(dim,key) {
            if (dim===1 && key==='guardian_unreported') return copy('guardianLegacy');
            if (dim===1 && key==='turn_gap') return copy('turnGapShort');
            if (dim===1 && key==='qwen2.5-coder:7b') return copy('qwenShort');
            if (dim===2 && shortMix[key]) return copy(shortMix[key]);
            if (dim===3 && key==='main') return copy('shortMain');
            if (dim===3 && key==='independent_reviewer') return copy('shortReview');
            return label(dim,key);
        }
        const rankLabels=Array.from({length:5},()=>{
            get('[data-fallback]').append(button('',''));
            const el=document.createElement('span');
            get('[data-ranks]').append(el);
            return el;
        });
        let edges=[], pose=new Map(), chart=false, geometry, layoutFrame, magneticUntil=0;
        // Preview the real intersections of a destination with the current selection.
        // Leave the filters, playback clock and numeric readings intact.
        let traced=null;
        function traceRoute(pin=null) {
            if (traced===pin) return;
            traced=pin;
            const connected=new Set(), regions=new Map(), contacts=new Map(), projectsByModel=new Map();
            if (pin && view==='brain' && !chart && projection?.ordinary && !playback) {
                const primary=projection.primary ?? layer;
                const sources=new Set(edges.filter(edge=>edge.dim===0).map(edge=>edge.pin));
                for (const {keys,value} of (projection.work ?? filtered).records) {
                    const region=keys[primary];
                    if (!(value>0) || region==null || keys[pin.dim]!==pin.el.value) continue;
                    const [project,model]=keys;
                    const projectPin=pins[0].get(project);
                    const source=sources.has(projectPin) ? projectPin : projectHub;
                    connected.add(source);
                    for (let dim=1;dim<keys.length;dim++) connected.add(pins[dim]?.get(keys[dim]));
                    regions.set(region,(regions.get(region)||0)+value);
                    if (!contacts.has(region)) contacts.set(region,new Map());
                    const models=contacts.get(region);
                    if (!models.has(model)) models.set(model,new Map());
                    models.get(model).set(project,source);
                    if (!projectsByModel.has(model)) projectsByModel.set(model,new Set());
                    projectsByModel.get(model).add(project);
                }
            }
            const highlight=regions.size>0;
            let strongest, maximum=0;
            for (const [region,value] of regions) if (value>maximum) { strongest=region; maximum=value; }
            brain?.traceRoute(strongest,highlight ? contacts : null);
            for (const [key,marker] of anchors) {
                const pair=marker.pair;
                const included=highlight && (pair ? contacts.get(pair[projection.primary])?.get(pair[1])?.has(pair[0]) : regions.has(key));
                marker.classList.toggle('is-distant',highlight && !included);
            }
            for (const edge of edges) {
                const projects=projectsByModel.get(edge.key);
                const match=connected.has(edge.pin) || edge.effort && projects &&
                    [...projects].some(project=>edge.weights?.get(project)>0);
                edge.pin.el.classList.toggle('is-distant',highlight && !match);
                edge.pin.el.classList.toggle('is-traced',highlight && match);
            }
            for (const group of pins) for (const item of group.values()) {
                item.el.classList.toggle('is-linked',highlight && connected.has(item));
                item.el.classList.toggle('is-distant',highlight && !connected.has(item));
            }
        }
        function makePin(dim,key) {
            const el=button('',key), name=document.createElement('span'), n=document.createElement('b');
            const dot=document.createElement('i'), size=document.createElement('small');
            const tier=dim===0 ? projects.get(key)?.size : null;
            size.textContent=tier?.toUpperCase() ?? '';
            name.textContent=shortLabel(dim,key);
            if (data.source==='all' && dim<2) {
                const prefix=key.slice(0,key.indexOf(':')), provider=providerNames[prefix];
                if (provider) {
                    const model=name.textContent.slice(0,-(' · '+provider).length);
                    name.textContent=dim===1 && prefix==='claude' ? model.replace(/^claude-/i,'') : model;
                    if (dim===1) {
                        size.textContent=provider;
                        el.dataset.modelOrigin=prefix;
                    }
                }
            }
            el.title=label(dim,key)+(tier?' · '+copy('size'+tier):'');
            el.style.setProperty('--pin',hue(dim,key));
            el.className='usage-pin';
            el.append(dot,name,size,n);
            el.addEventListener('click',event=>standalone && dim===0 && !event.shiftKey ? openReport(dim,key,el) : choose(dim,key,event.shiftKey));
            rails[dim].querySelector('.usage-nodes').append(el);
            const pin={el,dot,n,dim,name,fullName:name.textContent};
            pins[dim].set(key,pin);
            el.addEventListener('pointerenter',e=>{ if (e.pointerType==='mouse') traceRoute(pin); });
            el.addEventListener('pointerleave',()=>{ if (traced===pin) traceRoute(); });
            el.addEventListener('focus',()=>{ if (el.matches(':focus-visible')) traceRoute(pin); });
            el.addEventListener('blur',()=>{ if (traced===pin) traceRoute(); });
            return pin;
        }
        function connect(pin,dim,value,lit,shown,slot,ceiling,weights) {
            let edge=wirePool.get(pin);
            if (!edge) {
                edge={pin,dim,key:pin.rest ? null : pin.el.value,phase:(wirePool.size*.381966)%1,power:0,alpha:0};
                wirePool.set(pin,edge);
            }
            edge.weights=weights;
            edge.slot=slot;
            edge.lit=lit;
            edge.target=routeScale(value,ceiling);
            if (!motion()) {
                edge.power=edge.target;
                edge.alpha=lit ? .96 : .16;
            }
            shown.add(edge);
        }
        function channelState() {
            if (!geometry || geometry.w<=0 || geometry.h<=0 || geometry.vertical!==verticalScene() ||
                view!=='brain' || chart || !edges.length) return null;
            return {geometry,edges,vertical:geometry.vertical,layer:projection.primary ?? layer,
                records:projection.ordinary ? (projection.work ?? filtered).records : null,
                ceiling:projection.ceiling ?? (whole ? context.tokens : periodVolume)};
        }
        // Only a project that has no individual label uses the Projects control
        // as a shared port. Its registered models still own their exact tips.
        const projectHub={el:rails[0].querySelector('[data-expand]'),dot:document.createElement('i'),dim:0,rest:true};
        projectHub.dot.className='usage-other-port';
        projectHub.el.append(projectHub.dot);
        const reason=button('','reasoning');
        reason.id='usage-model-reasoning';
        reason.dataset.modelReasoning='';
        reason.hidden=true;
        const reasonTitle=document.createElement('span'), reasonAction=document.createElement('span');
        const reasonCount=document.createElement('b'), effortStatus=document.createElement('span');
        const efforts=document.createElement('small');
        reasonTitle.dataset.reasonTitle='';
        reasonAction.dataset.reasonAction='';
        reasonAction.setAttribute('aria-hidden','true');
        reasonTitle.append('Reasoning effort',reasonAction);
        reasonCount.dataset.reasonCount='';
        reasonCount.hidden=true;
        effortStatus.dataset.effortStatus='';
        reason.append(reasonTitle,efforts,effortStatus,reasonCount);
        reason.addEventListener('click',()=>{
            if (reason.getAttribute('aria-disabled')!=='true') choose(2,'reasoning');
        });
        reason.addEventListener('keydown',event=>{
            if (efforts.scrollHeight<=efforts.clientHeight) return;
            const step={ArrowUp:-1,ArrowDown:1,PageUp:-4,PageDown:4}[event.key];
            if (!step) return;
            event.preventDefault();
            efforts.scrollTop+=step*efforts.firstElementChild.offsetHeight;
        });
        const effortWeights=new Map(), effortPorts=new Map();
        efforts.addEventListener('scroll',scheduleLayout,{passive:true});
        function updateReasoning(rail,model,slot,shown,ceiling) {
            const open=!!model && !chart;
            space.classList.toggle('has-reasoning',open);
            rail.classList.toggle('has-reasoning',open);
            if (!open) return transition(reason,false);
            const el=pins[1].get(model).el;
            if (el.nextElementSibling!==reason) el.after(reason);
            rail.style.setProperty('--focus-slot',slot);
            reason.style.setProperty('--pin',hue(1,model));
            const span=visibleDays();
            const parent=filters[2] ? aggregate(span,filters.map((v,i)=>i===2?null:v)) : filtered;
            const {count,share,partial,entries}=modelReasoning(span,filters,parent,data.source,effortWeights);
            const pressed=filters[2]==='reasoning';
            const actionable=Boolean(count || pressed);
            reason.setAttribute('aria-disabled',String(!actionable));
            reason.setAttribute('aria-pressed',String(pressed));
            reasonAction.hidden=!actionable;
            text(reasonAction,pressed ? 'Clear ×' : 'Filter ↗');
            text(reasonCount,format(count));
            const assigned=sum(entries.map(([,n])=>n??0));
            const hasShares=count>0 && count>=assigned;
            const unknown=hasShares ? count-assigned : null;
            const status=hasShares ? '' : entries.length ? 'Token shares unavailable' : 'Effort unavailable';
            const notes=[label(1,model),'Reasoning effort',count===null ? 'No separate reasoning count' :
                number.format(count)+' reasoning tokens'+(partial ? ' · classified output only' : '')];
            if (share!==null) notes.push(percentage.format(share)+(partial ? ' of known output' : ' of output'));
            notes.push(hasShares ? 'Shares of measured reasoning tokens' : status);
            const reading=n=>n===null ? 'Set' : hasShares ? percentage.format(n/count) : '—';
            const rows=unknown>0 ? [...entries,['unknown',unknown]] : entries;
            const signature=JSON.stringify([model,count,rows]);
            if (efforts.dataset.values!==signature) {
                efforts.dataset.values=signature;
                efforts.replaceChildren(...rows.map(([key,n])=>{
                    const item=document.createElement('span'), port=document.createElement('i');
                    const name=document.createElement('span'), amount=document.createElement('span');
                    const value=document.createElement('b');
                    item.dataset.effortRow=key;
                    item.style.setProperty('--effort-color',effortColor(key));
                    if (n!==null) item.dataset.effortTokens=String(n);
                    if (key==='unknown') item.dataset.effortUnattributed='';
                    port.dataset.effortPort='';
                    port.setAttribute('aria-hidden','true');
                    name.dataset.effort=key;
                    amount.dataset.effortAmount='';
                    value.dataset.effortShare='';
                    text(name,key==='unknown' ? 'Unlabelled' : effortNames[key]);
                    text(amount,n===null ? '—' : format(n));
                    text(value,reading(n));
                    item.classList.toggle('is-configured',n===null);
                    item.append(port,name,amount,value);
                    return item;
                }));
                efforts.scrollTop=0;
            }
            const rowCount=String(rows.length);
            const statusCount=status ? '1' : '0';
            if (space.style.getPropertyValue('--effort-rows')!==rowCount) space.style.setProperty('--effort-rows',rowCount);
            if (space.style.getPropertyValue('--effort-status-rows')!==statusCount) space.style.setProperty('--effort-status-rows',statusCount);
            efforts.hidden=!rows.length;
            effortStatus.hidden=!status;
            text(effortStatus,status);
            for (const [key,n] of entries) notes.push(effortNames[key]+(n===null
                ? ' was configured · share unavailable'
                : ' '+number.format(n)+' reasoning tokens'+(hasShares ? ' · '+reading(n) : '')));
            if (unknown>0) notes.push(percentage.format(unknown/count)+' of measured reasoning tokens have no effort label');
            reason.title=notes.join(' · ');
            reason.setAttribute('aria-label',reason.title+(actionable ? pressed?' · Remove reasoning filter':' · Filter to reasoning' : ''));
            transition(reason,true);
            if (!hasShares || !projection.ordinary || metric!=='tokens' || baseline || filters[2] && !pressed) return;
            for (const row of efforts.querySelectorAll('[data-effort-tokens]')) {
                const level=row.dataset.effortRow, weights=effortWeights.get(level);
                if (!weights?.size) continue;
                let port=effortPorts.get(level);
                if (!port) {
                    port={dim:1};
                    effortPorts.set(level,port);
                }
                port.el=row;
                port.dot=row.querySelector('[data-effort-port]');
                connect(port,1,Number(row.dataset.effortTokens),true,shown,.5,ceiling,weights);
                const edge=wirePool.get(port);
                edge.key=model;
                edge.effort=level;
            }
        }
        function updateOrbits() {
            traceRoute();
            const shown=new Set();
            const grouped=!projection.ordinary && ['tokens','cost'].includes(metric);
            const readings=new Map(grouped ? projection.items.map(item=>[item.key,item]) : []);
            const flow=projection.work ?? filtered;
            const ceiling=projection.ceiling ?? (whole ? context.tokens : periodVolume);
            space.classList.toggle('has-destinations',grouped || !!projection.work);
            rails.forEach((rail,dim)=>{
                const activity=dim!==2 && projection.work;
                const dist=activity ? (filters[dim] ? work.select(visibleDays(),metric,filters,dim) : flow) :
                    filters[dim] ? aggregate(visibleDays(),filters.map((k,i)=>i===dim?null:k)) : filtered;
                const total=activity ? dist.total : dist.tokens;
                const totals=dist.groups[dim];
                const roleLimit=wideScene.matches?3:1;
                const limit=dim===1 ? totals.size : dim===3 && standalone ? roleLimit :
                    verticalScene() || dim>=2 || innerHeight<576 ? 3 : 4;
                const selection=filters[dim], focus=single(selection);
                const projected=grouped && layer===dim;
                const preview=dim===layer && projection.ordinary ? zoomPreview : null;
                const heading=rail.querySelector('[data-expand]');
                if (dim<2) {
                    const unit=activity ? titleFor(metric) : projected || metric==='tokens' ? '' : copy('tokens');
                    if (unit) heading.dataset.unit=unit;
                    else delete heading.dataset.unit;
                }
                const ids=dim===3 ? overviewRole(roleOrder,totals,standalone ? null : focus,roleLimit) :
                    [...totals.keys()].sort((a,b)=>totals.get(b)-totals.get(a) || a.localeCompare(b)).slice(0,limit);
                if (projected && readings.size) {
                    const ranked=[...readings].sort((a,b)=>b[1].value-a[1].value).map(([key])=>key);
                    const cap=dim===3 ? (wideScene.matches?3:1) : limit;
                    ids.splice(0,ids.length,...ranked.slice(0,cap));
                }
                if (Array.isArray(selection) || dim===3 && standalone && focus) {
                    const chosen=selectionKeys(selection).slice(dim===0 || dim===3 ? -limit : 0);
                    const others=ids.filter(key=>!chosen.includes(key));
                    ids.splice(0,ids.length,...chosen,...others.slice(0,Math.max(0,limit-chosen.length)));
                } else if (focus && !ids.includes(focus)) ids.splice(Math.min(ids.length,Math.max(0,limit-1)),1,focus);
                if (dim===0 && !recovery.hidden) ids.length=0;
                if (playback) {
                    const slots=Array(ids.length).fill(null), arrivals=[];
                    for (const key of ids) {
                        const el=pins[dim].get(key)?.el;
                        const slot=el?.classList.contains('is-present') ? Number(el.style.getPropertyValue('--slot')) : -1;
                        if (slot>=0 && slot<slots.length) slots[slot]=key;
                        else arrivals.push(key);
                    }
                    ids.splice(0,ids.length,...slots.map(key=>key ?? arrivals.shift()));
                }
                if (dim===0) {
                    const others=projection.ordinary ? [...flow.groups[0]].filter(([key])=>!ids.includes(key)) : [];
                    projectHub.dot.hidden=!others.length;
                    if (others.length) {
                        const amount=sum(others.map(([,n])=>n));
                        connect(projectHub,0,amount,true,shown,.5,ceiling,null);
                        projectHub.el.title=others.length+' more projects · '+format(amount,activity ? metric : 'tokens');
                    } else projectHub.el.removeAttribute('title');
                }
                if (dim===1) {
                    rail.classList.toggle('many-models',ids.length>(verticalScene() ? 3 : 7));
                    const dense=ids.length>(phoneScene() ? 4 : 5);
                    rail.classList.toggle('dense-models',dense);
                    const summary=rail.querySelector('[data-model-summary]');
                    if (summary) {
                        summary.hidden=!verticalScene() || !dense;
                        if (!summary.hidden) {
                            const key=focus || ids[0];
                            const title=label(dim,key);
                            text(summary,(key.startsWith('claude:') ? title.replace(/^claude-/i,'') : title)+'  ·  +'+(ids.length-1)+'  ↗');
                            summary.setAttribute('aria-label','View all '+ids.length+' models · '+title);
                            summary.style.color=hue(dim,key);
                        }
                    }
                }
                const focusSlot=ids.indexOf(focus);
                rail.style.setProperty('--n',Math.max(1,ids.length));
                if (dim!==3) rail.firstElementChild.setAttribute('aria-label',rail.firstElementChild.textContent+' · '+totals.size);
                for (const [key,pin] of pins[dim]) if (!ids.includes(key)) {
                    if (document.activeElement===pin.el) rail.querySelector('[data-expand]').focus({preventScroll:true});
                    pin.el.inert=true;
                    pin.el.classList.remove('is-present');
                }
                ids.forEach((key,i)=>{
                    const pin=pins[dim].get(key) ?? makePin(dim,key);
                    const n=totals.get(key)||0;
                    if (dim===1) {
                        if (standalone) {
                            pin.el.style.setProperty('--after-model',i>focusSlot ? 1 : 0);
                            pin.el.setAttribute('aria-expanded',String(!chart && focus===key));
                            if (focus===key) pin.el.setAttribute('aria-controls',reason.id);
                            else pin.el.removeAttribute('aria-controls');
                        }
                        // Keep the distinguishing version visible in a narrow rail.
                        // Full model and provider stay in title, aria and selection.
                        const title=verticalScene() && ids.length>5
                            ? pin.fullName.replace(/^gpt-(?=[0-9])/i,'').replace(/^claude-/i,'')
                            : pin.fullName;
                        if (pin.name.textContent!==title) pin.name.textContent=title;
                    }
                    pin.el.inert=false;
                    // Dense mobile destinations stay real, measured ports; the
                    // full-size Models control exposes their accessible list.
                    if (dim===1) pin.el.tabIndex=phoneScene() && ids.length>4 ? -1 : 0;
                    pin.el.classList.add('is-present');
                    const included=matchesFilter(selection,key);
                    pin.el.classList.toggle('is-muted',dim!==3 && !included);
                    pin.el.classList.toggle('is-preview',preview===key);
                    pin.el.classList.toggle('is-idle',dim===3 && !n);
                    pin.el.setAttribute('aria-pressed',String(!!selection && included));
                    pin.el.style.setProperty('--slot',i);
                    pin.el.style.setProperty('--portion',total ? n/total:0);
                    const item=projected ? readings.get(key) : null;
                    const color=item?.swatch.style.color ?? hue(dim,key);
                    pin.el.style.setProperty('--pin',color);
                    const focused=projection.ordinary && zoomLevel>0 && layer===dim && dim<2;
                    pin.el.classList.toggle('has-reading',!!item || focused && included);
                    const missingRole=!activity && (dist.roleGaps.size || dim===3 && dist.records.some(record=>record.keys[3]==null));
                    let value;
                    if (projected) value=item?.readout ?? '—';
                    else if (activity) {
                        const workReading=dist.reading(dim,key);
                        if (!valid(workReading.value)) value='—';
                        else if (dim>=2 && !dist.partial) value=percentage.format(total?n/total:0);
                        else value=workAmount(workReading.value,metric,workReading.partial);
                    } else if (missingRole) value=dim<2 && n ? scopedAmount(n,'tokens',dist) : '—';
                    else value=!dist.measured ? '—' : dim>=2 ? percentage.format(total?n/total:0) : format(n);
                    const reading=preview===key && total && !missingRole && !dist.partial ? percentage.format(n/total) : value;
                    glideText(pin.n,reading);
                    if (dim===3) pin.el.title=(focus||i?'':copy('largestRole')+' · ')+label(dim,key)+' · '+number.format(counts[key])+' '+copy('sessionUnit');
                    pin.el.setAttribute('aria-label',(preview===key ? copy('zoomPreview')+' · ' : '')+pin.el.title+' · '+(item?.description ?? reading)+(activity ? ' '+titleFor(metric) : ''));
                    if (dim>=2) return;
                    const slot=(i+.5)/ids.length;
                    if (grouped && item) connect(pin,dim,item.value,true,shown,slot,projection.total,new Map([[key,item.value]]));
                    if (projection.ordinary && n) {
                        // Each pin owns one trunk. Internal relationships come
                        // from the existing partition, never from paired totals.
                        const lit=included && (!preview || preview===key);
                        if (flow.groups[dim].has(key)) connect(pin,dim,n,lit,shown,slot,ceiling,null);
                    }
                });
                if (dim===1 && standalone) updateReasoning(rail,focus,focusSlot,shown,ceiling);
            });
            // Do not retain historical mesh partitions through an inactive label.
            for (const edge of edges) if (!shown.has(edge)) {
                edge.alpha=0;
                edge.weights=null;
            }
            edges=[...shown].sort((a,b)=>a.dim-b.dim || b.target-a.target);
            const contacts=projection.options.plan && brain?.landmarks();
            const weights=contacts ? contacts.map(({key,project,model,value,level})=>[key,value,[project,model],level]) :
                grouped ? projection.items.map(item=>[item.key,item.value]) : [...flow.groups[projection.primary ?? layer]];
            const leading=contacts ? weights : weights.filter(([,n])=>n>0).sort((a,b)=>b[1]-a[1]).slice(0,4);
            activeAnchors.clear();
            for (const [key,n,pair,effort] of leading) {
                activeAnchors.add(key);
                if (!anchors.has(key)) {
                    const marker=svgTag('circle');
                    marker.style.opacity=0;
                    wires.append(marker);
                    anchors.set(key,marker);
                }
                const marker=anchors.get(key);
                marker.pair=pair;
                marker.style.color=effort ? effortColor(effort,hue(1,pair[1])) : pair ? clusterColor(pair[projection.primary]) :
                    projection.work ? projection.items.find(item=>item.key===key)?.swatch.style.color :
                    projection.spatial ? projection.spatial.find(item=>item.key===key)?.swatch.style.color : readings.get(key)?.swatch.style.color ?? hue(layer,key);
                const size=(compactScene.matches?2.45:3.1)+4.2*Math.sqrt(n/Math.max(1e-12,grouped || projection.work ? projection.total : filtered.tokens));
                marker.setAttribute('r',effort ? .81*size : size);
            }
            magneticUntil=motion()?performance.now()+675:0;
            scheduleLayout();
        }
        function scheduleLayout() {
            if (layoutFrame) return;
            layoutFrame=requestAnimationFrame(()=>{
                layoutFrame=null;
                if (!visible() || chart) return;
                const box=space.getBoundingClientRect(), c=cortex.getBoundingClientRect();
                const full=surface.getBoundingClientRect();
                if (verticalScene()) {
                    rails[1].classList.remove('inline-models','sampled-models');
                } else if (standalone) {
                    // Budget for one or two lines using the actual remaining height.
                    const rail=rails[1], n=Number(rail.style.getPropertyValue('--n'));
                    const expanded=rail.classList.contains('has-reasoning');
                    const focusSlot=expanded ? Number(rail.style.getPropertyValue('--focus-slot')) : 0;
                    const row=(rail.querySelector('.usage-nodes').clientHeight-(expanded?reason.offsetHeight:0))/n;
                    rail.classList.toggle('inline-models',row<40 || innerHeight<576);
                    const stride=Math.max(1,Math.ceil(16/Math.max(1,row)));
                    if (stride>1 || rail.classList.contains('sampled-models')) {
                        rail.classList.toggle('sampled-models',stride>1);
                        for (const {el} of pins[1].values()) {
                            el.classList.toggle('port-only',(Number(el.style.getPropertyValue('--slot'))-focusSlot)%stride!==0);
                        }
                    }
                }
                const nextGeometry={left:c.left-box.left,top:c.top-box.top,w:c.width,h:c.height,
                    dx:box.left-full.left,dy:box.top-full.top,vertical:verticalScene()};
                let resetChannels=!geometry || geometry.vertical!==nextGeometry.vertical ||
                    ['left','top','w','h','dx','dy'].some(key=>Math.abs(geometry[key]-nextGeometry[key])>.5);
                geometry=nextGeometry;
                for (const edge of edges) {
                    const {pin}=edge;
                    edge.rgb=displayRGB(getComputedStyle(pin.dot).backgroundColor);
                    // In portrait, converge on the model above the labels.
                    // Landscape has room for a separate landing for each level.
                    const dot=edge.effort && verticalScene() ? pins[1].get(edge.key).dot : pin.dot;
                    const d=dot.getBoundingClientRect();
                    const measurable=dot.isConnected && d.width>0 && d.height>0 &&
                        [d.left,d.top,d.width,d.height].every(Number.isFinite) &&
                        getComputedStyle(dot).visibility!=='hidden';
                    if (!measurable) {
                        pin.x=pin.y=undefined;
                        resetChannels=true;
                        continue;
                    }
                    if (edge.effort && !verticalScene()) {
                        const bounds=efforts.getBoundingClientRect();
                        const y=d.top+d.height/2;
                        if (y<bounds.top || y>bounds.bottom) {
                            pin.x=pin.y=undefined;
                            resetChannels=true;
                            continue;
                        }
                    }
                    pin.x=d.left+d.width/2-box.left;
                    pin.y=d.top+d.height/2-box.top;
                }
                brain?.layoutChanged(resetChannels);
                followPose(pose);
                if (performance.now()<magneticUntil) scheduleLayout();
            });
        }
        function followPose(next) {
            pose=next;
            if (view==='tools') {
                const marker=get('[data-tool-marker]');
                const point=inspectedTool && pose.get(toolKey(inspectedTool));
                marker.hidden=!point;
                if (point) {
                    marker.style.left=point.x*100+'%';
                    marker.style.top=point.y*100+'%';
                }
                return;
            }
            if (chart || view!=='brain'|| !geometry) return;
            const {left,top,w,h}=geometry;
            for (const [key,marker] of anchors) {
                const point=pose.get(key);
                if (!point || !activeAnchors.has(key)) {
                    marker.style.opacity=0;
                    continue;
                }
                marker.setAttribute('cx',left+w*point.x);
                marker.setAttribute('cy',top+h*point.y);
                marker.style.opacity=point.opacity ?? 1;
            }
        }
        observe(cortex,scheduleLayout);
        listen(compactScene,'change',()=>{if (visible()) paint();});
        listen(mobileScene,'change',()=>{
            geometry=null;
            brain?.layoutChanged(true);
            if (visible()) paint();
        });
        listen(wideScene,'change',()=>{if (visible()) paint();});
        space.addEventListener('transitionend',scheduleLayout);
        observe(get('.usage-context'),()=>{ brain?.resize(); scheduleLayout(); });
        observe(get('.usage-masthead'),()=>{ brain?.resize(); scheduleLayout(); });
        function updateNumbers(span,roleUnknown=false) {
            const total=key=>{
                const values=span.map(day=>day.row[key]).filter(valid);
                return values.length ? sum(values) : null;
            };
            const price=cost(filtered);
            for (const [key,value] of Object.entries({tokens:roleUnknown ? null : filtered.tokens,hours:total('hours'),turns:total('turns'),cost:price.amount})) {
                const el=get('[data-metric="'+key+'"]');
                const output=el.querySelector('strong');
                const partial=filtered.roleGaps.size && (key==='tokens'||key==='cost') && valid(value);
                const next=scopedAmount(value,key);
                if (next!==output.textContent && !playback && visible() && motion()) {
                    output.animate([{opacity:.55,transform:'translateY(2px)'},{opacity:1,transform:'none'}],{duration:480,easing:'ease-out'});
                }
                text(output,next);
                el.title=(partial?copy('filterRoleUnknown')+' · ≥ ':'')+(valid(value)?number.format(value):copy(key==='tokens' && roleUnknown?'filterRoleUnknown':'empty'))+' · '+
                    (key==='turns'||key==='hours' ? get('[data-hours-scope]').textContent : key==='cost' ? get('[data-detail="costCoverage"]').parentElement.firstElementChild.textContent+' '+(valid(price.share)?percentage.format(price.share):'—') : copy('readoutLabel'));
            }
            if (standalone && root.dataset.split) {
                const {input,output,unclassified}=recordedSplit(filtered.groups[2]);
                const known=span.some(day=>valid(day.row.tokens)) && !roleUnknown;
                text(get('[data-split="in"] strong'),format(known ? input : null));
                text(get('[data-split="out"] strong'),format(known ? output : null));
                if (data.source==='all') {
                    const note=get('[data-combined-note]');
                    text(note,(known && unclassified ? format(unclassified)+' unclassified · ' : '')+'Source readings may overlap');
                }
            }
            text(get('[data-detail-metric]'),metricName(metric));
        }
        function showChart(dim) {
            clearRolePreview();
            stop();
            const entering=!chart;
            if (entering) {
                chartOpener=mobile?.active ? mobile.chartOpener() : rails[dim].querySelector('[data-expand]');
                chartOrigin={layer,parentLayer,filters:filters.slice()};
            }
            layer=dim;
            parentLayer=null;
            chart=true;
            mobile?.sync();
            focusScroll=true;
            space.classList.add('has-chart');
            get('.usage-canvas-tools').inert=true;
            space.classList.toggle('inspects-roles',layer===3);
            for (const rail of rails) rail.inert=true;
            transition(get('.usage-inspect'),true);
            text(get('[data-list-title]'),rails[layer].firstElementChild.textContent.replace('↗','').trim());
            get('[data-table]').scrollTop=0;
            updateRibbon();
            paint();
            if (entering) get('.usage-inspect [data-return]').focus({preventScroll:true});
        }
        // A report temporarily scopes the existing network and timeline. Back restores
        // the invoking chart or pin. Focus in brain commits the selection instead.
        let reportRoute=null;
        function openReport(dim,key,trigger) {
            if (!key) return;
            stop();
            reportRoute={dim,key,prior:filters[dim],trigger,layer,zoomLevel,parentLayer};
            filters[dim]=key;
            layer=dim;
            zoomLevel=1;
            parentLayer=null;
            keepPivot=false;
            refresh(false);
            panel('project');
        }
        function focusReport(dim,key) {
            if (key) {
                filters[dim]=key;
                layer=dim;
            }
            reportRoute=null;
            chartOrigin=null;
            refresh(false);
            panel('brain',true);
            const el=pins[layer]?.get(filters[layer])?.el;
            (usable(el) ? el : cortex).focus({preventScroll:true});
        }
        bind('project-brain',()=>focusReport());
        bind('report-period',()=>{ stop(); whole=!whole; paint(); });
        const panelTrail=[];
        let panelOpener, chartOpener, chartScroll=0;
        function usingToolCounts() {
            return view==='tools' || view==='year' && panelTrail.at(-1)?.name==='tools';
        }
        function usable(node) {
            return node?.isConnected && !node.disabled && !node.closest('[hidden],[inert]') && node.getClientRects().length;
        }
        function panel(name,overview=false) {
            clearRolePreview();
            traceRoute();
            const sheet=get('.usage-sheet');
            const wasCalls=usingToolCounts();
            if (overview) panelTrail.length=0;
            let restore=null;
            if (!overview && view!=='brain') {
                if (name==='brain') restore=panelTrail.pop();
                else if (view!==name) {
                    const earlier=panelTrail.findIndex(pane=>pane.name===name);
                    if (earlier!==-1) [restore]=panelTrail.splice(earlier);
                    else panelTrail.push({name:view,top:get('[data-pane="'+view+'"]').scrollTop,
                        trigger:document.activeElement,preview:view==='year' ? calendarPreview : null});
                }
            } else if (view==='brain' && name!=='brain') {
                panelOpener=mobile?.active ? mobile.openerFor(name) : zoomLevel===3 && name==='details' ? get('[data-zoom="1"]') : get('[data-panel="'+name+'"]');
            }
            if (restore) name=restore.name;
            if (name==='project' && (!reportRoute || !single(filters[reportRoute.dim]))) name='brain';
            const returningReport=reportRoute && name==='brain' && !overview;
            const reportOpener=reportRoute?.trigger;
            if (name==='brain' && reportRoute) {
                const {dim,prior,key}=reportRoute;
                if (returningReport && filters[dim]===key) {
                    filters[dim]=prior;
                    ({layer,zoomLevel,parentLayer}=reportRoute);
                    refresh(false);
                }
                reportRoute=null;
            }
            if (!custom.hidden) closeDates();
            const back=name==='brain';
            stop();
            const previous=view;
            if (name!=='brain') showWindowNotice('');
            if (name==='filters' && !restore) filterOpener=mobile?.active ? mobile.openerFor(name) : document.activeElement;
            if (chart && previous==='brain' && !back) chartScroll=get('[data-table]').scrollTop;
            const returningToChart=!overview && back && previous!=='brain' && chart;
            if (chart && back && !returningToChart) {
                chart=false;
                if (chartOrigin && filters.every((k,i)=>k===chartOrigin.filters[i])) {
                    ({layer,parentLayer}=chartOrigin);
                }
                chartOrigin=null;
                space.classList.remove('has-chart','inspects-roles');
                get('.usage-canvas-tools').inert=false;
                for (const rail of rails) rail.inert=false;
            }
            if (back && zoomLevel===3) zoomLevel=2;
            if (previous==='tools') brain?.traceRoute(null);
            view=name;
            mobile?.sync();
            calendarPanel(previous,name,restore?.preview);
            get('.usage-transport').inert=name==='year';
            if (previous==='details' && name!=='details') clearDetailPreview();
            dialog.classList.toggle('is-inspecting',['details','lens','tools','project'].includes(name));
            dialog.classList.toggle('covers-network',!back && !dialog.classList.contains('is-inspecting'));
            if (name==='lens') setupComparison();
            const tools=name==='tools';
            space.inert=!back && !tools;
            const onChart=back && chart;
            space.classList.toggle('has-chart',onChart);
            for (const rail of rails) rail.inert=!back || chart;
            get('.usage-canvas-tools').inert=!back || chart;
            transition(get('.usage-inspect'),onChart);
            dialog.classList.toggle('shows-tools',tools);
            if (!tools) get('[data-tool-marker]').hidden=true;
            const calls=usingToolCounts();
            if (calls!==wasCalls) {
                dialog.classList.toggle('shows-calls',calls);
                get('[data-tool-metrics]').hidden=!calls;
                get('[data-usage-metrics]').hidden=calls;
                scrubber.toggleAttribute('data-tool-slider',calls);
                get('[data-peak]').toggleAttribute('data-tool-peak',calls);
                if (!calls) scrubber.setAttribute('aria-label','Select a day in the chart');
                syncToolWindow();
            }
            // Keep the active filters available when looking at their breakdown.
            get('.usage-scope').inert=!back && !['filters','year','details','project'].includes(name);
            if (!back) sheet.classList.toggle('is-calendar',name==='year');
            transition(sheet,!back);
            if (!back) {
                const trigger=get('[data-panel="'+name+'"]');
                text(get('[data-caption]'),name==='project' ? (reportRoute.dim===0?'Project':'Model') : trigger.getAttribute('aria-label') && name!=='year' ? trigger.getAttribute('aria-label') : name==='year' ? copy('calendar') : trigger.textContent.trim());
                for (const pane of all('[data-pane]')) {
                    transition(pane,pane.dataset.pane===name);
                    if (pane.dataset.pane===name) pane.scrollTop=restore?.top ?? 0;
                }
                if (name==='year') focusCalendarPreview();
                else sheet.querySelector('[data-return]').focus({preventScroll:true});
            } else {
                const origin=previous==='filters' ? filterOpener :
                    returningToChart ? get('.usage-inspect [data-return]') :
                    previous==='brain' ? chartOpener : panelOpener;
                const fallback=get('[data-panel="'+previous+'"]');
                const opener=usable(origin) ? origin : usable(fallback) ? fallback : cortex;
                opener.focus({preventScroll:true});
            }
            paint();
            if (returningToChart) get('[data-table]').scrollTop=chartScroll;
            if (returningReport && usable(reportOpener)) reportOpener.focus({preventScroll:true});
            if (back && panelOpener===get('[data-zoom="1"]') && usable(panelOpener)) panelOpener.focus({preventScroll:true});
            if (back) panelOpener=null;
            if (restore && usable(restore.trigger)) {
                restore.trigger.focus({preventScroll:true});
            }
        }

        const rows = new Map();
        const sparkCache=new Map();
        function sparkline(row) {
            const id=layer+':'+row.key;
            let path=sparkCache.get(id);
            if (!path) {
                const values=historyByGroup.map(day=>{
                    if (!day.measured || layer===3 && day.records.some(({keys})=>keys[3]==null)) return null;
                    return day.groups[layer].get(row.key) ?? 0;
                });
                const shape=curve(values,Math.max(1,...values.filter(valid)));
                path={solid:shape.line+shape.markers,bridge:shape.bridge};
                sparkCache.set(id,path);
            }
            if (row.line.getAttribute('d')!==path.solid) row.line.setAttribute('d',path.solid);
            if (row.bridge.getAttribute('d')!==path.bridge) row.bridge.setAttribute('d',path.bridge);
        }
        const list = get('[data-list]');
        const roleColumns = document.createElement('div');
        roleColumns.className='usage-role-columns';
        roleColumns.hidden=true;
        roleColumns.setAttribute('aria-hidden','true');
        for (const key of ['networkRole','filterLifetimeSessions',null,'tokens',null]) {
            const heading=document.createElement('span');
            if (key) text(heading,copy(key));
            roleColumns.append(heading);
        }
        list.before(roleColumns);
        // The large role list is a transient lens. Keep the actual filters,
        // measured day and global hour readings intact until activation.
        let rolePreview=null, previewTimer;
        function previewRole(key) {
            clearTimeout(previewTimer);
            if (rolePreview===key || !chart || layer!==3 || view!=='brain') return;
            rolePreview=key;
            if (key) list.dataset.rolePreview=key;
            else delete list.dataset.rolePreview;
            for (const {el} of rows.values()) {
                if (el.dataset.dimension==='3') el.classList.toggle('is-preview',el.value===key);
            }
            const tint=get('.usage-transport').style;
            if (key && !globalModes.has(trendMetric())) tint.setProperty('--preview-ink',hue(3,key));
            else tint.removeProperty('--preview-ink');
            if (brain && projection && !playback) {
                const options=projection.options;
                loadScene({...projection,options:{...options,anchorKey:options.anchorKey ?? '',
                    focusKey:key ?? options.focusKey}});
            }
            for (const el of rankLabels) el.classList.toggle('is-preview',!!key && el.dataset.rank===key);
            if (!globalModes.has(trendMetric())) {
                drawTrend();
                updateTrendRibbon();
                updateCursor();
            }
        }
        function clearRolePreview() {
            clearTimeout(previewTimer);
            if (rolePreview) previewRole(null);
        }
        function groupButton(dim,key) {
            const id=dim+':'+key;
            if (rows.has(id)) return rows.get(id);
            const el=button('',key);
            el.className='usage-group-row';
            el.style.color=hue(dim,key);
            el.dataset.dimension=dim;
            const name=document.createElement('span'), tag=document.createElement('small');
            const amount=document.createElement('b'), fraction=document.createElement('em');
            name.textContent=label(dim,key);
            const size=dim===0 ? projects.get(key)?.size : null;
            if (dim===3) {
                tag.textContent=number.format(counts[key]);
                tag.title=tag.textContent+' '+copy('sessionUnit');
                tag.setAttribute('aria-label',tag.title);
            }
            if (size) {
                tag.textContent=size.toUpperCase();
                tag.title=copy('size'+size);
                tag.setAttribute('aria-label',tag.title);
            }
            const spark=document.createElementNS('http://www.w3.org/2000/svg','svg');
            const line=document.createElementNS(spark.namespaceURI,'path');
            spark.setAttribute('aria-hidden','true');
            spark.setAttribute('viewBox','0 0 640 180');
            spark.setAttribute('preserveAspectRatio','none');
            line.setAttribute('vector-effect','non-scaling-stroke');
            const bridge=line.cloneNode();
            bridge.setAttribute('stroke-dasharray','.5 2.5');
            bridge.setAttribute('opacity','.62');
            spark.append(bridge,line);
            el.append(name,tag,spark,amount,fraction);
            el.addEventListener('click',event=>standalone && dim<2 && !event.shiftKey ? openReport(dim,key,el) : choose(dim,key,event.shiftKey));
            if (dim===3) {
                el.addEventListener('pointerenter',event=>{
                    if (event.pointerType==='touch') return;
                    clearTimeout(previewTimer);
                    previewTimer=setTimeout(()=>previewRole(key),65);
                });
                el.addEventListener('pointerleave',()=>{
                    clearTimeout(previewTimer);
                    if (rolePreview && !el.matches(':focus-visible')) previewTimer=setTimeout(clearRolePreview,85);
                });
                el.addEventListener('focus',()=>{ if (el.matches(':focus-visible')) previewRole(key); });
                el.addEventListener('blur',()=>{ if (rolePreview===key) clearRolePreview(); });
            }
            list.append(el);
            const row={key,el,amount,fraction,line,bridge};
            rows.set(id,row);
            return row;
        }
        const reportRoles=new Set([...roleNames.keys()].filter(role=>role!=='subs' && role!=='other'));
        const reportHours=work=>workAmount(work?.hours,'hours',work?.partialHours);
        function reportRows(parent,dim,ranking,work,total) {
            const volumes=new Map(ranking);
            const ids=new Set([...volumes.keys(),...work.keys()]);
            const rows=[];
            for (const id of ids) {
                const amount=volumes.get(id), activity=work.get(id);
                const name=id===null ? 'Unattributed' : label(dim,id);
                const link=id!==null && keys[dim]?.includes(id);
                const row=link ? button('',id) : document.createElement('div');
                row.className='usage-report-row';
                row.style.setProperty('--tone',id!==null && keys[dim]?.includes(id) ? hue(dim,id) : 'var(--muted)');
                row.style.setProperty('--share',(amount && total ? amount/total*100 : 0)+'%');
                const values=[name,format(amount),reportHours(activity),format(activity?.turns,'turns')];
                for (const value of values) {
                    const cell=document.createElement('span');
                    text(cell,value);
                    row.append(cell);
                }
                const hint=[name];
                if (amount) hint.push(number.format(amount)+' tokens · '+percentage.format(amount/total));
                if (activity) hint.push(reportHours(activity)+' hours',number.format(activity.turns)+' tasks');
                if (link) {
                    hint.push('Focus in brain');
                    row.addEventListener('click',()=>focusReport(dim,id));
                }
                row.title=hint.join(' · ');
                row.setAttribute('aria-label',row.title);
                rows.push(row);
            }
            if (!rows.length) {
                const gap=document.createElement('p');
                gap.textContent='No recorded activity';
                rows.push(gap);
            }
            parent.replaceChildren(...rows);
        }
        let lastReport;
        function renderReport(span) {
            const {dim}=reportRoute;
            const key=filters[dim];
            const signature=JSON.stringify([dim,filters,whole,span[0].stamp,span.at(-1).stamp]);
            if (signature===lastReport) return;
            lastReport=signature;
            const section=get('[data-pane="project"]');
            const local=s=>section.querySelector(s);
            const report=projectReport(span,filters,data.source,reportRoles,dim);
            const {tokens,hours,turns}=report;
            section.style.setProperty('--report-color',hue(dim,key));
            text(local('h2'),label(dim,key));
            const size=dim===0 && projects.get(key)?.size;
            const scope=[whole ? dateSpan(span) : fullDate.format(selected)];
            if (size) scope.push(copy('size'+size));
            text(local('[data-report-scope]'),scope.join(' · '));
            text(local('[data-report-period]'),copy(whole?'backDay':'rangeChoice'));
            for (const [k,v] of Object.entries({tokens,hours,turns})) {
                const field=local('[data-project-metric="'+k+'"]');
                const partial=k==='hours' && report.partialHours || k==='tokens' && filtered.roleGaps.size;
                const prefix=partial && valid(v) ? '≥ ' : '';
                const value=k==='hours' ? reportHours(report) : prefix+format(v,k);
                glideText(field,value);
                field.title=valid(v) ? (k==='hours' ? value : prefix+number.format(v))+' '+metricName(k) : 'Not recorded';
            }
            const notes=[];
            if (tokens===null) notes.push('No matching token reading.');
            if (turns===null) notes.push('No tasks or hours attributed to this selection.');
            else if (report.timedTurns!=null) notes.push('Duration recorded for '+number.format(report.timedTurns)+' of '+number.format(turns)+' tasks.');
            else if (report.partialHours) notes.push(hours===null ? 'Duration unavailable.' : 'Only recorded durations are included.');
            if (filters[2]) notes.push('The token filter does not restrict hours or tasks.');
            if (filtered.roleGaps.size) notes.push('Role coverage is incomplete.');
            const note=local('[data-report-note]');
            note.hidden=!notes.length;
            text(note,notes.join(' '));
            const effort=local('[data-report-effort]');
            effort.hidden=dim!==1;
            if (dim===1) {
                const parent=filters[2] ? aggregate(span,filters.map((v,i)=>i===2?null:v)) : filtered;
                const {entries,count}=modelReasoning(span,filters,parent,data.source);
                const recorded=sum(entries.map(([,n])=>n??0));
                if (count>recorded) entries.push(['unknown',count-recorded]);
                const heading=document.createElement('h3');
                heading.textContent='Reasoning effort';
                const distribution=document.createElement('div');
                distribution.style.setProperty('--pin',hue(1,key));
                if (!entries.length) distribution.textContent='Not recorded';
                for (const [level,n] of entries) {
                    const row=document.createElement('div');
                    row.style.setProperty('--effort-color',effortColor(level));
                    const title=document.createElement('span'), amount=document.createElement('span'), share=document.createElement('b');
                    text(title,effortNames[level] ?? 'Unlabelled');
                    text(amount,n===null?'—':format(n));
                    text(share,n===null?'Set':count && count>=recorded ? percentage.format(n/count) : '—');
                    row.append(title,amount,share);
                    distribution.append(row);
                }
                effort.replaceChildren(heading,distribution);
                if (recorded) {
                    const basis=document.createElement('p');
                    basis.textContent='Share of '+format(count)+' reasoning tokens before token filters';
                    effort.append(basis);
                }
            }
            text(local('[data-report-links] h3'),dim===0 ? 'Models' : 'Projects');
            reportRows(local('[data-project-models]'),1-dim,dim===0?report.models:report.projects,
                dim===0?report.workModels:report.workProjects,tokens);
            const roles=report.roles.slice();
            if (report.unattributed) roles.push([null,report.unattributed]);
            reportRows(local('[data-project-roles]'),3,roles,report.workRoles,tokens);
            const mix=local('[data-report-mix]');
            const parts=[];
            for (const id of mixKeys) {
                const value=filtered.groups[2].get(id);
                if (!value) continue;
                const entry=button('',id);
                const count=document.createElement('strong');
                count.textContent=format(value)+' · '+percentage.format(value/tokens);
                count.style.color=hue(2,id);
                entry.append(label(2,id),count);
                entry.title=number.format(value)+' tokens · Focus in brain';
                entry.addEventListener('click',()=>focusReport(2,id));
                parts.push(entry);
            }
            mix.parentElement.hidden=!parts.length;
            mix.replaceChildren(...parts);
            const price=cost(filtered);
            const notePrice=local('[data-report-cost]');
            notePrice.hidden=!price.share;
            if (price.share) text(notePrice,'Estimated API equivalent · '+format(price.amount,'cost')+
                ' · '+percentage.format(price.share)+' of tokens priced');
        }
        let projectChartCache;
        function summarizeProjects() {
            const span=visibleDays();
            const scope=JSON.stringify([span[0]?.stamp,span.at(-1)?.stamp,...filters.slice(1)]);
            if (projectChartCache?.scope!==scope) {
                projectChartCache={scope, summaries:projectBreakdown(span,filters,data.source,reportRoles)};
            }
            return projectChartCache.summaries;
        }
        function writeProjectSummary(row, summary) {
            if (row.projectSummary===summary) return;
            row.projectSummary=summary;
            if (!summary) {
                row.breakdown?.remove();
                row.breakdown=null;
                row.el.removeAttribute('aria-describedby');
                return;
            }
            if (!row.breakdown) {
                row.breakdown=document.createElement('span');
                row.breakdown.dataset.projectBreakdown='';
                row.breakdown.id='usage-project-breakdown-'+encodeURIComponent(row.key);
                row.el.setAttribute('aria-describedby',row.breakdown.id);
                row.el.append(row.breakdown);
            }
            const line=(attribute,title,entries,dim)=>{
                const group=document.createElement('span');
                group.setAttribute(attribute,'');
                const heading=document.createElement('span');
                heading.className='usage-project-breakdown-heading';
                text(heading,title);
                group.append(heading);
                for (const [key,value] of entries) {
                    const item=document.createElement('span');
                    item.dataset.projectBreakdownEntry=key;
                    const name=document.createElement('span'), share=document.createElement('em');
                    // Project keys in the combined view already identify the source.
                    text(name,dim===1 && data.source==='all' ? label(dim,key).split(' · ')[0] : label(dim,key));
                    text(share,percentage.format(value/summary.tokens));
                    item.title=label(dim,key)+' · '+number.format(value)+' '+copy('tokens');
                    item.append(name,share);
                    group.append(item);
                }
                return group;
            };
            const models=line('data-project-models',copy('networkModel'),summary.models,1);
            row.breakdown.replaceChildren(models);
            if (summary.roles.length) row.breakdown.append(line('data-project-roles',copy('networkRole'),summary.roles,3));
            if (summary.unattributed) {
                const missing=document.createElement('span');
                missing.dataset.projectRoleGap='';
                const share=percentage.format(summary.unattributed/summary.tokens);
                text(missing,copy('filterRoleUnknown')+' · '+share);
                row.breakdown.append(missing);
            }
        }
        // Keep row identity, keyboard focus and the previous transform through a reordering.
        function inspect() {
            if (usingToolCounts()) return presentScene(renderTools());
            const projectChart=standalone && chart && layer===0;
            const breakdown=projectChart ? summarizeProjects() : null;
            list.classList.toggle('has-project-breakdown',projectChart);
            const totals=comparison.groups[layer];
            const incompleteRoles=!!comparison.roleGaps.size || layer===3 && comparison.records.some(({keys})=>keys[3]==null);
            roleColumns.hidden=layer!==3 || !chart;
            const ids=layer===3 ? [...roleOrder] : [...totals.keys()];
            for (const key of selectionKeys(filters[layer])) if (!ids.includes(key)) ids.push(key);
            ids.sort((a,b) => (totals.get(b)||0)-(totals.get(a)||0) ||
                (layer===3 ? counts[b]-counts[a] : a.localeCompare(b)));
            const shown=new Set(), nodes=[];
            ids.forEach((key,i) => {
                const value=totals.get(key)||0;
                const share=comparison.tokens ? value/comparison.tokens : 0;
                const row=groupButton(layer,key), el=row.el;
                const hasAmount=incompleteRoles ? value>0 : !!comparison.measured;
                const amountLabel=hasAmount ? (incompleteRoles ? '≥ ' : '')+number.format(value)+' '+copy('tokens') :
                    copy(incompleteRoles?'filterRoleUnknown':'empty');
                const sessionLabel=layer===3 ? number.format(counts[key])+' '+copy('sessionUnit') : '';
                el.setAttribute('aria-label',[label(layer,key),sessionLabel,amountLabel].filter(Boolean).join(' · '));
                shown.add(el);
                sparkline(row);
                el.classList.add('is-present');
                el.inert=false;
                el.style.setProperty('--rank',i);
                el.style.setProperty('--fraction',share);
                el.setAttribute('aria-pressed',String(!!filters[layer] && matchesFilter(filters[layer],key)));
                el.classList.toggle('is-muted',!matchesFilter(filters[layer],key));
                text(row.amount,hasAmount ? (incompleteRoles ? '≥ ' : '')+format(value) : '—');
                text(row.fraction,comparison.tokens && !incompleteRoles ? percentage.format(share) : '—');
                el.title=[label(layer,key),row.el.querySelector('small').title,amountLabel].filter(Boolean).join(' · ');
                if (layer===0) writeProjectSummary(row,breakdown?.get(key));
                if (value) nodes.push({key,value,swatch:el,activate:()=>el.click(),label:label(layer,key)});
            });
            for (const {el} of rows.values()) if (!shown.has(el)) {
                el.inert=true;
                el.classList.remove('is-present');
            }
            list.style.height='calc(var(--row) * '+ids.length+')';
            const empty=get('[data-none]');
            empty.hidden=!!filtered.tokens || layer===3;
            text(empty,copy(filtered.measured ? 'noMatch' : 'noTime'));
            const focused=single(filters[layer]);
            const activeRow=focused && groupButton(layer,focused).el;
            const panel=get('[data-table]');
            if (activeRow && chart && panel.clientHeight && focusScroll) {
                const y=ids.indexOf(focused)*activeRow.offsetHeight;
                if (y<panel.scrollTop || y+activeRow.offsetHeight+roleColumns.offsetHeight>panel.scrollTop+panel.clientHeight)
                    panel.scrollTo({top:y,behavior:motion()?'smooth':'instant'});
            }
            const el=get('[data-observation]');
            const primary=filters[0], sz=projects.get(primary)?.size;
            const value=filtered.tokens, total=context.tokens;
            let note;
            if (incompleteRoles) note=copy('filterRoleUnknown');
            else if (!value) note=copy(filtered.measured ? 'noMatch' : 'noTime');
            else if (primary && sz && layer===0) note=copy('size'+sz)+' · '+percentage.format(value/total);
            else if (filters.some(Boolean)) note=percentage.format(value/total)+' '+copy('shareOf')+' '+format(total);
            else if (layer===3) note=copy('roleMix');
            else if (layer===0 && nodes.some(n => projects.get(n.key)?.size)) note=copy('sizeHint');
            else note=copy('readoutLabel')+' · '+number.format(value);
            text(el,note);
            focusScroll=false;
            const unit=pathUnit(whole ? context.tokens : periodVolume,true,pathBudget());
            presentScene(projectScene(nodes,rolePreview ?? focused,unit));
        }
        function showRendererStatus(state) {
            const notice=get('[data-renderer-status]');
            if (!notice) return;
            notice.hidden=state==='ready';
            const message=state==='loading' ? 'Loading 3D… Figures remain available.' : state==='lost' ?
                'Graphics paused. Figures remain available while 3D recovers.' : '3D is unavailable. Figures remain available.';
            text(get('[data-renderer-message]'),message);
            get('[data-retry-renderer]').disabled=state==='loading';
        }
        function rendererFallback(state) {
            dialog.classList.remove('has-year-mesh','is-year-return');
            cortex.inert=false;
            space.classList.add('is-fallback');
            get('[data-fallback]').hidden=false;
            get('[data-cluster]').hidden=true;
            showRendererStatus(state);
        }
        function presentScene(scene) {
            projection=scene;
            const top=[...scene.items].sort((a,b)=>b.value-a.value).slice(0,5);
            if (space.classList.contains('is-fallback')) {
                const anchors=new Map();
                for (const [i,el] of [...get('[data-fallback]').children].entries()) {
                    const item=top[i];
                    el.hidden=!item;
                    if (!item) continue;
                    const y=(i+.5)/top.length;
                    const x=.06+.88*item.value/top[0].value;
                    el.style.setProperty('--pin',projection.ordinary && !projection.work ? hue(layer,item.key) : item.swatch.style.color);
                    el.style.setProperty('--portion',item.value/top[0].value);
                    el.style.top=y*100+'%';
                    text(el,projection.ordinary && !projection.work ? shortLabel(layer,item.key)+' · '+percentage.format(item.value/comparison.tokens) : item.label);
                    el.onclick=item.activate;
                    anchors.set(item.key,{x,y});
                }
                pose=anchors;
            }
            rankLabels.forEach((el,i)=>{
                const node=top[i];
                el.hidden=!node;
                if (!node) return;
                text(el,projection.ordinary && !projection.work ? shortLabel(layer,node.key)+' · '+percentage.format(node.value/comparison.tokens) : node.label);
                el.dataset.rank=node.key;
                el.classList.toggle('is-preview',!!rolePreview && node.key===rolePreview);
                el.style.top=(i+.5)*100/top.length+'%';
                el.style.color=node.swatch.style.color;
            });
            if (view==='details') showDetails();
            const annual=view==='year' && depth;
            if (!annual) {
                dialog.classList.remove('has-year-mesh');
                brain?.year(null,null,view==='brain');
            }
            if ((!annual && !['brain','details','lens','tools','project'].includes(view)) || !visible()) { brain?.run(false); return; }
            if (!brain && ['failed','lost','disposed'].includes(rendererOwner.state)) {
                rendererFallback(rendererOwner.state);
                return;
            }
            if (!brain && !loading) {
                loading=true;
                showRendererStatus('loading');
                const attempt=requestRenderer(surface,weekday,cortex);
                attempt.then(result => {
                    if (signal.aborted || renderer!==attempt) return;
                    loading=false;
                    brain=result;
                    if (result) {
                        space.classList.remove('is-fallback');
                        get('[data-fallback]').hidden=true;
                        showRendererStatus('ready');
                        brain.rebind(weekday);
                        brain.onPose(followPose,channelState);
                        markMotion();
                    }
                    else rendererFallback(rendererOwner.state);
                    if (visible()) paint();
                });
            }
            if (brain) {
                brain.run(motion());
                brain.chart(chart && view==='brain');
                if (!playback?.primed) {
                    const counts=loadScene(projection);
                    if (view==='details') updateLegend(counts);
                }
            }
        }
        const cost = summary => {
            const rate=estimate(summary.models);
            return {amount:rate.pricedTokens ? rate.usd : summary.tokens===0 ? 0 : null,
                share:summary.tokens && !summary.roleGaps.size ? rate.pricedTokens/summary.tokens : null};
        };
        function scopedAmount(value,key='tokens',scope=filtered) {
            const lowerBound=scope.roleGaps.size && valid(value) && (key==='tokens'||key==='cost');
            return (lowerBound?'≥ ':'')+format(value,key);
        }
        function showDetails() {
            const price=cost(filtered);
            text(get('[data-detail-date]'),get('[data-date]').textContent);
            text(get('[data-detail="tokens"]'),scopedAmount(filtered.tokens));
            text(get('[data-detail="cost"]'),scopedAmount(price.amount,'cost'));
            text(get('[data-detail="costCoverage"]'),valid(price.share)?percentage.format(price.share):'—');
            const project=projects.get(filters[0]);
            const sizeRow=get('[data-size-note]');
            sizeRow.hidden=!project;
            if (project) {
                const {name,base,size,sizeEvidence}=project;
                const scale=size ? [size.toUpperCase(),copy('size'+size)] :
                    [copy(sizeEvidence==='no_sources'?'noSourceFiles':'sizeUnavailable')];
                text(sizeRow,[...new Set([name,base,...scale])].join(' · '));
            }
            const notes=[];
            for (const [dimension,labels] of [[0,projectLabels],[1,modelLabels]]) {
                for (const selection of selectionKeys(filters[dimension])) {
                    const key=localKey(selection);
                    if (Object.hasOwn(labels,key)) notes.push(copy(labels[key]+'Info'));
                }
            }
            if (filters[2]==='uncategorized') notes.push(copy('counterInfo'));
            if (filters[3] && matchesFilter(filters[3],'default')) notes.push(copy('rolesNote'));
            const classification=get('[data-classification]');
            classification.hidden=!notes.length;
            text(classification,notes.join(' '));
            for (const key of metrics) {
                const values=visibleDays().map(day => day.row[key]).filter(valid);
                text(get('[data-global="'+key+'"]'),format(values.length ? sum(values) : null,key));
            }
        }
        // Keep the reference window independent of the cursor. Every slice is computed from the same public rows.
        let reference=null, difference='absolute', zoomLevel=0, parentLayer=null, baseline, current, projection;
        const globalModes=new Set(['hours','turns','efficiency','hoursPerTask','costPerTask']);
        const modeCopy={cache:'mCache',efficiency:'mEfficiency',hoursPerTask:'mHoursPerTask',costPerTask:'mCostPerTask'};
        const titleFor=k=>modeCopy[k] ? copy(modeCopy[k]) : metricName(k);
        const names=['networkProject','networkModel','networkType','networkRole'];
        const referenceForm=get('[data-compare-form]');
        function dateSpan(span) {
            const start=span[0].stamp, end=span.at(-1).stamp;
            if (start===end) return shortDate.format(start);
            const years=iso(start).slice(0,4)!==iso(end).slice(0,4);
            const day=stamp=>shortDate.format(stamp)+(years ? ' ’'+iso(stamp).slice(2,4) : '');
            return day(start)+' – '+day(end);
        }
        const deltaColors={up:'var(--lagoon)',down:'var(--rose)',new:'var(--iris)',same:'var(--muted)',missing:'var(--muted)'};
        const shades=new Map();
        const historyCache=new Map();
        let dailyStats, peakReading, periodVolume, selectedWork;
        const periodProfiles={};
        function history(filters) {
            const id=JSON.stringify(filters);
            if (!historyCache.has(id)) {
                if (historyCache.size>=6) historyCache.delete(historyCache.keys().next().value);
                const slices=days.map(day=>aggregate([day],filters));
                const stats=slices.map((slice,i)=>networkStats([days[i]],slice,0,filters.some(Boolean)));
                historyCache.set(id,{slices,stats});
            }
            return historyCache.get(id);
        }
        function swatch(color) {
            if (!shades.has(color)) {
                const el=document.createElement('span');
                el.hidden=true;
                el.style.color=color;
                space.append(el);
                shades.set(color,el);
            }
            return shades.get(color);
        }
        function comparable(stats,k) {
            if (!stats || !valid(stats.metrics[k])) return null;
            const key=k==='cache'?'tokens':k;
            if (stats.coverage[key]!==undefined && stats.coverage[key]!==stats.days) return null;
            if (k==='cost' && stats.metrics.tokens>0 && stats.pricedShare!==1) return null;
            return stats.metrics[k];
        }
        function normalise(value,stats,k) {
            if (!valid(value)) return null;
            return baseline && current.days!==baseline.days && ['tokens','cost','hours','turns'].includes(k)
                ? value/stats.days : value;
        }
        function change(k,stats=current) {
            return networkDelta(normalise(comparable(stats,k),stats,k),normalise(comparable(baseline,k),baseline,k));
        }
        function signed(v,k) {
            if (v===null) return '—';
            return (v>0?'+':v<0?'−':'')+format(Math.abs(v),k);
        }
        function deltaText(d,k) {
            if (d.status==='missing') return copy('networkCoverage');
            if (d.status==='same') return copy('networkSame');
            if (difference==='relative' && d.status!=='new') return signed(d.relative,'cache');
            const value=k==='cache' ? (d.absolute>0?'+':'−')+number.format(100*Math.abs(d.absolute))+' pp' : signed(d.absolute,k);
            return d.status==='new' ? copy('networkNew')+' '+value : value;
        }
        function referenceStats(dim) {
            return networkStats(reference,aggregate(reference,filters),dim,filters.some(Boolean));
        }
        // Keep the project atlas and two-ended model routing of the token
        // scene. Only the weights and the scale of the selected lens change.
        function workSelection(span) {
            if (chart && view!=='project' || reference || !['hours','turns'].includes(metric)) return null;
            return work.select(span,metric,filters);
        }
        // Project and model filters remove entire pairs. Role and token type
        // narrow a pair, so cache its own reference for the current time range.
        const sliceProfiles=new Map();
        function filterProfile(mode,mix,role,source) {
            const matches=({keys})=>matchesFilter(role,keys[3]) && (!mix || keys[2]===mix);
            if (whole) return projectProfile([{records:source.records.filter(matches)}]).pairPeaks;
            const key=JSON.stringify([mode,mix,role]);
            if (!sliceProfiles.has(key)) {
                if (sliceProfiles.size>=8) sliceProfiles.delete(sliceProfiles.keys().next().value);
                const profile=projectProfile(period,day=>
                    (mode==='tokens' ? day.records : work.records(day,mode)).filter(matches));
                sliceProfiles.set(key,profile.pairPeaks);
            }
            return sliceProfiles.get(key);
        }
        function routePlan(source,scope,mode,span) {
            // Every view uses the same territories. Bound each slice by its
            // own period reference and by the unfiltered route's prefix.
            const profile=whole ? projectProfile([source]) : periodProfiles[mode];
            const subset=filters[3] || mode==='tokens' && filters[2] ? scope.records : null;
            const plan=modelPlan(source.records,filters[1],0,subset,atlasProfile.pairs,profile.pairPeaks);
            plan.nodes=Array.from(scope.groups[0],([key,value])=>({key,value})).sort((a,b)=>a.key.localeCompare(b.key));
            const split=[];
            if (subset) {
                const mix=mode==='tokens' ? filters[2] : null, role=filters[3];
                plan.slicePeaks=filterProfile(mode,mix,role,source);
                if (mix && role) {
                    plan.limits=[[mix,null],[null,role]].map(([type,agent])=>{
                        const parent=source.records.filter(({keys})=>matchesFilter(agent,keys[3]) && (!type || type===keys[2]));
                        return modelPlan(parent,null,0,null,null,filterProfile(mode,type,agent,source));
                    });
                }
            }
            if (mode==='tokens' && filters[2]==='reasoning') {
                plan.efforts=new Map();
                plan.effortScale=periodProfiles.effortScale;
                for (const model of scope.groups[1].keys()) {
                    const selection=[filters[0],model,'reasoning',filters[3]];
                    const measured=scope.groups[1].size===1 ? scope : aggregate(span,selection);
                    const levels=new Map(), byProject=new Map();
                    modelReasoning(span,selection,measured,data.source,levels);
                    for (const [level,projects] of levels) for (const [project,n] of projects) {
                        if (!byProject.has(project)) byProject.set(project,new Map());
                        byProject.get(project).set(level,n);
                        split.push([project,model,level,n]);
                    }
                    plan.efforts.set(model,byProject);
                }
            }
            plan.signature=JSON.stringify([mode,plan.signature,plan.nodes,split,plan.effortScale,
                plan.limits?.map(limit=>limit.signature),plan.slicePeaks && [...plan.slicePeaks].map(([key,row])=>[key,[...row]])]);
            plan.focus=primary;
            // Do not round the volume per line up to the next tick on a chart.
            // The route's connected mesh is its budget. The smallest possible
            // reading remains a single token, one task or one millisecond.
            return {plan,peaks:profile.peaks,unit:mode==='hours' ? 1/3600000 : 1};
        }
        function workScene(span,scope) {
            const reference=filters[0] || filters[1] || filters[3] ? work.select(span,metric,none) : scope;
            const {plan,peaks,unit}=routePlan(reference,scope,metric,span);
            const ceiling=whole ? current.metrics[metric] : peakReading;
            const items=Array.from(scope.groups[primary],([key,value])=>({
                key,value,swatch:swatch(clusterColor(key)),
                activate:()=>choose(primary,key),label:shortLabel(primary,key)+' · '+format(value,metric)
            }));
            return {items,total:scope.total,mode:metric,ordinary:true,work:scope,peaks,ceiling,primary,
                options:{unit,projectMap:atlasProfile.weights,plan,focusKey:null,anchorKey:'all',
                    intensity:routeScale(scope.total,ceiling),zoom:zoomLevel,keepPivot}};
        }
        function clusterColor(key) {
            if (layer>=2 && filters[layer] && single(filters[layer])) return hue(layer,filters[layer]);
            return hue(primary,key);
        }
        function projectScene(nodes,focus,unit,stats=current,scope=filtered,distribution=comparison,span=visibleDays(),activity=selectedWork) {
            if (activity) return workScene(span,activity);
            // The chart is always the recorded token breakdown. Other modes never allocate global time to a project.
            const asChart=chart && view==='brain';
            const ordinary=asChart || metric==='tokens' && !baseline;
            const mode=asChart?'tokens':metric;
            const volume=ordinary ? distribution.tokens : stats.metrics[mode];
            const global=globalModes.has(mode);
            const items=[];
            let total=0, lineUnit=unit;
            const add=(key,value,name,color,handler,k=mode)=>{
                if (!valid(value) || !value) return;
                items.push({key,value,swatch:swatch(color),activate:handler,readout:format(value,k),label:name+' · '+format(value,k)});
                total+=value;
            };
            const details=()=>panel('details');
            if (!ordinary && baseline) {
                if (mode==='tokens' || mode==='cost') {
                    const d=change(mode,stats);
                    if (d.status!=='missing') {
                        const a=stats.groups[mode], b=baseline.groups[mode];
                        for (const key of new Set([...a.keys(),...b.keys()])) {
                            const delta=networkDelta(normalise(a.get(key)??0,stats,mode),normalise(b.get(key)??0,baseline,mode));
                            if (delta.absolute) {
                                const name=shortLabel(layer,key)+' '+deltaText(delta,mode);
                                const description=deltaText(delta,mode);
                                const readout=delta.status==='new' && compactScene.matches ? signed(delta.absolute,mode) : description;
                                items.push({key,value:Math.abs(delta.absolute),swatch:swatch(deltaColors[delta.status]),
                                    activate:()=>choose(layer,key),readout,description,label:name});
                                total+=Math.abs(delta.absolute);
                            }
                        }
                    }
                } else {
                    const delta=change(mode,stats);
                    if (delta.absolute) {
                        total=Math.abs(delta.absolute);
                        const name=titleFor(mode)+' · '+deltaText(delta,mode);
                        items.push({key:'all',value:total,swatch:swatch(deltaColors[delta.status]),activate:details,label:name});
                    }
                }
            } else if (!ordinary && mode==='cache') {
                const share=stats.metrics.cache;
                if (valid(share)) {
                    add('cacheRead',share,copy('cacheRead'),hue(2,'cacheRead'),()=>choose(2,'cacheRead'));
                    add('nonCache',1-share,copy('networkMix'),'var(--lagoon)',details);
                }
            } else if (!ordinary && mode==='cost') {
                for (const [key,value] of stats.groups.cost)
                    add(key,value,shortLabel(layer,key),hue(layer,key),()=>choose(layer,key));
            } else if (!ordinary && global) {
                add('all',volume,titleFor(mode),'var(--iris)',details);
            }
            if (ordinary) {
                total=volume||0;
                for (const node of nodes) items.push({...node,label:shortLabel(layer,node.key)+' · '+format(node.value)});
            } else if (mode!=='tokens') {
                const max=Math.max(.000001,peakReading,total,mode==='cache'?1:0);
                lineUnit=pathUnit(max,mode==='turns',pathBudget());
            }
            const amplitude=ordinary ? scope.tokens : baseline ? total : volume;
            const intensity=amplitude>0 ? Math.min(1,Math.sqrt(amplitude/Math.max(.000001,peakReading||0))) : 0;
            const directions=new Map();
            if (!baseline && ((ordinary && layer===2)||mode==='cache')) {
                for (const key of ['freshInput','cacheRead']) directions.set(key,-1);
                for (const key of ['output','cacheWrite']) directions.set(key,1);
            }
            const active=ordinary ? focus ?? (nodes.some(n=>n.key===zoomPreview) ? zoomPreview : null) : null;
            const clustered=ordinary && !asChart;
            let projectMap=clustered ? atlasProfile.weights : null;
            if (!clustered && layer<2 && ['tokens','cost'].includes(mode)) {
                projectMap=layer===0 ? atlasProfile.weights : (modelWeights ??= projectProfile(days,undefined,1).weights);
            }
            let plan, spatial, peaks;
            if (clustered) {
                const reference=filters.some(Boolean) ? aggregate(span,none) : scope;
                ({plan,peaks,unit:lineUnit}=routePlan(reference,scope,'tokens',span));
                spatial=Array.from(scope.groups[primary],([key,value])=>({
                    key,value,swatch:swatch(clusterColor(key)),activate:()=>choose(primary,key)
                }));
            }
            if (projectMap && !clustered) peaks=new Map(items.map(item=>[item.key,item.value]));
            return {items,total,mode,ordinary,peaks,spatial,primary:clustered ? primary : layer,
                options:{unit:lineUnit,projectMap,plan,focusKey:active,zoom:zoomLevel,keepPivot,
                anchorKey:global?'all':active ?? focus ?? filters.find(Boolean) ?? null,intensity,directions,compare:!!baseline&&!asChart}};
        }
        function loadScene(scene,sweep=false) {
            const nodes=(scene.spatial ?? scene.items).slice().sort((a,b)=>a.key.localeCompare(b.key));
            if (scene.options.plan?.efforts) scene.options.effortSwatch=(model,level)=>swatch(effortColor(level,hue(1,model)));
            if (scene.peaks) {
                const options=scene.options;
                options.baseUnit ??= options.unit;
                options.unit=brain.projectUnit(options.projectMap,scene.peaks,options.baseUnit,options.plan);
            }
            if (scene.spatial) {
                const total=sum(scene.options.plan.nodes.map(node=>node.value));
                return brain.load(nodes,total,{...scene.options,focusKey:null,anchorKey:'all',sweep});
            }
            return brain.load(nodes,scene.total,{...scene.options,sweep});
        }
        function prepareSegment(segment) {
            const next=period[segment+1];
            if (!next || !brain || !motion() || !['brain','tools'].includes(view)) return;
            const index=(next.stamp-first)/dayMs;
            if (view==='tools') {
                loadScene(toolScene(toolActivity([toolHistory[index]],inspectedTool)),true);
                playback.primed=true;
                return;
            }
            const scope=perDay[index];
            const dist=filters[layer] ? aggregate([next],noOwn()) : scope;
            const stats=layer===0 ? dailyStats[index] : networkStats([next],scope,layer,filters.some(Boolean));
            const nodes=[];
            for (const [key,value] of dist.groups[layer]) {
                if (value>0) nodes.push({key,value,swatch:swatch(hue(layer,key)),activate:()=>choose(layer,key)});
            }
            const destination=projectScene(nodes,single(filters[layer]),pathUnit(periodVolume,true,pathBudget()),stats,scope,dist,[next],workSelection([next]));
            loadScene(destination,true);
            playback.primed=true;
        }
        function updateLegend(counts) {
            const {mode,options:{unit,focusKey,plan}}=projection;
            const count=focusKey && !plan?.nodes ? counts.get(focusKey)||0 : sum([...counts.values()]);
            const mean=plan?.nodes && count ? sum(plan.nodes.map(node=>node.value))/count : unit;
            const scale=mode==='cache'?percent.format(mean):new Intl.NumberFormat(locale,{maximumSignificantDigits:3,notation:'compact'}).format(mean);
            const label=number.format(count)+' '+copy('volumeKey').toLowerCase();
            text(get('[data-scale]'),!count ? label : label+' · ≈ '+scale+' '+(mode==='cost'?'USD':titleFor(mode).toLowerCase())+' '+copy('networkUnit'));
        }
        const analysisResult=get('[data-result]');
        const primaryReading=button('','primary'), otherReading=button('','nonCache');
        analysisResult.append(primaryReading,otherReading);
        primaryReading.addEventListener('click',()=>{
            if (!baseline && metric==='cache' && valid(current.metrics.cache)) choose(2,'cacheRead');
            else panel('details');
        });
        otherReading.addEventListener('click',()=>panel('details'));
        function renderAnalysis(span) {
            const scoped=filters.some(Boolean);
            current=networkStats(span,filtered,layer,scoped);
            baseline=reference ? referenceStats(layer) : null;
            selectedWork=workSelection(span);
            const active=!!baseline || metric!=='tokens';
            const bar=get('[data-analysis]');
            bar.hidden=!active || chart || view!=='brain';
            get('[data-end-compare]').hidden=!baseline;
            const link=get('[data-baseline]');
            const d=baseline ? change(metric) : null;
            const workFocus=selectedWork && (filters[0] || filters[1] || filters[3]);
            const qualifier=workFocus ? get('[data-selection-label] span').textContent : globalModes.has(metric) ? copy('allScope') : metric==='cost' ? copy('networkCostHint') : '';
            const amount=workFocus ? selectedWork.total : current.metrics[metric];
            const display=valid(amount) ? (workFocus ? workAmount(amount,metric,selectedWork.partial) : scopedAmount(amount,metric)) :
                metric==='efficiency' && scoped ? copy('networkNoRatio') : copy('networkGap');
            text(link,baseline ? dateSpan(reference)+' → '+dateSpan(span) : titleFor(metric));
            const suffix=baseline && current.days!==baseline.days && !['cache','efficiency'].includes(metric)?' · '+copy('networkDayRate'):'';
            const split=!baseline && metric==='cache' && valid(amount);
            const reading=baseline ? deltaText(d,metric)+suffix+(globalModes.has(metric) && scoped ? ' · '+copy('allScope') : '') :
                display+(qualifier?' · '+qualifier:'');
            mobile?.setReading({
                value:baseline ? deltaText(d,metric)+suffix : display,
                unit:titleFor(metric),
                scope:[...new Set([demoAssembly ? 'Demo' : '',baseline ? 'Period comparison' :
                    scoped && !globalModes.has(metric) || workFocus ? 'Selection' : 'All projects',qualifier].filter(Boolean))].join(' · '),
            });
            text(primaryReading,split ? copy('shortRead')+' '+display : reading);
            primaryReading.style.color=d ? deltaColors[d.status] : split ? hue(2,'cacheRead') : 'var(--ink)';
            primaryReading.setAttribute('aria-label',(split ? copy('cacheRead') : titleFor(metric))+' · '+reading);
            if (split) primaryReading.setAttribute('aria-pressed',String(filters[2]==='cacheRead'));
            else primaryReading.removeAttribute('aria-pressed');
            if (!split && document.activeElement===otherReading) primaryReading.focus({preventScroll:true});
            otherReading.hidden=!split;
            if (split) text(otherReading,copy('networkMix')+' '+format(1-amount,'cache'));
            link.hidden=split;
            link.title=copy('modeMenu');
            bar.classList.toggle('is-comparing',!!baseline);
            space.classList.toggle('is-analytic',!chart && active);
            dialog.classList.toggle('has-analysis',!bar.hidden);
            space.dataset.depth=zoomLevel;
            get('[data-zoom="-1"]').disabled=zoomLevel===0;
            get('[data-zoom="1"]').disabled=zoomLevel>=3 || (!filtered.tokens && !active);
            const deeper=get('[data-zoom="1"]');
            text(deeper,zoomLevel===2?'↗':'+');
            const target=standalone && exploreTarget();
            const action=target ? 'Open '+copy(names[target.dim]).toLowerCase()+' details · '+label(target.dim,target.key) : 'Open details';
            deeper.setAttribute('aria-label',standalone ? action : ['Focus on a cluster','Explore connections','Open details','Open details'][zoomLevel]);
            for (const button of all('[data-zoom]')) button.title=button.getAttribute('aria-label');
            if (view!=='lens') return;
            for (const el of all('[data-mode]')) {
                const k=el.dataset.mode;
                el.setAttribute('aria-pressed',String(k===metric));
                el.disabled=k==='cost'&&!priceAvailable || k==='efficiency'&&!valid(current.metrics[k]);
                text(el.querySelector('strong'),scopedAmount(current.metrics[k],k));
            }
            text(get('[data-mode-caption]'),get('[data-hours-scope]').textContent+(scoped?' '+copy('networkNoRatio'):''));
            get('[data-previous]').disabled=span[0].stamp-span.length*dayMs<first;
            get('[data-stop-compare]').hidden=!reference;
        }
        let detailHover=null, detailFocus=null, detailArmed=null, detailReturn=null;
        let detailExpanded=false, previewProjection=null, previewFocus=null;
        function applyDetailPreview() {
            if (view!=='details' || !brain || !projection) return;
            const requested=(detailArmed || detailHover || detailFocus)?.keys?.[layer];
            const active=projection.options.focusKey;
            const focus=requested && projection.items.some(item=>item.key===requested) ? requested : active;
            if (previewProjection===projection && previewFocus===focus) return;
            previewProjection=projection;
            previewFocus=focus;
            // Keep the measured nodes, amounts and camera. Only the focus changes.
            loadScene({...projection,options:{...projection.options,
                anchorKey:projection.options.anchorKey ?? '',focusKey:focus}});
        }
        function detailPreview(row=null) {
            detailArmed=row;
            const prompt=get('[data-route-preview]');
            prompt.hidden=!row;
            if (row) text(get('[data-route-name]'),row.name+' · '+row.value);
            for (const el of all('[data-detail-row]')) el.setAttribute('aria-pressed',String(row?.id===el.dataset.detailRow));
            applyDetailPreview();
        }
        function clearDetailPreview(restoreFocus=false) {
            if (!detailArmed && !detailHover && !detailFocus) return false;
            const id=detailArmed?.id;
            const previewHadFocus=get('[data-route-preview]').contains(document.activeElement);
            detailHover=detailFocus=null;
            detailPreview();
            if (id && view==='details' && (previewHadFocus || restoreFocus)) {
                all('[data-detail-row]').find(el=>el.dataset.detailRow===id)?.focus({preventScroll:true});
            }
            return true;
        }
        function followDetailRoute(row) {
            if (!row) return;
            const dates=get('[data-dates]');
            keepPivot=false;
            detailReturn={id:row.id, top:get('[data-details]').scrollTop, filters:[...filters],
                expanded:detailExpanded, selected, whole, period, windowStart, windowEnd, reference, difference,
                layer, zoomLevel, parentLayer, series, metric, chart,chartOrigin,chartOpener,panelOpener,trail:panelTrail.slice(),tableTop:chartScroll,
                windowPreset,trendMode,rangeHint:dates.title,preset:all('[data-range]').find(el=>el.getAttribute('aria-pressed')==='true')?.dataset.range,
                rangeName:dates.textContent, rangePressed:dates.getAttribute('aria-pressed')};
            clearDetailPreview();
            if (row.dimension!==undefined) {
                filters[row.dimension]=row.key;
                layer=row.dimension;
                zoomLevel=1;
            } else {
                filters.splice(0,filters.length,...filters.map((_,index)=>row.keys[index]??null));
                layer=2;
                zoomLevel=2;
            }
            parentLayer=null;
            get('[data-detail-return]').hidden=false;
            get('[data-panel="details"]').hidden=true;
            panel('brain',true);
            refresh();
            get('[data-detail-return]').focus({preventScroll:true});
        }
        function returnToDetailRoute() {
            if (!detailReturn) return false;
            const {id, top, expanded, trendMode:savedGraph, filters:savedFilters, preset, rangeName, rangePressed, rangeHint}=detailReturn;
            ({selected,whole,period,windowStart,windowEnd,reference,difference,layer,zoomLevel,parentLayer,
                series,metric,windowPreset,chart,chartOrigin,chartOpener}=detailReturn);
            const {trail,tableTop,panelOpener:opener}=detailReturn;
            filters.splice(0,filters.length,...savedFilters);
            detailExpanded=expanded;
            detailReturn=null;
            get('[data-detail-return]').hidden=true;
            get('[data-panel="details"]').hidden=false;
            const dates=get('[data-dates]');
            toggle('range',preset);
            toggle('metric',metric);
            text(dates,rangeName);
            dates.title=rangeHint;
            setGraph(savedGraph);
            if (rangePressed!==null) dates.setAttribute('aria-pressed',rangePressed);
            if (chart) {
                space.classList.toggle('inspects-roles',layer===3);
                text(get('[data-list-title]'),rails[layer].firstElementChild.textContent.replace('↗','').trim());
            }
            panel('details');
            panelTrail.splice(0,panelTrail.length,...trail);
            panelOpener=opener;
            chartScroll=tableTop;
            refresh();
            requestAnimationFrame(()=>{
                if (view!=='details') return;
                const pane=get('[data-details]');
                pane.scrollTop=top;
                all('[data-detail-row]').find(el=>el.dataset.detailRow===id)?.focus({preventScroll:true});
            });
            return true;
        }
        function resetDetailRoute() {
            detailReturn=null;
            detailExpanded=false;
            get('[data-detail-return]').hidden=true;
            get('[data-panel="details"]').hidden=false;
            clearDetailPreview();
            updateDetailDisclosure();
        }
        function updateDetailDisclosure() {
            get('[data-detail-toggle]').setAttribute('aria-expanded',String(detailExpanded));
            get('[data-detail-expand]').hidden=detailExpanded;
            get('[data-detail-collapse]').hidden=!detailExpanded;
            get('[data-more-differences]').hidden=!detailExpanded;
        }
        bind('detail-toggle',()=>{
            detailExpanded=!detailExpanded;
            updateDetailDisclosure();
        });
        bind('route-apply',()=>followDetailRoute(detailArmed));
        bind('route-cancel',()=>clearDetailPreview(true));
        bind('detail-return',returnToDetailRoute);
        function renderConnections() {
            const grouped=filters.flatMap((selection,i)=>selectionKeys(selection).map(key=>shortLabel(i,key)));
            const title=grouped.join(' · ') || copy('allScope');
            text(get('[data-selection-title]'),filtered.roleGaps.size ? title+' · '+copy('filterRoleUnknown') : title);
            const holder=get('[data-paths]');
            const focused=zoomLevel>=2 && branch.some(([dim])=>!filters[dim]);
            const route=get('[data-depth-route]');
            route.hidden=!focused;
            if (focused) text(route,branch.map(([dim,key])=>shortLabel(dim,key)).join(' → '));
            const paths=new Map();
            for (const {keys,value} of filtered.records) {
                if (focused && !branch.every(([dim,key])=>keys[dim]===key)) continue;
                const id=JSON.stringify(keys);
                if (!paths.has(id)) paths.set(id,{id:'route:'+id,keys,amount:0});
                paths.get(id).amount+=value;
            }
            const sorted=[...paths.values()].sort((a,b)=>b.amount-a.amount || a.id.localeCompare(b.id));
            const rows=sorted.slice(0,4).map(row=>({...row,selectable:true,
                name:[0,1,3,2].filter(i=>row.keys[i]).map(i=>shortLabel(i,row.keys[i])).join(' → '),
                value:scopedAmount(row.amount)}));
            syncRows(holder,rows);
            get('[data-no-paths]').hidden=!!rows.length;
            for (const el of all('[data-extra]')) text(el,format(current.metrics[el.dataset.extra],el.dataset.extra));
            get('[data-no-ratio]').hidden=valid(current.metrics.efficiency);
            get('[data-scale]').hidden=!brain;
            for (const el of all('[data-comparison]')) el.hidden=!baseline;
            if (!baseline) {
                if (detailArmed) detailPreview(rows.find(row=>row.id===detailArmed.id)??null);
                else applyDetailPreview();
                return;
            }
            const primary=change(metric);
            text(get('[data-detail-delta-title]'),copy('networkChange')+' · '+titleFor(metric));
            const delta=get('[data-detail-delta]');
            text(delta,primary.status==='same' ? deltaText(primary,metric)+' · '+format(0,metric) : deltaText(primary,metric));
            delta.style.color=deltaColors[primary.status];
            const reading=stats=>format(normalise(comparable(stats,metric),stats,metric),metric);
            text(get('[data-intervals]'),dateSpan(reference)+' · '+reading(baseline)+' → '+
                dateSpan(visibleDays())+' · '+reading(current)+(current.days!==baseline.days?' · '+copy('networkNormalised'):''));
            toggle('difference',difference);
            const measures=['tokens','cache','cost','hours','turns','efficiency'];
            syncRows(get('[data-deltas]'),measures.filter(k=>!get('[data-mode="'+k+'"]')?.hidden).map(k=>{
                const delta=change(k);
                return {name:titleFor(k)+(globalModes.has(k)?' · '+copy('allScope'):''),
                    value:deltaText(delta,k),color:deltaColors[delta.status],hint:format(normalise(baseline.metrics[k],baseline,k),k)+' → '+format(normalise(current.metrics[k],current,k),k)};
            }));
            const shifts=[];
            const comparison=aggregate(reference,filters);
            const complete=valid(comparable(current,'tokens')) && valid(comparable(baseline,'tokens'));
            if (complete) for (const dim of [0,1]) {
                const left=filtered.groups[dim], right=comparison.groups[dim];
                for (const key of new Set([...left.keys(),...right.keys()])) {
                    const delta=networkDelta(normalise(left.get(key)||0,current,'tokens'),normalise(right.get(key)||0,baseline,'tokens'));
                    if (!delta.absolute) continue;
                    shifts.push({id:'shift:'+dim+':'+key,dimension:dim,key,selectable:true,
                        name:copy(names[dim])+' · '+shortLabel(dim,key),value:deltaText(delta,'tokens'),
                        color:deltaColors[delta.status],order:Math.abs(delta.absolute)});
                }
            }
            shifts.sort((a,b)=>b.order-a.order || a.id.localeCompare(b.id));
            // Project the strongest measured compatible path through the scene's existing dimension.
            const compatible=new Map();
            if (shifts.length) {
                const shown=new Set(projection.items.map(item=>item.key));
                const wanted=new Set(shifts.map(row=>row.id));
                function measure({keys,value}) {
                    if (!shown.has(keys[layer])) return;
                    for (const dim of [0,1]) {
                        const id='shift:'+dim+':'+keys[dim];
                        if (!wanted.has(id)) continue;
                        const previous=compatible.get(id);
                        if (!previous || previous.value<value) compatible.set(id,{keys,value});
                    }
                }
                sorted.forEach(({keys,amount:value})=>measure({keys,value}));
                comparison.records.forEach(measure);
            }
            for (const row of shifts) row.keys=compatible.get(row.id)?.keys??[];
            syncRows(get('[data-shifts]'),shifts.slice(0,3));
            syncRows(get('[data-shifts-more]'),shifts.slice(3));
            get('[data-no-shifts]').hidden=!!shifts.length;
            text(get('[data-no-shifts]'),copy(complete?'networkSame':'networkCoverage'));
            updateDetailDisclosure();
            if (detailArmed) detailPreview([...rows,...shifts].find(row=>row.id===detailArmed.id)??null);
            else applyDetailPreview();
        }
        function syncRows(parent,rows) {
            while (parent.children.length<rows.length) {
                const el=parent.hasAttribute('data-deltas') ? document.createElement('div') : button('','');
                el.append(document.createElement('span'),document.createElement('strong'));
                parent.append(el);
            }
            [...parent.children].forEach((el,i)=>{
                const row=rows[i];
                el.hidden=!row;
                if (!row) return;
                text(el.firstChild,row.name);
                glideText(el.lastChild,row.value);
                el.lastChild.style.color=row.color||'var(--ink)';
                el.title=row.hint||row.name;
                if (!row.selectable) return;
                el.dataset.detailRow=row.id;
                el.setAttribute('aria-pressed',String(detailArmed?.id===row.id));
                el.onpointerenter=event=>{
                    if (event.pointerType==='touch') return;
                    detailHover=row;
                    applyDetailPreview();
                };
                el.onpointerleave=()=>{
                    if (detailHover?.id===row.id) detailHover=null;
                    applyDetailPreview();
                };
                el.onfocus=()=>{
                    detailFocus=row;
                    applyDetailPreview();
                };
                el.onblur=()=>{
                    if (detailFocus?.id===row.id) detailFocus=null;
                    applyDetailPreview();
                };
                el.onclick=()=>{
                    detailPreview(row);
                    const apply=get('[data-route-apply]');
                    apply.focus({preventScroll:true});
                    get('[data-route-preview]').scrollIntoView({block:'nearest',behavior:motion()?'smooth':'instant'});
                };
            });
        }
        function selectMetric(key) {
            stop();
            trendUnit=null;
            metric=key;
            toggle('metric',key);
            toggle('mode',key);
            if (view==='lens') panel('brain',true);
            refresh();
        }
        function setReference(span) {
            stop();
            showWindowNotice('');
            reference=span;
            if (view==='lens') panel('brain',true);
            else paint();
        }
        const toolsPane=get('[data-pane="tools"]');
        const toolRows=new Map();
        const providerTools=data.toolSources ?? (data.tools ? {[data.source ?? 'local']:data.tools} : {});
        const toolProviders=Object.keys(providerTools).filter(id=>Object.keys(providerTools[id].totals).length);
        const toolFamilyButtons=all('[data-tool-family]');
        const skillTools=new Set(['Read skill','List skills','Skill installations','Skill']);
        const familyOf=name=>name==='MCP' || name.startsWith('MCP · ') ? 'MCP' : skillTools.has(name) ? 'Skills' : '';
        let toolProvider=toolProviders[0], toolFamily='', inspectedTool=null, toolHistory, toolWindow;
        const toolFamilyName=()=>{
            const el=toolFamilyButtons.find(button=>button.dataset.toolFamily===toolFamily);
            return el?.getAttribute('aria-label') ?? el?.textContent.trim() ?? 'All tools';
        };
        const toolFocus=()=>inspectedTool ?? toolFamilyName();
        const toolKey=name=>'tool:'+name;
        const toolInk=()=>toolRows.get(inspectedTool)?.color ?? 'var(--iris)';
        const toolScope=get('[data-tool-scope]');
        function selectTool(name) {
            if (view!=='tools') return;
            stop();
            inspectedTool=inspectedTool===name ? null : name;
            syncToolWindow();
            paint();
        }
        function setToolFamily(id) {
            toolFamily=id;
            inspectedTool=null;
            brain?.traceRoute(null);
            const source=providerTools[toolProvider];
            let total=0;
            for (const [name,{el,family}] of toolRows) {
                el.hidden=!!id && id!==family;
                if (!el.hidden) total+=source.totals[name];
            }
            text(get('[data-tool-total]'),number.format(total));
            const prefix=data.source==='all' ? providerNames[toolProvider]+' · ' : '';
            text(get('[data-tool-total-label]') ?? get('.tool-head span'),prefix+toolFamilyName()+' · all time');
            get('[data-tools-wrapper]').hidden=!!id || !source.totals['Functions Exec'];
            toggle('tool-family',id);
            toolsPane.scrollTop=0;
        }
        function setToolProvider(id) {
            toolProvider=id;
            const source=providerTools[id];
            const combined=data.source==='all';
            const allCalls=Object.entries(source.totals).sort(([a,x],[b,y])=>y-x || a.localeCompare(b));
            const total=allCalls.reduce((n,[,count])=>n+count,0);
            text(get('[data-tool-summary] strong'),combined ? toolProviders.map(k=>providerNames[k]).join(' / ') : number.format(total));
            get('[data-tools-partial]').hidden=!source.partial;
            toggle('tool-provider',id);
            toolRows.clear();
            const list=get('[data-tool-list]');
            const families=new Set();
            list.replaceChildren();
            for (const [name,n] of allCalls) {
                const el=button('',name);
                const title=document.createElement('span'), count=document.createElement('b');
                const amount=document.createElement('strong');
                text(title,name);
                text(amount,number.format(n));
                const index=toolRows.size;
                const color='var(--'+palette[index%palette.length]+(index%12>=6?'-alt':'')+')';
                el.style.setProperty('--tool',color);
                el.append(title,count,amount);
                el.addEventListener('click',event=>{
                    selectTool(name);
                    if (event.detail && toolsPane.scrollTop>0) {
                        scrubber.focus({preventScroll:true});
                        toolsPane.scrollTo({top:0,behavior:motion()?'smooth':'instant'});
                    }
                });
                el.addEventListener('pointerenter',event=>{
                    if (event.pointerType==='mouse') brain?.traceRoute(toolKey(name));
                });
                el.addEventListener('pointerleave',()=>brain?.traceRoute(null));
                list.append(el);
                const family=familyOf(name);
                if (family) families.add(family);
                toolRows.set(name,{el,count,amount,color,family});
            }
            for (const el of toolFamilyButtons) el.hidden=!!el.dataset.toolFamily && !families.has(el.dataset.toolFamily);
            const picker=get('[data-tool-families]');
            if (picker) picker.hidden=!families.size;
            setToolFamily('');
        }
        if (toolsPane) {
            const summary=get('[data-tool-summary]');
            get('[data-panel="tools"]').hidden=summary.hidden=!toolProvider;
            get('[data-tool-missing]').hidden=!!toolProvider;
            if (toolProvider) {
                const picker=get('[data-tool-providers]');
                picker.hidden=toolProviders.length<2;
                for (const id of toolProviders) {
                    const el=button(providerNames[id] ?? 'Local',id);
                    el.dataset.toolProvider=id;
                    el.addEventListener('click',()=>{
                        if (id===toolProvider) return;
                        stop();
                        setToolProvider(id);
                        syncToolWindow();
                        paint();
                    });
                    picker.append(el);
                }
                setToolProvider(toolProvider);
                for (const el of toolFamilyButtons) {
                    el.addEventListener('click',()=>{
                        const id=el.dataset.toolFamily;
                        if (el.hidden || id===toolFamily) return;
                        stop();
                        setToolFamily(id);
                        syncToolWindow();
                        paint();
                    });
                }
                summary.addEventListener('click',()=>{
                    summary.focus({preventScroll:true});
                    panel('tools');
                });
                get('[data-tool-reset]').addEventListener('click',()=>{
                    const last=toolRows.get(inspectedTool);
                    selectTool(null);
                    last?.el.focus({preventScroll:true});
                });
                get('[data-tool-period]').addEventListener('click',()=>{
                    stop();
                    whole=!whole;
                    paint();
                });
            }
        }
        function syncToolWindow() {
            if (usingToolCounts()) {
                const {days:observed}=providerTools[toolProvider];
                toolHistory=days.map(day=>{
                    const counts=observed[iso(day.stamp)];
                    return toolFamily && counts ? Object.fromEntries(Object.entries(counts)
                        .filter(([name])=>toolRows.get(name)?.family===toolFamily)) : counts;
                });
                const start=(windowStart-first)/dayMs;
                toolWindow=toolActivity(toolHistory.slice(start,start+period.length),inspectedTool);
            }
            drawTrend();
            updateRibbon();
        }
        function toolScene(activity) {
            const {sums,total,count}=activity;
            const items=[];
            for (const [name,value] of sums) {
                const row=toolRows.get(name);
                if (!row) continue;
                items.push({key:toolKey(name),value,label:name+' · '+number.format(value),
                    swatch:swatch(row.color),activate:()=>selectTool(name)});
            }
            // Keep every tool's territory while a selection fades the others into the background.
            const focus=inspectedTool ? toolKey(inspectedTool) : null;
            const max=whole ? total : toolWindow.peak;
            return {items,total,mode:'tools',ordinary:false,options:{
                unit:pathUnit(max,false,pathBudget()),focusKey:focus,anchorKey:focus ?? 'all',
                zoom:focus && count ? 1 : 0,intensity:Math.sqrt(count/Math.max(1,max))
            }};
        }
        function renderTools() {
            const activity=whole ? toolWindow : toolActivity([toolHistory[(selected-first)/dayMs]],inspectedTool);
            const {sums,total,count}=activity;
            const scope=whole ? 'Period' : 'Day';
            text(toolScope,scope);
            text(get('[data-tool-period]'),whole ? 'Show day' : 'Show period');
            for (const [name,{el,count:cell,amount}] of toolRows) {
                const value=sums.get(name);
                text(cell,value ? number.format(value) : '—');
                el.style.setProperty('--share',value ? value/total : 0);
                el.setAttribute('aria-pressed',String(inspectedTool===name));
                el.setAttribute('aria-label',name+', '+scope+': '+(value || 'no calls recorded')+', all time: '+amount.textContent);
            }
            const focus=toolFocus();
            glideText(get('[data-tool-focus]'),focus);
            get('[data-tool-reset]').hidden=!inspectedTool;
            text(get('[data-tool-reading]'),count ? number.format(count)+(count===1?' call':' calls') : 'No calls recorded');
            text(get('[data-tool-calls]'),count ? number.format(count) : '—');
            text(get('[data-tool-share]'),count ? percentage.format(count/total) : '—');
            text(get('[data-tool-active]'),sums.size || '—');
            scrubber.setAttribute('aria-label',focus+' by day');
            return toolScene(activity);
        }

        function setupComparison() {
            const span=reference || visibleDays();
            for (const [name,day] of [['start',span[0]],['finish',span.at(-1)]]) {
                const input=referenceForm.elements[name];
                input.min=iso(first);
                input.max=iso(end);
                input.value=iso(day.stamp);
            }
            text(get('[data-compare-error]'),'');
        }
        referenceForm.addEventListener('submit',event=>{
            event.preventDefault();
            const from=epoch(referenceForm.elements.start.value),to=epoch(referenceForm.elements.finish.value);
            if (!(from>=first && to<=end && from<=to)) return text(get('[data-compare-error]'),copy('networkInvalid'));
            setReference(days.slice((from-first)/dayMs,(to-first)/dayMs+1));
        });
        bind('mode',selectMetric);
        bind('pin',()=>setReference(visibleDays()));
        bind('previous',()=>{
            const span=visibleDays(),offset=(span[0].stamp-first)/dayMs;
            if (offset>=span.length) setReference(days.slice(offset-span.length,offset));
        });
        bind('stop-compare',()=>setReference(null));
        bind('end-compare',()=>{setReference(null);get('[data-panel="lens"]').focus({preventScroll:true});});
        bind('baseline',()=>panel('lens'));
        bind('difference',value=>{difference=value;paint();});
        // A preview follows a measured parent → child intersection without committing a filter.
        function depthPath() {
            const path=get('[data-depth-path]');
            path.hidden=zoomLevel===0 || view!=='brain' || chart || !!selectedWork && zoomLevel===1 && filters.some(Boolean);
            zoomPreview=null;
            branch=[];
            if (filters.some(Array.isArray)) { path.hidden=true; return; }
            if (zoomLevel===0 || chart || metric!=='tokens' || baseline) {
                if (!path.hidden) {
                    get('[data-depth-up]').hidden=true;
                    const current=get('[data-depth-current]');
                    current.style.removeProperty('color');
                    current.removeAttribute('title');
                    text(current,titleFor(metric)+' · '+(zoomLevel===1?'Focus':'Detail'));
                }
                return;
            }
            const upper=parentLayer!==null && zoomLevel>=2 && layer!==parentLayer ? parentLayer : null;
            branch=networkBranch(filtered,filters,upper,layer);
            const parent=branch.find(([dim])=>dim===upper)?.[1];
            if (!filters[layer]) zoomPreview=branch.find(([dim])=>dim===layer)?.[1] ?? null;
            const up=get('[data-depth-up]');
            up.hidden=!parent;
            if (parent) glideText(up,shortLabel(upper,parent));
            const key=filters[layer] ?? zoomPreview;
            const current=get('[data-depth-current]');
            const label=key ? shortLabel(layer,key) : copy(names[layer]);
            glideText(current,label);
            current.title=copy(names[layer])+' · '+label;
            current.style.color=key ? hue(layer,key) : 'var(--muted)';
            // An explicit selection already has its own removable chip.
            path.hidden=path.hidden || (!parent && !!filters[layer]);
        }
        function exploreTarget() {
            if (baseline) return null;
            if (filters.some(Array.isArray)) return null;
            const dim=filters[1] && (layer===1 || !filters[0]) ? 1 : filters[0] ? 0 : primary;
            const key=filters[dim] || strongestKey((selectedWork ?? filtered).groups[dim]);
            return key ? {dim,key} : null;
        }
        function zoom(s) {
            stop();
            const n=Number(s);
            keepPivot=false;
            const from=zoomLevel, fromLayer=layer;
            zoomLevel=Math.min(3,Math.max(0,zoomLevel+n));
            const moveFocus=zoomLevel===0 && (document.activeElement===get('[data-zoom="-1"]') || document.activeElement?.closest('[data-depth-path]'));
            // Inside a cluster, reveal the next measured dimension without changing its filters.
            if (from===1 && zoomLevel===2 && metric==='tokens' && !baseline) {
                parentLayer=layer;
                const next=[1,3,0,2].find(i=>i!==layer && !filters[i] && filtered.groups[i]?.size);
                if (next!==undefined) layer=next;
            } else if (from>=2 && zoomLevel<2 && parentLayer!==null) {
                layer=parentLayer;
                parentLayer=null;
            }
            if (zoomLevel===3) return panel('details');
            if (layer!==fromLayer) updateRibbon();
            paint();
            if (moveFocus) (usable(get('[data-zoom="1"]')) ? get('[data-zoom="1"]') : cortex).focus({preventScroll:true});
        }
        bind('zoom',step=>{
            if (!standalone || Number(step)<0) return zoom(step);
            const target=exploreTarget();
            if (target) return openReport(target.dim,target.key,get('[data-zoom="1"]'));
            panel('details');
        });
        bind('depth-home',()=>zoom(-zoomLevel));
        bind('depth-up',()=>{
            zoom(-1);
            get('[data-depth-home]').focus({preventScroll:true});
        });

        const filterTrigger=get('[data-panel="filters"]');
        function placeFilter() {
            const focused=document.activeElement===filterTrigger;
            if (standalone || compactScene.matches) get('.usage-actions').prepend(filterTrigger);
            else get('[data-clear]').before(filterTrigger);
            if (focused) filterTrigger.focus({preventScroll:true});
        }
        placeFilter();
        if (!standalone) listen(compactScene,'change',placeFilter);
        const options=new Map();
        const pathOrder=[0,1,3,2].filter(dim=>dim<filters.length);
        const facetGrid=get('.usage-facets');
        const activeFilters=document.createElement('section');
        activeFilters.className='usage-active-filters';
        activeFilters.hidden=true;
        const activeTitle=document.createElement('h3');
        text(activeTitle,copy('filterActive'));
        const activeItems=document.createElement('div');
        activeFilters.append(activeTitle,activeItems);
        const multiHint=document.createElement('small');
        multiHint.className='usage-multi-hint';
        text(multiHint,'Select multiple projects, models or agent roles here, or Shift-click their labels in the network.');
        facetGrid.before(activeFilters,multiHint);
        const activeButtons=new Map();
        const filterId=(dim,key)=>dim+':'+key;
        const removeLabel=(dim,key)=>copy('filterRemove')+' '+label(dim,key)+' · '+copy(names[dim]);
        function activeButton(dim,key) {
            const item=button('',key);
            item.dataset.filterRemove=String(dim);
            const type=document.createElement('small'), name=document.createElement('span');
            text(type,copy(names[dim]));
            text(name,label(dim,key)+' ×');
            item.style.setProperty('--facet',hue(dim,key));
            item.setAttribute('aria-label',removeLabel(dim,key));
            item.append(type,name);
            item.addEventListener('click',()=>{
                const origin=view;
                removeFilter(dim,key);
                if (view!==origin) return;
                const next=activeItems.querySelector('[data-filter-remove="'+dim+'"]') ?? activeItems.firstElementChild;
                (usable(next) ? next : usable(filterTrigger) ? filterTrigger : get('.usage-sheet > .usage-bar [data-return]'))
                    .focus({preventScroll:true});
            });
            return item;
        }
        function updateOptions(span) {
            const current=new Set(), ordered=[];
            for (const dim of pathOrder) for (const key of selectionKeys(filters[dim])) {
                const id=filterId(dim,key);
                current.add(id);
                if (!activeButtons.has(id)) activeButtons.set(id,activeButton(dim,key));
                ordered.push(activeButtons.get(id));
            }
            for (const [id,item] of activeButtons) if (!current.has(id)) {
                item.remove();
                activeButtons.delete(id);
            }
            ordered.forEach((item,index)=>{
                if (item!==activeItems.children[index]) activeItems.insertBefore(item,activeItems.children[index] ?? null);
            });
            activeFilters.hidden=!ordered.length;
            for (const list of all('[data-options]')) {
                const dim=Number(list.dataset.options);
                if (dim>=keys.length) { list.parentElement.hidden=true; continue; }
                const activity=dim!==2 && selectedWork;
                const facet=activity ? work.select(span,metric,filters,dim) : aggregate(span,filters.map((v,i)=>i===dim?null:v));
                const values=facet.groups[dim];
                const partial=!activity && (facet.roleGaps.size || dim===3 && facet.records.some(record=>record.keys[3]==null));
                for (const key of dim===3 ? roleOrder : keys[dim]) {
                    const id=filterId(dim,key);
                    let el=options.get(id);
                    if (!el) {
                        el=button(label(dim,key),key);
                        el.style.setProperty('--facet',hue(dim,key));
                        el.addEventListener('click',()=>choose(dim,key,dim<2 || standalone && dim===3));
                        list.append(el);
                        options.set(id,el);
                    }
                    el.setAttribute('aria-pressed',String(!!filters[dim] && matchesFilter(filters[dim],key)));
                    el.classList.toggle('is-idle',!values.get(key));
                    const workReading=activity && facet.reading(dim,key);
                    el.title=workReading ? workAmount(workReading.value,metric,workReading.partial)+' '+titleFor(metric) :
                        partial && !values.get(key) ? copy('filterRoleUnknown') :
                        facet.measured || values.get(key) ? (partial?'≥ ':'')+number.format(values.get(key)||0)+' '+copy('tokens') : copy('empty');
                }
            }
        }
        let focusScroll=false;
        const crumbStrip=get('[data-crumbs]');
        const previousFilters=filters.map(()=>null), filterRecency=[];
        const crumbs=new Map(), crumbOrder=[];
        const moreFilters=button('');
        moreFilters.dataset.filterMore='';
        moreFilters.setAttribute('aria-controls','usage-filters');
        moreFilters.hidden=true;
        moreFilters.addEventListener('click',()=>panel(view==='filters'?'brain':'filters'));
        const currentCrumb=()=>crumbOrder.find(el=>!el.classList.contains('is-folded') && usable(el));
        const latestFilterKey=()=>crumbOrder[0]?.value;
        function focusFilterControl() {
            const next=currentCrumb() ?? (usable(moreFilters) ? moreFilters : filterTrigger);
            const fallback=view==='brain' ? (chart ? get('.usage-inspect [data-return]') : cortex) :
                get('.usage-sheet > .usage-bar [data-return]');
            (usable(next) ? next : fallback).focus({preventScroll:true});
        }
        function makeCrumb(dim,key) {
            const el=button(shortLabel(dim,key)+' ×',key);
            el.dataset.group=String(dim);
            el.title=copy(names[dim])+' · '+label(dim,key);
            el.setAttribute('aria-label',removeLabel(dim,key));
            el.style.setProperty('--accent',hue(dim,key));
            el.addEventListener('click',()=>{
                const origin=view;
                removeFilter(dim,key);
                if (view===origin) focusFilterControl();
            });
            return el;
        }
        crumbStrip.append(moreFilters);
        const removalActions=[recovery,get('.usage-summary-line')].map(host=>{
            const action=button('');
            action.dataset.removeLast='';
            action.hidden=true;
            action.addEventListener('click',()=>{
                const dim=filterRecency[0];
                if (dim===undefined) return;
                const origin=view;
                removeFilter(dim,latestFilterKey());
                if (view!==origin || usable(action)) return;
                if (chart && view==='brain') get('.usage-nav [data-return]').focus({preventScroll:true});
                else focusFilterControl();
            });
            host.append(action);
            return action;
        });

        function fitCrumbs() {
            if (!crumbOrder.length || !crumbStrip.clientWidth) {
                moreFilters.hidden=true;
                return;
            }
            const style=getComputedStyle(crumbStrip);
            const gap=parseFloat(style.columnGap)||0;
            const width=crumbStrip.clientWidth-(parseFloat(style.paddingLeft)||0)-(parseFloat(style.paddingRight)||0);
            const active=crumbOrder;
            const sizes=active.map(el=>el.getBoundingClientRect().width);
            let visibleCount=active.length;
            if (sum(sizes)+gap*(sizes.length-1)>width) {
                moreFilters.hidden=false;
                text(moreFilters,'+'+number.format(active.length));
                const budget=width-moreFilters.getBoundingClientRect().width;
                let used=0;
                visibleCount=0;
                for (const size of sizes) {
                    if (used+size+gap>budget) break;
                    used+=size+gap;
                    visibleCount++;
                }
            }
            const nextFocus=active.indexOf(document.activeElement);
            active.forEach((el,i)=>el.classList.toggle('is-folded',i>=visibleCount));
            const overflow=active.length-visibleCount;
            const overflowHadFocus=document.activeElement===moreFilters;
            moreFilters.hidden=!overflow;
            if (overflow) {
                text(moreFilters,'+'+number.format(overflow));
                moreFilters.setAttribute('aria-label',copy('filterShowAll')+' · '+number.format(active.length));
                if (nextFocus>=visibleCount && usable(moreFilters)) moreFilters.focus({preventScroll:true});
            } else if (overflowHadFocus) {
                focusFilterControl();
            }
        }
        observe(crumbStrip,fitCrumbs);
        document.fonts?.ready.then(fitCrumbs);

        function updateCrumbs() {
            let reordered=false;
            for (const dim of pathOrder) {
                const selection=filters[dim];
                if (previousFilters[dim]===selection) continue;
                const selected=selectionKeys(selection);
                for (const key of selectionKeys(previousFilters[dim])) if (!selected.includes(key)) {
                    const id=filterId(dim,key), el=crumbs.get(id);
                    crumbOrder.splice(crumbOrder.indexOf(el),1);
                    el.remove();
                    crumbs.delete(id);
                }
                for (const key of selected) {
                    const id=filterId(dim,key);
                    if (crumbs.has(id)) continue;
                    const el=makeCrumb(dim,key);
                    crumbs.set(id,el);
                    crumbOrder.unshift(el);
                }
                previousFilters[dim]=selection;
                reordered=true;
            }
            if (reordered) {
                filterRecency.splice(0,filterRecency.length,...new Set(crumbOrder.map(el=>Number(el.dataset.group))));
                const focused=document.activeElement;
                crumbOrder.forEach((el,index)=>{
                    if (el!==crumbStrip.children[index]) crumbStrip.insertBefore(el,crumbStrip.children[index] ?? moreFilters);
                });
                if (crumbOrder.includes(focused) && usable(focused)) focused.focus({preventScroll:true});
            }
            moreFilters.setAttribute('aria-expanded',String(view==='filters'));
            fitCrumbs();
        }
        function paint() {
            mobile?.sync();
            const span=visibleDays();
            context=aggregate(span,none);
            filtered=aggregate(span,filters);
            comparison=filters[layer] ? aggregate(span,noOwn()) : filtered;
            const filterCount=filters.flatMap(selectionKeys).length;
            const hasFocus=filterCount>0;
            if (standalone) get('.usage-close').hidden=view==='brain' && !chart;
            const badge=get('[data-filter-count]');
            badge.hidden=!hasFocus;
            text(badge,String(filterCount));
            filterTrigger.setAttribute('aria-label',filterTrigger.querySelector('span').textContent+(hasFocus?' · '+filterCount:''));
            get('[data-selection-label]').hidden=!hasFocus;
            get('[data-kpi-scope="tokens"]').hidden=hasFocus;
            for (const key of ['input','output']) text(get('[data-kpi-scope="'+key+'"]'),hasFocus?'Selection':'All projects');
            get('.usage-quantities').classList.toggle('has-filter',hasFocus);
            for (const key of ['hours','turns']) {
                const el=get('[data-metric="'+key+'"]');
                el.setAttribute('aria-description',get('[data-hours-scope]').textContent);
            }
            dialog.style.setProperty('--ink',usingToolCounts() ? toolInk() : colorFor());
            for (const el of all('[data-panel]')) el.setAttribute('aria-expanded',String(view===el.dataset.panel));
            renderAnalysis(span);
            depthPath();
            const origin=copy(whole?'macRange':'macDay');
            const caption=view!=='brain' ? get('[data-caption]').textContent : chart ? get('[data-list-title]').textContent : origin+' · '+titleFor(metric);
            const demo=get('#usage-title')?.textContent.endsWith(' · Demo');
            glideText(get('[data-location]'),demo && !caption.startsWith('Demo · ') ? 'Demo · '+caption : caption);
            const shareLabel=whole ? copy('shareOne') : share.querySelector('span').textContent;
            share.disabled=whole;
            share.title=shareLabel;
            share.setAttribute('aria-label',shareLabel);
            if (view==='filters') updateOptions(span);
            get('[data-clear]').hidden=!hasFocus;
            const roleUnknown=!!filtered.roleGaps.size && !filtered.tokens;
            const amount=selectedWork ? selectedWork.total : current.metrics[metric];
            const noData=baseline ? change(metric).status==='missing' : !valid(amount) || metric==='tokens' && roleUnknown;
            const quiet=baseline ? noData : !amount;
            space.classList.toggle('is-empty',quiet);
            const recover=!baseline && hasFocus && (metric==='tokens' && !filtered.tokens || selectedWork && quiet);
            const boundary=whole ? windowStart : selected;
            lastActive=recover && !selectedWork ? days[perDay.findLastIndex((day,i)=>day.tokens>0 && days[i].stamp<boundary)]?.stamp : undefined;
            recovery.hidden=!quiet || chart || view!=='brain' || !!baseline && !noData;
            const emptyWork=selectedWork?.partial && valid(amount) ? '≥ '+format(0,metric)+' '+metricName(metric) : null;
            text(get('[data-notice]'),!quiet?'':roleUnknown && !selectedWork?copy('filterRoleUnknown'):noData?copy(baseline?'networkCoverage':'noTime'):metric==='tokens'&&hasFocus?copy('noMatch'):emptyWork ?? format(0,metric)+' '+metricName(metric));
            for (const action of all('[data-last-active]')) {
                action.hidden=lastActive==null;
                if (lastActive!=null) text(action,copy('filterPreviousActive')+' · '+shortDate.format(lastActive)+' ↗');
            }
            get('.usage-scope').classList.toggle('has-focus',hasFocus);
            updateCrumbs();
            const last=filterRecency[0];
            for (const action of removalActions) {
                action.hidden=!recover || last===undefined;
                if (!action.hidden) {
                    text(action,copy('filterRemove')+' '+label(last,latestFilterKey()));
                    action.setAttribute('aria-label',removeLabel(last,latestFilterKey()));
                }
            }
            glideText(get('[data-date]'),whole ? dateSpan(period) : fullDate.format(selected));
            get('[data-panel="year"]').setAttribute('aria-label',get('[data-date]').textContent+' · '+copy('calendar'));
            updateNumbers(span,roleUnknown);
            for (const el of all('[data-day-step]')) el.disabled=view!=='year' && !whole && selected===(el.dataset.dayStep==='1' ? windowEnd : windowStart);
            get('[data-entire]').setAttribute('aria-pressed',String(whole));
            text(get('[data-entire]'),copy(whole?'backDay':'rangeChoice'));
            inspect();
            if (view==='brain') updateOrbits();
            if (view==='details') renderConnections();
            if (view==='project') renderReport(span);
            updateCursor();
        }
        function refreshAfterRemoval() {
            if (view==='details') clearDetailPreview();
            // The inspected entity is the report's identity. Removing it exits
            // that report through Back, without restoring a discarded filter.
            if (view==='project' && !single(filters[reportRoute?.dim])) {
                refresh(false);
                panel('brain');
                return;
            }
            refresh();
        }
        function removeFilter(dim,key) {
            if (!filters[dim]) return;
            stop();
            const remaining=key ? selectionKeys(filters[dim]).filter(item=>item!==key) : [];
            filters[dim]=remaining.length>1 ? remaining : remaining[0] ?? null;
            if (!chart && dim===2 && layer===2 && filters[1]) layer=1;
            if (!chart && dim===1 && !filters[1] && layer===1) layer=0;
            if (!chart && dim===0 && !filters[0] && filters[1] && layer===0) layer=1;
            if (!filters.some(Boolean)) {
                zoomLevel=0;
                parentLayer=null;
                if (!chart) layer=primary;
            }
            keepPivot=true;
            focusScroll=false;
            refreshAfterRemoval();
        }
        function choose(dim,key,extend=false) {
            if (!key) return;
            const multiple=extend && (dim<2 || standalone && dim===3);
            if (multiple && filters[dim]) {
                if (matchesFilter(filters[dim],key)) return removeFilter(dim,key);
                key=[...selectionKeys(filters[dim]),key];
            }
            const openRole=dim===3 && !multiple && chart && layer===3 && view==='brain';
            if (!openRole && filters[dim]===key) return removeFilter(dim);
            stop();
            clearRolePreview();
            parentLayer=null;
            keepPivot=false;
            filters[dim]=key;
            zoomLevel=filters.some(Boolean)?1:0;
            if (!chart) layer=filters[dim] ? dim : Math.max(0,filters.findIndex(Boolean));
            focusScroll=true;
            if (openRole) {
                // Commit the choice even if the row already carried this filter.
                chartOrigin=null;
                refresh(false);
                panel('brain',true);
                const pin=pins[3].get(key)?.el;
                if (usable(pin)) pin.focus({preventScroll:true});
                return;
            }
            refresh();
        }
        function refresh(repaint=true) {
            const seriesCache=history(filters);
            perDay=seriesCache.slices;
            dailyStats=seriesCache.stats;
            allReadings=dailyStats.map((stats,i)=>perDay[i].roleGaps.size && !globalModes.has(metric) ? null : stats.metrics[metric]);
            updateCalendar();
            syncToolWindow();
            if (repaint) paint();
        }

        const calendarPane=get('.usage-year'), calendarCanvas=scene.querySelector('canvas');
        const calendarFooter=document.createElement('div'), calendarReadout=document.createElement('output');
        const calendarHint=get('[data-year-hint]');
        calendarFooter.className='usage-calendar-footer';
        calendarReadout.id='usage-year-preview';
        calendarReadout.dataset.calendarPreview='';
        calendarReadout.setAttribute('aria-live','polite');
        calendarCanvas.setAttribute('aria-describedby',calendarReadout.id);
        calendarHint.before(calendarFooter);
        calendarFooter.append(calendarReadout,calendarHint);

        const calendarGhost=document.createElement('i');
        calendarGhost.className='usage-calendar-ghost';
        calendarGhost.setAttribute('aria-hidden','true');
        calendarGhost.hidden=true;
        get('.usage-trend-body').append(calendarGhost);

        const windowNotice=document.createElement('output');
        windowNotice.className='usage-window-notice';
        windowNotice.dataset.windowNotice='';
        windowNotice.hidden=true;
        get('[data-token-days]').after(windowNotice);

        const rangePrompt=document.createElement('div'), rangePromptText=document.createElement('p');
        const moveWindow=button(copy('calendarMove'),''), stayWindow=button(copy('calendarStay'),'');
        rangePrompt.className='usage-calendar-prompt';
        rangePrompt.dataset.rangePrompt='';
        rangePromptText.setAttribute('role','status');
        moveWindow.dataset.calendarConfirm='';
        stayWindow.dataset.calendarCancel='';
        rangePrompt.hidden=rangePrompt.inert=true;
        rangePrompt.append(rangePromptText,stayWindow,moveWindow);
        calendarFooter.append(rangePrompt);
        let calendarPreview=null, previewCell, calendarRoving, requestDay=null, restoreRangeFocus;
        let windowPreset='30', noticeTimer;
        const calendarFrame=get('[data-calendar-frame]');

        function clearWindowRequest(restoreFocus=false) {
            if (requestDay===null) return;
            requestDay=null;
            rangePrompt.hidden=rangePrompt.inert=true;
            if (restoreFocus && restoreRangeFocus?.isConnected && !restoreRangeFocus.closest('[hidden],[inert]'))
                restoreRangeFocus.focus({preventScroll:true});
            restoreRangeFocus=null;
        }

        function calendarPanel(previous,next,preview) {
            if (previous===next) return;
            clearWindowRequest();
            calendarPreview=next==='year' ? preview ?? (whole?windowEnd:selected) : null;
            if (next==='year') {
                updateCalendar();
                return;
            }
            if (previewCell) delete previewCell.dataset.preview;
            if (calendarRoving) calendarRoving.tabIndex=-1;
            previewCell=calendarRoving=null;
            calendarGhost.hidden=true;
            dialog.classList.remove('has-calendar-preview');
        }

        function focusCalendarPreview() {
            if (view!=='year') return;
            const target=depth ? calendarCanvas : cells.get(calendarPreview ?? selected);
            target?.focus({preventScroll:true});
        }

        function renderCalendarPreview(scroll=false) {
            if (view!=='year' || !visible()) return;
            const stamp=calendarPreview ?? selected;
            const outside=stamp<windowStart || stamp>windowEnd;
            const date=fullDate.format(stamp);
            text(calendarReadout,cells.get(stamp).title+(outside ? ' · '+copy('calendarOutside') : ''));
            text(get('[data-date]'),date);
            get('[data-panel="year"]').setAttribute('aria-label',date+' · '+copy('calendarPreview'));
            dialog.classList.add('has-calendar-preview');
            const cell=cells.get(stamp);
            if (previewCell && previewCell!==cell) delete previewCell.dataset.preview;
            previewCell=cell;
            cell.dataset.preview='';
            if (scroll) {
                if (lastSelection && lastSelection!==cell) lastSelection.tabIndex=-1;
                if (calendarRoving && calendarRoving!==cell) calendarRoving.tabIndex=-1;
                calendarRoving=cell;
                cell.tabIndex=0;
            }
            if (depth) redraw();
            else if (scroll) {
                const x=cell.parentElement.offsetLeft;
                if (x<calendarFrame.scrollLeft || x+cell.offsetWidth>calendarFrame.scrollLeft+calendarFrame.clientWidth) {
                    calendarFrame.scrollTo({left:x-calendarFrame.clientWidth*.55,behavior:'instant'});
                }
            }

            // Preview the same date on the existing axis without changing its committed window or playing cursor.
            const x=xAt((Math.max(windowStart,Math.min(windowEnd,stamp))-windowStart)/dayMs);
            calendarGhost.hidden=false;
            calendarGhost.style.setProperty('--preview-x',x/6.4+'%');
            calendarGhost.style.setProperty('--preview-y',arcY(x)/1.8+'%');
            calendarGhost.dataset.before=String(stamp<windowStart);
            calendarGhost.dataset.after=String(stamp>windowEnd);
            calendarGhost.dataset.gap=String(!valid(cell.reading));
        }

        function previewCalendar(stamp,scroll=false) {
            if (view!=='year' || stamp===null || !Number.isFinite(stamp) || requestDay!==null) return;
            const next=Math.max(first,Math.min(end,stamp));
            if (next===calendarPreview && !scroll) return;
            calendarPreview=next;
            renderCalendarPreview(scroll);
        }

        function showWindowRequest(stamp) {
            const spot=view==='year' ? calendarFooter : get('.usage-transport');
            restoreRangeFocus=document.activeElement;
            requestDay=stamp;
            text(rangePromptText,fullDate.format(stamp)+' · '+copy('calendarMoveQuestion'));
            spot.append(rangePrompt);
            rangePrompt.hidden=rangePrompt.inert=false;
            stayWindow.focus({preventScroll:true});
        }
        moveWindow.addEventListener('click',()=>{
            if (requestDay===null) return;
            const stamp=requestDay, fromCalendar=view==='year';
            clearWindowRequest();
            selectDay(stamp,true,true);
            if (fromCalendar) panel('brain',!panelTrail.length);
            else get('[data-dates]').focus({preventScroll:true});
        });
        stayWindow.addEventListener('click',()=>clearWindowRequest(true));

        const points=[], cells=new Map();
        const weekday=(new Date(first).getUTCDay()+6)%7;
        calendar.style.setProperty('--weeks',Math.ceil((days.length+weekday)/7));
        days.forEach(({stamp},i) => {
            const day=(weekday+i)%7, week=Math.floor((weekday+i)/7);
            if (!i || !day) {
                const col=document.createElement('div'), title=document.createElement('span');
                col.className='usage-week';
                title.className='usage-month';
                const sunday=Math.min(end,stamp+(6-day)*dayMs);
                if (new Date(sunday).getUTCDate()<=7 && end-sunday>=dayMs*7) title.textContent=monthName.format(sunday);
                col.append(title);
                calendar.append(col);
            }
            const col=calendar.lastElementChild;
            const cell=button('',iso(stamp));
            cell.style.gridRow=day+2;
            cell.tabIndex=-1;
            let touchStart;
            cell.addEventListener('pointerenter',event=>{
                if (event.pointerType==='mouse' && !event.buttons) previewCalendar(stamp);
            });
            cell.addEventListener('pointerdown',event=>{
                if (event.pointerType==='mouse') return;
                touchStart=calendarPreview;
                previewCalendar(stamp);
            });
            cell.addEventListener('pointercancel',()=>previewCalendar(touchStart ?? selected));
            cell.addEventListener('focus',()=>previewCalendar(stamp,true));
            cell.addEventListener('click',()=>chooseCalendarDay(stamp));
            col.append(cell);
            cells.set(stamp,cell);
            points.push({week,day,stamp,label:day===6 ? col.firstChild.textContent : ''});
        });
        function chooseCalendarDay(stamp) {
            if (view!=='year' || requestDay!==null) return;
            previewCalendar(stamp);
            if (selectDay(stamp)) panel('brain',!panelTrail.length);
        }
        const redraw=terrain(scene,points,chooseCalendarDay,()=>view==='year' ? calendarPreview ?? selected : whole ? null : selected,(grid,frame)=>{
            if (!brain || view!=='year' || !depth) return false;
            const box=space.getBoundingClientRect(), surface=scene.getBoundingClientRect();
            frame.origin[0]+=surface.left-box.left;
            frame.origin[1]+=surface.top-box.top;
            frame.w=box.width;
            frame.h=box.height;
            const ready=brain.year(grid,frame);
            dialog.classList.toggle('has-year-mesh',ready);
            return ready;
        },previewCalendar,()=>whole?windowEnd:selected,signal);
        function updateCalendar() {
            const tools=usingToolCounts();
            const readings=tools ? toolActivity(toolHistory,inspectedTool).values : allReadings;
            const mode=tools ? toolFocus()+' · calls' : metric;
            const max=Math.max(.000001,...readings.filter(valid));
            points.forEach((point,i) => {
                const n=point.tokens=readings[i];
                const cell=cells.get(point.stamp);
                const level=valid(n) ? Math.min(4,Math.ceil(Math.sqrt(n/max)*4)) : 'unknown';
                if (cell.reading!==n || cell.dataset.level!==String(level) || cell.mode!==mode) {
                    cell.reading=n;
                    cell.mode=mode;
                    cell.dataset.level=level;
                    const reading=tools ? toolFocus()+' · '+(valid(n) ? number.format(n)+(n===1?' call':' calls') : 'No calls recorded') :
                        valid(n) ? format(n,metric)+' '+metricName(metric) : copy('empty');
                    cell.title=fullDate.format(point.stamp)+' · '+reading;
                    cell.setAttribute('aria-label',cell.title);
                }
            });
            text(get('[data-coverage]'),readings.filter(valid).length+' / 365 '+(tools?'days with calls':copy('measured').toLowerCase()));
        }
        let ceiling, oldCurve, lastSelection;
        const trace=get('[data-trace]');
        let knots=[], cursorX, cursorFrame, cursorMoving=false;
        const graph=get('[data-graph]'), timeline=get('[data-trend]'), samples=get('[data-samples]');
        const combinedHours=get('[data-codex-hours]');
        function recordedTrendHours(days,source) {
            const field=source==='all' ? 'codexHours' : source==='claude' || source==='ollama' ? null : 'hours';
            return days.map(({row})=>{
                const hours=field===null ? null : row[field];
                return Number.isFinite(hours) && hours>=0 ? hours : null;
            });
        }
        const hoursReadings=recordedTrendHours(days,data.source);
        combinedHours.hidden=data.source!=='all' || !hoursReadings.some(valid);
        const trendHoursName=data.source==='all' ? 'Codex hours' : metricName('hours');
        let trendMode=true, trendUnit=null;
        const trendMetric=()=>trendUnit ?? metric;
        function trendReadings() {
            const key=trendMetric();
            if (key==='hours') return hoursReadings;
            if (rolePreview && !globalModes.has(key)) {
                const scoped=history(filters.map((v,i)=>i===3 ? rolePreview : v));
                return scoped.stats.map((stats,i)=>scoped.slices[i].roleGaps.size ? null : stats.metrics[key]);
            }
            return allReadings;
        }
        const trendName=()=>trendMetric()==='hours' ? trendHoursName : metricName(trendMetric());
        // All models has input/output totals instead of a time KPI. Preserve
        // access to the Codex-only series in Views without changing the lens.
        combinedHours.addEventListener('click',()=>{
            if (combinedHours.hidden) return;
            trendUnit=trendUnit===null ? 'hours' : null;
            panel('brain',true);
            drawTrend();
            updateTrendRibbon();
            updateCursor();
        });
        // The arc encodes time on x and volume in the markers, never in the height.
        const arcY=x=>113+168*(x/640)*(1-x/640);
        function updateArc(values,maximum) {
            const bands=['','','',''];
            values.forEach((v,i)=>{
                if (!valid(v)) return;
                const x=values.length===1 ? 320 : 640*i/(values.length-1);
                const weight=v===0 ? 0 : Math.max(1,Math.ceil(3*Math.sqrt(v/maximum)));
                bands[weight]+='M'+x.toFixed(2)+' '+arcY(x).toFixed(2)+'h.01';
            });
            bands.forEach((d,i)=>{
                if (!samples.children[i]) samples.append(svgTag('path'));
                const path=samples.children[i];
                if (path.getAttribute('d')!==d) path.setAttribute('d',d);
                path.style.strokeWidth=(values.length>80?1+i*.6:1.35+i*1.38)+'px';
            });
        }
        let settleGraph;
        function setGraph(value) {
            if (value!==trendMode && motion()) {
                timeline.classList.add('is-switching');
                clearTimeout(settleGraph);
                settleGraph=setTimeout(()=>timeline.classList.remove('is-switching'),460);
            }
            trendMode=value;
            timeline.classList.toggle('is-graph',value);
            get('.usage-transport').classList.toggle('has-graph',value);
            graph.setAttribute('aria-pressed',String(!value));
            if (value) scrubber.removeAttribute('aria-describedby');
            else scrubber.setAttribute('aria-describedby','usage-timeline-help');
        }
        graph.addEventListener('click',()=>{ setGraph(!trendMode); updateCursor(); });
        setGraph(true);
        const beacon=get('[data-beacon]'), rule=get('[data-trend-rule]');
        const timelineBody=scrubber.parentElement;
        const dayTag=button('','');
        dayTag.dataset.dayTag='';
        dayTag.dataset.timelineCompare='';
        const compareIcon=svgTag('svg'), comparePath=svgTag('path');
        compareIcon.setAttribute('viewBox','0 0 16 16');
        compareIcon.setAttribute('aria-hidden','true');
        comparePath.setAttribute('d','M2 5h11m-3-3 3 3-3 3M14 11H3m3-3-3 3 3 3');
        compareIcon.append(comparePath);
        const compareDates=document.createElement('span');
        dayTag.append(compareIcon,compareDates);
        get('[data-day-tag]').replaceWith(dayTag);
        dayTag.addEventListener('click',()=>{
            if (!whole && period) setReference([period[(selected-windowStart)/dayMs]]);
        });
        const referenceMarks=[0,1].map(()=>{
            const mark=document.createElement('i');
            mark.dataset.referenceDot='';
            mark.setAttribute('aria-hidden','true');
            mark.hidden=true;
            timelineBody.append(mark);
            return mark;
        });
        const fineScale=document.createElement('i');
        fineScale.dataset.timelineFine='';
        fineScale.setAttribute('aria-hidden','true');
        fineScale.hidden=true;
        timelineBody.append(fineScale);
        let timelineWidth=0;
        observe(timelineBody,entries=>{
            timelineWidth=entries[0].contentRect.width;
            if (period && readings && visible()) followCurve((selected-windowStart)/dayMs);
        });
        const xAt=index=>period.length===1 ? 320 : 640*index/(period.length-1);
        function positionCursor(x) {
            cursorX=x;
            rule.style.transform='translateX('+x+'px)';
            const i=knots.findIndex(p=>p.x>=x-.00001);
            const b=knots[i], a=knots[i-1];
            const exact=b && Math.abs(b.x-x)<.0001;
            const hasSample=exact || (a && b && a.i+1===b.i);
            beacon.hidden=whole || (trendMode && !hasSample);
            beacon.classList.toggle('is-gap',!trendMode && !hasSample);
            if (beacon.hidden) return;
            beacon.style.left=(x/6.4)+'%';
            if (!trendMode) {
                beacon.style.top=(arcY(x)/1.8)+'%';
                dayTag.style.setProperty('--time-x',beacon.style.left);
                dayTag.style.setProperty('--time-y',beacon.style.top);
                fineScale.style.left=beacon.style.left;
            } else {
                const d=exact?1:b.x-a.x;
                const t=exact?1:(x-a.x)/d, u=1-t;
                const y=exact?b.y:u*u*u*a.y+3*u*u*t*(a.y+d*a.tangent/3)+3*u*t*t*(b.y-d*b.tangent/3)+t*t*t*b.y;
                beacon.style.top=(y/1.8)+'%';
            }
        }
        function followCurve(index) {
            const to=xAt(index), from=cursorX ?? to;
            const bounds=!usingToolCounts() && reference?.length ? [reference[0].stamp,reference.at(-1).stamp] : [];
            const referenceDates=[...new Set(bounds)].filter(stamp=>stamp>=windowStart && stamp<=windowEnd);
            const refs=referenceDates.map(stamp=>({stamp,x:xAt((stamp-windowStart)/dayMs)}));
            referenceMarks.forEach((mark,i)=>{
                const ref=refs[i];
                mark.hidden=trendMode || !ref;
                if (!mark.hidden) {
                    mark.style.left=(ref.x/6.4)+'%';
                    mark.style.top=(arcY(ref.x)/1.8)+'%';
                }
            });
            const nearest=refs.reduce((a,b)=>!a || Math.abs(b.x-to)<Math.abs(a.x-to) ? b : a,null);
            const close=nearest && nearest.stamp!==selected && Math.abs(nearest.x-to)/640*(timelineWidth||320)<60;
            const show=!whole && !trendMode && !usingToolCounts();
            dayTag.classList.toggle('is-shown',show);
            dayTag.classList.toggle('is-paired',Boolean(close));
            if (!show && document.activeElement===dayTag) scrubber.focus({preventScroll:true});
            dayTag.hidden=!show;
            const current=shortDate.format(selected);
            const previous=close ? shortDate.format(nearest.stamp) : '';
            text(compareDates,close ? previous+' → '+current : current);
            const referenceHint=bounds.length ? ' · '+copy('timelineReference')+' '+fullDate.format(bounds[0])+
                (bounds[0]!==bounds[1]?' – '+fullDate.format(bounds[1]):'') : '';
            dayTag.setAttribute('aria-label',copy('compareFromTimeline')+' · '+fullDate.format(selected)+referenceHint);
            dayTag.title=dayTag.getAttribute('aria-label');
            for (const tick of get('[data-x-labels]').children) {
                const day=period[Number(tick.dataset.tick)]?.stamp;
                tick.classList.toggle('under-time-label',Boolean(show && (day===selected || close && day===nearest.stamp)));
            }
            cancelAnimationFrame(cursorFrame);
            rule.setAttribute('d','M0 0V180');
            rule.style.opacity=whole?0:1;
            if (playback && motion()) return positionCursor(xAt(playback.cursor));
            if (!motion() || !visible() || whole || from===to || cursorMoving) return positionCursor(to);
            const start=performance.now();
            function step(now) {
                const f=Math.max(0,Math.min(1,(now-start)/540));
                positionCursor(from+(to-from)*f*f*(3-2*f));
                if (f<1 && visible()) cursorFrame=requestAnimationFrame(step);
            }
            step(start);
        }
        const ghost=trace.cloneNode(true);
        ghost.removeAttribute('data-trace');
        for (const p of ghost.children) for (const name of p.getAttributeNames()) if (name.startsWith('data-')) p.removeAttribute(name);
        trace.before(ghost);
        ghost.style.opacity=0;
        function drawTrend() {
            const offset=(windowStart-first)/dayMs;
            const tools=usingToolCounts();
            const displayedMetric=trendMetric();
            const history=trendReadings();
            const values=tools ? toolWindow.values : history.slice(offset,offset+period.length);
            const known=values.filter(valid);
            const summaryValues=tools ? values : allReadings.slice(offset,offset+period.length);
            const summaryKnown=summaryValues.filter(valid);
            const peak=summaryKnown.length ? Math.max(...summaryKnown) : null;
            const summary=(key,value,note='') => {
                const el=get('[data-summary="'+key+'"]');
                text(el.querySelector('dd'),value);
                text(el.querySelector('small'),note);
            };
            const rangeTitle=get('[data-summary="rangeTotal"] dt span');
            const summaryMetric=tools ? 'turns' : metric;
            if (tools) {
                text(rangeTitle,copy('rangeTotal'));
                summary('rangeTotal',format(summaryKnown.length ? toolWindow.count : null,summaryMetric),toolFocus()+' · calls');
            } else {
                const rangeSlice=aggregate(period,filters);
                const rangeStats=networkStats(period,rangeSlice,layer,filters.some(Boolean));
                text(rangeTitle,metric==='cache'||metric==='efficiency' ? titleFor(metric) : copy('rangeTotal'));
                const partial=rangeSlice.roleGaps.size && !globalModes.has(metric);
                summary('rangeTotal',scopedAmount(rangeStats.metrics[metric],metric,rangeSlice),partial ? copy('filterRoleUnknown') : '');
            }
            summary('mean',summaryKnown.length?format(sum(summaryKnown)/summaryKnown.length,summaryMetric):'—');
            summary('peak',format(peak,summaryMetric),peak===null ? '' : shortDate.format(period[summaryValues.indexOf(peak)].stamp));
            summary('measured',summaryKnown.length+' / '+period.length);
            readings=tools || series==='daily' ? values : values.map((value,i) => {
                if (!valid(value)) return null;
                const sample=history.slice(Math.max(0,i+offset-6),offset+i+1).filter(valid);
                return sum(sample)/sample.length;
            });
            const max=Math.max(.001,...readings.filter(valid));
            updateArc(readings,max);
            const step=10**Math.floor(Math.log10(max));
            ceiling=Math.ceil(max*1.04/step*2)*step/2;
            const shape=curve(readings,ceiling);
            knots=shape.points;
            if (trendMode && shape.line!==oldCurve && motion() && visible()) {
                [...ghost.children].forEach((el,i) => el.setAttribute('d',trace.children[i].getAttribute('d')||''));
                ghost.animate([{opacity:1},{opacity:0}],{duration:280,easing:'ease-out'});
                trace.animate([{opacity:0},{opacity:1}],{duration:300,easing:'ease-out'});
            }
            oldCurve=shape.line;
            for (const [k,d] of Object.entries({area:shape.area,bridge:shape.bridge,line:shape.line,points:shape.markers})) {
                const p=get('[data-'+k+']');
                if (p.getAttribute('d')!==d) p.setAttribute('d',d);
            }
            get('[data-gap-key]').hidden=!shape.bridge;
            get('[data-series]').title=copy('rollingNote');

            text(get('[data-series]'),copy(series)+' ⇄');
            get('[data-hours-scope]').hidden=!['hours','turns'].includes(metric);
            combinedHours.setAttribute('aria-pressed',String(trendUnit==='hours'));
            const axis=(selector,labels) => {
                const el=get(selector);
                while (el.children.length<labels.length) el.append(document.createElement('span'));
                [...el.children].forEach((child,i) => {
                    child.hidden=i>=labels.length;
                    if (!child.hidden) text(child,labels[i]);
                });
            };
            axis('[data-y-labels]',[ceiling,ceiling/2,0].map(n => known.length ? (tools ? compact.format(n) : displayedMetric==='cost' ? '$'+compact.format(n) : format(n,displayedMetric)) : '—'));
            const ticks=period.length===1 ? [0] : period.length<5 ? [0,1] : [0,.5,1];
            axis('[data-x-labels]',ticks.map(t => shortDate.format(period[Math.round(t*(period.length-1))].stamp)));
            [...get('[data-x-labels]').children].forEach((el,i)=>{el.dataset.tick=Math.round(ticks[i]*(period.length-1));});
            scrubber.max=period.length-1;
            timeline.classList.toggle('is-long-period',period.length>62);
            if (period.length>62) scrubber.title=copy('timelineFine');
            else scrubber.removeAttribute('title');
        }
        function updateRibbon() {
            sparkCache.clear();
            historyByGroup=period.map(day=>aggregate([day],noOwn()));
            periodVolume=Math.max(0,...period.map(day=>day.row.tokens ?? 0));
            const offset=(windowStart-first)/dayMs;
            const values=usingToolCounts() ? toolWindow.values : allReadings.slice(offset,offset+period.length);
            peakReading=Math.max(0,...values.filter(valid));
            updateTrendRibbon();
        }
        function updateTrendRibbon() {
            const offset=(windowStart-first)/dayMs;
            const tools=usingToolCounts();
            const values=tools ? toolWindow.values : trendReadings().slice(offset,offset+period.length);
            const peak=Math.max(0,...values.filter(valid));
            peakDay=peak>0 ? period[values.indexOf(peak)].stamp : null;
            measured=period.filter((_,i)=>valid(values[i])).map(day=>day.stamp);
            get('[data-peak]').disabled=peakDay===null;
            if (standalone) {
                const amount=peakDay===null ? '' : tools ? compact.format(peak) : format(peak,trendMetric());
                text(get('[data-peak-value]'),amount);
                get('[data-peak]').setAttribute('aria-label',get('[data-peak] span').textContent+
                    (amount ? ' · '+shortDate.format(peakDay)+' · '+amount+' '+(tools?'calls':trendName()) : ''));
            }
            play.disabled=period.length<2;
            text(get('[data-token-days]'),measured.length+' / '+period.length+' '+(tools?'days with calls':copy('measured').toLowerCase()));
        }
        function updateCursor() {
            const index=(selected-windowStart)/dayMs;
            const value=readings[index];
            const tools=usingToolCounts();
            const unit=tools ? 'Calls' : trendName();
            const reading=valid(value) ? format(value,tools?'turns':trendMetric()) : tools?'No calls recorded':copy('empty');
            const a11y=fullDate.format(selected)+' · '+(tools ? toolFocus()+' · ' : '')+
                (valid(value) ? reading+' '+unit : reading);
            scrubber.value=index;
            for (const el of get('[data-x-labels]').children) el.classList.toggle('is-current',!whole && +el.dataset.tick===index);
            scrubber.setAttribute('aria-valuetext',a11y);
            followCurve(index);
            const previewName=rolePreview && !globalModes.has(trendMetric()) ? label(3,rolePreview)+' · ' : '';
            get('[data-read-trend]').toggleAttribute('data-preview',!!previewName);
            const scope=!tools && filters.some(Boolean) && ['hours','turns'].includes(trendMetric()) ? ' · '+copy('allScope') : '';
            glideText(get('[data-read-trend]'),previewName+(!tools && series==='rolling'?copy('rolling'):unit)+(whole?'':' · '+reading)+scope);
            if (lastSelection) {
                lastSelection.tabIndex=-1;
                lastSelection.setAttribute('aria-pressed','false');
            }
            const cell=lastSelection=cells.get(selected);
            cell.tabIndex=0;
            cell.setAttribute('aria-pressed',String(!whole));
            if (view==='year') renderCalendarPreview(true);
        }

        function closeDates() {
            if (custom.contains(document.activeElement)) get('[data-dates]').focus({preventScroll:true});
            custom.hidden=true;
            get('[data-dates]').setAttribute('aria-expanded','false');
        }
        function showWindowNotice(message) {
            clearTimeout(noticeTimer);
            const count=get('[data-token-days]');
            if (message) {
                windowNotice.setAttribute('aria-label',message);
                text(windowNotice,'↦ '+(message.startsWith(copy('calendarClamped')) || windowPreset==='custom' ? shortDate.format(selected) :
                    shortDate.format(windowStart)+' – '+shortDate.format(windowEnd)));
                noticeTimer=setTimeout(()=>showWindowNotice(''),2700);
            }
            count.hidden=!!message;
            windowNotice.hidden=!message;
        }

        function setPreset(key,start,finish) {
            stop();
            closeDates();
            clearWindowRequest();
            showWindowNotice('');
            const explicit=Number.isFinite(start) && Number.isFinite(finish);
            if (!explicit) {
                if (key==='month'||key==='prev') {
                    const d=new Date(end);
                    const month=Date.UTC(d.getUTCFullYear(),d.getUTCMonth());
                    start=key==='prev'?Date.UTC(d.getUTCFullYear(),d.getUTCMonth()-1):month;
                    finish=key==='prev'?month-dayMs:end;
                } else {
                    start=key==='all'?first:end-(Number(key)-1)*dayMs;
                    finish=end;
                }
            }
            windowPreset=key;
            windowStart=start;
            windowEnd=finish;
            const previous=selected;
            selected=Math.max(start,Math.min(finish,selected));
            period=days.slice((start-first)/dayMs,(finish-first)/dayMs+1);
            sliceProfiles.clear();
            periodProfiles.tokens=projectProfile(period);
            // Give reasoning up to 10× more detail. The largest observed
            // share across every project/model/role bounds the magnification:
            // a filtered prefix can never outgrow its original parent.
            periodProfiles.effortScale=period.reduce((largest,day)=>Math.max(largest,day.reasoningShare),.1);
            for (const mode of ['hours','turns'])
                periodProfiles[mode]=projectProfile(period,day=>work.records(day,mode));
            const dated=explicit && (key==='month'||key==='prev'||key==='custom');
            toggle('range',dated?'custom':key);
            const control=get('[data-dates]');
            const range=get('[data-range="'+key+'"]');
            const bounds=shortDate.format(start)+' – '+shortDate.format(finish);
            text(control,range&&!dated ? range.textContent : bounds);
            control.title=bounds;
            control.setAttribute('aria-pressed',String(['prev','month','custom'].includes(key)));
            refresh();
            if (!whole && selected!==previous) showWindowNotice(copy('calendarClamped')+' '+fullDate.format(selected));
        }

        function shiftedWindow(stamp) {
            if (windowPreset==='month'||windowPreset==='prev') {
                const day=new Date(stamp);
                const start=Date.UTC(day.getUTCFullYear(),day.getUTCMonth());
                const finish=Date.UTC(day.getUTCFullYear(),day.getUTCMonth()+1)-dayMs;
                return [Math.max(first,start),Math.min(end,finish)];
            }
            const duration=windowEnd-windowStart;
            return stamp<windowStart ? [stamp,stamp+duration] : [stamp-duration,stamp];
        }

        function selectDay(value,manual=true,move=false) {
            if (manual) stop();
            const stamp=Math.max(first,Math.min(end,value));
            const outside=stamp<windowStart || stamp>windowEnd;
            if (outside && !move && ['month','prev','custom'].includes(windowPreset)) {
                showWindowRequest(stamp);
                return false;
            }
            selected=stamp;
            whole=false;
            if (outside) {
                setPreset(windowPreset,...shiftedWindow(stamp));
                showWindowNotice(copy('calendarMoved')+' '+shortDate.format(windowStart)+' – '+shortDate.format(windowEnd));
            } else paint();
            return true;
        }

        const speed=get('[data-speed]');
        const rates=[1,2,.5];
        let rateIndex=0;
        function playbackDuration() {
            return 1550/rates[rateIndex];
        }
        function showRate() {
            const value=number.format(rates[rateIndex])+'×';
            const label=copy('timelineSpeed')+' · '+value;
            text(speed,value);
            speed.setAttribute('aria-label',label);
            speed.title=label;
        }
        function setPlaying(playing) {
            play.setAttribute('aria-label',copy(playing?'timelinePause':'timelinePlay'));
            play.title=play.getAttribute('aria-label');
            play.setAttribute('aria-pressed',String(playing));
            get('[data-play] path').setAttribute('d',playing?'M6 5H10V19H6ZM14 5H18V19H14Z':'M8 5L19 12 8 19Z');
        }
        function pausePlayback() {
            if (!playback) return;
            cancelAnimationFrame(playback.frame);
            playback.frame=null;
            setPlaying(false);
        }
        function stop() {
            if (!playback) return;
            pausePlayback();
            const {primed}=playback;
            playback=null;
            dialog.classList.remove('is-playing');
            if (primed && brain) loadScene(projection);
            positionCursor(xAt((selected-windowStart)/dayMs));
        }
        function playFrame(now) {
            if (!visible()) return stop();
            const clock=playback;
            const last=period.length-1;
            const frame=playbackPosition(clock.cursor,now-clock.at,playbackDuration(),last);
            clock.at=now;
            clock.cursor=frame.cursor;
            if (frame.segment!==clock.segment || (!clock.primed && brain && motion() && ['brain','tools'].includes(view))) {
                clock.segment=frame.segment;
                if (clock.primed) brain?.seek(1);
                prepareSegment(frame.segment);
            }
            // Only visuals travel between days. Missing rows remain gaps, measured zeros remain zeros.
            if (selected!==period[frame.sample].stamp) selectDay(period[frame.sample].stamp,false);
            if (frame.cursor>=last) return stop();
            if (clock.primed) brain?.seek(frame.phase);
            if (motion()) positionCursor(xAt(frame.cursor));
            clock.frame=requestAnimationFrame(playFrame);
        }
        showRate();
        setPlaying(false);
        speed.addEventListener('click',()=>{
            rateIndex=(rateIndex+1)%rates.length;
            showRate();
        });
        play.addEventListener('click',()=>{
            if (playback?.frame!=null) {
                if (playback.primed) brain?.seek(playback.cursor-playback.segment,true);
                return pausePlayback();
            }
            if (!visible() || windowEnd<=windowStart) return;
            if (!playback) {
                cancelAnimationFrame(animateFrame);
                cancelAnimationFrame(cursorFrame);
                const start=whole || selected>=windowEnd ? 0 : (selected-windowStart)/dayMs;
                playback={cursor:start,segment:-1,primed:false};
                dialog.classList.add('is-playing');
                if (whole || selected!==period[start].stamp) selectDay(period[start].stamp,false);
                else positionCursor(xAt(start));
            }
            playback.at=performance.now();
            setPlaying(true);
            playback.frame=requestAnimationFrame(playFrame);
        });

        bind('last-active',()=>{
            if (lastActive == null || !selectDay(lastActive)) return;
            (chart ? get('.usage-nav [data-return]') : get('[data-panel="year"]')).focus({preventScroll:true});
        });
        bind('peak',()=>{
            if (peakDay===null) return;
            selectDay(peakDay);
            if (view!=='tools' && (view!=='brain' || chart)) panel('brain',true);
        });
        bind('day-step',dir => view==='year' ? previewCalendar((calendarPreview ?? selected)+Number(dir)*dayMs,true) : selectDay(whole ? (dir==='1'?windowStart:windowEnd) : selected+Number(dir)*dayMs));
        bind('entire',()=>{ stop(); closeDates(); whole=!whole; paint(); });
        bind('range',setPreset);
        bind('dates',()=>{
            if (!custom.hidden) return closeDates();
            stop();
            custom.hidden=false;
            get('[data-dates]').setAttribute('aria-expanded','true');
            get('[data-range-error]').hidden=true;
            for (const field of custom.querySelectorAll('input')) {
                field.min=iso(first);
                field.max=iso(end);
                field.value=iso(field.name==='from'?windowStart:windowEnd);
            }
            // Focusing a date field here opens the native calendar immediately in iOS.
            (custom.querySelector('[data-range][aria-pressed="true"]') ?? get('[data-entire]')).focus({preventScroll:true});
        });
        bind('cancel',closeDates);
        custom.addEventListener('submit',event=>{
            event.preventDefault();
            const start=epoch(custom.elements.from.value), finish=epoch(custom.elements.to.value);
            if (!(start>=first && start<=finish && finish<=end)) {
                get('[data-range-error]').hidden=false;
                return;
            }
            setPreset('custom',start,finish);
        });
        const info=get('[data-info]');
        let pinned=false;
        function showInfo(open) {
            get('[data-combined-note]').hidden=!open;
            info.setAttribute('aria-expanded',String(open));
            if (!open) pinned=false;
        }
        if (info && data.source==='all') {
            const wrapper=info.parentElement;
            listen(wrapper,'pointerenter',event=>{ if (event.pointerType==='mouse') showInfo(true); });
            listen(wrapper,'pointerleave',()=>{ if (!pinned && !info.matches(':focus-visible')) showInfo(false); });
            listen(info,'focus',()=>showInfo(true));
            listen(info,'blur',()=>showInfo(false));
            listen(info,'click',()=>{ pinned=!pinned; showInfo(pinned); });
            listen(dialog,'pointerdown',event=>{
                if (!wrapper.contains(event.target) && info.getAttribute('aria-expanded')==='true') showInfo(false);
            });
        }
        function backStep(event={preventDefault(){}}) {
            if (info?.getAttribute('aria-expanded')==='true') {
                event.preventDefault();
                showInfo(false);
                return;
            }
            if (!handoff.hidden) {
                event.preventDefault();
                cancelHandoff();
                return;
            }
            if (requestDay!==null) {
                event.preventDefault();
                clearWindowRequest(true);
                return;
            }
            if (custom.hidden && mobile?.isOpen) {
                event.preventDefault();
                mobile.close();
                return;
            }
            if (custom.hidden) {
                if ((view==='details' && detailArmed && clearDetailPreview(true)) || (view==='brain' && !chart && returnToDetailRoute())) {
                    event.preventDefault();
                    return;
                }
                if (view!=='brain'||chart) { event.preventDefault(); panel('brain'); }
                else if (zoomLevel>0) { event.preventDefault(); zoom(-1); }
                else if (standalone) event.preventDefault();
                return;
            }
            event.preventDefault();
            closeDates();
            get('[data-dates]').focus();
        }
        // Some browsers make a repeated native cancel non-cancelable. Route Escape once.
        listen(dialog,'keydown',event=>{
            if (event.key==='Escape' && !event.defaultPrevented && event.target.type!=='date') {
                if (event.repeat) event.preventDefault();
                else backStep(event);
            }
        });
        listen(dialog,'cancel',backStep);
        listen(dialog,'pointerdown',event=>{
            if (!custom.hidden && !event.target.closest('[data-custom],[data-dates]')) closeDates();
        });
        let fineDrag=null;
        function scrubTo(i) {
            stop();
            cancelAnimationFrame(animateFrame);
            const stamp=windowStart+i*dayMs;
            if (stamp!==selected || whole) animateFrame=requestAnimationFrame(()=>selectDay(stamp));
        }
        scrubber.addEventListener('pointerdown',event=>{
            if (!event.isPrimary || event.button!==0) return;
            cursorMoving=true;
            if (period.length<=62) return;
            event.preventDefault();
            scrubber.focus({preventScroll:true});
            scrubber.setPointerCapture(event.pointerId);
            const box=scrubber.getBoundingClientRect();
            const last=period.length-1, at=(selected-windowStart)/dayMs;
            const relative=(event.clientX-box.left)/Math.max(1,box.width)*last;
            // Keep a drag from the selected dot aligned with the actual day.
            const cursor=Math.abs(relative-at)/last*box.width<8 ? at : Math.round(relative);
            fineDrag={id:event.pointerId,x:event.clientX,at:event.timeStamp,cursor,last,base:last/Math.max(1,box.width)};
            scrubTo(Math.max(0,Math.min(last,cursor)));
        });
        scrubber.addEventListener('pointermove',event=>{
            if (!fineDrag || event.pointerId!==fineDrag.id) return;
            const dx=event.clientX-fineDrag.x;
            const pace=Math.abs(dx)/Math.max(8,event.timeStamp-fineDrag.at);
            // Slow motion magnifies the portion near the cursor, while a swipe
            // retains the ordinary scale for navigating through long periods.
            const fine=pace<.48;
            const gain=fine ? Math.min(fineDrag.base,.19) : fineDrag.base;
            fineScale.hidden=!fine || trendMode;
            fineDrag.x=event.clientX;
            fineDrag.at=event.timeStamp;
            fineDrag.cursor=Math.max(0,Math.min(fineDrag.last,fineDrag.cursor+dx*gain));
            scrubTo(Math.round(fineDrag.cursor));
        });
        for (const event of ['pointerup','pointercancel','lostpointercapture']) {
            scrubber.addEventListener(event,()=>{
                cursorMoving=false;
                fineScale.hidden=true;
                fineDrag=null;
            });
        }
        scrubber.addEventListener('input',()=>scrubTo(Number(scrubber.value)));
        bind('panel',name=>view===name ? backStep() : panel(name));
        bind('return',()=>backStep());
        if (standalone) {
            listen(get('.usage-close'),'click',()=>{
                closeDates();
                resetDetailRoute();
                panel('brain',true);
            });
            bind('model-summary',()=>showChart(1));
        }
        bind('expand',value=>showChart(Number(value)));
        const layers=hasRoles ? [0,3,1,2] : [0,1,2];
        bind('layer-step',direction=>{
            const i=layers.indexOf(layer);
            showChart(layers[(i+Number(direction)+layers.length)%layers.length]);
        });
        bind('clear',()=>{
            stop();
            keepPivot=false;
            filters.fill(null);
            zoomLevel=0;
            parentLayer=null;
            if (!chart) layer=primary;
            if (!['year','details','project'].includes(view)) brain?.reset();
            get('[data-table]').scrollTop=0;
            const origin=view;
            refreshAfterRemoval();
            if (origin===view && usable(filterTrigger)) filterTrigger.focus({preventScroll:true});
        });
        bind('cluster',()=>{
            primary=1-primary;
            try { localStorage.setItem('tokencortex.cluster',primary?'models':'projects'); } catch {}
            if (playback) playback.primed=false;
            if (layer<2 && !filters[layer]) layer=primary;
            markMotion();
            paint();
        });
        function markMotion() {
            const el=get('[data-cluster]');
            el.hidden=space.classList.contains('is-fallback');
            el.dataset.cluster=primary?'models':'projects';
            const name=primary?'Models':'Projects';
            text(el.querySelector('span'),name);
            el.title='Grouped by '+name+' · Switch to '+(primary?'Projects':'Models');
            el.setAttribute('aria-label',el.title);
            dialog.classList.toggle('usage-static',!motion());
        }
        function setDepth(mode) {
            depth=mode==='depth';
            toggle('calendar-mode',mode);
            transition(scene,depth);
            transition(get('[data-calendar-frame]'),!depth);
            get('[data-reset-view]').hidden=!depth;
            text(get('[data-year-hint]'),copy(depth?'rotate':'calendarNote'));
            if (period) paint();
        }
        bind('calendar-mode',setDepth);
        calendarPane.addEventListener('keydown',event=>{
            if (!event.target.closest('[data-calendar],[data-scene]') || requestDay!==null) return;
            const from=depth ? calendarPreview ?? selected : epoch(event.target.value);
            if (depth && (event.key==='Enter'||event.key===' ')) {
                event.preventDefault();
                chooseCalendarDay(from);
                return;
            }
            const daysByKey={ArrowLeft:-7,ArrowRight:7,ArrowUp:-1,ArrowDown:1};
            const delta=daysByKey[event.key];
            if (!delta && event.key!=='Home' && event.key!=='End') return;
            event.preventDefault();
            const next=event.key==='Home' ? first : event.key==='End' ? end : from+delta*dayMs;
            previewCalendar(next,true);
            if (!depth) focusCalendarPreview();
        });
        bind('metric',key=>{
            stop();
            setGraph(true);
            selectMetric(key);
        });
        bind('series',()=>{
            setGraph(true);
            series=series==='daily'?'rolling':'daily';
            drawTrend();
            updateCursor();
        });
        function resync() {
            stop();
            markMotion();
            if (visible()) paint();
            else {
                stop();
                brain?.run(false);
            }
        }
        listen(document,'visibilitychange',resync);
        listen(reduced,'change',resync);
        if (!standalone) {
            listen(matchMedia('(prefers-color-scheme: dark)'),'change',resync);
            const theme=new MutationObserver(resync);
            theme.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme-mode']});
            signal.addEventListener('abort',()=>theme.disconnect(),{once:true});
        }
        function rendererChanged(state) {
            brain=null;
            loading=false;
            stop();
            if (state==='lost') rendererFallback('lost');
            else showRendererStatus('loading');
            markMotion();
            if (visible()) paint();
        }
        rendererFeedback=rendererChanged;
        if (get('[data-retry-renderer]')) listen(get('[data-retry-renderer]'),'click',()=>{
            resetRenderer();
            rendererChanged('retry');
        });
        if (brain) {
            brain.rebind(weekday);
            brain.onPose(followPose,channelState);
        }
        const saved=!currentLink && sourceViews.get(data.source);
        const resume=saved && saved.end===end && saved.filters.length===filters.length;
        if (resume) {
            ({selected,whole,metric,series,layer,zoomLevel,parentLayer,rateIndex,trendUnit}=saved);
            filters.splice(0,filters.length,...saved.filters);
            setGraph(saved.trendMode);
            showRate();
        }
        toggle('metric',metric);
        setDepth(standalone && matchMedia(MOBILE_QUERY).matches ? 'flat' : 'depth');
        markMotion();
        if (resume) setPreset(saved.windowPreset,saved.windowStart,saved.windowEnd);
        else setPreset(stacked || selected<end-29*dayMs?'all':'30');

        const shareResult = get('[data-share-result]');
        let shareTimer;
        function lockHandoffHeader(locked) {
            if (!standalone) get('.usage-masthead').inert=locked;
            else for (const control of all('.usage-masthead button:not([data-home]):not([data-mobile-home])')) control.inert=locked;
        }
        function hideHandoff(restore=false) {
            handoff.hidden=true;
            delete handoff.dataset.expired;
            get('.usage-deck').inert=false;
            lockHandoffHeader(false);
            if (restore) (mobile?.active ? mobile.openerFor('share') : share.disabled ? get('[data-panel="year"]') : share).focus({preventScroll:true});
        }
        function showHandoff(expired) {
            mobile?.close(false);
            stop();
            closeDates();
            handoff.toggleAttribute('data-expired',!!expired);
            clearTimeout(shareTimer);
            shareResult.textContent='';
            const validDate=expired && Number.isFinite(epoch(expired)) && iso(epoch(expired))===expired;
            text(get('[data-shared-date]'),validDate ? fullDate.format(epoch(expired)) : expired || fullDate.format(selected));
            text(get('[data-share-note]'),copy(expired?'outdatedDay':'shareExplain'));
            text(get('[data-share-confirm]'),expired ? copy('showRecent')+' · '+shortDate.format(end) : copy('copyDay'));
            text(get('[data-share-cancel]'),get(expired?'.usage-close':'[data-cancel]').getAttribute('aria-label') || get('[data-cancel]').textContent);
            handoff.hidden=false;
            get('.usage-deck').inert=true;
            lockHandoffHeader(true);
            get('[data-share-confirm]').focus({preventScroll:true});
        }
        share.addEventListener('click',()=>{ if (!whole) showHandoff(null); });
        function cancelHandoff() {
            if (!handoff.hasAttribute('data-expired')) return hideHandoff(true);
            if (!standalone) return dialog.close();
            window.history.replaceState(window.history.state,'',location.pathname+location.search);
            hideHandoff(true);
            if (chart || view!=='brain') panel('brain',true);
        }
        bind('share-cancel',cancelHandoff);
        get('[data-share-confirm]').addEventListener('click',async () => {
            const expired=handoff.hasAttribute('data-expired');
            hideHandoff(true);
            if (expired) {
                window.history.replaceState(window.history.state,'','#codex-usage-'+iso(end));
                openSharedDay(end);
                get('[data-panel="year"]').focus({preventScroll:true});
                return;
            }
            if (whole) return;
            const url = new URL(locale === 'en' ? '/en' : '/nl', location.origin);
            url.hash = 'codex-usage-' + iso(selected);
            try {
                await navigator.clipboard.writeText(standalone ? iso(selected) : url.href);
                shareResult.textContent=copy('copied');
            } catch {
                shareResult.textContent=copy('copyError');
            }
            clearTimeout(shareTimer);
            shareTimer = setTimeout(() => { shareResult.textContent=''; }, 2500);
        });

        function open(link=null) {
            if (!dialog.open) dialog.showModal();
            if (chart || view!=='brain') panel('brain',true);
            else paint();
            if (link?.[1] && link[1]!==iso(selected)) showHandoff(link[1]);
        }
        function resetHome() {
            mobile?.close(false);
            stop();
            clearRolePreview();
            hideHandoff();
            if (info) showInfo(false);
            closeDates();
            custom.reset();
            get('[data-range-error]').hidden=true;
            resetDetailRoute();
            clearTimeout(shareTimer);
            text(shareResult,'');
            cancelAnimationFrame(animateFrame);
            filters.fill(null);
            reference=null;
            difference='absolute';
            chartOrigin=reportRoute=null;
            filterOpener=panelOpener=chartOpener=null;
            chartScroll=0;
            parentLayer=null;
            zoomLevel=0;
            keepPivot=false;
            focusScroll=false;
            layer=primary;
            selected=end;
            whole=true;
            metric='tokens';
            trendUnit=null;
            series='daily';
            rateIndex=0;
            // Reset the controls and their data together. Assigning only the
            // selection variables leaves a stale provider/facet on screen.
            if (toolProviders.length) setToolProvider(toolProviders[0]);
            get('[data-table]').scrollTop=0;
            brain?.reset();
            showRate();
            setGraph(true);
            toggle('metric',metric);
            toggle('mode',metric);
            panel('brain',true);
            const homeDepth=!mobile?.active;
            if (depth!==homeDepth) setDepth(homeDepth ? 'depth' : 'flat');
            setPreset('all');
            if (readLink()) history.replaceState(history.state,'',location.pathname+location.search);
            get(mobile?.active ? '[data-mobile-home]' : '[data-home]').focus({preventScroll:true});
        }
        if (standalone) listen(get('[data-home]'),'click',async event=>{
            const home=event.currentTarget;
            if (home.getAttribute('aria-busy')==='true') return;
            switching?.abort();
            sourceViews.clear();
            resetHome();
            const combined=get('[data-sources] a[href="?source=all"]');
            if (!combined || document.documentElement.hasAttribute('data-hosted-demo')) return;
            home.setAttribute('aria-busy','true');
            try {
                await switchSource(combined,false,true);
            } finally {
                home.removeAttribute('aria-busy');
            }
        });
        if (standalone) listen(get('[data-data-status]'),'click',()=>panel('profile'));
        listen(opener,'click',()=>open());
        const command = get('[data-command]');
        command?.querySelector('button').addEventListener('click',async () => {
            const code = command.querySelector('code');
            const status = command.querySelector('[role=status]');
            try {
                await navigator.clipboard.writeText(code.textContent.trim());
                status.textContent = command.dataset.success;
            } catch {
                const range = document.createRange();
                range.selectNodeContents(code);
                const selection = window.getSelection();
                selection.removeAllRanges();
                selection.addRange(range);
                status.textContent = copy('copyError');
            }
        });
        // A shared day always opens unfiltered, even from a second link in this document.
        function openSharedDay(day) {
            stop();
            closeDates();
            hideHandoff();
            resetDetailRoute();
            chartOrigin=null;
            whole=false;
            cancelAnimationFrame(animateFrame);
            keepPivot=false;
            filters.fill(null);
            reference=null;
            parentLayer=null;
            zoomLevel=0;
            layer=0;
            metric='tokens';
            trendUnit=null;
            series='daily';
            toggle('metric',metric);
            setGraph(true);
            selected=day;
            setPreset(selected<end-29*dayMs?'all':'30');
            open();
        }
        listen(window,'hashchange',()=>{
            const link=readLink();
            if (!link) return;
            const day=linkedDay(link);
            if (link[1] && link[1]!==iso(day)) {
                if (!dialog.open) dialog.showModal();
                showHandoff(link[1]);
                return;
            }
            openSharedDay(day);
        });
        listen(opener,'pointerenter',()=>{
            if (loading || document.querySelector('[data-preload-brain]')) return;
            const link=document.createElement('link');
            link.rel='prefetch';
            link.href=meshURL;
            link.dataset.preloadBrain='';
            document.head.append(link);
        },{once:true});
        listen(dialog,'close',()=>{
            stop();
            closeDates();
            hideHandoff();
            calendarPanel(view,'brain');
            panelTrail.length=0;
            reportRoute=null;
            resetDetailRoute();
            clearTimeout(shareTimer);
            shareResult.textContent='';
            brain?.run(false);
            cancelAnimationFrame(animateFrame);
            cancelAnimationFrame(cursorFrame);

        });
        listen(dialog,'click',event=>{
            if (event.target!==dialog) return;
            const box=dialog.getBoundingClientRect();
            if (event.clientX<box.left || event.clientX>box.right || event.clientY<box.top || event.clientY>box.bottom) dialog.close();
        });
        if (standalone) mobile=createMobileLayout({
            dialog,signal,
            state:()=>({view,chart,hasRoles,hasTools:!get('[data-panel="tools"]').hidden,canShare:!whole,
                filterCount:filters.flatMap(selectionKeys).length}),
            onPanel:name=>view===name ? backStep() : panel(name),
            onChart:dim=>{
                if (view!=='brain') panel('brain',true);
                showChart(dim);
            },
            onHome:()=>get('[data-home]').click(),
            onShare:()=>share.click(),
            beforeClose:()=>{closeDates();stop();if (info) showInfo(false);},
        });
        releaseView=()=>{
            stop();
            lifetime.abort();
            if (rendererFeedback===rendererChanged) rendererFeedback=null;
            cancelAnimationFrame(layoutFrame);
            cancelAnimationFrame(animateFrame);
            cancelAnimationFrame(cursorFrame);
            clearTimeout(noticeTimer);
            clearTimeout(settleGraph);
            clearTimeout(shareTimer);
            brain?.onPose(null);
            if (data.source) sourceViews.set(data.source,{
                end,selected,whole,windowStart,windowEnd,windowPreset,trendMode,trendUnit,metric,series,
                filters:[...filters],layer,zoomLevel:Math.min(2,zoomLevel),parentLayer,rateIndex
            });
            return {brain,primary};
        };
        root.hidden=false;
        if (standalone) document.querySelector('[data-status]').hidden = true;
        if (currentLink || standalone) open(currentLink);
        return true;
    }

    function unavailable(selector,data=null) {
        if (!standalone) return;
        renderHealth(data);
        const status = document.querySelector('[data-status]');
        status.hidden = false;
        status.querySelector('[data-pending]').hidden = true;
        for (const message of status.querySelectorAll('[data-empty],[data-failed]')) message.hidden=true;
        status.querySelector(selector).hidden = false;
        status.querySelector('[data-load-diagnostics]').hidden=false;
        root.hidden = true;
    }

    const template=standalone ? dialog.cloneNode(true) : null;
    // Start the demo clock when the mesh is ready. This is assembly progress,
    // independent of download speed or the file counts of a real scan.
    function demoPreview(status) {
        const meter=status.querySelector('[data-assembly-meter]');
        const percent=status.querySelector('[data-assembly-percent]');
        let start, frame, complete;
        function advance(now) {
            start??=now;
            const elapsed=now-start;
            const level=Math.min(complete ? 1 : .96,elapsed/4900);
            status.dataset.fraction=String(level);
            meter.value=level;
            const label=Math.floor(level*100)+'%';
            if (percent.textContent!==label) percent.textContent=label;
            if (complete && (elapsed>=5000 || reduced.matches)) complete();
            else frame=requestAnimationFrame(advance);
        }
        frame=requestAnimationFrame(advance);
        return {
            ready:()=>new Promise(resolve=>{ complete=resolve; }),
            stop:()=>cancelAnimationFrame(frame)
        };
    }

    // Fast scans render immediately. For slower scans and the demo, move the
    // actual canvas out of the closed dialog and carry it back at handoff.
    function startAssembly() {
        const status=document.querySelector('[data-status]');
        const stage=status.querySelector('[data-assembly]');
        if (!stage) return;
        const surface=get('[data-cortex]'), region=get('[data-brain-hit]');
        let done=false, finish, preview;
        function show() {
            stage.append(surface);
            renderer=requestRenderer(surface,0,region);
            return renderer.then(brain=>{
                if (done) return;
                if (!brain) { stage.hidden=true; return; }
                if (demoAssembly && !reduced.matches) preview=demoPreview(status);
                finish=brain.beginAssembly(status);
            });
        }
        const opening=demoAssembly && !reduced.matches ? show() : null;
        const timer=demoAssembly ? null : setTimeout(show,135);
        return async success=>{
            if (done) return;
            if (success && opening && !reduced.matches) {
                await opening;
                await preview?.ready();
            }
            done=true;
            clearTimeout(timer);
            preview?.stop();
            finish?.(success);
            if (surface.parentElement===stage) dialog.prepend(surface);
        };
    }
    const finishAssembly=standalone ? startAssembly() : null;
    const sourceViews=new Map();
    let switching, activeSource, sourceSearch=location.search;
    async function switchSource(link,fromHistory=false,home=false) {
        const id=new URL(link.href).searchParams.get('source') || 'all';
        if (!/^(codex|claude|ollama|all)$/.test(id)) return;
        switching?.abort();
        if (id===activeSource) return;
        switching=new AbortController();
        const {signal}=switching;
        link.setAttribute?.('aria-busy','true');
        try {
            const response=await fetch('usage-'+id+'.json?current',{credentials:'omit',cache:'no-store',redirect:'error',signal});
            if (!response.ok) throw new Error();
            const data=await response.json();
            if (signal.aborted || !dialog.open) return;
            const bounds=usagePeriod(data);
            if (data?.source!==id || !bounds) throw new Error();
            const retained=releaseView();
            const hitPlane=get('[data-brain-hit]');
            const shell=template.cloneNode(true);
            shell.querySelector('[data-brain-hit]').replaceWith(hitPlane);
            shell.querySelector('[data-cortex]').remove();
            dialog.className=template.className;
            // Leave the live WebGL canvas attached while changing source controls.
            for (const child of [...dialog.childNodes]) if (child!==get('[data-cortex]')) child.remove();
            dialog.append(...shell.childNodes);
            delete root.dataset.split;
            root.querySelector('[data-total="hours"]').parentElement.hidden=false;
            if (!fromHistory) history.pushState(null,'',link.href);
            sourceSearch=location.search;
            activeSource=id;
            root.dispatchEvent(new CustomEvent('usage-source',{detail:data}));
            if (home) sourceViews.delete(id);
            if (!render(data,retained,bounds)) throw new Error();
            if (!reduced.matches) {
                for (const node of all('.usage-orbit,[data-wires],.usage-transport,.usage-context'))
                    node.animate([{opacity:0},{opacity:1}],{duration:480,easing:'ease-out'});
            }
            const mobile=matchMedia(MOBILE_QUERY).matches;
            get(mobile ? home ? '[data-mobile-home]' : '.usage-mobile-header [data-mobile-panel="filters"]' :
                home ? '[data-home]' : '[data-panel="filters"]').focus({preventScroll:true});
        } catch {
            // A stale local snapshot may have been replaced by a rescan in a second tab.
            if (!signal.aborted && !home) location.replace(link.href);
        } finally {
            link.removeAttribute?.('aria-busy');
            if (switching?.signal===signal) switching=null;
        }
    }
    if (standalone && root.dataset.source) window.addEventListener('popstate',()=>{
        if (activeSource && (switching || sourceSearch!==location.search)) {
            sourceSearch=location.search;
            switchSource(location,true);
        }
    });
    if (standalone) root.addEventListener('click',event=>{
        const link=event.target.closest('[data-sources] a');
        if (!link || event.button!==0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        event.preventDefault();
        switchSource(link);
    });
    if (standalone) document.addEventListener('click',event=>{
        if (event.target.closest('[data-reload]')) location.reload();
    });
    fetch(root.dataset.source || new URL('usage.json',import.meta.url), {
        cache:'no-store',
        credentials:'omit', referrerPolicy:'no-referrer', redirect:'error',
        signal:standalone ? undefined : AbortSignal.timeout(6000)
    }).then(response => {
        if (!response.ok) throw new Error('Usage unavailable');
        return response.json();
    }).then(async data => {
        const period=usagePeriod(data);
        await finishAssembly?.(!!period);
        if (!period) return unavailable(data === null || data?.unavailable && !activityStatus(data).failed ? '[data-empty]' : '[data-failed]',data);
        activeSource=data?.source;
        if (standalone && data?.source) root.dispatchEvent(new CustomEvent('usage-source',{detail:data}));
        render(data,{},period);
    }).catch(() => {
        finishAssembly?.(false);
        unavailable('[data-failed]');
    });
})();

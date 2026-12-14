import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

// Never send a complete path, userinfo, host, organization or remote URL to the browser.
function label(value) {
    const name = value?.normalize('NFC').trim();
    if (!name || name.length > 120 || !/^[\p{L}\p{N}_. -][\p{L}\p{M}\p{N}_. +()&-]*$/u.test(name)) return null;
    if (/^\.+$|^\.env(?:\.|$)|(?:github_pat_|gh[pousr]_|glpat-|sk-|AKIA|ASIA)[\w-]{12,}|[a-z0-9]{32,}/i.test(name)) return null;
    return name;
}

function repository(remote) {
    if (typeof remote !== 'string' || remote.length > 2048 || /[\x00-\x20\\]/.test(remote)) return null;
    let path;
    if (/^(?:https?|ssh|git):\/\//i.test(remote)) {
        try { path = new URL(remote).pathname; }
        catch { return null; }
    } else {
        path = /^(?:[\w.-]+@)?[\w.-]+:([^?#]+)/.exec(remote)?.[1];
    }
    if (!path) return null;
    try { return label(decodeURIComponent(posix.basename(path)).replace(/\.git$/i,'')); }
    catch { return null; }
}

// Match conventional hosted Git URLs without grouping by repository basename.
// Keep path case and nonstandard ports distinct, and leave ambiguous SSH users,
// local paths and unusual URL forms to the existing exact-string identity.
export function repositoryIdentity(remote) {
    if (typeof remote !== 'string' || remote.length > 2048 || /[\x00-\x20\\]/.test(remote)) return null;
    let url;
    try {
        if (/^(?:https?|ssh):\/\//i.test(remote)) url = new URL(remote);
        else {
            const scp = /^git@([A-Za-z0-9.-]+):([^?#]+)$/.exec(remote);
            if (!scp) return null;
            url = new URL('ssh://git@' + scp[1] + '/' + scp[2].replace(/^\//,''));
        }
        if (url.protocol === 'ssh:' && url.username && url.username !== 'git') return null;
        const parts = url.pathname.replace(/^\//,'').replace(/\/$/,'').split('/').map(decodeURIComponent);
        if (parts.length < 2 || parts.some(part => !part || part === '.' || part === '..' || /[\x00-\x20\\/]/.test(part))) return null;
        parts[parts.length-1] = parts.at(-1).replace(/\.git$/,'');
        if (!parts.at(-1)) return null;
        const defaults = {'http:':'80','https:':'443','ssh:':'22'};
        const endpoint = url.port && url.port !== defaults[url.protocol] ? url.protocol + url.port : '';
        return 'hosted-git:' + JSON.stringify([url.hostname.toLowerCase(),endpoint,parts]);
    } catch { return null; }
}

export function workspace(cwd) {
    if (typeof cwd !== 'string' || cwd.length > 2048 || /[\x00-\x1f]/.test(cwd)) return null;
    const parser = posix.isAbsolute(cwd) ? posix : win32.isAbsolute(cwd) ? win32 : null;
    if (!parser) return null;
    const path = parser.normalize(cwd).replace(/[\\/]$/, '');
    return path && path !== parser.parse(cwd).root.replace(/[\\/]$/, '') ? path : null;
}

export function projectLabel(remote, folder) {
    const repo = repository(remote);
    if (repo) return {name:repo, repository:true};
    if (!folder || folder === homedir() || /^(?:[a-z]:)?[\\/](?:(?:Users|home)[\\/][^\\/]+|root)$/i.test(folder)) return null;
    const name = label(win32.basename(folder));
    return name ? {name, repository:false} : null;
}

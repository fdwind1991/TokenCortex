import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';

export const providers = ['codex', 'claude', 'ollama'];

const paths = values => [...new Set(values.filter(Boolean).map(p => resolve(p)))];

function folders(parent, accept) {
    try {
        return readdirSync(parent, {withFileTypes:true})
            .filter(entry => entry.isDirectory() && accept(entry.name))
            .map(entry => join(parent,entry.name)).sort();
    } catch { return []; }
}

// Limit discovery to known session stores. Never search arbitrary projects or mounts.
export function locations(options = {}, env = process.env, home = homedir(), platform = process.platform) {
    const config = env.XDG_CONFIG_HOME || join(home,'.config');
    const share = env.XDG_DATA_HOME || join(home,'.local','share');
    const support = join(home,'Library','Application Support');
    const appData = [env.APPDATA,env.LOCALAPPDATA].filter(Boolean);
    const apps = name => platform === 'darwin' ? [join(support,name)]
        : platform === 'win32' ? appData.map(base => join(base,name)) : [];
    const given = {codex:options.data,claude:options.claude,ollama:options.ollama};
    const defaults = {
        codex:[env.CODEX_HOME,join(home,'.codex'),join(config,'codex'),join(share,'codex'),...apps('Codex'),...apps('com.openai.codex')],
        claude:[env.CLAUDE_CONFIG_DIR,join(home,'.claude'),join(config,'claude')],
        ollama:[join(home,'.ollama'),...apps('Ollama')]
    };
    const custom = providers.filter(k => given[k]?.length);
    const enabled = options.source ?? (custom.length ? custom : providers);
    if (enabled.some(k => !providers.includes(k)) || custom.some(k => !enabled.includes(k)))
        throw new Error('Choose --source codex, --source claude or --source ollama. Include each configured source.');
    const result = {};
    for (const key of new Set(enabled)) {
        const dirs = paths(given[key] ?? defaults[key]);
        if (key === 'codex') {
            if (!given.codex) {
                // Named user homes and profile roots only. Never descend into workspaces.
                dirs.push(...folders(home, name => /^\.codex[-_][a-z0-9][a-z0-9._-]*$/i.test(name)));
                for (const dir of dirs.slice()) {
                    dirs.push(...folders(join(dir,'profiles'),name => !name.startsWith('.')));
                }
            }
            result.codex = paths(dirs.flatMap(dir => ['sessions','archived_sessions'].includes(basename(dir))
                ? [dir] : [join(dir,'sessions'),join(dir,'archived_sessions')]));
        } else if (key === 'claude') {
            result.claude = paths(dirs.map(dir => basename(dir)==='projects' ? dir : join(dir,'projects')));
        } else {
            // Only allowlisted response exports and server logs directly in these directories.
            result.ollama = paths(dirs.flatMap(dir => [dir,join(dir,'logs'),join(dir,'usage')]));
        }
    }
    return result;
}

export function acceptsFile(provider, name) {
    if (provider === 'ollama') return /^(?:server(?:-\d+)?\.log|(?:usage|responses|ollama|ollama-usage)(?:[-.]\d[\d.-]*)?\.jsonl)(?:\.(?:gz|zst))?$/i.test(name);
    return /\.jsonl(?:\.(?:gz|zst))?$/i.test(name);
}

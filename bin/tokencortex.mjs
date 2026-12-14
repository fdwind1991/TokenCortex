#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { serve } from '../lib/server.mjs';
import { locations } from '../lib/sources.mjs';
import { readSourceSnapshot } from '../lib/usage.mjs';
import { demoUsage } from '../lib/demo.mjs';

const help = `TokenCortex · explore Codex, Claude Code and Ollama activity on this computer

  npx -y github:fdwind1991/TokenCortex [options]

  --source <id>  Restrict discovery to codex, claude or ollama (repeatable)
  --data <dir>   Codex home, sessions or archived_sessions (repeatable)
  --claude <dir> Claude Code home or projects directory (repeatable)
  --ollama <dir> Ollama home, logs or usage directory (repeatable)
  --demo         Show synthetic activity without reading local activity
  --anonymous    Hide local project names for screen sharing
  --no-open      Print the URL without opening a browser
  --port <port>  Prefer this port (default: automatically assigned)
  --version, -v  Print the installed release version
  --help, -h     Print this help

Without flags, scan known locations including CODEX_HOME, ~/.codex,
CLAUDE_CONFIG_DIR, ~/.claude and ~/.ollama. Directory flags restrict discovery
to the supplied stores unless an extra source is explicitly enabled.
Reload the page to rescan. Press Ctrl+C to stop the server.`;

function openBrowser(url) {
  const [bin, ...args] = process.platform === 'darwin' ? ['open', url]
    : process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url]
    : ['xdg-open', url];
  const child = spawn(bin, args, { stdio: 'ignore', detached: true });
  const fallback = () => console.warn('Open the local URL above in your browser.');
  child.once('error', fallback);
  child.once('exit', code => { if (code) fallback(); });
  child.unref();
}

async function start() {
  const { values } = parseArgs({ options: {
    help: { type: 'boolean', short: 'h' },
    version: { type: 'boolean', short: 'v' },
    anonymous: { type: 'boolean' },
    demo: { type: 'boolean' },
    'no-open': { type: 'boolean' },
    source: { type: 'string', multiple: true },
    data: { type: 'string', multiple: true },
    claude: { type: 'string', multiple: true },
    ollama: { type: 'string', multiple: true },
    port: { type: 'string' }
  } });
  if (values.help) return console.log(help);
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  if (values.version) return console.log(version);
  const port = Number(values.port ?? 0);
  if (values.port !== undefined && (!/^\d+$/.test(values.port) || port < 1 || port > 65535))
    throw new Error('Choose a port between 1 and 65535.');
  for (const key of ['data','claude','ollama','source']) {
    if (values[key]?.some(value => !value.trim())) throw new Error('--' + key + ' requires a value.');
    if (values.demo && values[key]) throw new Error('Choose either a local source or --demo.');
  }
  const roots = values.demo ? null : locations(values);
  const server = await serve({ port, demo: values.demo, load: values.demo ? demoUsage : undefined,
    loadSources: values.demo ? undefined : async report => {
      const results = await readSourceSnapshot(roots,report,{projectNames:!values.anonymous});
      if (!Object.keys(results.data).length) console.warn('No usable activity. Check --help for locations or try --demo.');
      return results;
    }
  });
  const stop = async () => {
    await server.close();
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  if (port && Number(new URL(server.url).port) !== port) console.warn('Port already in use. Selected a free port.');
  console.log('TokenCortex ' + version + ' · ' + (values.demo ? 'DEMO / synthetic activity' : 'local discovery (' + Object.keys(roots).join(', ') + ')'));
  console.log(server.url);
  console.log('Keep this URL private. Reload to rescan. Press Ctrl+C to stop.');
  if (!values['no-open']) openBrowser(server.url);
}

start().catch(error => {
  console.error('TokenCortex:', error.message, '\nRun with --help for usage.');
  process.exitCode = 1;
});

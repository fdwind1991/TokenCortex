#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { serve } from '../lib/server.mjs';
import { readUsage } from '../lib/usage.mjs';
import { demoUsage } from '../lib/demo.mjs';

const help = `TokenCortex · explore Codex activity on this computer

  npx -y github:fdwind1991/TokenCortex [options]

  --data <dir>   Codex home containing sessions/ or archived_sessions/
                 (defaults to CODEX_HOME, then ~/.codex)
  --demo         Show synthetic activity without reading Codex files
  --no-open      Print the URL without opening a browser
  --port <port>  Prefer this port (default: automatically assigned)
  --help, -h     Print this help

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
    demo: { type: 'boolean' },
    'no-open': { type: 'boolean' },
    data: { type: 'string' },
    port: { type: 'string' }
  } });
  if (values.help) return console.log(help);
  const port = Number(values.port ?? 0);
  if (values.port !== undefined && (!/^\d+$/.test(values.port) || port < 1 || port > 65535))
    throw new Error('Choose a port between 1 and 65535.');
  if (values.data === '') throw new Error('--data requires a Codex home directory.');
  if (values.data && values.demo) throw new Error('Choose either --data or --demo.');
  const home = resolve(values.data || process.env.CODEX_HOME || resolve(homedir(), '.codex'));
  const server = await serve({ port, demo: values.demo, load: values.demo ? demoUsage : async report => {
    const data = await readUsage(home, report);
    if (!data) console.warn('No usable Codex activity. Check --data or CODEX_HOME, or try --demo.');
    return data;
  } });
  const stop = async () => {
    await server.close();
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  if (port && Number(new URL(server.url).port) !== port) console.warn('Port already in use. Selected a free port.');
  console.log('TokenCortex · ' + (values.demo ? 'DEMO / synthetic activity' : 'local Codex activity'));
  console.log(server.url);
  console.log('Keep this URL private. Reload to rescan. Press Ctrl+C to stop.');
  if (!values['no-open']) openBrowser(server.url);
}

start().catch(error => {
  console.error('TokenCortex:', error.message, '\nRun with --help for usage.');
  process.exitCode = 1;
});

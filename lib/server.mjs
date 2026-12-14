import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { demoPage } from './demo-page.mjs';
import { combinedUsage } from './usage.mjs';

const files = new Map([
  ['', 'text/html; charset=utf-8'],
  ['mark.svg', 'image/svg+xml'],
  ['progress.js', 'text/javascript'],
  ['local.css', 'text/css'],
  ['codex-usage.css', 'text/css'],
  ['codex-usage.js', 'text/javascript'],
  ['codex-pricing.js', 'text/javascript'],
  ['brain.points.json', 'application/json'],
  ['Inter-Regular.ttf', 'font/ttf'],
  ['Inter-Bold.ttf', 'font/ttf']
]);

export async function serve({ port = 0, demo = false, load, loadSources }) {
  // A fresh capability per run. Never interpolate a request path into a filename.
  const path = '/' + randomBytes(24).toString('hex') + '/';
  let origin, pending, snapshot;
  // Only the combined view needs a copy of the yearly provider snapshots.
  function readSnapshot(result, id) {
    const data = id ? result[id] : Object.values(result)[0];
    const entries = Object.values(result).filter(item=>item?.days && item?.date);
    if (entries.length < 2) return (id === 'all' ? entries[0] : data) ?? null;
    const tokens = entries.reduce((sum,item)=>sum+item.tokens,0);
    if (!Number.isSafeInteger(tokens)) return id === 'all' ? entries[0] : data ?? null;
    const view = id === 'all' ? combinedUsage(result) : data;
    return view ? {...view, combined:{id:'all',tokens}} : null;
  }
  let progress = { done: 0, total: 0 };
  const report = (done, total) => { progress = { done, total }; };
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const reply = (code, body = '', type = 'text/plain') => {
      res.writeHead(code, { 'Content-Type': type });
      res.end(body);
    };
    if ('http://' + req.headers.host !== origin ||
        (req.headers.origin && req.headers.origin !== origin) ||
        !['none', 'same-origin', undefined].includes(req.headers['sec-fetch-site'])) return reply(403);
    if (!['GET', 'HEAD'].includes(req.method)) return reply(405);
    if (!req.url.startsWith(path)) return reply(404);
    let key = req.url.slice(path.length);
    if (loadSources && /^\?source=(codex|claude|ollama|all)$/.test(key)) key = '';
    try {
      if (key === 'progress.json') return reply(200, JSON.stringify(progress), 'application/json');
      // Switching perspective reuses the same scan. Reloading always rescans the stores.
      const current = /^usage-(codex|claude|ollama|all)\.json\?current$/.exec(key);
      if (current && loadSources && snapshot) {
        return reply(200, JSON.stringify(readSnapshot(snapshot, current[1])), 'application/json');
      }
      const usage = /^usage(?:-(codex|claude|ollama|all))?\.json$/.exec(key);
      if (usage && (!usage[1] || loadSources)) {
        pending ??= Promise.resolve().then(() => (loadSources || load)(report)).finally(() => {
          pending = undefined;
          report(0, 0);
        });
        const result = await pending;
        if (loadSources) snapshot = result;
        const data = loadSources ? readSnapshot(result, usage[1]) : result;
        return reply(200, JSON.stringify(data), 'application/json');
      }
      if (!files.has(key)) return reply(404);
      const file = new URL('../public/' + (key || 'index.html'), import.meta.url);
      let body = await readFile(file);
      if (!key && loadSources) body = body.toString().replace('data-standalone', 'data-standalone data-source="usage-all.json"');
      if (!key && demo) body = demoPage(body.toString());
      return reply(200, body, files.get(key));
    } catch {
      return reply(500, 'Unable to load local data or application assets.');
    }
  });
  async function listen(number) {
    server.listen(number, '127.0.0.1');
    await once(server, 'listening');
  }
  try {
    await listen(port);
  } catch (error) {
    if (error.code !== 'EADDRINUSE' || !port) throw error;
    await listen(0);
  }
  origin = 'http://127.0.0.1:' + server.address().port;
  return { url: origin + path, close: () => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }) };
}

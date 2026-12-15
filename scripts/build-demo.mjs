// Build the public demo from the synthetic generator and a fixed set of browser assets.
// No source discovery, CLI, local server or existing usage export participates.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { demoPage } from '../lib/demo-page.mjs';
import { demoUsage } from '../lib/demo.mjs';

const output = process.argv[2];
if (!output || process.argv.length !== 3) throw new Error('Usage: node scripts/build-demo.mjs <new-directory>');
const source = path => new URL('../' + path, import.meta.url);
const assets = [
    'mark.svg', 'local.css', 'codex-usage.css', 'mobile.css', 'codex-pricing.js', 'codex-usage.js', 'dashboard-core.mjs', 'mobile-layout.mjs',
    'brain-anatomy.mjs', 'brain-projection.mjs', 'brain-camera.mjs', 'brain-fibres.mjs', 'brain-network-fibres.mjs', 'brain-impact.mjs', 'brain-view.css', 'brain-cortex.mjs', 'brain.cortex.json', 'brain.cortex.bin', 'progress.js', 'brain.points.json', 'brain.surface.json', 'Inter-Regular.ttf', 'Inter-Bold.ttf', 'Inter-LICENSE.txt'
];
const github = 'https://github.com/fdwind1991/TokenCortex';
const policy = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'";
const {version} = JSON.parse(await readFile(source('package.json'), 'utf8'));
const data = {...demoUsage(), schemaVersion:1, version};
let html = await readFile(source('public/index.html'), 'utf8');
html = demoPage(html, github);
html = html.replace('<title>TokenCortex · Demo</title>', `<meta http-equiv="Content-Security-Policy" content="${policy}">
    <meta name="referrer" content="no-referrer">
    <meta name="description" content="Explore a synthetic year of AI activity in TokenCortex. Follow projects, models, agent roles and tool calls through an interactive WebGL brain.">
    <title>TokenCortex · Demo</title>`);

// One immutable directory keeps HTML, CSS and the complete ES module graph in
// the same release. A query on the entry script would not version its imports.
// Read each asset once: the bytes hashed here are also the bytes we publish.
const bundle = new Map(await Promise.all(assets.map(async name =>
    [name, await readFile(source('public/' + name))])));
bundle.set('usage.json', Buffer.from(JSON.stringify(data)));
const license = await readFile(source('LICENSE'));
const notices = await readFile(source('THIRD_PARTY.md'), 'utf8');
const inputs = new Map([...bundle, ['index.html', Buffer.from(html)],
    ['LICENSE', license], ['THIRD_PARTY.md', Buffer.from(notices)]]);
const hash = createHash('sha256');
for (const name of [...inputs.keys()].sort()) {
    const bytes = inputs.get(name);
    hash.update(name).update('\0').update(String(bytes.length)).update('\0').update(bytes).update('\0');
}
const prefix = 'assets/' + hash.digest('hex') + '/';
html = html.replace(/\b(src|href)=(['"])([^'"]+)\2/g, (attribute, name, quote, path) =>
    bundle.has(path) ? `${name}=${quote}${prefix}${path}${quote}` : attribute);
const attribution = notices.replace(/\]\(public\/([^)]+)\)/g, (_, path) =>
    '](' + (bundle.has(path) ? prefix + path : github + '/blob/main/public/' + path) + ')')
    .replace(/\]\(((?:docs|scripts)\/[^)]+)\)/g, (_, path) => '](' + github + '/blob/main/' + path + ')');

// Refuse to overlay an existing directory, including one containing private files.
await mkdir(output);
const directory = join(output, prefix);
await mkdir(directory, { recursive:true });
for (const [name, bytes] of bundle) await writeFile(join(directory, name), bytes);
await writeFile(join(output, 'LICENSE'), license);
await writeFile(join(output, 'THIRD_PARTY.md'), attribution);
await writeFile(join(output, 'index.html'), html);
await writeFile(join(output, '.nojekyll'), '');

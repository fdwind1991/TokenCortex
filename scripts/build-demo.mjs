// Build the public demo from the synthetic generator and a fixed set of browser assets.
// No source discovery, CLI, local server or existing usage export participates.
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { demoPage } from '../lib/demo-page.mjs';
import { demoUsage } from '../lib/demo.mjs';

const output = process.argv[2];
if (!output || process.argv.length !== 3) throw new Error('Usage: node scripts/build-demo.mjs <new-directory>');
const source = path => new URL('../' + path, import.meta.url);
const assets = [
    'mark.svg', 'local.css', 'codex-usage.css', 'mobile.css', 'codex-pricing.js', 'codex-usage.js', 'dashboard-core.mjs', 'mobile-layout.mjs',
    'brain-anatomy.mjs', 'progress.js', 'brain.points.json', 'brain.surface.json', 'Inter-Regular.ttf', 'Inter-Bold.ttf', 'Inter-LICENSE.txt'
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

// Refuse to overlay an existing directory, including one containing private files.
await mkdir(output);
for (const name of assets) await copyFile(source('public/' + name), join(output, name));
await copyFile(source('LICENSE'), join(output, 'LICENSE'));
const notices = await readFile(source('THIRD_PARTY.md'), 'utf8');
await writeFile(join(output, 'THIRD_PARTY.md'), notices.replaceAll('](public/', '](')
    .replace('](docs/network.png)', '](' + github + '/blob/main/docs/network.png)'));
await writeFile(join(output, 'index.html'), html);
await writeFile(join(output, 'usage.json'), JSON.stringify(data));
await writeFile(join(output, '.nojekyll'), '');

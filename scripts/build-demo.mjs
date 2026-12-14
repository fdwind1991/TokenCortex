// Build the public demo from the synthetic generator and a fixed set of browser assets.
// No source discovery, CLI, local server or existing usage export participates.
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { demoUsage } from '../lib/demo.mjs';

const output = process.argv[2];
if (!output || process.argv.length !== 3) throw new Error('Usage: node scripts/build-demo.mjs <new-directory>');
const source = path => new URL('../' + path, import.meta.url);
const assets = [
    'mark.svg', 'local.css', 'codex-usage.css', 'codex-pricing.js', 'codex-usage.js',
    'progress.js', 'brain.points.json', 'Inter-Regular.ttf', 'Inter-Bold.ttf', 'Inter-LICENSE.txt'
];
const github = 'https://github.com/fdwind1991/TokenCortex';
const policy = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'";
const data = demoUsage();
let html = await readFile(source('public/index.html'), 'utf8');
function replace(before, after) {
    if (!html.includes(before)) throw new Error('Update demo template for ' + before);
    html = html.replaceAll(before, after);
}

replace('<html lang="en">', '<html lang="en" data-hosted-demo>');
replace('<title>TokenCortex</title>', `<meta http-equiv="Content-Security-Policy" content="${policy}">
    <meta name="referrer" content="no-referrer">
    <meta name="description" content="Explore a synthetic year of AI activity in TokenCortex. Follow projects, models, agent roles and tool calls through an interactive WebGL brain.">
    <title>TokenCortex · Demo</title>`);
replace('>TokenCortex<', '>TokenCortex · Demo<');
replace('Reading local activity', 'Loading the demo');
replace('Counting local files…', 'A year of synthetic activity');
replace('Local · Day', 'Demo · Day');
replace('Local · Total', 'Demo · Total');
replace('Local tokens', 'Demo tokens');
replace('Your local address stays private.', 'Only the date is copied.');
replace('This view uses only local Codex sessions. Refresh the page to rescan. Empty dates have no usable reading.',
    'These projects, roles and measurements are fictional. This page uses synthetic data and cannot read your local sessions.');
replace('Local projects use repository or folder names when available. Start with --anonymous to hide them. Demo projects are fictional.',
    `To explore your own activity, <a href="${github}#start" target="_blank" rel="noopener noreferrer">run TokenCortex locally ↗</a>.`);
replace('Source sizes are unavailable for local workspaces.', 'Project sizes in this demo are illustrative.');
replace('Could not load activity. Check local file permissions and that the server is running, then reload.',
    'Could not load the demo. Check your connection and reload the page.');
html = html.replace(/<div data-empty hidden>[\s\S]*?<\/div>/,
    '<div data-empty hidden>The demo dataset is unavailable. Reload to try again.</div>');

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

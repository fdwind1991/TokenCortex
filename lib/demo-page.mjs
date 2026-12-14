// Share the demo labels and data disclosure between the CLI and Pages.
export function demoPage(html, github) {
    function replace(before, after) {
        if (!html.includes(before)) throw new Error('Update demo template for ' + before);
        html = html.replaceAll(before, after);
    }

    replace('<html lang="en">', '<html lang="en" data-hosted-demo>');
    replace('>TokenCortex<', '>TokenCortex · Demo<');
    replace('Reading local activity', 'Loading the demo');
    replace('Counting local files…', 'A year of synthetic activity');
    replace('Local · Day', 'Demo · Day');
    replace('Local · Total', 'Demo · Total');
    replace('Local tokens', 'Demo tokens');
    replace('Your local address stays private.', 'Only the date is copied.');
    replace('This view uses only local Codex sessions. Refresh the page to rescan. Empty dates have no usable reading.',
        'The annual token total and mix reflect aggregate usage. Project labels, connections and daily activity are simulated. The demo cannot read your local sessions.');
    replace('Local projects use repository or folder names when available. Start with --anonymous to hide them. Demo projects are fictional.',
        github ? `To explore your own activity, <a href="${github}#start" target="_blank" rel="noopener noreferrer">run TokenCortex locally ↗</a>.` :
        'Run TokenCortex without --demo to view your local activity.');
    replace('Source sizes are unavailable for local workspaces.', 'Project sizes in this demo are illustrative.');
    replace('Could not load activity. Check local file permissions and that the server is running, then reload.',
        'Could not load the demo. Check your connection and reload the page.');
    // Keep the CLI's local setup instructions for an empty response.
    if (github) html = html.replace(/<div data-empty hidden>[\s\S]*?<\/div>/,
        '<div data-empty hidden>The demo dataset is unavailable. Reload to try again.</div>');
    return html;
}

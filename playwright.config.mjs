import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
    testDir: './browser',
    testMatch: '**/*.spec.mjs',
    fullyParallel: false,
    workers: 1,
    retries: 0,
    forbidOnly: true,
    timeout: 30_000,
    expect: {timeout: 8_000},
    reporter: [['list'], ['json', {outputFile:'artifacts/browser-results.json'}]],
    use: {
        headless: true,
        viewport: {width:1280, height:800},
        reducedMotion: 'reduce',
        trace: 'retain-on-failure'
    },
    projects: [
        {name:'chromium', use:{...devices['Desktop Chrome'],
            ...(process.env.TOKENCORTEX_CHROMIUM_PATH ? {
                launchOptions:{executablePath:process.env.TOKENCORTEX_CHROMIUM_PATH}
            } : {})}},
        {name:'webkit', use:{...devices['Desktop Safari']}}
    ]
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const window = {};
runInNewContext(readFileSync(new URL('../public/codex-pricing.js', import.meta.url), 'utf8'), {window});
const estimate = window.codexApiEstimate;
test('standard rates price each component once', () => {
    const result = estimate('gpt-6.2-sol', [1e6,1e6,8e5,2e5,1e6,40]);
    assert.equal(result.usd, 14.6);
    assert.equal(result.pricedTokens, 4e6);
});
test('unknown rates are excluded from coverage', () => {
    assert.equal(estimate('other', [0,0,1e6,0,0,0]).pricedTokens, 0);
    assert.equal(estimate('gpt-5.4', [0,1e6,0,0,1e6,0]).pricedTokens, 1e6);
});

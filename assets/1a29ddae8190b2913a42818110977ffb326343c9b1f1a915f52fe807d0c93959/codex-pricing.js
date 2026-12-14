// Standard USD per million short-context tokens, 30 min cache writes.
// OpenAI model pages, 2026-12-13. Missing rates are deliberately excluded.
(() => {
    window.codexPricingMetadata = Object.freeze({checkedAt:'2026-12-13', currency:'USD', label:'Short-context API equivalent'});
    const rates = {
        // Fresh input, cache read, output (including reasoning), cache write.
        'gpt-6.3-astra': [8, .40, 40, 10],
        'gpt-6.2-astra': [8, .40, 40, 10],
        'gpt-6.2-sol': [2, .10, 10, 2.50],
        'gpt-6.1-sol': [2, .10, 10, 2.50],
        'gpt-6.1-terra': [1, .05, 5, 1.25],
        'gpt-6-luna': [.10, .01, .50, .125],
        'gpt-6-sol': [2, .20, 10, 2.50],
        'gpt-6-astra': [10, 1, 50, 12.50],
        'gpt-5.6-sol': [5, .50, 30, 6.25],
        'gpt-5.6-terra': [2, .20, 12, 2.50],
        'gpt-5.5': [5, .50, 30],
        'gpt-5.4': [2.50, .25, 15],
        'gpt-5.3-codex': [1.75, .175, 14]
    };
    window.codexApiEstimate = (model, [input, read, output, reasoning, write]) => {
        if (!Object.hasOwn(rates, model)) return {usd:0, pricedTokens:0};
        const [freshRate, readRate, outputRate, writeRate] = rates[model];
        return {
            usd: (input*freshRate + read*readRate + (output+reasoning)*outputRate + write*(writeRate ?? 0)) / 1e6,
            pricedTokens: input + read + output + reasoning + (writeRate ? write : 0)
        };
    };
})();

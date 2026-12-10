# READY72 outage preparedness decision tool

A CA3 prototype for two linked tasks: campaign planning by county and customer preparedness guidance based on the selected county, current Met Éireann warnings and forecast. Deterministic code calculates the decision. OpenAI explains the result; a human remains responsible for any campaign decision.

## Public page and server

- GitHub Pages serves `index.html` and `config.js`.
- Cloudflare Worker serves `worker.js` at `https://ready72-outage-decision.aimeepink17.workers.dev`.
- `wrangler.toml` connects the Worker to the three public, derived-only CSV feeds from the READY72 Sheet and configures the `UsageCounter` Durable Object.
- Add `OPENAI_API_KEY` through Cloudflare Worker Settings > Variables and Secrets as a Secret. Never add it to this repository or the page.
- The public Sheet feeds contain derived county/season/warning summaries only. They do not contain the FOI event-level workbooks.

## Test locally

From `tool/`, run `npm test` (22 tests) and `npm run dev`. These tests check policy and data handling; deployment still requires a public-page end-to-end check.

## Interpretation limits

The county historical rates and seasonal order are descriptive comparisons, not household outage probabilities. Met Éireann forecast conditions do not themselves predict outages or change historic ranks. Only active official warnings can raise campaign communication categories under the documented policy. The 72-hour household preparedness target is separate from the forecast horizon. ESB PowerCheck remains the source for confirmed current outages.

Primary case study: UConn/Eversource outage prediction model, as described in the UConn/Eversource 2024 annual report. This prototype supports public preparedness; it does not make utility operational or outage predictions.


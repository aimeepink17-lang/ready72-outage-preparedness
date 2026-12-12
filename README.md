# READY72 outage preparedness decision tool

READY72 is a CA3 prototype for two connected tasks: county-level campaign planning and customer preparedness guidance. Deterministic code calculates county ranks, baseline categories and live-warning overlays. OpenAI explains the evidence; it does not calculate the decision or predict outages.

## Open the live prototype

- Site: https://aimeepink17-lang.github.io/ready72-outage-preparedness/
- Worker: https://ready72-outage-decision.aimeepink17.workers.dev

The **Customer advice** view accepts a county, shows current Met Éireann warnings and the available forecast outlook (up to 10 days), presents historical county evidence and offers county-level guidance. The **Campaign planning** view returns all 26 counties ranked for the selected season, shows baseline and warning-adjusted categories, and recommends three seasonal baseline outreach packages plus up to two additive reserve packages. Current warning candidates are ordered by warning severity, then seasonal rank; forecast-only reserve candidates follow by rank when a review condition is near-term. The Campaign Manager retains approval authority.

## Data and access

The Worker reads three published, derived-only CSV feeds from the READY72 Sheet: County_Baseline (26 rows), Seasonal_Evidence (104 rows) and Warning_Evidence (16 rows). Anyone with the feed URLs can read these summary tabs. They do not contain the raw ESB FOI workbooks or event-level rows. The GitHub Pages app is public, and no sign-in is required to use it.

The Worker stores the OpenAI API key as the server-side Cloudflare Secret `OPENAI_API_KEY`. The key is not included in this repository or the browser. The prototype caps AI calls at 5 per minute, 100 per UTC day and 1,000 total for this deployment. The total counter is persistent and was retained when the allowance was increased. This is a prototype safety limit, separate from the brief's 1,000-questions-per-month cost scenario. Output is capped at 500 tokens in Campaign Planning and 450 in Customer Advice. When the allowance is used or the counter is unavailable, the deterministic result remains available.

## Forecast request controls

Campaign reviews request forecasts for stale county points only, with at most six simultaneous requests. Successful results are cached in Worker-isolate memory for ten minutes; warm-isolate reuse is best-effort, and a cold start clears that cache. Failed county forecasts are retried once after 500 ms, under a shared per-review budget; this includes HTTP-success responses without numeric readings. This conservative plan assumes the Cloudflare Workers Free ceiling of 50 external subrequests per invocation, holds five in reserve, and budgets three Sheet CSV reads, one warning-feed read, up to ten CAP detail lookups and one possible OpenAI call. At most 30 forecast HTTP requests (26 first attempts plus four retries) fit in the worst planned review with ten CAP lookups, for 45 estimated external subrequests. When all stale county forecasts cannot fit, that review skips forecast refresh rather than partially changing the forecast-based queue; historical rankings and official-warning results remain intact. More than ten CAP detail lookups fail closed. The dashboard reports cached, fetched and outbound forecast counts plus the first forecast error.

## Checks and interpretation

The local suite has 49 checks; all passed on 12 December 2026. Both hosted views were checked on 11 December 2026. The Campaign Manager and Customer Advice routes returned model-generated answers at 14:55–14:56 UTC. No qualifying active warning or forecast-review threshold was available during the latest review, so the real-time warning overlay was not exercised against an active warning; local tests cover warning scenarios.

County rates and rankings describe historical station-attributed burden, not household outage probability. The composite rank gives four metrics equal weight as a transparent prototype assumption. Warning overlap does not establish cause. Forecast weather-review flags use scenario thresholds: gust ≥75 km/h, rainfall ≥15 mm over a complete rolling 6-hour window, or rainfall ≥25 mm over a complete rolling 24-hour window. Rainfall totals are calculated only when returned intervals fully cover the window; incomplete windows are unavailable, not zero. Forecast review is lower priority than official warnings and does not change county rank or category. Forecast values are not issued warnings or outage predictions, and the 72-hour household preparedness target is separate from the forecast horizon. ESB PowerCheck remains the source for reported outages.

Primary case study: UConn/Eversource outage-prediction work described in its published 2024 annual report. READY72 supports public preparedness; it does not make utility operational or outage predictions.


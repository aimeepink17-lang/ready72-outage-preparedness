# READY72 outage preparedness decision tool

READY72 is a CA3 prototype for two connected tasks: county-level campaign planning and customer preparedness guidance. Deterministic code calculates county ranks, baseline categories and live-warning overlays. OpenAI explains the evidence; it does not calculate the decision or predict outages.

## Open the live prototype

- Site: https://aimeepink17-lang.github.io/ready72-outage-preparedness/
- Worker: https://ready72-outage-decision.aimeepink17.workers.dev

The **Customer advice** view accepts a county, shows current Met Éireann warnings and the available forecast outlook (up to 10 days), presents historical county evidence and offers a county-level chatbot. The **Campaign planning** view returns all 26 counties ranked for the selected season, shows baseline and warning-adjusted categories, and uses current warnings as the stronger alert signal and the Met Éireann 10-day point forecast as a lower-priority outreach-timing cue. It can assign up to three scenario outreach slots to warned counties first, then to counties flagged for forecast weather review when capacity remains. Forecasts do not change county categories or historical ranks.

## Data and access

The Worker reads three published, derived-only CSV feeds from the READY72 Sheet: County_Baseline (26 rows), Seasonal_Evidence (104 rows) and Warning_Evidence (16 rows). Anyone with the feed URLs can read these summary tabs. They do not contain the raw ESB FOI workbooks or event-level rows. The GitHub Pages app is public, and no sign-in is required to use it.

The Worker stores the OpenAI API key as the server-side Cloudflare Secret `OPENAI_API_KEY`. The key is not included in this repository or the browser. The prototype has a persistent 100-call total AI allowance; that is a prototype throttle, not the brief's separate 1,000-questions-per-month cost scenario.

## Checks and interpretation

The local suite has 24 checks; all passed, including a forecast-slot-priority check. The hosted customer and campaign views were both checked on 10 December 2026. A currently active warning was not available at that time, so the real-time warning overlay was not exercised against a live warning; local tests cover warning scenarios.

County rates and rankings describe historical station-attributed burden, not household outage probability. The composite rank gives four metrics equal weight as a transparent prototype assumption. Warning overlap does not establish cause. Forecast values are not issued warnings or outage predictions. Prototype weather-review flags are gusts of at least 75 km/h, rainfall of at least 15 mm over a complete rolling 6-hour window, or at least 25 mm over a complete rolling 24-hour window. Rainfall totals are calculated only when returned intervals fully cover the window; incomplete windows are unavailable, not zero. These are scenario thresholds, not official warning criteria or validated outage-risk thresholds. “No review flag” does not mean “no weather concern.” The 72-hour household preparedness target is separate from the forecast horizon. ESB PowerCheck remains the source for reported outages.

The Campaign Planning page includes illustrative AI-assisted SMS and email recommendations for opted-in users, with human approval required. No recipient list, consent records or messaging service is connected, and nothing is sent. The [tool guide](https://aimeepink17-lang.github.io/ready72-outage-preparedness/guide.html) explains category bands, warning and forecast rules, queue logic and limitations.\n\nPrimary case study: UConn/Eversource outage-prediction work described in its published 2024 annual report. READY72 supports public preparedness; it does not make utility operational or outage predictions.


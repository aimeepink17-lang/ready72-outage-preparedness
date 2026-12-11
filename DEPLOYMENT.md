# READY72 deployment

- Static customer and Campaign Manager interface: GitHub Pages from the repository root on main.
- Decision API: Cloudflare Worker ready72-outage-decision, deployed from worker.js using wrangler.toml. A push to main triggers the Worker build.
- The Worker reads three published, derived-only CSV feeds from the READY72 Sheet and Met Éireann's current warning and forecast sources.
- The OpenAI API key is stored as the Cloudflare Worker secret OPENAI_API_KEY. Never add keys to browser code or this repository.
- AI-call safety limits: 5 calls per minute, 25 per UTC day and 100 total for this deployment. Campaign explanations are capped at 500 output tokens and customer answers at 450.
- The Worker rejects POST requests from origins other than the configured site when ALLOWED_ORIGIN(S) is set. This origin check is a browser-abuse safeguard, not user authentication.
- At quota or counter failure, the deterministic result remains available without AI. The limits are prototype safeguards; the separate 1,000-questions-per-month cost scenario is not a deployed allowance.
- Cloudflare/OpenAI billing settings still need an account-side check to confirm automatic top-up is off and the intended spend cap is active.

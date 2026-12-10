# READY72 deployment

- Static customer and operations interface: GitHub Pages, from the repository root on `main`.
- Decision API: the Cloudflare Worker `ready72-outage-decision`, deployed from `worker.js` using `wrangler.toml`.
- A push to `main` triggers the Cloudflare Worker build.
- Historical inputs: three published, derived-only Google Sheets CSV tabs. No raw FOI workbooks are included.
- Live inputs: Met Éireann warning feed and location forecast, fetched by the Worker when a question is submitted.
- OpenAI: `OPENAI_API_KEY` must be stored as a Cloudflare Worker secret; it is not included in this repository.
- Monthly AI-call cap: 100, enforced server-side with the `USAGE` Durable Object binding.

The county ranks and preparedness categories are deterministic policy outputs. The language model explains those outputs; it does not calculate the ranking or predict a household outage.
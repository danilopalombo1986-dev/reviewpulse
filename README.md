# ReviewPulse

**AI triage for App Store reviews, running on open models served by Nebius Token Factory.**

Paste an App Store link. ReviewPulse reads the latest reviews from every country you pick, groups recurring problems into a clean issue list, flags the issues that are growing right now, drafts a reply for each recent 1-2 star review in the reviewer's own language, and writes a short brief for the team.

- **Web app (no install):** https://danilopalombo1986-dev.github.io/reviewpulse/ (bring your own Nebius Token Factory API key; it stays in your browser)
- **Command line:** scheduled runs with Slack/Discord alerts when a new issue starts growing

## Why

Small app teams get hundreds of reviews a week across dozens of App Store countries. Reading them is slow, the useful signal ("login code not arriving since v4.2, mostly in Germany") is buried under noise, and by the time someone notices, the rating has already dropped. ReviewPulse turns that stream into a ranked list of problems, an early warning for the ones that are spreading, and ready-to-edit replies.

## How it works

| Step | What happens | Where |
|---|---|---|
| 1. Collect | Up to 500 most recent reviews per country from Apple's public customer-reviews feed | Apple (public, no login) |
| 2. Tag | The model reads reviews in batches of 25 and returns 0-3 reusable problem labels, sentiment, language and a one-line summary per review (strict JSON) | **Nebius Token Factory** |
| 3. Cluster | A second call merges near-duplicate labels into 5-15 issues with a type (bug, UX, pricing, account, performance, content, feature request) | **Nebius Token Factory** |
| 4. Score | Deterministic code computes volume, average stars, countries, versions and growth: an issue whose share of reviews at least doubled in the last 7 days, or in the newest third of the sample when the app gets hundreds of reviews a week (and has 3+ recent reviews) is **emerging**. Impact = volume x star pain + recent momentum | local |
| 4b. Verify | For each emerging issue the model re-reads the reviews behind it; unrelated ones are dropped and the score is computed again, to avoid false alarms | **Nebius Token Factory** |
| 5. Act | Reply drafts for the newest 1-2 star reviews, in the reviewer's language, plus a 120-word team brief | **Nebius Token Factory** |

The analysis model is configurable; the default is DeepSeek V4.1 Flash on Token Factory. Every call goes directly to the Token Factory OpenAI-compatible endpoint (`https://api.tokenfactory.eu-south1.nebius.com/v1/chat/completions`), no third-party router.

## Web app

`web/` is a static app (HTML + vanilla JS, no build step). It fetches reviews straight from Apple and calls Token Factory straight from the browser (both allow CORS), so there is no server to run and no data stored anywhere except your browser. Review text is rendered with DOM APIs, never as HTML.

Run locally:

```bash
cd web && python3 -m http.server 8000
# open http://localhost:8000
```

It is deployed to GitHub Pages by `.github/workflows/pages.yml`.

## Command line

```bash
pip install -r requirements.txt
export NEBIUS_API_KEY=...            # Token Factory API key
python -m reviewpulse "https://apps.apple.com/us/app/whatsapp-messenger/id310633997" \
  --countries us,gb,de,it --per-country 150 --replies 15 \
  --alert-webhook "$SLACK_WEBHOOK_URL"
# writes out/<app id>.html (dashboard) and out/<app id>.json (all data)
```

Options: `--model` (any Token Factory model id), `--out`, `--offline` (dry run with keyword rules instead of AI, for testing the plumbing only).

Run it daily from cron or a GitHub Actions schedule to get an alert only when something new starts growing.

## Tests

```bash
pip install -r requirements.txt -r requirements-dev.txt
python -m pytest -q                 # scoring, parsing, alerts (no network, no AI)
python -m playwright install chromium
python tests/e2e_web.py             # full browser run with real Apple data and a stubbed Token Factory
```

## Project layout

```
reviewpulse/   Python package: fetch.py, llm.py (Token Factory client), analyze.py, report.py, alerts.py, CLI
web/           static web app: pipeline.js (same pipeline in JS), app.js (UI), samples/
tests/         unit tests and browser end-to-end test
```

## Limits

- Apple's public feed exposes only the most recent ~500 reviews per country; run on a schedule to build history.
- Google Play is not supported yet.
- AI output can be wrong: replies are drafts for a human to approve, never posted automatically.

## Credits

Built for the Nebius AI Builder Hackathon (2026-27) by an independent developer with heavy use of AI coding assistance (Claude). Not affiliated with Apple. MIT license.

# ReviewPulse

**A smoke detector for App Store reviews. You can test this one.**

ReviewPulse reads an app's reviews in every country and warns you when a problem is really spreading. Each alarm is checked against luck, double-checked by a second model, and comes with the reviews behind it.

[Open the live app](https://danilopalombo1986-dev.github.io/reviewpulse/) · [See a real alarm](https://danilopalombo1986-dev.github.io/reviewpulse/#report/strava) (no key needed)

![Tests](https://github.com/danilopalombo1986-dev/reviewpulse/actions/workflows/tests.yml/badge.svg)

On 27 December 2026 it read 500 recent Strava reviews from five countries and rang for one problem: login and signup failures. 16 of the newest reviews mention it, where about 4.5 would be normal. Shuffling the dates 2,000 times never produced a jump that large.

## What you get

- **Alarms you can trust.** "Rising" is decided by statistics in plain code, not by a model's opinion.
- **Evidence.** Every issue, brief sentence and answer opens the original reviews.
- **A fire drill.** Describe a problem. ReviewPulse writes fake complaints in several languages, hides them among the real reviews and runs the whole detector again, so you can see if the alarm rings.
- **A hand-off.** One click opens a GitHub issue with countries, versions and quotes already filled in.
- **Reply drafts** in the reviewer's language, for a person to approve. Nothing is posted for you.

## How it works

Every AI step is a direct call to [Nebius Token Factory](https://docs.tokenfactory.nebius.com/) at runtime.

| Step | Done by | What happens |
|---|---|---|
| Read | DeepSeek V4.1 Flash | Labels every review, in any language, in batches of 25 |
| Group | DeepSeek V4.1 Flash, then NVIDIA Nemotron 3.5 Super VL | Merges labels into issues, then looks for specific problems hidden inside broad ones. It never sees dates, so it cannot favour what is new |
| Test against luck | Plain code | Compares recent mentions with what would be normal in each country, then shuffles the dates 2,000 times |
| Double-check | NVIDIA Nemotron 3.5 Super VL | Re-reads the reviews behind each alert and rejects unrelated ones. The statistics run again on what is left |
| Hand off | Both | Brief, reply drafts, GitHub issue |

"Recent" means the last 7 days in each country, or the newest third of the reviews when an app is so busy that 7 days cover almost everything. Many issues are tested at once, so the shuffle compares each one with the *strongest* fluke among all of them. An alarm needs at least 3 recent mentions and a luck below 5%.

The engine is one file, [`web/engine.js`](web/engine.js), used by both the web app and the command line. It has no dependencies.

## How often does the alarm work?

We hid fake complaints among 500 real reviews for each of three apps. Then we shuffled the dates of the real reviews, so that nothing was really rising, and counted the alarms.

| | 1 January 2027, 6 problems |
|---|---|
| 5 fake reviews in 500 | 16 of 18 caught (12 alarm, 4 watch) |
| 3 fake reviews in 500 | 2 of 18 caught |
| False alarms | 141 of 3,000 (4.7%) |

"Caught" means that an alert appeared and was mainly about the fake reviews. Three of the six problems were written after the last change to the prompts. On those alone it caught 8 of 9 with 5 fakes, and 2 of 9 with 3.

This is a small test on three apps, and the fake reviews are written by the same model that checks the alerts, so real complaints can be harder. The models are not deterministic, so expect small differences. To repeat it (about $1.50 at list price):

```sh
NEBIUS_API_KEY=... node bench/drills.js web/reports/*.json
```

### Why Nemotron is the second model

Until 31 December the second model was GLM-5.4. On 1 January we ran the same test, with the three older problems, on both:

| 5 fake reviews in 500 | Caught | Cost of the test |
|---|---|---|
| GLM-5.4 (three runs) | 8, 9 and 8 of 9 | $1.19 |
| Nemotron 3.5 Super VL (two runs) | 8 and 8 of 9 | $0.83 and $0.76 |

We saw no clear difference in quality, and its list price is almost five times lower. Nemotron had two weak spots: it named broad problems before small ones, and it cited hundreds of reviews as proof of one sentence. We changed two prompts and limited each sentence to six sources. All results are in [`bench/`](bench/).

The three saved reports use reviews collected on 27 December 2026. Their issues, alarm checks, briefs, answers and fire drills were redone with Nemotron on 1 January 2027.

## Use it

**In the browser.** Open the [live app](https://danilopalombo1986-dev.github.io/reviewpulse/#analyse), pick an app and paste your Token Factory key. There is no server: the browser talks to Apple and to Nebius directly. The key is saved only if you ask. 500 reviews take about a minute and cost $0.10 to $0.20 at list price.

**On your computer.** With Node 20 or newer:

```sh
git clone https://github.com/danilopalombo1986-dev/reviewpulse
cd reviewpulse
export NEBIUS_API_KEY=...
node cli.js https://apps.apple.com/us/app/strava/id426826309 --countries us,gb,de
```

The report is saved in `report.json`, which the web app can open. Run `node cli.js --help` for all options.

## Run it every day

```sh
node cli.js 426826309 --countries us,gb,de,it,fr \
  --history strava.json --webhook https://hooks.slack.com/services/...
```

With `--history` only new reviews are read by the AI, and the baseline grows over time. The Slack or Discord webhook is called only for new alarms, not for ones it already reported. Put the command in cron or in any scheduler.

## Limits

- It reads Apple's public review feed, which gives at most 500 recent reviews per country. Google Play is not supported.
- Three or fewer complaints usually look like luck, so very small problems stay quiet.
- With a 5% threshold, some alarms will be false. Open the evidence before you act.
- Two runs on the same reviews can group them differently. In one test a borderline signup problem was a "watch" in the first run and an alarm in the second. Strong signals are more stable than borderline ones.
- AI labels and summaries can be wrong. The original text is always next to them.

## Tests

```sh
npm test                                     # engine, offline
npm install && npx playwright install chromium
npm run test:ui                              # clicks every link and button, desktop and phone
```

## Credits

MIT license. Built for the Nebius AI Builder Hackathon with AI coding assistance (Claude). Font: Instrument Sans, SIL Open Font License. Not affiliated with Apple, Nebius or the apps shown.

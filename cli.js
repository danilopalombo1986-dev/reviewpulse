#!/usr/bin/env node
/* ReviewPulse on a schedule: keeps its own history, alerts once per problem. */
import { parseArgs } from "node:util";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { TokenFactory, MODELS, BASE_URL, parseAppId, run, fireDrill, costOf, luckText } from "./web/engine.js";

const HELP = `Usage: NEBIUS_API_KEY=... node cli.js <App Store link or id> [options]

  --countries us,gb,de   App Store countries (default us,gb,de,it)
  --per-country 100      newest reviews per country, up to 500
  --out report.json      where to save the report (open it in the web app)
  --history file.json    keep reviews between runs: only new ones are read by the AI, and the baseline grows
  --webhook URL          Slack or Discord webhook, called only for new alarms
  --drill "problem"      plant 6 fake complaints about this problem and check that the detector catches them
  --reader / --judge     Token Factory model ids (${MODELS.reader} / ${MODELS.judge})`;

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    countries: { type: "string", default: "us,gb,de,it" }, "per-country": { type: "string", default: "100" },
    out: { type: "string", default: "report.json" }, history: { type: "string" }, webhook: { type: "string" }, drill: { type: "string" },
    reader: { type: "string", default: MODELS.reader }, judge: { type: "string", default: MODELS.judge }, help: { type: "boolean", short: "h" },
  },
});

const app = parseAppId(positionals[0]);
if (o.help || !app) { console.log(HELP); process.exit(o.help ? 0 : 2); }
const apiKey = process.env.NEBIUS_API_KEY;
if (!apiKey) { console.error("Set NEBIUS_API_KEY to your Nebius Token Factory key."); process.exit(2); }

const say = (m) => console.error("  " + m);
const llm = new TokenFactory({ apiKey, baseUrl: process.env.NEBIUS_BASE_URL || BASE_URL, reader: o.reader, judge: o.judge });
const past = o.history && existsSync(o.history) ? JSON.parse(await readFile(o.history, "utf8")) : { reviews: [], alerted: [] };

try {
  const report = await run({
    app, countries: o.countries.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
    perCountry: Math.min(500, Math.max(20, +o["per-country"] || 100)), known: past.reviews,
  }, llm, say);
  console.log(`${report.app.name}: ${report.reviews.length} reviews, ${report.clusters.length} issues, ${report.seconds}s\n${report.brief.headline}\n`);
  for (const c of report.clusters.slice(0, 10)) {
    console.log(`${c.status.toUpperCase().padEnd(7)}${c.name}: ${c.count} mentions, ${c.recent} recent (${c.expected} normal)${c.status === "steady" ? "" : ", by luck " + luckText(c.luck)}`);
  }

  // Issue names can change between runs, the reviews behind them do not:
  // an alarm is new if most of its recent reviews were never alerted before.
  const alerted = new Set(past.alerted);
  const recent = new Set(report.reviews.filter((r) => r.recent).map((r) => r.id));
  const fresh = report.clusters.filter((c) => c.status === "alarm").filter((c) => {
    const ids = c.reviewIds.filter((i) => recent.has(i));
    return ids.filter((i) => alerted.has(i)).length < ids.length / 2;
  });
  if (o.webhook && fresh.length) {
    const lines = fresh.map((c) => `• ${c.name}: ${c.recent} recent reviews, ${c.expected} would be normal (by luck: ${luckText(c.luck)}). ${c.description}`);
    const text = [`ReviewPulse alarm for ${report.app.name}`, ...lines].join("\n");
    const payload = o.webhook.includes("discord") ? { content: text.slice(0, 1900) } : { text };
    const r = await fetch(o.webhook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    if (!r.ok) throw new Error(`The webhook answered HTTP ${r.status}`);
    say(`Alert sent for ${fresh.length} new alarm(s)`);
  }
  if (o.drill) {
    report.drill = await fireDrill(llm, report, o.drill, 6, say);
    const verdict = report.drill.outcome === "missed" ? "MISSED" : `CAUGHT (${report.drill.outcome})`;
    console.log(`\nFire drill "${o.drill}": ${verdict}, ${report.drill.found} of ${report.drill.planted} fake reviews found`);
  }
  report.usage = llm.usage;
  await writeFile(o.out, JSON.stringify(report));
  if (o.history) {
    const sent = o.webhook ? fresh.flatMap((c) => c.reviewIds) : [];
    await writeFile(o.history, JSON.stringify({ reviews: report.reviews, alerted: [...new Set([...past.alerted, ...sent])] }));
  }
  const usd = costOf(llm.usage);
  say(`Saved ${o.out}${usd == null ? "" : `. Token Factory cost at list price: $${usd.toFixed(3)}`}`);
} catch (e) {
  console.error("Error: " + e.message);
  process.exit(1);
}

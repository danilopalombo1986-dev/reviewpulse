/* How good is the alarm? Plants fake complaints in saved real reviews and counts how many times they are caught.
   Usage: NEBIUS_API_KEY=... node bench/drills.js report1.json report2.json ... */
import { readFile, writeFile } from "node:fs/promises";
import { TokenFactory, detect, fireDrill, costOf } from "../web/engine.js";

// Not used while building the detector (it was tuned on headphones, battery and double charges).
const PROBLEMS = [
  "Notifications stopped arriving after the update",
  "Text is unreadable in dark mode",
  "The app shows other people's private data",
  // Added on 1 January 2027, after the last change to the prompts.
  "The app switched to another language by itself",
  "The letters became tiny and cannot be enlarged",
  "Files exported from the app are empty",
];
const PLANTED = [3, 5], NULL_RUNS = 1000;
const llm = new TokenFactory({ apiKey: process.env.NEBIUS_API_KEY, baseUrl: process.env.NEBIUS_BASE_URL, judge: process.env.JUDGE });
const reports = await Promise.all(process.argv.slice(2).map(async (f) => JSON.parse(await readFile(f, "utf8"))));
const rows = [], jobs = [];

for (const rep of reports) for (const problem of PROBLEMS) for (const planted of PLANTED) jobs.push(async () => {
  try {
    const d = await fireDrill(llm, rep, problem, planted);
    rows.push({ app: rep.app.name, problem, planted, outcome: d.outcome, found: d.found, issue: d.issue && d.issue.name });
  } catch (e) { rows.push({ app: rep.app.name, problem, planted, outcome: "error", error: e.message }); }
});
await Promise.all(Array.from({ length: 12 }, async () => { while (jobs.length) await jobs.shift()(); }));

// False alarms: the same reviews with their dates shuffled inside each country. Nothing is really rising, so every alarm is false.
const nulls = reports.map((rep) => {
  let alarms = 0;
  for (let s = 0; s < NULL_RUNS; s++) {
    const rs = rep.reviews.map((r) => ({ ...r }));
    for (const cc of rep.countries) {
      const g = rs.filter((r) => r.country === cc), dates = g.map((r) => r.date);
      for (let i = dates.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [dates[i], dates[j]] = [dates[j], dates[i]]; }
      g.forEach((r, i) => (r.date = dates[i]));
    }
    const clusters = rep.clusters.map(({ name, labels, ids, rejected }) => ({ name, labels, ids, rejected }));
    if (detect(clusters, rs, s, 400).clusters.some((c) => c.status === "alarm")) alarms++;
  }
  return { app: rep.app.name, runs: NULL_RUNS, falseAlarms: alarms };
});

const out = { date: new Date().toISOString().slice(0, 10), models: llm.models, drills: rows.sort((a, b) => a.planted - b.planted || a.app.localeCompare(b.app)), nulls, costUsd: +costOf(llm.usage).toFixed(2) };
await writeFile(process.env.OUT || new URL("results.json", import.meta.url), JSON.stringify(out, null, 1));
for (const n of PLANTED) { const r = rows.filter((x) => x.planted === n); console.log(`${n} planted: alarm ${r.filter((x) => x.outcome === "alarm").length}, watch ${r.filter((x) => x.outcome === "watch").length}, missed ${r.filter((x) => x.outcome === "missed").length}, error ${r.filter((x) => x.outcome === "error").length}, of ${r.length}`); }
console.table(rows); console.table(nulls); console.log("cost $" + out.costUsd);

// Offline tests: no network, no AI. Run with: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { detect, issueMarkdown, luckText, markRecent, parseAppId, parseJSON, tailTable } from "../web/engine.js";

const day = (n) => new Date(Date.UTC(2026, 11, 20) - n * 864e5).toISOString();
// 100 reviews per country, one every `step` days; `hits` are the positions (0 = newest) that mention the issue.
const country = (cc, step, hits) => Array.from({ length: 100 }, (_, i) => ({ id: `${cc}-${i}`, country: cc, rating: 1, title: "t", text: "x", summary: "s", date: day(i * step), issues: hits.includes(i) ? ["login code"] : [] }));
const login = () => [{ name: "Login", description: "", kind: "bug", labels: ["login code"] }];

test("reads links and ids, refuses names", () => {
  assert.equal(parseAppId("https://apps.apple.com/us/app/strava/id426826309?uo=4"), "426826309");
  assert.equal(parseAppId(" 426826309 "), "426826309");
  assert.equal(parseAppId("Notion"), null);
});

test("repairs fenced and cut JSON", () => {
  assert.deepEqual(parseJSON('```json\n{"a":[1]}\n```'), { a: [1] });
  assert.deepEqual(parseJSON('{"items":[{"id":1},{"id":2},{"id":3,"x":[4,'), { items: [{ id: 1 }, { id: 2 }] });
  assert.throws(() => parseJSON("sorry"));
});

test("'recent' is decided inside each country", () => {
  const w = markRecent([...country("us", 0.02, []), ...country("it", 1, [])]);
  assert.equal(w.us.recent, 33); // two days of reviews: newest third
  assert.equal(w.it.recent, 8); // a hundred days: last 7 days
});

test("the luck table is an exact hypergeometric tail", () => {
  const t = tailTable({ us: 2 }, { us: { total: 10, recent: 5 } });
  assert.ok(Math.abs(t[2] - 10 / 45) < 1e-9 && Math.abs(t[0] - 1) < 1e-9);
});

test("rings when a problem is concentrated in the newest reviews", () => {
  const { clusters } = detect(login(), [...country("us", 0.5, [0, 1, 3, 5]), ...country("it", 0.5, [0, 2])]);
  assert.equal(clusters[0].status, "alarm"); assert.equal(clusters[0].recent, 6);
});

test("stays quiet when the same number of mentions is spread out", () => {
  assert.equal(detect(login(), [...country("us", 0.5, [2, 30, 55, 80]), ...country("it", 0.5, [20, 70])]).clusters[0].status, "steady");
});

test("two complaints are never an alert", () => {
  assert.equal(detect(login(), country("us", 0.5, [0, 1])).clusters[0].status, "steady");
});

test("a busy country does not look like a trend", () => {
  // Everybody mentions it equally often in both countries, but US reviews are all from this week.
  const every = Array.from({ length: 20 }, (_, i) => i * 5);
  assert.equal(detect(login(), [...country("us", 0.02, every), ...country("it", 3, every)]).clusters[0].status, "steady");
});

test("reviews rejected by the second model do not count", () => {
  const c = login(); c[0].rejected = ["us-0", "us-1", "us-3"];
  assert.equal(detect(c, country("us", 0.5, [0, 1, 3, 5])).clusters[0].count, 1);
});

test("GitHub issue text cannot be hijacked by a review", () => {
  const rs = country("us", 0.5, [0, 1, 3, 5]); rs[0].summary = "@everyone [click](http://evil) <img src=x>";
  const { clusters } = detect(login(), rs);
  const { body } = issueMarkdown({ app: { name: "A" }, reviews: rs, generatedAt: day(0) }, clusters[0]);
  assert.ok(!/(^|[^\\])[@<[]/.test(body.split("**Evidence**")[1].split("_From")[0].replace(/\n- /g, "\n")));
});

test("luck is worded without false precision", () => {
  assert.equal(luckText(0), "less than 1 in 2,000"); assert.equal(luckText(0.02), "about 1 in 50"); assert.equal(luckText(0.2), "about 20 in 100");
});

test("saved reports: every claim points to a real issue and real reviews, and no author is stored", () => {
  for (const f of ["strava", "sonos", "duolingo"]) {
    const r = JSON.parse(readFileSync(new URL(`../web/reports/${f}.json`, import.meta.url)));
    const ids = new Set(r.reviews.map((x) => x.id)), names = new Set(r.clusters.map((c) => c.name));
    assert.ok(r.clusters.every((c) => c.reviewIds.every((i) => ids.has(i))), f);
    assert.ok([...r.brief.points, ...r.brief.actions].every((x) => names.has(x.issue)), f);
    assert.ok(r.qa.every((q) => q.answer.every((a) => a.ids.every((i) => ids.has(i)))), f);
    assert.ok(r.reviews.every((x) => !("author" in x)), f);
  }
});

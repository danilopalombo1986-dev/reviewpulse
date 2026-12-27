/* Clicks everything, on a desktop and a phone. Run with: npm run test:ui [address] [--live]
   Without --live, Apple and Nebius are replaced by stubs, so it needs no key and no network.
   With --live it uses the real services and NEBIUS_API_KEY. --form skips the saved reports. */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");

const args = process.argv.slice(2), live = args.includes("--live"), formOnly = args.includes("--form"), web = new URL("../web", import.meta.url).pathname;
let base = args.find((a) => a.startsWith("http")), server;
if (!base) {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
  server = createServer(async (q, s) => {
    const path = normalize(decodeURIComponent(new URL(q.url, "http://x").pathname)).replace(/\/$/, "/index.html");
    try { const b = await readFile(join(web, path)); s.writeHead(200, { "Content-Type": types[extname(path)] || "application/octet-stream" }).end(b); } catch { s.writeHead(404).end(); }
  }).listen(0);
  base = `http://127.0.0.1:${server.address().port}/`;
}

const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
const APP = { trackId: 1232780281, trackName: "Notion", artistName: "Notion Labs", averageUserRating: 4.8, userRatingCount: 10, version: "1.0", trackViewUrl: "https://apps.apple.com/app/id1232780281" };
async function stubs(page) {
  let refused = false; // Apple sometimes answers 403 once and then works
  await page.route(/itunes\.apple\.com/, (r) => {
    const u = r.request().url(); if (u.includes("/search") && !refused) { refused = true; return r.fulfill({ status: 403, headers: cors }); }
    const cc = (u.match(/com\/(\w\w)\/rss/) || [])[1];
    const page = +(u.match(/page=(\d+)/) || [])[1] - 1;
    const entry = cc && page < 2 ? Array.from({ length: 50 }, (_, k) => k + page * 50).map((i) => ({ id: { label: `${i}` }, "im:rating": { label: "1" }, title: { label: "Bad" }, content: { label: i < 6 ? "login code never arrives" : "too many ads" }, "im:version": { label: "1.0" }, updated: { label: new Date(Date.now() - i * 864e5 / 2).toISOString() } })) : [];
    r.fulfill({ json: cc ? { feed: { entry } } : { results: [APP] }, headers: cors });
  });
  await page.route(/tokenfactory/, (r) => {
    if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
    if (r.request().headers().authorization === "Bearer wrong") return r.fulfill({ status: 401, body: "no", headers: cors });
    if (r.request().method() === "GET") return r.fulfill({ json: { data: [] }, headers: cors });
    const [sys, user] = r.request().postDataJSON().messages.map((m) => m.content); let out = {}; const j = () => JSON.parse(user);
    if (sys.includes("senior mobile-app")) out = { items: j().map((x) => ({ id: x.id, issues: [/login|code/i.test(x.text) ? "login code not received" : "too many ads"], sentiment: "negative", lang: "en", summary: x.text.slice(0, 60) })) };
    else if (sys.includes("merge near-duplicate")) out = { clusters: j().map((l) => ({ name: l.label.includes("login") ? "Login code missing" : l.label, description: "d", kind: "bug", labels: [l.label] })) };
    else if (sys.includes("check a warning")) out = { confirmed: j().reviews.map((x) => x.id) };
    else if (sys.includes("developer responses")) out = { replies: j().map((x) => ({ id: x.id, reply: "Sorry about that." })) };
    else if (sys.includes("product lead")) out = { headline: "Login codes are missing.", points: [{ issue: j().issues[0].name, text: "Locked out." }], actions: [{ issue: "Invented issue", text: "Must be dropped." }] };
    else if (sys.includes("answer a question")) out = { answer: [{ text: "Codes never arrive.", ids: [j().reviews[0].id, "made-up-id"] }] };
    else if (sys.includes("realistic test data")) out = { reviews: j().countries.map((c) => ({ country: c, stars: 1, title: "Locked out", text: "the login code never comes" })) };
    r.fulfill({ json: { choices: [{ message: { content: JSON.stringify(out) } }], usage: { prompt_tokens: 10, completion_tokens: 5 } }, headers: cors });
  });
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ["--no-sandbox"] });
let clicks = 0;
async function check(name, viewport, mobile) {
  const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, acceptDownloads: true });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(base).origin });
  const page = await ctx.newPage(); const errors = []; page.setDefaultTimeout(live ? 120000 : 8000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/40[13]/.test(m.text())) errors.push(m.text()); });
  if (!live) await stubs(page);
  const click = async (sel) => { const l = typeof sel === "string" ? page.locator(sel).first() : sel; await l.click(); clicks++; };
  const fits = async (where) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: ${where} is wider than the screen`);
  const clip = () => page.evaluate(() => navigator.clipboard.readText());

  // Every link on the home page: sections must scroll into view, reports must open, outside links must answer.
  await page.goto(base); await page.locator("#hero-chart svg").first().waitFor(); await page.locator("#bench .big").first().waitFor();
  const hrefs = await page.locator("a[href]").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
  assert.ok(hrefs.length >= 12);
  for (let i = 0; i < hrefs.length; i++) {
    const h = hrefs[i]; const a = page.locator("a[href]").nth(i); if (!h.startsWith("#") || h === "#main") continue;
    await page.evaluate(() => scrollTo(0, 0)); await click(a);
    if (h.startsWith("#report/")) { await page.locator("#view-report h1").waitFor(); await page.goBack(); await page.locator("#home").waitFor(); }
    else await page.waitForFunction((id) => { const r = document.getElementById(id).getBoundingClientRect(); return r.top > -5 && r.top < innerHeight * 0.6; }, h.slice(1) || "home");
  }
  if (live) for (const h of new Set(hrefs.filter((x) => x.startsWith("http")))) { const r = await fetch(h); assert.ok(r.ok, `${h} answered ${r.status}`); }
  await fits("home"); await page.goto(base + "#report/nothing"); await page.locator(".error").waitFor(); await click("text=Back to the reports");

  // Every control in the three saved reports.
  for (const slug of formOnly ? [] : ["strava", "sonos", "duolingo"]) {
    await page.goto(`${base}#report/${slug}`); await page.locator("#view-report h1").waitFor(); await fits(slug);
    const [dl] = await Promise.all([page.waitForEvent("download"), click("text=Download report")]); const saved = await dl.path();
    for (const chip of await page.locator("section .chips[aria-label='Filter by type'] button").all()) { await click(chip); assert.equal(await chip.getAttribute("aria-pressed"), "true"); assert.ok(await page.locator("tbody tr").count() > 0); }
    await click("section .chips[aria-label='Filter by type'] button");
    const more = page.locator("button", { hasText: /^Show all \d+$/ }).first(); if (await more.isVisible()) await click(more);
    for (const b of await page.locator("#view-report .link, .alarm-card .btn").all()) {
      await click(b); await page.locator("dialog[open] h2").waitFor(); assert.ok(await page.locator("dialog .review").count() > 0);
      assert.ok(await page.evaluate(() => document.querySelector("dialog").scrollWidth <= document.querySelector("dialog").clientWidth + 1), `${name}: dialog is too wide`);
      await click("dialog >> text=Close"); assert.equal(await page.locator("dialog[open]").count(), 0);
    }
    await click("#view-report tbody .link"); await click("text=Copy as Markdown"); assert.match(await clip(), /\*\*Evidence\*\*/);
    await page.fill("#repo", "me/my-app"); const [pop] = await Promise.all([page.waitForEvent("popup"), click("text=Open as GitHub issue")]);
    assert.match(pop.url(), /github\.com/); await pop.close();
    const all = page.locator("dialog button", { hasText: "Show all" }); if (await all.isVisible()) { await click(all); assert.ok(!(await all.isVisible())); }
    await click("dialog >> text=Close");
    for (const q of await page.locator("#ask .chip").all()) { const text = await q.textContent(); await click(q); assert.equal(await page.locator("#ask .answer h3").textContent(), text); await click("#ask .answer summary"); assert.ok(await page.locator("#ask .answer .review").first().isVisible()); }
    await click("#drill summary"); assert.ok(await page.locator("#drill .fakes li").first().isVisible());
    const reply = page.locator(".reply").first(); await click(reply.locator("button")); assert.equal(await clip(), await reply.locator("p").textContent());
    // Without a key, live actions ask for one instead of failing.
    await click("text=Run the drill"); await page.locator("#drill .keybox").waitFor(); await page.fill("#ask-text", "Why?"); await click("#ask form button"); await page.locator("#ask .keybox").waitFor();
    await click("text=Analyse another app"); await page.locator("#home").waitFor(); await page.setInputFiles("#file", saved); await page.waitForURL(/#report\/live/); await page.locator("#view-report h1").waitFor();
  }

  // The form: missing key, wrong key, search by keyboard, a full run, then a question and a drill on the new report.
  await page.goto(`${base}#analyse`); await page.locator("#app").waitFor(); await page.fill("#app", ""); await page.locator("#app").pressSequentially("Notion", { delay: 30 });
  await page.locator("#matches li").first().waitFor();
  if (live && await page.locator("#matches .none").count()) { console.log(`${name}: Apple's search is rate limited, using the link instead`); await page.fill("#app", APP.trackViewUrl); }
  else { await page.keyboard.press("ArrowDown"); await page.keyboard.press("Enter"); assert.match(await page.locator("#picked").textContent(), /Notion/); }
  await click("#go"); assert.match(await page.locator("#run-status").textContent(), /key/i);
  if (!live) { await page.fill("#key", "wrong"); await click("#go"); await page.locator("#run-status .error", { hasText: "rejected" }).waitFor().catch(async () => { throw new Error("wrong key shows: " + await page.locator("#run-status").textContent()); }); }
  for (const c of live ? ["fr", "it", "de"] : ["fr"]) await click(`#countries label:has([value=${c}])`);
  await page.selectOption("#per", live ? "50" : "100"); await page.fill("#key", live ? process.env.NEBIUS_API_KEY : "test"); await click("#go");
  await page.locator("#view-report h1", { hasText: "Notion" }).waitFor(); assert.equal(await page.locator("text=Must be dropped").count(), 0); await fits("new report");
  await page.fill("#ask-text", "What is broken?"); await click("#ask form button"); await page.locator("#ask .answer summary").first().waitFor();
  if (!live) assert.equal(await page.locator("#ask .cite").first().textContent(), "1 review"); // the made-up id is gone
  await page.selectOption("#drill-n", "6"); await click("text=Run the drill"); await page.locator("#drill .verdict").waitFor(); const verdict = await page.locator("#drill .verdict").textContent();
  assert.deepEqual(errors, []); console.log(`${name}: ok (drill: ${verdict})`); await ctx.close();
}
try { await Promise.all([check("desktop", { width: 1280, height: 800 }, false), check("phone", { width: 375, height: 740 }, true)]); console.log(`${clicks} clicks, no error`); } finally { await browser.close(); server && server.close(); }

/* ReviewPulse interface. Review text is untrusted, so everything is built with DOM nodes, never HTML strings. */
import { MODELS, BASE_URL, DRILLS, SHUFFLES, TokenFactory, ask, costOf, fireDrill, issueMarkdown, luckText, markRecent, parseAppId, run, searchApps } from "./engine.js";

const $ = (id) => document.getElementById(id);
const KEY_STORE = "reviewpulse.nebiusKey";
const SAVED = { strava: "Strava", sonos: "Sonos", duolingo: "Duolingo" };
const COUNTRIES = { us: "United States", gb: "United Kingdom", ca: "Canada", au: "Australia", de: "Germany", fr: "France", it: "Italy", es: "Spain", nl: "Netherlands", br: "Brazil", mx: "Mexico", jp: "Japan", kr: "South Korea", in: "India" };
const STATUS = { alarm: "Alarm", watch: "Watch", steady: "Steady" };
const KINDS = { bug: "Bug", ux: "UX", pricing: "Pricing", account: "Account", performance: "Performance", content: "Content", "feature request": "Feature request", other: "Other" };

function el(tag, attrs, ...kids) {
  const n = /^(svg|g|rect|circle|line|text|title)$/.test(tag) ? document.createElementNS("http://www.w3.org/2000/svg", tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? "" : v);
  }
  n.append(...kids.flat(9).filter((k) => k != null && k !== false).map((k) => (k instanceof Node ? k : String(k))));
  return n;
}
const day = (s) => (s ? new Date(s).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const appleImg = (u) => (/^https:\/\/[a-z0-9-]+\.mzstatic\.com\//.test(u || "") ? u : null);
const appIcon = (app, size) => (appleImg(app.icon) ? el("img", { class: "icon", src: app.icon, alt: "", width: size, height: size }) : el("span", { class: "icon" }));
const stars = (n) => el("span", { class: "stars", role: "img", "aria-label": `${n} of 5 stars` }, "★".repeat(n), el("i", {}, "★".repeat(5 - n)));
const badge = (s) => el("span", { class: `badge ${s}` }, STATUS[s]);
const countryName = (cc) => COUNTRIES[cc] || cc.toUpperCase();

let toastTimer;
function toast(msg) { const t = $("toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 2600); }
async function copy(text, what) {
  try { await navigator.clipboard.writeText(text); toast(`${what} copied`); } catch { toast("Your browser blocked copying. Select the text instead."); }
}

/* ---------- Settings and key ---------- */

const store = { get: () => { try { return localStorage.getItem(KEY_STORE) || ""; } catch { return ""; } }, set: (v) => { try { v ? localStorage.setItem(KEY_STORE, v) : localStorage.removeItem(KEY_STORE); } catch { /* storage is off: keep the key in memory only */ } } };
$("key").value = store.get(); $("remember").checked = !!$("key").value;
$("reader").value = MODELS.reader; $("judge").value = MODELS.judge; $("base").value = BASE_URL;
const saveKey = () => store.set($("remember").checked ? $("key").value.trim() : "");
$("remember").addEventListener("change", saveKey); $("key").addEventListener("change", saveKey);
const client = () => new TokenFactory({ apiKey: $("key").value.trim(), baseUrl: $("base").value.trim() || BASE_URL, reader: $("reader").value.trim() || MODELS.reader, judge: $("judge").value.trim() || MODELS.judge });

// Live actions inside a report need a key too: ask for it right where it is needed.
function keyBox(after) {
  const input = el("input", { type: "password", autocomplete: "off", placeholder: "Nebius Token Factory API key", "aria-label": "Nebius Token Factory API key" });
  const box = el("form", { class: "keybox", onsubmit: (e) => { e.preventDefault(); if (!input.value.trim()) return input.focus(); $("key").value = input.value.trim(); saveKey(); box.remove(); after(); } },
    el("p", {}, "This runs live on Nebius Token Factory, so it needs your key. It stays in this browser."), el("div", { class: "inline" }, input, el("button", { class: "btn small" }, "Use this key")));
  return box;
}
function withKey(slot, action) {
  if ($("key").value.trim()) return action();
  const box = keyBox(action); slot.replaceChildren(box); box.querySelector("input").focus();
}
function progressIn(slot) {
  const label = el("span", {}, "Starting"), bar = el("i"); slot.replaceChildren(el("div", { class: "progress" }, label, el("div", { class: "bar" }, bar)));
  return (msg, f) => { label.textContent = msg; if (f != null) bar.style.width = `${Math.round(f * 100)}%`; };
}
const failIn = (slot, e) => slot.replaceChildren(el("p", { class: "error" }, e.message));

/* ---------- The strip chart: every review is a tick, the issue's reviews are dots ---------- */

function strip(result, c, { onpick, compact } = {}) {
  const mine = new Set(c.reviewIds); const rows = Object.keys(c.countries).filter((cc) => result.windows[cc]).slice(0, compact ? 5 : 12);
  const W = compact ? 420 : 560, H = 34; // drawn at its natural size and scaled by CSS
  const wrap = el("div", { class: "strip" });
  for (const cc of rows) {
    const rs = result.reviews.filter((r) => r.country === cc).sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    const w = result.windows[cc], x = (i) => 6 + ((W - 12) * (i + 0.5)) / rs.length, cut = 6 + ((W - 12) * (rs.length - w.recent)) / rs.length;
    const hits = rs.map((r, i) => [r, i]).filter(([r]) => mine.has(r.id)); const rec = hits.filter(([r]) => r.recent).length;
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `${countryName(cc)}: ${rec} of the ${w.recent} newest reviews mention this, against ${hits.length - rec} of the ${w.total - w.recent} older ones` },
      el("rect", { x: cut, y: 0, width: W - 6 - cut, height: H, class: "zone" }),
      rs.map((r, i) => el("line", { x1: x(i), x2: x(i), y1: 12, y2: 22, class: "tick" })),
      hits.map(([r, i]) => el("circle", { cx: x(i), cy: 17, r: 6, class: r.recent ? "dot new" : "dot", ...(onpick ? { onclick: () => onpick(r.id), style: "cursor:pointer" } : {}) }, el("title", {}, `${day(r.date)}, ${r.rating} of 5 stars: ${r.summary || r.title}`))));
    wrap.append(el("div", { class: "strip-row" }, el("span", { class: "strip-name" }, compact ? cc.toUpperCase() : countryName(cc)), svg,
      el("span", { class: "strip-num" }, el("b", {}, rec), ` of ${w.recent} new`, el("br"), el("span", { class: "older" }, `${hits.length - rec} of ${w.total - w.recent} older`))));
  }
  wrap.append(el("div", { class: "strip-key" }, el("span", {}, el("i", { class: "k tick" }), "one review, oldest to newest"), el("span", {}, el("i", { class: "k dot" }), "mentions this problem"), el("span", {}, el("i", { class: "k zone" }), "newest reviews (last 7 days, or the newest third)")));
  return wrap;
}
const evidence = (c) => (c.status === "steady"
  ? `${c.recent} recent, and about ${c.expected} would be normal.`
  : `${plural(c.recent, "recent review")}. About ${c.expected} would be normal. ${c.status === "alarm" ? "Luck alone would do this in" : "But luck alone would do this in"} ${luckText(c.luck)} cases.`);

/* ---------- Report ---------- */

let current = null; // { result, slug }

function renderReport(result, slug) {
  current = { result, slug }; const root = $("view-report");
  const byStatus = (s) => result.clusters.filter((c) => c.status === s); const alarms = byStatus("alarm"), watch = byStatus("watch");
  const open = (c) => showIssue(result, c); const link = (name) => { const c = result.clusters.find((x) => x.name === name); return c ? el("button", { type: "button", class: "link", onclick: () => open(c) }, name) : name; };
  const neg = result.reviews.filter((r) => r.rating <= 2).length; const dates = result.reviews.map((r) => r.date).sort((a, b) => Date.parse(a) - Date.parse(b));

  const head = el("div", { class: "report-head" }, appIcon(result.app, 64), el("div", {},
    el("h1", {}, result.app.name), el("p", { class: "muted" }, `${plural(result.reviews.length, "review")} from ${result.countries.map(countryName).join(", ")}. Collected ${day(result.generatedAt)}. ${neg} have 1 or 2 stars.`)),
    el("div", { class: "actions" }, el("button", { type: "button", class: "btn ghost small", onclick: download }, "Download report"), el("a", { class: "btn ghost small", href: "#analyse" }, "Analyse another app")));

  const alarmBox = alarms.length ? alarms.map((c) => el("article", { class: "card alarm-card" },
    el("div", {}, badge("alarm"), el("h2", {}, c.name), el("p", { class: "lead" }, c.description), el("p", {}, evidence(c)),
      el("p", { class: "muted small" }, `A second model re-read ${c.reviewIds.length + (c.rejected || []).length} reviews and kept ${c.reviewIds.length}.`),
      el("button", { type: "button", class: "btn", onclick: () => open(c) }, `See the ${plural(c.count, "review")}`)), strip(result, c, { compact: true, onpick: () => open(c) })))
    : [el("article", { class: "card quiet" }, badge(watch.length ? "watch" : "steady"), el("h2", {}, "No alarm"), el("p", {}, `${plural(result.tested || result.clusters.length, "problem")} tested. ${watch.length ? `${plural(watch.length, "issue")} to watch, nothing certain.` : "None is rising more than luck would explain."} The complaints below are the usual ones for this app.`))];

  const b = result.brief;
  const brief = el("section", {}, el("h2", {}, "Team brief"), el("div", { class: "card brief" }, el("p", { class: "lead" }, b.headline),
    el("div", { class: "cols" }, el("div", {}, el("h3", {}, "What users feel"), el("ul", {}, b.points.map((p) => el("li", {}, p.text, " ", link(p.issue))))),
      el("div", {}, el("h3", {}, "Next steps"), el("ol", {}, b.actions.map((p) => el("li", {}, p.text, " ", link(p.issue))))))));

  root.replaceChildren(head, el("div", { class: "alarms" }, alarmBox), brief, issuesSection(result, open), drillSection(result), askSection(result), repliesSection(result), runSection(result));
}

function issuesSection(result, open) {
  const body = el("tbody"), more = el("button", { type: "button", class: "btn ghost small" }); let kind = "all", all = false;
  const kinds = ["all", ...new Set(result.clusters.map((c) => c.kind))]; const max = Math.max(...result.clusters.map((c) => c.count), 1);
  const chips = kinds.map((k) => el("button", { type: "button", class: "chip", "aria-pressed": String(k === "all"), onclick: () => { kind = k; chips.forEach((x, i) => x.setAttribute("aria-pressed", String(kinds[i] === k))); draw(); } }, k === "all" ? "All" : KINDS[k] || k));
  function draw() {
    const list = result.clusters.filter((c) => kind === "all" || c.kind === kind); const shown = all ? list : list.slice(0, 10);
    body.replaceChildren(...shown.map((c) => el("tr", {}, el("td", {}, el("button", { type: "button", class: "link strong", onclick: () => open(c) }, c.name), el("p", { class: "muted small" }, c.description)),
      el("td", { "data-l": "Status" }, badge(c.status)), el("td", { "data-l": "Mentions" }, el("span", { class: "meter" }, el("i", { style: `width:${(100 * c.count) / max}%` })), c.count),
      el("td", { "data-l": "Recent / normal" }, `${c.recent} / ${c.expected}`), el("td", { "data-l": "Avg. stars" }, c.avgStars == null ? "" : c.avgStars.toFixed(1)))));
    more.hidden = list.length <= 10; more.textContent = all ? "Show the top 10" : `Show all ${list.length}`;
  }
  more.addEventListener("click", () => { all = !all; draw(); }); draw();
  return el("section", {}, el("h2", {}, "All issues"), el("p", { class: "sub" }, "Alarms first, then by how many stars each issue costs. Open one to see its reviews."), el("div", { class: "chips", role: "group", "aria-label": "Filter by type" }, chips),
    el("div", { class: "card table" }, el("table", {}, el("thead", {}, el("tr", {}, ["Issue", "Status", "Mentions", "Recent / normal", "Avg. stars"].map((h) => el("th", { scope: "col" }, h)))), body)), more);
}

function drillCard(d, live) {
  const caught = d.outcome !== "missed";
  return el("div", { class: "drill-out" }, el("p", { class: `verdict ${caught ? "ok" : "bad"}` }, caught ? (d.outcome === "alarm" ? "Caught. The alarm rang." : "Caught, as something to watch.") : "Missed. No alert was mainly about the fake reviews."),
    el("p", {}, `${d.planted} fake complaints hidden among ${d.total} real reviews. `, d.issue ? `${d.found} of them landed in “${d.issue.name}”${caught ? `: ${d.issue.recent} recent, ${d.issue.expected} normal.` : "."}` : ""),
    el("details", { open: live }, el("summary", {}, "See the fake reviews"), el("ul", { class: "fakes" }, d.fakes.map((f) => el("li", {}, stars(f.rating), " ", el("b", {}, f.title), el("span", { class: "muted" }, ` ${countryName(f.country)}, ${f.caught ? "found" : "not found"}`), el("p", {}, f.text))))));
}
function drillSection(result) {
  const out = el("div"), input = el("input", { id: "drill-text", maxlength: 160, value: DRILLS[0] }), count = el("select", { id: "drill-n" }, [3, 5, 6, 8].map((n) => el("option", { selected: n === 6 }, n)));
  const button = el("button", { class: "btn" }, "Run the drill");
  const go = async () => {
    const problem = input.value.trim(); if (!problem) return input.focus();
    button.disabled = true; const prog = progressIn(out);
    try { const d = await fireDrill(client(), result, problem, +count.value, prog); out.replaceChildren(drillCard(d, true)); } catch (e) { failIn(out, e); } finally { button.disabled = false; }
  };
  if (result.drill) out.replaceChildren(el("p", { class: "muted small" }, `Saved drill: “${result.drill.problem}”`), drillCard(result.drill, false));
  return el("section", { id: "drill" }, el("h2", {}, "Fire drill"), el("p", { class: "sub" }, "Do not trust an alarm you have never heard. Describe a problem: ReviewPulse writes fake complaints in several languages, hides them among the real ones and runs the whole detector again."),
    el("div", { class: "card" }, el("form", { class: "drill-form", onsubmit: (e) => { e.preventDefault(); withKey(out, go); } }, el("div", { class: "field grow" }, el("label", { for: "drill-text" }, "Problem to fake"), input), el("div", { class: "field" }, el("label", { for: "drill-n" }, "Fake reviews"), count), button), out));
}

function answerCard(result, a) {
  const by = new Map(result.reviews.map((r) => [r.id, r]));
  return el("div", { class: "answer" }, el("h3", {}, a.question), a.answer.length ? a.answer.map((s) => el("details", {}, el("summary", {}, s.text, " ", s.ids.length ? el("span", { class: "cite" }, plural(s.ids.length, "review")) : el("span", { class: "cite none" }, "no review behind this")), s.ids.map((id) => reviewCard(by.get(id))))) : el("p", {}, "No answer found in these reviews."));
}
function askSection(result) {
  const out = el("div"), input = el("input", { id: "ask-text", maxlength: 200, placeholder: "Ask anything about these reviews", "aria-label": "Your question" }), button = el("button", { class: "btn" }, "Ask");
  const go = async () => {
    const q = input.value.trim(); if (!q) return input.focus();
    button.disabled = true; out.replaceChildren(el("p", { class: "muted" }, `Reading ${result.reviews.length} reviews`));
    try { out.replaceChildren(answerCard(result, await ask(client(), result, q))); } catch (e) { failIn(out, e); } finally { button.disabled = false; }
  };
  const saved = (result.qa || []).map((a) => el("button", { type: "button", class: "chip", onclick: () => out.replaceChildren(answerCard(result, a)) }, a.question));
  if (result.qa && result.qa[0]) out.replaceChildren(answerCard(result, result.qa[0]));
  return el("section", { id: "ask" }, el("h2", {}, "Ask the reviews"), el("p", { class: "sub" }, "Every sentence of the answer opens the reviews it comes from."), el("div", { class: "card" }, saved.length ? el("div", { class: "chips", role: "group", "aria-label": "Saved questions" }, saved) : null,
    el("form", { class: "inline", onsubmit: (e) => { e.preventDefault(); withKey(out, go); } }, input, button), out));
}

const reviewCard = (r, extra) => el("article", { class: "review", id: null }, el("header", {}, stars(r.rating), el("b", {}, r.title), el("span", { class: "muted" }, `${countryName(r.country)}, ${day(r.date)}${r.version ? `, v${r.version}` : ""}`)),
  r.lang && r.lang !== "en" && r.summary ? el("p", {}, r.summary, el("span", { class: "muted small" }, " (AI summary)")) : null, el("p", { class: r.lang && r.lang !== "en" ? "orig" : "", lang: r.lang || null }, r.text), extra);

function repliesSection(result) {
  const list = result.reviews.filter((r) => r.reply).sort((a, b) => Date.parse(b.date) - Date.parse(a.date)); const box = el("div", { class: "replies" }), more = el("button", { type: "button", class: "btn ghost small" }); let all = false;
  const draw = () => { box.replaceChildren(...(all ? list : list.slice(0, 4)).map((r) => el("div", { class: "card" }, reviewCard(r, el("div", { class: "reply" }, el("p", { lang: r.lang || null }, r.reply), el("button", { type: "button", class: "btn ghost small", onclick: () => copy(r.reply, "Reply") }, "Copy reply")))))); more.hidden = list.length <= 4; more.textContent = all ? "Show fewer" : `Show all ${list.length}`; };
  more.addEventListener("click", () => { all = !all; draw(); }); draw();
  return el("section", {}, el("h2", {}, "Reply drafts"), el("p", { class: "sub" }, "For the newest 1 and 2 star reviews, in the reviewer’s language. Read them before you post: nothing is sent from here."), list.length ? box : el("p", {}, "No 1 or 2 star reviews to answer."), more);
}

function runSection(result) {
  const usd = costOf(result.usage);
  return el("section", {}, el("h2", {}, "This run"), el("div", { class: "card table" }, el("table", { class: "plain" }, el("thead", {}, el("tr", {}, ["Model on Nebius Token Factory", "Calls", "Tokens in", "Tokens out"].map((h) => el("th", { scope: "col" }, h)))),
    el("tbody", {}, Object.entries(result.usage).map(([m, u]) => el("tr", {}, el("td", {}, m), el("td", { "data-l": "Calls" }, u.calls), el("td", { "data-l": "Tokens in" }, u.input.toLocaleString("en-US")), el("td", { "data-l": "Tokens out" }, u.output.toLocaleString("en-US"))))))),
    el("p", { class: "muted small" }, `${result.seconds} seconds${usd == null ? "" : `, about $${usd.toFixed(2)} at list price${result.drill ? ", with the saved fire drill and answers" : ""}`}. Each issue was tested with ${SHUFFLES.toLocaleString("en-US")} shuffles.${(result.emptyCountries || []).length ? ` Apple returned no reviews for ${result.emptyCountries.map(countryName).join(", ")}.` : ""}`), result.note ? el("p", { class: "muted small" }, result.note) : "");
}

function download() {
  const a = el("a", { href: URL.createObjectURL(new Blob([JSON.stringify(current.result)], { type: "application/json" })), download: `reviewpulse-${current.result.app.id}.json` });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/* ---------- One issue ---------- */

function showIssue(result, c) {
  const dlg = $("issue"), by = new Map(result.reviews.map((r) => [r.id, r])), rs = c.reviewIds.map((id) => by.get(id)).filter(Boolean); const md = issueMarkdown(result, c);
  const versions = {}; rs.forEach((r) => { const v = r.version || "unknown"; versions[v] = (versions[v] || 0) + 1; });
  const cards = new Map(rs.map((r) => [r.id, reviewCard(r)])); const repo = el("input", { id: "repo", placeholder: "owner/repository", pattern: "[\\w.\\-]+/[\\w.\\-]+", required: true });
  const pick = (id) => { const n = cards.get(id); if (!n) return; list.querySelectorAll(".flash").forEach((x) => x.classList.remove("flash")); if (n.hidden) showAll(); n.classList.add("flash"); n.scrollIntoView({ block: "center" }); };
  const list = el("div", { class: "review-list" }, [...cards.values()]); const more = el("button", { type: "button", class: "btn ghost small", onclick: () => showAll() }, `Show all ${rs.length} reviews`);
  const showAll = () => { cards.forEach((n) => (n.hidden = false)); more.hidden = true; }; [...cards.values()].forEach((n, i) => (n.hidden = i >= 8)); more.hidden = rs.length <= 8;
  dlg.replaceChildren(el("div", { class: "dlg-head" }, el("div", {}, badge(c.status), " ", el("span", { class: "muted" }, KINDS[c.kind] || c.kind)), el("button", { type: "button", class: "btn ghost small", onclick: () => dlg.close() }, "Close")),
    el("h2", { id: "issue-title", tabindex: "-1" }, c.name), el("p", { class: "lead" }, c.description), el("p", {}, evidence(c)), strip(result, c, { onpick: pick }),
    el("p", { class: "muted small" }, "App versions: ", Object.entries(versions).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([v, n]) => `${v} (${n})`).join(", ")),
    el("form", { class: "handoff", onsubmit: (e) => { e.preventDefault(); window.open(`https://github.com/${repo.value.trim()}/issues/new?title=${encodeURIComponent(md.title)}&body=${encodeURIComponent(md.body)}`, "_blank", "noopener"); } },
      el("label", { for: "repo" }, "Send to the developers"), el("div", { class: "inline" }, repo, el("button", { class: "btn small" }, "Open as GitHub issue"), el("button", { type: "button", class: "btn ghost small", onclick: () => copy(`# ${md.title}\n\n${md.body}`, "Issue") }, "Copy as Markdown"))),
    el("h3", {}, `The ${plural(rs.length, "review")} behind it`), list, more);
  dlg.showModal(); dlg.scrollTop = 0; $("issue-title").focus({ preventScroll: true });
}
$("issue").addEventListener("click", (e) => { if (e.target === $("issue")) $("issue").close(); });

/* ---------- Home ---------- */

const cache = {};
const loadSaved = (slug) => (cache[slug] = cache[slug] || fetch(`reports/${slug}.json`).then((r) => { if (!r.ok) throw new Error("This report could not be loaded."); return r.json(); }).catch((e) => { delete cache[slug]; throw e; }));

async function drawHome() {
  $("gallery").replaceChildren(...Object.entries(SAVED).map(([slug, name]) => el("a", { class: "card app-card", href: `#report/${slug}`, id: `card-${slug}` }, el("h3", {}, name), el("p", { class: "muted" }, "Loading"))));
  for (const slug of Object.keys(SAVED)) loadSaved(slug).then((r) => {
    const top = r.clusters[0], n = r.clusters.filter((c) => c.status === "alarm").length;
    $(`card-${slug}`).replaceChildren(el("div", { class: "app-top" }, appIcon(r.app, 44), el("h3", {}, SAVED[slug]), badge(n ? "alarm" : r.clusters.some((c) => c.status === "watch") ? "watch" : "steady")), el("p", {}, n ? `${top.name}: ${top.recent} recent reviews, ${top.expected} would be normal.` : r.brief.headline), el("p", { class: "muted small" }, `${r.reviews.length} reviews, ${r.countries.length} countries, ${day(r.generatedAt)}`));
    if (slug === "strava") {
      const c = r.clusters[0]; $("hero-chart").replaceChildren(el("figcaption", {}, badge(c.status), el("b", {}, `Strava, ${day(r.generatedAt)}: ${c.name.toLowerCase()}`), el("p", { class: "muted" }, evidence(c))), strip(r, c, { compact: true, onpick: () => (location.hash = "#report/strava") }));
    }
  }).catch((e) => $(`card-${slug}`).replaceChildren(el("h3", {}, SAVED[slug]), el("p", { class: "error" }, e.message)));
  try {
    const b = await (await fetch("bench.json")).json(); const of = (n, s) => b.drills.filter((d) => d.planted === n && s.includes(d.outcome)).length, tot = (n) => b.drills.filter((d) => d.planted === n).length;
    const runs = b.nulls.reduce((s, x) => s + x.runs, 0), wrong = b.nulls.reduce((s, x) => s + x.falseAlarms, 0);
    const card = (big, title, text) => el("div", { class: "card" }, el("b", { class: "big" }, big), el("h3", {}, title), el("p", { class: "muted" }, text));
    $("bench").replaceChildren(card(`${of(5, ["alarm", "watch"])} of ${tot(5)}`, "caught with 5 fake reviews", `${of(5, ["alarm"])} as an alarm, ${of(5, ["watch"])} as a softer “watch”. Five in 500 is one review in a hundred.`), card(`${of(3, ["alarm", "watch"])} of ${tot(3)}`, "caught with 3 fake reviews", "This is the limit: three complaints often look like luck, so the alarm stays quiet."), card(`${((100 * wrong) / runs).toFixed(1)}%`, "false alarms", `${wrong} of ${runs} runs with shuffled dates, where nothing was really rising.`));
    $("bench").after(el("p", { class: "note" }, `Small test, run on ${day(b.date)} on ${b.nulls.length} apps. `, el("a", { href: "https://github.com/danilopalombo1986-dev/reviewpulse/tree/main/bench" }, "Script and full results")));
  } catch { $("bench").replaceChildren(el("p", { class: "error" }, "The results could not be loaded.")); }
}

/* ---------- Analyse form ---------- */

$("countries").append(...Object.entries(COUNTRIES).map(([cc, name]) => el("label", { class: "chip" }, el("input", { type: "checkbox", value: cc, checked: ["us", "gb", "de", "fr", "it"].includes(cc) }), name)));
let picked = null, searchTimer, searchNo = 0, active = -1;
const closeMatches = () => { $("matches").hidden = true; $("app").setAttribute("aria-expanded", "false"); $("app").removeAttribute("aria-activedescendant"); active = -1; };
function choose(a) { picked = a; $("app").value = a.name; $("picked").replaceChildren(appIcon(a, 28), `${a.name}, by ${a.developer}`); $("picked").hidden = false; closeMatches(); }
$("app").addEventListener("input", () => {
  picked = null; $("picked").hidden = true; clearTimeout(searchTimer); const q = $("app").value.trim(), no = ++searchNo;
  if (q.length < 2 || parseAppId(q)) return closeMatches();
  searchTimer = setTimeout(async () => {
    let found = [], none = "No app found. Paste its App Store link instead.";
    try { found = await searchApps(q); } catch (e) { none = e.message; }
    if (no !== searchNo) return; active = -1;
    $("matches").replaceChildren(...(found.length ? found.map((a, i) => el("li", { role: "option", id: `match-${i}`, "aria-selected": "false", onmousedown: (e) => { e.preventDefault(); choose(a); } }, appIcon(a, 32), el("span", {}, el("b", {}, a.name), el("small", {}, a.developer)))) : [el("li", { class: "none" }, none)]));
    $("matches").hidden = false; $("app").setAttribute("aria-expanded", "true");
  }, 450); // Apple allows about 20 searches a minute
});
$("app").addEventListener("keydown", (e) => {
  const opts = [...$("matches").querySelectorAll("[role=option]")]; if ($("matches").hidden || !opts.length) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); active = (active + (e.key === "ArrowDown" ? 1 : -1) + opts.length) % opts.length; opts.forEach((o, i) => o.setAttribute("aria-selected", String(i === active))); $("app").setAttribute("aria-activedescendant", opts[active].id); }
  else if (e.key === "Enter") { e.preventDefault(); opts[Math.max(0, active)].dispatchEvent(new MouseEvent("mousedown", { cancelable: true })); } else if (e.key === "Escape") closeMatches();
});
$("app").addEventListener("blur", closeMatches);

$("form").addEventListener("submit", async (e) => {
  e.preventDefault(); const slot = $("run-status"), fail = (msg, field) => { failIn(slot, new Error(msg)); field && field.focus(); };
  const countries = [...$("countries").querySelectorAll("input:checked")].map((i) => i.value);
  if (!countries.length) return fail("Pick at least one country.");
  if (!$("key").value.trim()) return fail("Add your Nebius Token Factory key, or open one of the saved reports above.", $("key"));
  saveKey(); $("go").disabled = true; const prog = progressIn(slot); slot.scrollIntoView({ block: "center" }); // the progress bar starts below the fold
  try {
    let id = picked ? picked.id : parseAppId($("app").value);
    if (!id) { const [first] = await searchApps($("app").value.trim(), countries[0]); if (!first) throw new Error("No app found with that name. Paste its App Store link instead."); choose(first); id = first.id; }
    const result = await run({ app: id, countries, perCountry: +$("per").value }, client(), prog);
    slot.replaceChildren(); cache.live = Promise.resolve(result); location.hash === "#report/live" ? route() : (location.hash = "#report/live");
  } catch (err) { failIn(slot, err); } finally { $("go").disabled = false; }
});

$("open-file").addEventListener("click", () => $("file").click());
$("file").addEventListener("change", async () => {
  const f = $("file").files[0]; $("file").value = ""; if (!f) return;
  try { const r = JSON.parse(await f.text()); if (r.format !== 2 || !Array.isArray(r.reviews) || !Array.isArray(r.clusters)) throw 0; cache.live = Promise.resolve(r); location.hash === "#report/live" ? route() : (location.hash = "#report/live"); } catch { failIn($("run-status"), new Error("That file is not a ReviewPulse report.")); }
});

/* ---------- Navigation ---------- */

async function route() {
  const hash = location.hash.slice(1), m = hash.match(/^report\/(\w+)$/); if ($("issue").open) $("issue").close();
  if (m) {
    const root = $("view-report"); $("view-home").hidden = true; root.hidden = false; root.replaceChildren(el("p", { class: "muted loading" }, "Loading the report")); window.scrollTo(0, 0);
    try {
      if (m[1] !== "live" && !SAVED[m[1]]) throw new Error("There is no report with this name.");
      if (m[1] === "live" && !cache.live) throw new Error("That report was not saved. Run the analysis again, or open the file you downloaded.");
      const r = await (m[1] === "live" ? cache.live : loadSaved(m[1])); if (location.hash.slice(1) !== hash) return;
      markRecent(r.reviews); renderReport(r, m[1]); document.title = `${r.app.name}: ReviewPulse report`;
    } catch (e) { root.replaceChildren(el("p", { class: "error loading" }, e.message), el("a", { class: "btn", href: "#reports" }, "Back to the reports")); }
    return;
  }
  $("view-report").hidden = true; $("view-home").hidden = false; document.title = "ReviewPulse: a smoke detector for App Store reviews";
  const target = hash && document.getElementById(hash); target && hash !== "home" ? target.scrollIntoView() : window.scrollTo(0, 0);
}
window.addEventListener("hashchange", route);
drawHome(); route();

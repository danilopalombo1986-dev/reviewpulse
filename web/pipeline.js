/* ReviewPulse pipeline (browser). Same logic as the Python package in ../reviewpulse. */
(function (root) {
  "use strict";
  // Apple's feed often answers 200 with no entries even when reviews exist: ask again, alternating spelling and cache-buster.
  const FEED = (cc, page, app, t) => `https://itunes.apple.com/${cc}/rss/customerreviews/page=${page}/id=${app}/` +
    (t % 2 ? "sortBy=mostRecent" : "sortby=mostrecent") + "/json" + (t % 4 > 1 ? "?cb=" + Math.floor(Math.random() * 1e9) : "");
  const FEED_TRIES = 40;
  const LOOKUP = (app, cc) => `https://itunes.apple.com/lookup?id=${app}&country=${cc}`;

  const PROMPTS = {
    tag: `You are a senior mobile-app product analyst. For each App Store review you get, extract:
- "issues": 0-3 short problem labels in English, lowercase, 2-6 words, specific and reusable across reviews
  (good: "app crashes on launch", "login code not received"; bad: "bad", "problem").
  Praise is not an issue. Feature requests are issues starting with "wants ".
- "sentiment": "negative" | "mixed" | "positive"
- "lang": ISO 639-1 language code of the review
- "summary": one English sentence, max 20 words
Return {"items":[{"id":..., "issues":[...], "sentiment":..., "lang":..., "summary":...}, ...]} with one item per review, same ids.`,
    cluster: `You merge near-duplicate problem labels from app reviews into a clean issue taxonomy.
Given labels with counts, return {"clusters":[{"name": short English title, "description": one sentence explaining the user problem,
"kind": "bug"|"ux"|"pricing"|"account"|"performance"|"content"|"feature request"|"other", "labels":[exact input labels]}]}.
Group only labels about the same underlying problem, so that one fix would address them all; never make catch-all clusters.
Use each label at most once, and leave out labels that fit nowhere. Prefer 8-20 clusters. Do not invent labels.`,
    assign: `Assign each leftover app-review label to the issue it belongs to. Return {"items":[{"label": exact input label, "issue": exact issue name or null}]}.
Assign a label only if it clearly describes that same problem, otherwise use null. Do not invent issues.`,
    verify: `You check a warning before it reaches the app team. You get one issue and the reviews filed under it.
Return {"confirmed":[ids of the reviews whose own text clearly reports exactly this issue]}. Be strict: leave out loosely related reviews.`,
    reply: (app) => `You write public developer responses to App Store reviews for the app "${app}".
Rules: reply in the reviewer's language; 2-4 sentences; warm, specific to what they wrote, no blame;
acknowledge the problem, give a concrete next step (update, workaround, or contact support), never promise dates or refunds;
never claim the team is already investigating, fixing or planning something, and never invent features, settings or workarounds;
no emojis, no marketing. Return {"replies":[{"id":..., "reply":...}]}.`,
    brief: `You are the product lead. Write a short weekly brief (max 120 words, English, plain text, no markdown headings)
for the app team: what users are most upset about, what is growing fast, and the 3 actions with the best impact.
"growth" compares the newest reviews with the older ones: above 1 the issue is growing, below 1 it is fading. Only call an issue growing if growth is above 1.2.`,
  };

  function parseAppId(s) {
    s = (s || "").trim();
    if (/^\d+$/.test(s)) return s;
    const m = s.match(/id(\d{6,})/);
    if (!m) throw new Error("That is not an App Store link or numeric app ID.");
    return m[1];
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function getJSON(url) {
    for (let a = 0; a < 4; a++) {
      try {
        const r = await fetch(url);
        if (r.ok) return await r.json();
        if ([400, 403, 404].includes(r.status)) return null;
      } catch (e) { /* retry */ }
      await sleep(1200 * (a + 1));
    }
    return null;
  }
  const lab = (d, k) => (d && d[k] && typeof d[k] === "object" ? d[k].label : undefined);

  async function appInfo(app, cc) {
    const d = (await getJSON(LOOKUP(app, cc))) || {};
    const r = (d.results || [])[0] || {};
    return { id: app, name: r.trackName, developer: r.artistName, icon: r.artworkUrl100, rating: r.averageUserRating,
      ratingCount: r.userRatingCount, version: r.version, url: r.trackViewUrl };
  }

  async function feedPage(app, cc, page) {
    for (let t = 0; t < FEED_TRIES; t++) {
      const d = (await getJSON(FEED(cc, page, app, t))) || {};
      let entries = (d.feed || {}).entry || [];
      if (!Array.isArray(entries)) entries = [entries];
      entries = entries.filter((e) => e["im:rating"]);
      if (entries.length) return entries;
      await sleep(250);
    }
    return [];
  }

  async function fetchReviews(app, countries, perCountry, onProgress) {
    const out = [];
    for (const cc of countries) {
      let got = 0; const seen = new Set();
      for (let page = 1; page <= 10 && got < perCountry; page++) {
        const entries = await feedPage(app, cc, page);
        for (const e of entries) {
          if (got >= perCountry) break;
          if (seen.has(lab(e, "id"))) continue;
          seen.add(lab(e, "id"));
          out.push({ id: `${cc}-${lab(e, "id")}`, country: cc, rating: +lab(e, "im:rating") || 0, title: lab(e, "title") || "",
            text: lab(e, "content") || "", version: lab(e, "im:version"), date: lab(e, "updated"), author: lab(e.author || {}, "name") });
          got++;
        }
        if (entries.length < 50) break;
      }
      onProgress && onProgress(`Fetched ${out.length} reviews (${cc} done)`);
    }
    return out;
  }

  function parseJSON(txt) {
    txt = (txt || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim().replace(/^```(?:json)?/m, "").replace(/```\s*$/m, "").trim();
    try { return JSON.parse(txt); } catch (e) {
      const m = txt.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
      if (m) return JSON.parse(m[1]);
      throw new Error("The model did not return JSON: " + txt.slice(0, 160));
    }
  }

  class TokenFactory {
    constructor({ apiKey, model, baseUrl }) {
      if (!apiKey) throw new Error("Add your Nebius Token Factory API key in the settings.");
      this.key = apiKey; this.model = model; this.base = baseUrl.replace(/\/?$/, "/");
      this.usage = { prompt_tokens: 0, completion_tokens: 0, calls: 0 };
    }
    async chat(system, user, { temperature = 0.2, max_tokens = 16000, think = false } = {}) {
      let last;
      // Reasoning can eat the whole token budget and return nothing; these steps do not need it (4x cheaper).
      let extra = think ? {} : { reasoning_effort: "none" };
      for (let a = 0; a < 4; a++) {
        try {
          const r = await fetch(this.base + "chat/completions", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + this.key },
            body: JSON.stringify({ model: this.model, temperature, max_tokens, ...extra,
              messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
          });
          if (r.ok) {
            const d = await r.json(); const u = d.usage || {};
            this.usage.prompt_tokens += u.prompt_tokens || 0; this.usage.completion_tokens += u.completion_tokens || 0; this.usage.calls++;
            return d.choices[0].message.content || "";
          }
          if (r.status === 400 && extra.reasoning_effort) { extra = {}; continue; } // model without that switch
          last = `Nebius returned HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`;
          if ([400, 401, 403, 404].includes(r.status)) break;
        } catch (e) { last = e.message; }
        await sleep(2000 * (a + 1));
      }
      throw new Error(last || "Unknown error calling Nebius");
    }
    async chatJSON(system, user, opts) {
      for (let a = 0; ; a++) {
        const txt = await this.chat(system + "\nAnswer with valid JSON only, no prose, no code fences.", user, opts);
        try { return parseJSON(txt); } catch (e) { if (a === 2) throw e; } // empty or cut answer: ask again
      }
    }
  }

  const chunks = (xs, n) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

  async function tagReviews(llm, reviews, onProgress, batch = 25) {
    let done = 0;
    const work = chunks(reviews, batch).map((b) => async () => {
      const payload = b.map((r) => ({ id: r.id, stars: r.rating, title: r.title, text: r.text.slice(0, 1200) }));
      const res = await llm.chatJSON(PROMPTS.tag, JSON.stringify(payload));
      const by = Object.fromEntries((res.items || []).map((x) => [x.id, x]));
      for (const r of b) {
        const it = by[r.id] || {};
        r.issues = (it.issues || []).filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim().toLowerCase()).slice(0, 3);
        r.sentiment = it.sentiment || (r.rating <= 2 ? "negative" : r.rating >= 4 ? "positive" : "mixed");
        r.lang = it.lang || "en"; r.summary = it.summary || "";
      }
      done += b.length; onProgress && onProgress(`AI read ${done}/${reviews.length} reviews`, done / reviews.length);
    });
    await pool(work, 4);
  }

  async function pool(tasks, n) {
    const q = tasks.slice(); const runners = Array.from({ length: n }, async () => { while (q.length) await q.shift()(); });
    await Promise.all(runners);
  }

  async function clusterIssues(llm, reviews) {
    const counts = {};
    reviews.forEach((r) => (r.issues || []).forEach((l) => (counts[l] = (counts[l] || 0) + 1)));
    const labels = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 300).map(([label, count]) => ({ label, count }));
    if (!labels.length) return [];
    const res = await llm.chatJSON(PROMPTS.cluster, JSON.stringify(labels), { max_tokens: 16000 });
    const seen = new Set(); const out = [];
    for (const c of res.clusters || []) {
      const labs = (c.labels || []).filter((l) => counts[l] && !seen.has(l));
      if (!labs.length) continue;
      labs.forEach((l) => seen.add(l));
      out.push({ name: c.name || labs[0], description: c.description || "", kind: c.kind || "other", labels: labs });
    }
    const left = Object.keys(counts).filter((l) => !seen.has(l));
    if (left.length && out.length) { // labels the model dropped: second, smaller question
      const names = Object.fromEntries(out.map((c) => [c.name, c]));
      const res2 = await llm.chatJSON(PROMPTS.assign, JSON.stringify({ issues: Object.keys(names), labels: left }));
      for (const it of res2.items || []) {
        if (left.includes(it.label) && names[it.issue] && !seen.has(it.label)) { names[it.issue].labels.push(it.label); seen.add(it.label); }
      }
    }
    Object.keys(counts).forEach((l) => { if (!seen.has(l) && counts[l] > 1) out.push({ name: l, description: "", kind: "other", labels: [l] }); });
    return out;
  }

  // Popular apps fill the whole sample in a few days: then the newest third is "recent" and the rest is the baseline.
  function recentWindow(dates, recentDays) {
    const now = dates.length ? Math.max(...dates) : Date.now();
    const cut = now - recentDays * 864e5;
    if (dates.filter((d) => d < cut).length < dates.length / 4) {
      const c = dates.slice().sort((a, b) => b - a)[Math.max(1, Math.floor(dates.length / 3)) - 1];
      const h = Math.max(1, Math.round((now - c) / 36e5));
      return [c, h < 48 ? `last ${h} hours` : `last ${Math.round(h / 24)} days`];
    }
    return [cut, `last ${recentDays} days`];
  }

  function scoreClusters(clusters, reviews, recentDays = 7) {
    const dt = (s) => { const t = Date.parse(s); return isNaN(t) ? null : t; };
    const dates = reviews.map((r) => dt(r.date)).filter((x) => x);
    const now = dates.length ? Math.max(...dates) : Date.now();
    const [cut, window] = recentWindow(dates, recentDays);
    const isRecent = (r) => (dt(r.date) || now) >= cut;
    const lab2c = {}; clusters.forEach((c, i) => c.labels.forEach((l) => (lab2c[l] = i)));
    const members = clusters.map(() => new Set());
    reviews.forEach((r) => (r.issues || []).forEach((l) => { if (l in lab2c && !(clusters[lab2c[l]].rejected || []).includes(r.id)) members[lab2c[l]].add(r); }));
    reviews.forEach((r) => delete r.clusters);
    const recentTotal = reviews.filter(isRecent).length || 1;
    const olderTotal = Math.max(1, reviews.length - recentTotal);
    clusters.forEach((c, i) => {
      const rs = [...members[i]]; const rec = rs.filter(isRecent);
      c.window = window; c.count = rs.length; c.recent = rec.length;
      c.avgStars = rs.length ? +(rs.reduce((s, r) => s + r.rating, 0) / rs.length).toFixed(2) : null;
      const cnt = {}; rs.forEach((r) => (cnt[r.country] = (cnt[r.country] || 0) + 1));
      c.countries = Object.fromEntries(Object.entries(cnt).sort((a, b) => b[1] - a[1]));
      const shareRecent = rec.length / recentTotal, shareOlder = (rs.length - rec.length) / olderTotal;
      c.growth = +((shareRecent + 0.01) / (shareOlder + 0.01)).toFixed(2);
      c.emerging = rec.length >= 3 && c.growth >= 2;
      c.impact = +(rs.length * (5 - (c.avgStars || 5)) + 2 * rec.length * (c.emerging ? Math.min(c.growth, 5) : 1)).toFixed(1);
      c.examples = rs.slice().sort((a, b) => a.rating - b.rating || b.text.length - a.text.length).slice(0, 3).map((r) => r.id);
      rs.forEach((r) => (r.clusters = (r.clusters || []).concat(c.name)));
    });
    return clusters.sort((a, b) => b.impact - a.impact);
  }

  // A false alarm costs trust: re-read the reviews behind each emerging issue, drop the ones that do not
  // really report it, then score again.
  async function verifyEmerging(llm, clusters, reviews) {
    const hot = clusters.filter((c) => c.emerging);
    if (!hot.length) return clusters;
    await pool(hot.map((c) => async () => {
      const rs = reviews.filter((r) => (r.clusters || []).includes(c.name));
      const res = await llm.chatJSON(PROMPTS.verify, JSON.stringify({ issue: c.name, description: c.description,
        reviews: rs.map((r) => ({ id: r.id, title: r.title, text: r.text.slice(0, 800) })) }));
      const ok = new Set(res.confirmed || []);
      c.rejected = rs.filter((r) => !ok.has(r.id)).map((r) => r.id);
    }), 4);
    return scoreClusters(clusters, reviews).filter((c) => c.count);
  }

  async function draftReplies(llm, appName, reviews, limit = 15) {
    const targets = reviews.filter((r) => r.rating <= 2 && r.text).sort((a, b) => (b.date || "").localeCompare(a.date || "")).slice(0, limit);
    await pool(chunks(targets, 10).map((b) => async () => {
      const payload = b.map((r) => ({ id: r.id, lang: r.lang, stars: r.rating, title: r.title, text: r.text.slice(0, 1000), known_issue: (r.clusters || [])[0] || null }));
      const res = await llm.chatJSON(PROMPTS.reply(appName), JSON.stringify(payload));
      const by = Object.fromEntries((res.replies || []).map((x) => [x.id, x.reply]));
      b.forEach((r) => { if (by[r.id]) r.replyDraft = by[r.id]; });
    }), 2);
  }

  async function teamBrief(llm, appName, clusters) {
    if (!clusters.length) return "No recurring problems found in these reviews.";
    const top = [...clusters.filter((c) => c.emerging), ...clusters.filter((c) => !c.emerging)].slice(0, 12).map(({ name, description, count, recent, avgStars, growth, emerging }) => ({ name, description, count, recent, avgStars, growth, emerging }));
    return (await llm.chat(PROMPTS.brief, `App: ${appName}\nIssue clusters (emerging first, then by impact):\n${JSON.stringify(top)}`, { max_tokens: 4000 })).replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  }

  async function run({ appInput, countries, perCountry, apiKey, model, baseUrl, replies = 15 }, onProgress) {
    const app = parseAppId(appInput);
    const llm = new TokenFactory({ apiKey, model, baseUrl });
    onProgress("Looking up the app…", 0.02);
    const info = await appInfo(app, countries[0]);
    if (!info.name) throw new Error("App not found in the App Store of " + countries[0].toUpperCase());
    const reviews = await fetchReviews(app, countries, perCountry, (m) => onProgress(m, 0.08));
    if (!reviews.length) throw new Error("No reviews found for this app in these countries.");
    await tagReviews(llm, reviews, (m, f) => onProgress(m, 0.1 + 0.6 * f));
    onProgress("AI is grouping issues…", 0.75);
    let clusters = scoreClusters(await clusterIssues(llm, reviews), reviews);
    onProgress("AI is double-checking the alerts…", 0.8);
    clusters = await verifyEmerging(llm, clusters, reviews);
    onProgress("AI is drafting replies…", 0.85);
    await draftReplies(llm, info.name, reviews, replies);
    onProgress("AI is writing the team brief…", 0.95);
    const brief = await teamBrief(llm, info.name, clusters);
    return { app: info, countries, generatedAt: new Date().toISOString(), model: llm.model, usage: llm.usage, brief, clusters, reviews };
  }

  root.ReviewPulse = { run, parseAppId, parseJSON, scoreClusters, PROMPTS };
  if (typeof module !== "undefined") module.exports = root.ReviewPulse;
})(typeof window !== "undefined" ? window : globalThis);

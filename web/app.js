/* ReviewPulse UI: builds the report with DOM APIs (no innerHTML for review text). */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const KEY_STORE = "reviewpulse.nebiusKey";

  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === "class") n.className = v; else if (k === "style") n.style.cssText = v; else n.setAttribute(k, v);
    }
    for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) n.append(k instanceof Node ? k : String(k));
    return n;
  }
  const stars = (n) => el("span", { class: "stars" }, "★".repeat(n) + "☆".repeat(5 - n));
  const tag = (t, hot) => el("span", { class: "tag" + (hot ? " hot" : "") }, t);
  const safeUrl = (u) => (typeof u === "string" && u.startsWith("https://") ? u : null);

  function renderReport(res) {
    const root = $("report"); root.replaceChildren();
    const byId = Object.fromEntries(res.reviews.map((r) => [r.id, r]));
    const neg = res.reviews.filter((r) => r.rating <= 2).length;
    const emerging = res.clusters.filter((c) => c.emerging);
    const icon = safeUrl(res.app.icon);
    root.append(
      el("div", { class: "top" }, icon ? el("img", { src: icon, alt: "" }) : null,
        el("div", {}, el("h2", {}, res.app.name || res.app.id),
          el("div", { class: "muted" }, `${res.app.developer || ""} · App Store rating ${res.app.rating ? res.app.rating.toFixed(2) : "n/a"} (${res.app.ratingCount || 0} ratings) · ${res.generatedAt.slice(0, 16).replace("T", " ")} UTC`))),
      el("div", { class: "kpis" },
        [[res.reviews.length, "reviews analysed"], [res.countries.length, "countries"], [neg, "1-2 star reviews"],
          [res.clusters.length, "issue clusters"], [emerging.length, "emerging issues"]].map(([v, t]) => el("div", { class: "kpi" }, el("b", {}, v), t))),
      el("h2", {}, "Team brief"), el("div", { class: "brief" }, res.brief || ""),
      el("h2", {}, "Emerging issues"),
      ...(emerging.length ? emerging.map((c) => el("div", { class: "card" }, tag(`×${c.growth}`, true), " ", el("b", {}, c.name),
        `: ${c.recent} reviews in the ${c.window || "last 7 days"}. ${c.description || ""}`)) : [el("p", { class: "muted" }, "No issue is growing abnormally.")]));

    const maxc = Math.max(1, ...res.clusters.map((c) => c.count));
    const table = el("table", {}, el("tr", {}, ["Issue", "Type", "Reviews", "Recent", "Avg ★", "Countries"].map((h) => el("th", {}, h))));
    res.clusters.slice(0, 20).forEach((c) => table.append(el("tr", {},
      el("td", {}, el("b", {}, c.name), " ", c.emerging ? tag(`emerging ×${c.growth}`, true) : null,
        el("div", { class: "muted" }, c.description || ""),
        c.examples.filter((x) => byId[x]).map((x) => el("div", { class: "muted" }, `“${(byId[x].title || byId[x].text).slice(0, 90)}” `, stars(byId[x].rating)))),
      el("td", {}, tag(c.kind)),
      el("td", {}, String(c.count), el("div", { class: "minibar", style: `width:${Math.round((100 * c.count) / maxc)}%` })),
      el("td", {}, String(c.recent)), el("td", {}, c.avgStars == null ? "" : String(c.avgStars)),
      el("td", {}, Object.entries(c.countries).slice(0, 4).map(([k, v]) => tag(`${k} ${v}`))))));
    root.append(el("h2", {}, "Issues by impact"), table, el("h2", {}, "Reply drafts for recent negative reviews"));

    const withReply = res.reviews.filter((r) => r.replyDraft).slice(0, 20);
    if (!withReply.length) root.append(el("p", { class: "muted" }, "None."));
    withReply.forEach((r) => {
      const btn = el("button", { type: "button" }, "Copy reply");
      btn.addEventListener("click", () => { navigator.clipboard.writeText(r.replyDraft); btn.textContent = "Copied"; });
      root.append(el("div", { class: "card" }, stars(r.rating), " ", el("b", {}, r.title),
        el("span", { class: "muted" }, ` · ${r.country} · v${r.version || "?"} · ${(r.date || "").slice(0, 10)}`),
        el("div", {}, r.text.slice(0, 500)), el("div", {}, (r.clusters || []).map((x) => tag(x))),
        el("div", { class: "reply" }, r.replyDraft), btn));
    });
    const u = res.usage || {};
    const dl = el("button", { type: "button", class: "ghost" }, "Download JSON");
    dl.addEventListener("click", () => {
      const a = el("a", { href: URL.createObjectURL(new Blob([JSON.stringify(res, null, 1)], { type: "application/json" })), download: `reviewpulse-${res.app.id}.json` });
      a.click();
    });
    root.append(el("p", { class: "muted" }, `Model ${res.model} on Nebius Token Factory · ${u.calls || 0} calls · ${u.prompt_tokens || 0} input / ${u.completion_tokens || 0} output tokens`), dl);
    root.scrollIntoView({ behavior: "smooth" });
  }

  function setBusy(b) { $("go").disabled = b; $("sample").disabled = b; $("progress").classList.toggle("hidden", !b); }
  function progress(msg, f) { $("status").textContent = msg; $("status").className = "muted"; if (f != null) $("progress").firstElementChild.style.width = Math.round(f * 100) + "%"; }

  const saved = localStorage.getItem(KEY_STORE);
  if (saved) { $("key").value = saved; $("remember").checked = true; }

  $("form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const apiKey = $("key").value.trim();
    if ($("remember").checked && apiKey) localStorage.setItem(KEY_STORE, apiKey); else localStorage.removeItem(KEY_STORE);
    if (!apiKey) { document.querySelector("details").open = true; $("key").focus(); $("status").textContent = "Add your Nebius Token Factory API key first."; $("status").className = "err"; return; }
    setBusy(true);
    try {
      const res = await ReviewPulse.run({
        appInput: $("app").value, countries: $("countries").value.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
        perCountry: Math.max(20, Math.min(500, +$("per").value || 100)), apiKey, model: $("model").value.trim(), baseUrl: $("base").value.trim(),
      }, progress);
      progress("Done.", 1); renderReport(res);
    } catch (e) { $("status").textContent = e.message; $("status").className = "err"; }
    finally { setBusy(false); }
  });

  $("sample").addEventListener("click", async () => {
    setBusy(true); progress("Loading sample report…", 0.5);
    try {
      const r = await fetch("samples/sample.json");
      if (!r.ok) throw new Error("Sample report not available yet.");
      renderReport(await r.json()); progress("Sample report: a real analysis saved from a previous run.", 1);
    } catch (e) { $("status").textContent = e.message; $("status").className = "err"; }
    finally { setBusy(false); }
  });
})();

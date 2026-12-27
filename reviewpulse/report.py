"""Render a self-contained HTML dashboard from the analysis result."""
from __future__ import annotations
import html
import json

CSS = """
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;background:#0f1115;color:#e7e9ee}
main{max-width:1100px;margin:0 auto;padding:28px 20px 60px}h1{font-size:26px;margin:0}h2{font-size:18px;margin:34px 0 12px}
.top{display:flex;gap:16px;align-items:center}.top img{width:64px;height:64px;border-radius:14px}
.muted{color:#9aa3b2}.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-top:20px}
.kpi{background:#181b22;border:1px solid #262b36;border-radius:12px;padding:14px}.kpi b{display:block;font-size:24px}
.brief{background:#14261c;border:1px solid #23523a;border-radius:12px;padding:16px;white-space:pre-wrap}
table{width:100%;border-collapse:collapse;background:#181b22;border-radius:12px;overflow:hidden}
th,td{padding:10px 12px;border-bottom:1px solid #262b36;text-align:left;vertical-align:top}th{color:#9aa3b2;font-weight:600;font-size:13px}
.tag{display:inline-block;padding:1px 8px;border-radius:99px;font-size:12px;background:#262b36;margin:0 4px 4px 0}
.hot{background:#5a1d1d;color:#ffb4b4}.bar{height:6px;background:#2b6cff;border-radius:3px}
.card{background:#181b22;border:1px solid #262b36;border-radius:12px;padding:14px;margin-bottom:12px}
.stars{color:#ffcc4d}.reply{margin-top:10px;padding:10px;border-left:3px solid #2b6cff;background:#131722;white-space:pre-wrap}
button{background:#2b6cff;color:#fff;border:0;border-radius:8px;padding:6px 10px;cursor:pointer;margin-top:8px}
footer{margin-top:40px;font-size:13px}
"""


def e(s) -> str:
    return html.escape(str(s if s is not None else ""))


def render(result: dict) -> str:
    app, cl, rv = result["app"], result["clusters"], result["reviews"]
    rid = {r["id"]: r for r in rv}
    maxc = max([c["count"] for c in cl] or [1])
    neg = sum(1 for r in rv if r["rating"] <= 2)
    emerging = [c for c in cl if c.get("emerging")]
    rows = []
    for c in cl[:20]:
        ex = "".join(f"<div class='muted'>“{e((rid[x]['title'] or rid[x]['text'])[:90])}” <span class='stars'>{'★' * rid[x]['rating']}</span></div>" for x in c["examples"] if x in rid)
        rows.append(
            f"<tr><td><b>{e(c['name'])}</b> {'<span class=\"tag hot\">emerging ×' + e(c['growth']) + '</span>' if c.get('emerging') else ''}"
            f"<div class='muted'>{e(c['description'])}</div>{ex}</td><td><span class='tag'>{e(c['kind'])}</span></td>"
            f"<td>{c['count']}<div class='bar' style='width:{int(100 * c['count'] / maxc)}%'></div></td><td>{c['recent']}</td>"
            f"<td>{e(c['avgStars'])}</td><td>{' '.join('<span class=tag>' + e(k) + ' ' + e(v) + '</span>' for k, v in list(c['countries'].items())[:4])}</td></tr>")
    cards = []
    for r in [r for r in rv if r.get("replyDraft")][:20]:
        cards.append(
            f"<div class='card'><span class='stars'>{'★' * r['rating']}{'☆' * (5 - r['rating'])}</span> <b>{e(r['title'])}</b> "
            f"<span class='muted'>· {e(r['country'])} · v{e(r.get('version'))} · {e((r.get('date') or '')[:10])}</span>"
            f"<div>{e(r['text'][:500])}</div>{''.join('<span class=tag>' + e(x) + '</span>' for x in r.get('clusters', []))}"
            f"<div class='reply'>{e(r['replyDraft'])}</div><button data-copy='{e(r['replyDraft'])}'>Copy reply</button></div>")
    alerts = "".join(f"<div class='card'><span class='tag hot'>×{e(c['growth'])}</span> <b>{e(c['name'])}</b>: {c['recent']} reviews in the {e(c.get('window', 'last 7 days'))}. {e(c['description'])}</div>" for c in emerging) or "<p class='muted'>No issue is growing abnormally.</p>"
    u = result.get("usage", {})
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ReviewPulse · {e(app.get('name'))}</title><style>{CSS}</style></head><body><main>
<div class="top">{f'<img src="{e(app["icon"])}" alt="">' if app.get('icon') else ''}<div><h1>{e(app.get('name'))}</h1>
<div class="muted">{e(app.get('developer'))} · App Store rating {e(app.get('rating') and round(app['rating'], 2))} ({e(app.get('ratingCount'))} ratings) · analysed {e(result['generatedAt'][:16].replace('T', ' '))} UTC</div></div></div>
<div class="kpis"><div class="kpi"><b>{len(rv)}</b>reviews analysed</div><div class="kpi"><b>{len(result['countries'])}</b>countries</div>
<div class="kpi"><b>{neg}</b>1-2 star reviews</div><div class="kpi"><b>{len(cl)}</b>issue clusters</div><div class="kpi"><b>{len(emerging)}</b>emerging issues</div></div>
<h2>Team brief</h2><div class="brief">{e(result.get('brief'))}</div>
<h2>Emerging issues</h2>{alerts}
<h2>Issues by impact</h2><table><tr><th>Issue</th><th>Type</th><th>Reviews</th><th>Recent</th><th>Avg ★</th><th>Countries</th></tr>{''.join(rows)}</table>
<h2>Reply drafts for recent negative reviews</h2>{''.join(cards) or '<p class=muted>None.</p>'}
<footer class="muted">Generated by ReviewPulse with model {e(result.get('model'))} on Nebius Token Factory · {e(u.get('calls'))} calls, {e(u.get('prompt_tokens'))} input / {e(u.get('completion_tokens'))} output tokens. Reviews from Apple's public App Store feed.</footer>
</main><script>document.querySelectorAll('button[data-copy]').forEach(b=>b.addEventListener('click',()=>{{navigator.clipboard.writeText(b.dataset.copy);b.textContent='Copied';}}));</script></body></html>"""

"""Turn raw reviews into issue clusters, emerging-issue alerts and reply drafts."""
from __future__ import annotations
import json
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from .llm import TokenFactory

TAG_SYSTEM = """You are a senior mobile-app product analyst. For each App Store review you get, extract:
- "issues": 0-3 short problem labels in English, lowercase, 2-6 words, specific and reusable across reviews
  (good: "app crashes on launch", "login code not received"; bad: "bad", "problem").
  Praise is not an issue. Feature requests are issues starting with "wants ".
- "sentiment": "negative" | "mixed" | "positive"
- "lang": ISO 639-1 language code of the review
- "summary": one English sentence, max 20 words
Return {"items":[{"id":..., "issues":[...], "sentiment":..., "lang":..., "summary":...}, ...]} with one item per review, same ids."""

CLUSTER_SYSTEM = """You merge near-duplicate problem labels from app reviews into a clean issue taxonomy.
Given labels with counts, return {"clusters":[{"name": short English title, "description": one sentence explaining the user problem,
"kind": "bug"|"ux"|"pricing"|"account"|"performance"|"content"|"feature request"|"other", "labels":[exact input labels]}]}.
Group only labels about the same underlying problem, so that one fix would address them all; never make catch-all clusters.
Use each label at most once, and leave out labels that fit nowhere. Prefer 8-20 clusters. Do not invent labels."""

ASSIGN_SYSTEM = """Assign each leftover app-review label to the issue it belongs to. Return {"items":[{"label": exact input label, "issue": exact issue name or null}]}.
Assign a label only if it clearly describes that same problem, otherwise use null. Do not invent issues."""

VERIFY_SYSTEM = """You check a warning before it reaches the app team. You get one issue and the reviews filed under it.
Return {"confirmed":[ids of the reviews whose own text clearly reports exactly this issue]}. Be strict: leave out loosely related reviews."""

REPLY_SYSTEM = """You write public developer responses to App Store reviews for the app "{app}".
Rules: reply in the reviewer's language; 2-4 sentences; warm, specific to what they wrote, no blame;
acknowledge the problem, give a concrete next step (update, workaround, or contact support), never promise dates or refunds;
never claim the team is already investigating, fixing or planning something, and never invent features, settings or workarounds;
no emojis, no marketing. Return {{"replies":[{{"id":..., "reply":...}}]}}."""

BRIEF_SYSTEM = """You are the product lead. Write a short weekly brief (max 120 words, English, plain text, no markdown headings)
for the app team: what users are most upset about, what is growing fast, and the 3 actions with the best impact.
"growth" compares the newest reviews with the older ones: above 1 the issue is growing, below 1 it is fading. Only call an issue growing if growth is above 1.2."""


def _batches(xs, n):
    for i in range(0, len(xs), n):
        yield xs[i:i + n]


def tag_reviews(llm: TokenFactory, reviews: list[dict], batch: int = 25, log=print) -> None:
    def work(b):
        payload = [{"id": r["id"], "stars": r["rating"], "title": r["title"], "text": r["text"][:1200]} for r in b]
        res = llm.chat_json(TAG_SYSTEM, json.dumps(payload, ensure_ascii=False))
        by_id = {it.get("id"): it for it in (res.get("items") or [])}
        for r in b:
            it = by_id.get(r["id"], {})
            r["issues"] = [s.strip().lower() for s in (it.get("issues") or []) if isinstance(s, str) and s.strip()][:3]
            r["sentiment"] = it.get("sentiment") or ("negative" if r["rating"] <= 2 else "positive" if r["rating"] >= 4 else "mixed")
            r["lang"] = it.get("lang") or "en"
            r["summary"] = it.get("summary") or ""
        return len(b)

    done = 0
    with ThreadPoolExecutor(4) as pool:
        for n in pool.map(work, _batches(reviews, batch)):
            done += n
            log(f"  tagged {done}/{len(reviews)}")


def cluster_issues(llm: TokenFactory, reviews: list[dict]) -> list[dict]:
    counts = Counter(l for r in reviews for l in r.get("issues", []))
    if not counts:
        return []
    labels = [{"label": l, "count": c} for l, c in counts.most_common(300)]
    res = llm.chat_json(CLUSTER_SYSTEM, json.dumps(labels, ensure_ascii=False), max_tokens=16000)
    clusters, seen = [], set()
    for c in res.get("clusters") or []:
        labs = [l for l in c.get("labels") or [] if l in counts and l not in seen]
        if not labs:
            continue
        seen.update(labs)
        clusters.append({"name": c.get("name") or labs[0], "description": c.get("description") or "",
                         "kind": c.get("kind") or "other", "labels": labs})
    left = [l for l in counts if l not in seen]
    if left and clusters:  # labels the model dropped: second, smaller question
        names = {c["name"]: c for c in clusters}
        ask = json.dumps({"issues": list(names), "labels": left}, ensure_ascii=False)
        for it in llm.chat_json(ASSIGN_SYSTEM, ask).get("items") or []:
            if it.get("label") in left and it.get("issue") in names and it["label"] not in seen:
                names[it["issue"]]["labels"].append(it["label"])
                seen.add(it["label"])
    for l in counts:  # one-off remarks stay on the review but are not an issue
        if l not in seen and counts[l] > 1:
            clusters.append({"name": l, "description": "", "kind": "other", "labels": [l]})
    return clusters


def _date(s):
    try:
        return datetime.fromisoformat(s)
    except (TypeError, ValueError):
        return None


def recent_window(dates: list[datetime], recent_days: int = 7) -> tuple[datetime, str]:
    """Start of the "recent" window and its label. Popular apps fill the whole sample in a few days, which would
    leave nothing to compare with: then the newest third of the reviews is "recent" and the rest is the baseline."""
    now = max(dates) if dates else datetime.now(timezone.utc)
    cut = now - timedelta(days=recent_days)
    if sum(d < cut for d in dates) < len(dates) / 4:
        cut = sorted(dates)[-max(1, len(dates) // 3)]
        hours = max(1, round((now - cut).total_seconds() / 3600))
        return cut, f"last {hours} hours" if hours < 48 else f"last {round(hours / 24)} days"
    return cut, f"last {recent_days} days"


def score_clusters(clusters: list[dict], reviews: list[dict], recent_days: int = 7) -> list[dict]:
    dates = [d for d in (_date(r.get("date")) for r in reviews) if d]
    now = max(dates) if dates else datetime.now(timezone.utc)
    cut, window = recent_window(dates, recent_days)
    lab2c = {l: i for i, c in enumerate(clusters) for l in c["labels"]}
    members = defaultdict(set)
    for r in reviews:
        for l in r.get("issues", []):
            if l in lab2c:
                if r["id"] not in clusters[lab2c[l]].get("rejected", ()):
                    members[lab2c[l]].add(r["id"])
    rid = {r["id"]: r for r in reviews}
    for r in reviews:
        r.pop("clusters", None)
    recent_total = sum(1 for r in reviews if (_date(r.get("date")) or now) >= cut) or 1
    older_total = max(1, len(reviews) - recent_total)
    for i, c in enumerate(clusters):
        rs = [rid[x] for x in members[i]]
        recent = [r for r in rs if (_date(r.get("date")) or now) >= cut]
        c["window"] = window
        c["count"] = len(rs)
        c["recent"] = len(recent)
        c["avgStars"] = round(sum(r["rating"] for r in rs) / len(rs), 2) if rs else None
        c["countries"] = dict(Counter(r["country"] for r in rs).most_common())
        c["versions"] = dict(Counter(r.get("version") for r in rs).most_common(3))
        share_recent = len(recent) / recent_total
        share_older = (len(rs) - len(recent)) / older_total
        c["growth"] = round((share_recent + 0.01) / (share_older + 0.01), 2)
        c["emerging"] = len(recent) >= 3 and c["growth"] >= 2.0
        c["impact"] = round(len(rs) * (5 - (c["avgStars"] or 5)) + 2 * len(recent) * (min(c["growth"], 5) if c["emerging"] else 1), 1)
        c["examples"] = [r["id"] for r in sorted(rs, key=lambda r: (r["rating"], -len(r["text"])))[:3]]
        for r in rs:
            r.setdefault("clusters", []).append(c["name"])
    clusters.sort(key=lambda c: -c["impact"])
    return clusters


def verify_emerging(llm: TokenFactory, clusters: list[dict], reviews: list[dict]) -> list[dict]:
    """A false alarm costs trust: re-read the reviews behind each emerging issue, drop the ones that do not
    really report it, then score again. An issue that no longer passes the thresholds is no longer emerging."""
    checked = False
    for c in [c for c in clusters if c["emerging"]]:
        rs = [r for r in reviews if c["name"] in r.get("clusters", [])]
        ask = {"issue": c["name"], "description": c["description"],
               "reviews": [{"id": r["id"], "title": r["title"], "text": r["text"][:800]} for r in rs]}
        ok = set(llm.chat_json(VERIFY_SYSTEM, json.dumps(ask, ensure_ascii=False)).get("confirmed") or [])
        c["rejected"] = [r["id"] for r in rs if r["id"] not in ok]
        checked = True
    return [c for c in score_clusters(clusters, reviews) if c["count"]] if checked else clusters


def draft_replies(llm: TokenFactory, app_name: str, reviews: list[dict], limit: int = 20, log=print) -> None:
    targets = sorted([r for r in reviews if r["rating"] <= 2 and r.get("text")], key=lambda r: r.get("date") or "", reverse=True)[:limit]
    for b in _batches(targets, 10):
        payload = [{"id": r["id"], "lang": r.get("lang"), "stars": r["rating"], "title": r["title"],
                    "text": r["text"][:1000], "known_issue": (r.get("clusters") or [None])[0]} for r in b]
        res = llm.chat_json(REPLY_SYSTEM.format(app=app_name), json.dumps(payload, ensure_ascii=False))
        by = {x.get("id"): x.get("reply") for x in res.get("replies") or []}
        for r in b:
            if by.get(r["id"]):
                r["replyDraft"] = by[r["id"]]
    log(f"  drafted {sum(1 for r in targets if r.get('replyDraft'))} replies")


def team_brief(llm: TokenFactory, app_name: str, clusters: list[dict]) -> str:
    if not clusters:
        return "No recurring problems found in these reviews."
    top = [{k: c[k] for k in ("name", "description", "count", "recent", "avgStars", "growth", "emerging")} for c in sorted(clusters, key=lambda c: not c["emerging"])[:12]]
    return llm.chat(BRIEF_SYSTEM, f"App: {app_name}\nIssue clusters (emerging first, then by impact):\n{json.dumps(top)}", max_tokens=4000).strip()

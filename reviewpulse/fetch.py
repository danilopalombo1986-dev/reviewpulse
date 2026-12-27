"""Fetch recent App Store reviews from Apple's public customer-reviews feed."""
from __future__ import annotations
import random
import re
import time
import httpx

# Apple's feed often answers 200 with no entries even when reviews exist (seen Dec 2026: about 4 answers
# in 5). Asking again, alternating the two spellings and a cache-buster, gets the real page.
FEEDS = [
    "https://itunes.apple.com/{cc}/rss/customerreviews/page={page}/id={app}/sortby=mostrecent/json",
    "https://itunes.apple.com/{cc}/rss/customerreviews/page={page}/id={app}/sortBy=mostRecent/json",
    "https://itunes.apple.com/{cc}/rss/customerreviews/page={page}/id={app}/sortby=mostrecent/json?cb={cb}",
    "https://itunes.apple.com/{cc}/rss/customerreviews/page={page}/id={app}/sortBy=mostRecent/json?cb={cb}",
]
FEED_TRIES = 40
LOOKUP = "https://itunes.apple.com/lookup?id={app}&country={cc}"


def parse_app_id(s: str) -> str:
    s = s.strip()
    if s.isdigit():
        return s
    m = re.search(r"id(\d{6,})", s)
    if not m:
        raise ValueError(f"Not an App Store URL or id: {s}")
    return m.group(1)


def _get(client: httpx.Client, url: str):
    for attempt in range(4):
        try:
            r = client.get(url)
            if r.status_code == 200:
                return r.json()
            if r.status_code in (400, 403, 404):
                return None
        except (httpx.HTTPError, ValueError):
            pass
        time.sleep(1.5 * (attempt + 1))
    return None


def _lab(d: dict, k: str):
    v = d.get(k) or {}
    return v.get("label") if isinstance(v, dict) else None


def app_info(app: str, cc: str = "us") -> dict:
    with httpx.Client(timeout=30, headers={"User-Agent": "ReviewPulse/0.1"}) as c:
        d = _get(c, LOOKUP.format(app=app, cc=cc)) or {}
    res = (d.get("results") or [{}])[0]
    return {
        "id": app,
        "name": res.get("trackName"),
        "developer": res.get("artistName"),
        "icon": res.get("artworkUrl100"),
        "rating": res.get("averageUserRating"),
        "ratingCount": res.get("userRatingCount"),
        "version": res.get("version"),
        "url": res.get("trackViewUrl"),
    }


def _feed_page(c: httpx.Client, app: str, cc: str, page: int) -> list[dict]:
    for t in range(FEED_TRIES):
        url = FEEDS[t % len(FEEDS)].format(cc=cc, page=page, app=app, cb=random.randint(1, 10**9))
        entries = ((_get(c, url) or {}).get("feed") or {}).get("entry") or []
        if isinstance(entries, dict):
            entries = [entries]
        entries = [e for e in entries if "im:rating" in e]
        if entries:
            return entries
        time.sleep(0.25)
    return []


def fetch_reviews(app: str, countries: list[str], per_country: int = 200) -> list[dict]:
    out: list[dict] = []
    with httpx.Client(timeout=30, headers={"User-Agent": "ReviewPulse/0.1"}) as c:
        for cc in countries:
            got, seen = 0, set()
            for page in range(1, 11):
                entries = _feed_page(c, app, cc, page)
                for e in entries:
                    if _lab(e, "id") in seen:
                        continue
                    seen.add(_lab(e, "id"))
                    out.append({
                        "id": f"{cc}-{_lab(e, 'id')}",
                        "country": cc,
                        "rating": int(_lab(e, "im:rating") or 0),
                        "title": _lab(e, "title") or "",
                        "text": _lab(e, "content") or "",
                        "version": _lab(e, "im:version"),
                        "date": _lab(e, "updated"),
                        "author": _lab(e.get("author") or {}, "name"),
                    })
                    got += 1
                    if got >= per_country:
                        break
                if got >= per_country or len(entries) < 50:
                    break
    return out

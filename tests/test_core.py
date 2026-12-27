"""Unit tests (no network, no AI): python -m pytest -q"""
from reviewpulse.analyze import score_clusters
from reviewpulse.fetch import parse_app_id
from reviewpulse.llm import parse_json


def test_parse_app_id():
    assert parse_app_id("https://apps.apple.com/us/app/whatsapp-messenger/id310633997") == "310633997"
    assert parse_app_id(" 284882215 ") == "284882215"


def test_parse_json_strips_thinking_and_fences():
    assert parse_json('<think>plan</think>```json\n{"a": 1}\n```') == {"a": 1}
    assert parse_json('Sure! {"b": [1, 2]} hope it helps') == {"b": [1, 2]}


def _r(i, stars, date, issues, cc="us"):
    return {"id": str(i), "rating": stars, "date": date, "country": cc, "issues": issues, "title": "t", "text": "x" * i}


def test_emerging_issue_is_detected_and_ranked_first():
    reviews = [_r(1, 1, "2026-12-20T10:00:00+00:00", ["crash"]), _r(2, 1, "2026-12-21T10:00:00+00:00", ["crash"]),
               _r(3, 2, "2026-12-21T11:00:00+00:00", ["crash"], "it")] + \
              [_r(10 + i, 3, "2026-11-0%dT10:00:00+00:00" % (i + 1), ["ads"]) for i in range(5)]
    clusters = score_clusters([{"name": "Ads", "labels": ["ads"]}, {"name": "Crash", "labels": ["crash"]}], reviews)
    assert clusters[0]["name"] == "Crash"
    assert clusters[0]["emerging"] and clusters[0]["recent"] == 3
    assert clusters[0]["countries"] == {"us": 2, "it": 1}
    assert not clusters[1]["emerging"]
    assert reviews[0]["clusters"] == ["Crash"]


def test_growth_is_capped_in_impact():
    reviews = [_r(i, 1, "2026-12-21T10:00:00+00:00", ["crash"]) for i in range(3)] + [_r(9, 5, "2026-10-01T10:00:00+00:00", [])]
    c = score_clusters([{"name": "Crash", "labels": ["crash"]}], reviews)[0]
    assert c["impact"] <= 3 * 4 + 2 * 3 * 5


def test_alert_text():
    from reviewpulse.alerts import format_alert
    t = format_alert({"name": "Demo"}, [{"name": "Crash", "recent": 4, "growth": 3.2, "avgStars": 1.5, "countries": {"us": 3, "it": 1}}])
    assert "Demo" in t and "Crash: 4 reviews" in t and "us 3, it 1" in t


def test_busy_app_uses_newest_third_as_recent_window():
    # 30 reviews in 30 hours: with a fixed 7-day window everything would look "emerging"
    reviews = [_r(i, 1, "2026-12-%02dT%02d:00:00+00:00" % (20 + i // 24, i % 24), ["ads"] + (["crash"] if i >= 24 else [])) for i in range(30)]
    ads, crash = {"name": "Ads", "labels": ["ads"]}, {"name": "Crash", "labels": ["crash"]}
    score_clusters([ads, crash], reviews)
    assert crash["emerging"] and crash["recent"] == 6 and crash["window"] == "last 9 hours"
    assert not ads["emerging"]


def test_feed_page_retries_when_apple_answers_empty(monkeypatch):
    from reviewpulse import fetch
    answers = iter([{"feed": {}}, None, {"feed": {"entry": [{"id": {"label": "1"}, "im:rating": {"label": "5"}}]}}])
    monkeypatch.setattr(fetch, "_get", lambda c, u: next(answers))
    monkeypatch.setattr(fetch.time, "sleep", lambda s: None)
    assert len(fetch._feed_page(None, "1", "us", 1)) == 1


def test_false_alarm_is_dropped_after_verification():
    from reviewpulse.analyze import verify_emerging
    reviews = [_r(i, 1, "2026-12-21T10:00:00+00:00", ["login fails"]) for i in range(1, 5)] + \
              [_r(10 + i, 3, "2026-11-0%dT10:00:00+00:00" % (i + 1), []) for i in range(8)]
    clusters = score_clusters([{"name": "Login", "description": "", "labels": ["login fails"]}], reviews)
    assert clusters[0]["emerging"]

    class Strict:
        def chat_json(self, system, user):
            return {"confirmed": ["1"]}
    out = verify_emerging(Strict(), clusters, reviews)
    assert out[0]["count"] == 1 and not out[0]["emerging"]
    assert "clusters" not in reviews[1]

"""ReviewPulse CLI: python -m reviewpulse <app url or id> --countries us,gb,it"""
from __future__ import annotations
import argparse
import json
import pathlib
from datetime import datetime, timezone

from . import fetch, analyze, report


def main(argv=None):
    ap = argparse.ArgumentParser(prog="reviewpulse", description="AI triage of App Store reviews on Nebius Token Factory")
    ap.add_argument("app", help="App Store URL or numeric id")
    ap.add_argument("--countries", default="us,gb,ca,au", help="comma-separated App Store country codes")
    ap.add_argument("--per-country", type=int, default=150)
    ap.add_argument("--replies", type=int, default=15, help="max reply drafts")
    ap.add_argument("--model", default=None, help="Token Factory model id")
    ap.add_argument("--out", default="out", help="output folder")
    ap.add_argument("--alert-webhook", default=None, help="Slack/Discord-compatible webhook: posts emerging issues")
    ap.add_argument("--offline", action="store_true", help="dry run without AI (keyword rules) for testing")
    a = ap.parse_args(argv)

    app_id = fetch.parse_app_id(a.app)
    countries = [c.strip().lower() for c in a.countries.split(",") if c.strip()]
    if a.offline:
        from .mock import MockLLM
        llm = MockLLM()
    else:
        from .llm import TokenFactory
        llm = TokenFactory(model=a.model)

    info = fetch.app_info(app_id, countries[0])
    print(f"App: {info['name']} ({app_id})")
    reviews = fetch.fetch_reviews(app_id, countries, a.per_country)
    print(f"Fetched {len(reviews)} reviews from {len(countries)} countries")
    if not reviews:
        raise SystemExit("No reviews found for this app in these countries (Apple's feed can be empty for a while: try again or add countries).")
    analyze.tag_reviews(llm, reviews)
    clusters = analyze.score_clusters(analyze.cluster_issues(llm, reviews), reviews)
    clusters = analyze.verify_emerging(llm, clusters, reviews)
    print(f"{len(clusters)} issue clusters, {sum(c['emerging'] for c in clusters)} emerging")
    analyze.draft_replies(llm, info["name"] or "the app", reviews, a.replies)
    brief = analyze.team_brief(llm, info["name"] or "the app", clusters)
    result = {"app": info, "countries": countries, "generatedAt": datetime.now(timezone.utc).isoformat(),
              "model": llm.model, "usage": llm.usage, "brief": brief, "clusters": clusters, "reviews": reviews}
    out = pathlib.Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / f"{app_id}.json").write_text(json.dumps(result, ensure_ascii=False, indent=1))
    (out / f"{app_id}.html").write_text(report.render(result))
    print(f"Report: {out / (app_id + '.html')}")
    emerging = [c for c in clusters if c["emerging"]]
    if a.alert_webhook and emerging:
        from .alerts import post_alert
        post_alert(a.alert_webhook, info, emerging)
        print(f"Alert sent for {len(emerging)} emerging issue(s)")


if __name__ == "__main__":
    main()

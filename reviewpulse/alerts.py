"""Post emerging issues to a Slack- or Discord-compatible incoming webhook."""
from __future__ import annotations
import httpx


def format_alert(app: dict, emerging: list[dict]) -> str:
    lines = [f"ReviewPulse: {len(emerging)} emerging issue(s) in {app.get('name') or app.get('id')} reviews"]
    for c in emerging:
        cc = ", ".join(f"{k} {v}" for k, v in list(c["countries"].items())[:4])
        lines.append(f"- {c['name']}: {c['recent']} reviews in the {c.get('window', 'last 7 days')} (x{c['growth']} vs before), avg {c['avgStars']} stars [{cc}]")
    return "\n".join(lines)


def post_alert(url: str, app: dict, emerging: list[dict]) -> None:
    text = format_alert(app, emerging)
    # Slack reads "text", Discord reads "content"
    httpx.post(url, json={"text": text, "content": text[:1900]}, timeout=20).raise_for_status()

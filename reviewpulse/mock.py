"""Offline stand-in for the LLM, used only by tests and `--offline` dry runs (no AI, keyword rules)."""
from __future__ import annotations
import json
import re

RULES = {
    "app crashes": r"crash|crashes|closes|freez|si chiude|abstürz",
    "login problems": r"log ?in|password|account|sign in|accesso",
    "too many ads": r"\bads?\b|advert|pubblicit|werbung",
    "slow performance": r"slow|lag|lento|langsam",
    "wants dark mode": r"dark mode|tema scuro",
    "subscription too expensive": r"subscription|expensive|price|abbonamento|caro",
}


class MockLLM:
    model = "offline-mock"
    usage = {"prompt_tokens": 0, "completion_tokens": 0, "calls": 0}

    def chat_json(self, system: str, user: str, **kw):
        data = json.loads(user) if user.strip().startswith(("[", "{")) else None
        if system.startswith("You are a senior"):
            items = []
            for r in data:
                t = f"{r['title']} {r['text']}".lower()
                items.append({"id": r["id"], "issues": [k for k, p in RULES.items() if re.search(p, t)][:3],
                              "sentiment": "negative" if r["stars"] <= 2 else "positive" if r["stars"] >= 4 else "mixed",
                              "lang": "en", "summary": r["title"][:80]})
            return {"items": items}
        if system.startswith("You merge"):
            return {"clusters": [{"name": d["label"].capitalize(), "description": "", "kind": "other", "labels": [d["label"]]} for d in data]}
        if system.startswith("You check a warning"):
            return {"confirmed": [r["id"] for r in data["reviews"]]}
        if "developer responses" in system:
            return {"replies": [{"id": r["id"], "reply": "Thanks for the feedback, we are looking into this. Please contact support from the app settings."} for r in data]}
        return {}

    def chat(self, system: str, user: str, **kw) -> str:
        return "Offline dry run: no AI brief."

"""Thin client for Nebius Token Factory (OpenAI-compatible chat completions)."""
from __future__ import annotations
import json
import os
import re
import time
import httpx

BASE_URL = os.environ.get("NEBIUS_BASE_URL", "https://api.tokenfactory.eu-south1.nebius.com/v1/")
DEFAULT_MODEL = os.environ.get("REVIEWPULSE_MODEL", "deepseek-ai/DeepSeek-V4.1-Flash-1017-fast")


class LLMError(RuntimeError):
    pass


class TokenFactory:
    def __init__(self, api_key: str | None = None, model: str | None = None, base_url: str | None = None):
        self.api_key = api_key or os.environ.get("NEBIUS_API_KEY")
        if not self.api_key:
            raise LLMError("Set NEBIUS_API_KEY (Nebius Token Factory API key).")
        self.model = model or DEFAULT_MODEL
        self.base_url = (base_url or BASE_URL).rstrip("/") + "/"
        self.usage = {"prompt_tokens": 0, "completion_tokens": 0, "calls": 0}
        self.client = httpx.Client(timeout=180, headers={"Authorization": f"Bearer {self.api_key}"})

    def chat(self, system: str, user: str, temperature: float = 0.2, max_tokens: int = 16000, think: bool = False) -> str:
        body = {
            "model": self.model,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
        }
        if not think:  # reasoning can eat the whole token budget and return nothing; these steps do not need it (4x cheaper)
            body["reasoning_effort"] = "none"
        last = None
        for attempt in range(4):
            try:
                r = self.client.post(self.base_url + "chat/completions", json=body)
                if r.status_code == 200:
                    d = r.json()
                    u = d.get("usage") or {}
                    self.usage["prompt_tokens"] += u.get("prompt_tokens", 0)
                    self.usage["completion_tokens"] += u.get("completion_tokens", 0)
                    self.usage["calls"] += 1
                    return d["choices"][0]["message"]["content"] or ""
                if r.status_code == 400 and body.pop("reasoning_effort", None):
                    continue  # this model does not support the switch
                last = f"HTTP {r.status_code}: {r.text[:300]}"
                if r.status_code in (400, 401, 403, 404):
                    break
            except httpx.HTTPError as e:
                last = str(e)
            time.sleep(2 * (attempt + 1))
        raise LLMError(last or "unknown error")

    def chat_json(self, system: str, user: str, **kw):
        for attempt in range(3):
            txt = self.chat(system + "\nAnswer with valid JSON only, no prose, no code fences.", user, **kw)
            try:
                return parse_json(txt)
            except (LLMError, ValueError):  # empty or cut answer: ask again
                if attempt == 2:
                    raise


def parse_json(txt: str):
    txt = re.sub(r"<think>.*?</think>", "", txt, flags=re.S).strip()
    txt = re.sub(r"^```(?:json)?|```$", "", txt.strip(), flags=re.M).strip()
    try:
        return json.loads(txt)
    except ValueError:
        m = re.search(r"(\{.*\}|\[.*\])", txt, flags=re.S)
        if m:
            return json.loads(m.group(1))
        raise LLMError(f"Model did not return JSON: {txt[:200]}")

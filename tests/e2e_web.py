"""End-to-end UI test of web/ with a fake Token Factory (routes the Nebius API inside the browser).
Apple's review feed is real. Run: python tests/e2e_web.py  (needs playwright + chromium)."""
import json, re, sys, threading, functools, http.server, pathlib
from playwright.sync_api import sync_playwright

WEB = pathlib.Path(__file__).resolve().parent.parent / "web"
OUT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/rp-e2e")
OUT.mkdir(parents=True, exist_ok=True)
RULES = {"app crashes": r"crash|clos|freez", "login problems": r"log ?in|account|password", "too many ads": r"\bads?\b|advert",
         "slow performance": r"slow|lag", "wants dark mode": r"dark mode"}


def fake_llm(route):
    body = json.loads(route.request.post_data)
    system, user = body["messages"][0]["content"], body["messages"][1]["content"]
    if system.startswith("You are a senior"):
        items = [{"id": r["id"], "issues": [k for k, p in RULES.items() if re.search(p, (r["title"] + " " + r["text"]).lower())],
                  "sentiment": "negative" if r["stars"] <= 2 else "positive", "lang": "en", "summary": r["title"]} for r in json.loads(user)]
        content = json.dumps({"items": items})
    elif system.startswith("You merge"):
        content = json.dumps({"clusters": [{"name": d["label"].capitalize(), "description": "Test cluster.", "kind": "bug", "labels": [d["label"]]} for d in json.loads(user)]})
    elif system.startswith("You check a warning"):
        content = json.dumps({"confirmed": [r["id"] for r in json.loads(user)["reviews"]]})
    elif "developer responses" in system:
        content = json.dumps({"replies": [{"id": r["id"], "reply": "Test reply <b>not html</b>."} for r in json.loads(user)]})
    else:
        content = "<think>hidden</think>Test brief."
    route.fulfill(status=200, content_type="application/json", headers={"access-control-allow-origin": "*"},
                  body=json.dumps({"choices": [{"message": {"content": content}}], "usage": {"prompt_tokens": 10, "completion_tokens": 5}}))


def main():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(WEB))
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 8765), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    ok = True
    with sync_playwright() as p:
        b = p.chromium.launch()
        pg = b.new_page(viewport={"width": 1280, "height": 900})
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.route(re.compile(r"https://api\.tokenfactory\..*"), fake_llm)
        pg.goto("http://127.0.0.1:8765/index.html")
        pg.fill("#app", "https://apps.apple.com/us/app/whatsapp-messenger/id310633997")
        pg.click("#go")
        assert "API key" in pg.text_content("#status"), "missing-key message"
        pg.fill("#countries", "us,gb")
        pg.fill("#per", "60")
        pg.fill("#key", "test-key-not-real")
        pg.click("#go")
        pg.wait_for_selector("#report table", timeout=120000)
        txt = pg.text_content("#report")
        checks = {"kpi": "reviews analysed" in txt, "brief hides think": "hidden" not in txt and "Test brief." in txt,
                  "escaped": "<b>not html</b>" in txt, "no object leaks": "[object" not in txt, "no js errors": not errors}
        pg.screenshot(path=str(OUT / "desktop.png"), full_page=True)
        pg.set_viewport_size({"width": 390, "height": 844})
        pg.screenshot(path=str(OUT / "phone.png"), full_page=False)
        b.close()
    srv.shutdown()
    for k, v in checks.items():
        print(("PASS " if v else "FAIL ") + k)
        ok &= v
    if errors:
        print(errors)
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()

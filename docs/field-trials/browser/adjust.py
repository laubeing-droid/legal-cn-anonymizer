"""Manually narrow a proposal without losing a required company name.
Run from this directory against an extracted browser ZIP. Synthetic text only.
"""
from pathlib import Path
from functools import partial
from http.server import ThreadingHTTPServer
from threading import Thread
import json
import os
import sys

from playwright.sync_api import sync_playwright
from occurrences import Quiet, score

root = Path(__file__).resolve().parent
case = next(x for x in json.loads((root / "final-cases.json").read_text())
            if x["id"] == "refund_confirmation")
company = case["targets"][0]["surface"]
assert case["text"].startswith("致" + company)
server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=sys.argv[1]))
Thread(target=server.serve_forever, daemon=True).start()
url = f"http://127.0.0.1:{server.server_port}/"
try:
    with sync_playwright() as w:
        browser = w.chromium.launch(executable_path=os.getenv("LCA_CHROMIUM", "/usr/bin/chromium"))
        page = browser.new_page()
        page.route("**/*", lambda r: r.continue_() if r.request.url.startswith((url, "blob:", "data:")) else r.abort())
        page.goto(url)
        page.locator("#source").fill(case["text"])
        page.locator("#start").click()
        page.locator("#original:not(:empty)").wait_for(timeout=120000)
        before = score(case, page.locator("#result").text_content())
        assert before["overmasked"] == 1
        output = Path(sys.argv[2])
        output.mkdir(parents=True, exist_ok=True)

        def narrow():
            old = page.locator(".entry").filter(has_text="致" + company).first
            old.get_by_role("button", name="调整范围").click()
            assert page.locator("#segment").input_value() == "致" + company
            page.locator("#segment").focus()
            page.keyboard.press("Control+Home")
            page.keyboard.press("ArrowRight")
            page.keyboard.press("Control+Shift+End")
            page.locator("#example").filter(has_text="致" + "＊" * len(company)).wait_for(timeout=2500)
            assert not page.locator("#repeat").is_checked()

        narrow()
        page.keyboard.press("Escape")
        assert page.locator("#result").text_content().startswith("＊")
        narrow()
        page.locator("#applyBounds").click()
        corrected = page.locator("#result").text_content()
        assert corrected.startswith("致" + "＊" * len(company))
        page.locator("#undo").click()
        assert page.locator("#result").text_content().startswith("＊")
        page.locator("#redo").click()
        assert page.locator("#result").text_content() == corrected
        page.locator("#audience").select_option("同事")
        assert page.locator("#result").text_content().startswith("＊")
        page.locator("#audience").select_option("AI")
        assert page.locator("#result").text_content() == corrected
        page.locator("#finish").click()
        page.locator("#accept").click()
        with page.expect_download() as download:
            page.locator("#download").click(timeout=120000)
        text = download.value.path().read_text()
        assert text == corrected
        after = score(case, text)
        assert after["missed"] == after["overmasked"] == after["preservedTermsChanged"] == 0
        page.locator("#create").click()
        page.locator("#source").fill(case["text"] + "\n\n" + case["text"])
        page.locator("#start").click()
        page.locator("#original:not(:empty)").wait_for()
        narrow()
        page.locator("#repeat").check()
        assert "2 处" in page.locator("#matchCount").text_content()
        page.screenshot(path=output / "adjust.png")
        (output / "adjust.aria.txt").write_text(page.locator("#bounds").aria_snapshot())
        page.locator("#applyBounds").click()
        assert page.locator("#result").text_content().count("致" + "＊" * len(company)) == 2
        page.locator("#q").fill(company)
        page.locator("#mark").click()
        assert page.locator(".entry").filter(has_text="必遮项").count() == 2
        page.locator("#finish").click()
        page.locator("#accept").click()
        with page.expect_download() as download:
            page.locator("#download").click()
        sent = download.value.path().read_text()
        assert sent.count("致" + "＊" * len(company)) == 2 and company not in sent
        print(json.dumps({"before": before, "signedDownload": after,
                          "repeatChanged": 2, "recipientReset": True}, indent=2))
        browser.close()
finally:
    server.shutdown()

"""Drive the built page. All inputs are synthetic. Log counts, never document text."""
import hashlib
import json
import os
import re
import sys
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def hits(text, literal):
    return [(m.start(), m.end()) for m in re.finditer(re.escape(literal), text)]


def score(case, observed):
    text = case["text"]
    assert len(text) == len(observed)
    assert all(b == a or b == "＊" for a, b in zip(text, observed))
    selected, occurrences, missed = set(), [], []
    for target in case["targets"]:
        locs = hits(text, target["surface"])
        if "start" in target:
            span = (target["start"], target["end"])
            assert span in locs
            locs = [span]
        assert locs
        for a, b in locs:
            needed = {i for i in range(a, b) if not text[i].isspace()}
            assert not selected.intersection(needed)
            selected.update(needed)
            category = target.get("category", len(occurrences) + 1)
            occurrences.append(category)
            if any(observed[i] != "＊" for i in needed):
                missed.append(category)
    altered = 0
    for phrase in case.get("preserve", case.get("keep", [])):
        positions = hits(text, phrase)
        assert positions
        for a, b in positions:
            assert not selected.intersection(range(a, b))
            altered += observed[a:b] != phrase
    negatives = [i for i, ch in enumerate(text) if i not in selected and not ch.isspace()]
    return dict(expected=len(occurrences), missed=len(missed), missedCategories=missed,
                outsideChars=len(negatives), overmasked=sum(observed[i] != text[i] for i in negatives),
                preservedTermsChanged=altered)


def narrow_with_key(p, case):
    """Simulate a reader who knows the exact labels. No access to engine data."""
    desired = set()
    for t in case["targets"]:
        assert case["text"][t["start"]:t["end"]] == t["surface"]
        desired.update(range(t["start"], t["end"]))
    steps = []
    for _ in range(40):
        proposed = p.locator("#original mark").evaluate_all("""nodes => nodes.map(n=>{
            const r=document.createRange();
            r.setStart(n.parentElement,0);
            r.setEndBefore(n);
            return [r.toString().length,n.textContent.length,Number(n.dataset.idx)+1];
        })""")
        for start, size, number in proposed:
            indexes = range(start, start + size)
            if not any(i not in desired and not case["text"][i].isspace() for i in indexes):
                continue
            target_indexes = [i for i in indexes if i in desired]
            spans = p.locator(".entry").filter(has=p.locator(".position").filter(
                has_text=re.compile(r"^" + str(number) + r"\s")))
            if not spans.count():
                continue
            if not target_indexes:
                toggle = spans.get_by_role("button", name="保留此处")
                if not toggle.count():
                    continue
                toggle.click()
                p.locator("#accept").click()
                steps.append("keep")
            else:
                edit = spans.get_by_role("button", name="调整范围")
                if not edit.count():
                    continue
                edit.click()
                field = p.locator("#segment")
                is_full = field.input_value() == case["text"][start:start+size]
                a, b = min(target_indexes) - start, max(target_indexes) - start + 1
                if not is_full or b - a == size:
                    p.keyboard.press("Escape")
                    continue
                field.evaluate("(el, bounds) => el.setSelectionRange(...bounds)", [a, b])
                p.locator("#applyBounds").click()
                steps.append("narrow")
            break
        else:
            return steps
    raise AssertionError("no progress correcting the displayed ranges")


def trial(p, case):
    p.locator("#create").click()
    p.locator("#source").fill(case["text"])
    start = time.perf_counter()
    p.locator("#start").click()
    p.locator("#original:not(:empty), #retry:visible").first.wait_for(timeout=150000)
    result = dict(id=case["id"], ms=round(1000 * (time.perf_counter() - start)))
    if p.locator("#retry").is_visible():
        return dict(**result, failed="input")
    assert case["text"] == p.locator("#original").text_content()
    result["auto"] = score(case, p.locator("#result").text_content())
    if p.locator("#hideProfessionals").is_visible():
        p.locator("#hideProfessionals").click()
        result["afterProfessionalButton"] = score(case, p.locator("#result").text_content())
    # An oracle supplies the exact missed targets. This measures correction
    # and download fidelity. It does not estimate human attention or recall.
    fixes = 0
    for target in case["targets"]:
        value = target["surface"]
        current = p.locator("#result").text_content()
        if any(any(not c.isspace() and c != "＊" for c in current[a:b])
               for a, b in hits(case["text"], value)):
            p.locator("#q").fill(re.sub(r"\s+", "", value))
            p.locator("#mark").click()
            fixes += 1
    result["manualTerms"] = fixes
    if "--narrow" in sys.argv:
        result["manualEdits"] = narrow_with_key(p, case)
    p.locator("#finish").click()
    p.locator("#accept").click()
    p.locator("#review:not([inert])").wait_for()
    if not p.locator("#download").is_visible():
        return dict(**result, failed="export")
    with p.expect_download() as download:
        p.locator("#download").click()
    result["download"] = score(case, download.value.path().read_text(encoding="utf-8"))
    return result


def main():
    data = Path(sys.argv[1]).read_bytes()
    cases = json.loads(data)
    dist = Path(sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] != "--narrow" else "packages/browser/dist").resolve()
    assert (dist / "index.html").is_file()
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=dist))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_port}/"
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ.get("LCA_CHROMIUM", "/usr/bin/chromium"))
            p = browser.new_page()
            p.route("**/*", lambda r: r.continue_() if r.request.url.startswith((url, "blob:", "data:")) else r.abort())
            p.goto(url + "index.html")
            rows = [trial(p, case) for case in cases]
            print(json.dumps(dict(sha256=hashlib.sha256(data).hexdigest(), browser=browser.version,
                                  cases=rows), ensure_ascii=False, indent=2))
            browser.close()
    finally:
        server.shutdown()


if __name__ == "__main__":
    main()

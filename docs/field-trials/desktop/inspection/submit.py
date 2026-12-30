"""Synthetic-only exercise, following docs/field-trials/desktop/scan/ui.py."""

import argparse, json, os, tempfile, time, subprocess, hashlib, traceback
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

p = argparse.ArgumentParser()
p.add_argument("kit", type=Path)
p.add_argument("out", type=Path)
p.add_argument("--specified", action="store_true")
p.add_argument("--extra", action="store_true")
p.add_argument("--small", action="store_true")
p.add_argument("--keys", action="store_true")
a = p.parse_args()
src = Path("in.pdf").resolve()
spec = json.loads(Path("expect.json").read_bytes())
sha = lambda f: hashlib.sha256(f.read_bytes()).hexdigest()
assert sha(src) == spec["source"]
a.out.mkdir()
start = time.monotonic()
events = []


def mark(k):
    item = {"event": k, "ms": round(1000 * (time.monotonic() - start))}
    events.append(item)
    print(item, flush=True)


with tempfile.TemporaryDirectory() as private, sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv("LCA_CHROMIUM", "/usr/bin/chromium"))
    page = browser.new_page(viewport={"width": 1360, "height": 840}, locale="zh-CN")
    page.set_default_timeout(150000)
    issues = []
    external = []
    page.on("pageerror", lambda e: issues.append(e.name))
    page.on("dialog", lambda dialog: dialog.accept())
    page.on(
        "request",
        lambda r: (
            external.append(r.resource_type)
            if r.url.startswith("http") and not r.url.startswith("http://127.0.0.1:")
            else None
        ),
    )
    report = dict(
        source=sha(src),
        revision=json.loads((a.kit / "PORTABLE.json").read_bytes())["sourceRevision"],
        browser=browser.version,
        specified=a.specified,
        extra=a.extra,
        events=events,
        boxes=[],
    )
    env = {k: v for k, v in os.environ.items() if k.upper() != "PSMODULEPATH"}
    env.update(LCA_VAULT_ROOT=str(Path(private).resolve() / "vault"), LCA_NO_BROWSER="1")
    child = subprocess.Popen(
        [
            str(a.kit / ("node.exe" if os.name == "nt" else "node")),
            str(a.kit / "app/dist/cli/lca.js"),
            "studio",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        env=env,
    )
    try:
        u = child.stdout.readline().decode().strip().split()[-1]
        assert u.startswith("http://127.0.0.1:")
        page.goto(u)
        mark("studio")
        if a.specified:
            terms = list(dict.fromkeys(v["token"] for v in spec["targets"] if v["kind"] == "hide"))
            page.locator("#terms").fill("\n".join(terms))
        if a.extra:
            page.locator("details:has(#extraOcr) summary").click()
            page.locator("#extraOcr").check()
        page.locator("#picker").set_input_files(src)
        mark("chosen")
        frame = page.frame_locator("iframe")
        q = frame.locator
        page.locator("#workspace:visible").or_(page.locator("#jobs .row .failed")).first.wait_for()
        assert page.locator("#workspace").is_visible()
        q("#candidate[src]").wait_for()
        mark("first")
        q("#continue:enabled").wait_for()
        for i in range(450):
            if q("body").evaluate('e=>state.phase==="reviewing"'):
                break
            page.wait_for_timeout(200)
        assert q("body").evaluate('e=>state.phase==="reviewing"')
        mark("reviewing")
        report["rects"] = q("body").evaluate(
            "e=>state.pages.map(p=>p.boxes.map(({x,y,width,height})=>[x,y,width,height]))"
        )
        for n in (1, 2, 3):
            expect(q("#jump")).to_have_value(str(n), timeout=12000)
            button = q("#confirm:enabled" if n == 3 else "#continue:enabled")
            button.wait_for(timeout=15000)
            report["boxes"].append(q("#boxes .box .locate").count())
            if n == 2 and not a.specified:
                role = q("#boxes .locate").filter(has_text="负责人姓名")
                role.press("Enter")
                bounds = role.bounding_box()
                assert bounds and role.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
                report["roleVisible"] = True
                if a.small:
                    page.set_viewport_size({"width": 1000, "height": 690})
                    role.press("Enter")
                    assert role.evaluate("el=>el.scrollWidth<=el.clientWidth+1")
                    page.screenshot(path=a.out / "small.png")
                    page.set_viewport_size({"width": 1360, "height": 840})
                if a.keys:
                    role.press("Control+k")
                    search = q("#commands input")
                    expect(search).to_be_focused()
                    search.fill("放大")
                    (a.out / "command.txt").write_text(
                        q("#commands").aria_snapshot(), encoding="utf8"
                    )
                    search.press("Enter")
                    expect(q("#zoom")).to_have_text("125%")
                    q("#zoom").press("Enter")
                    expect(q("#zoom")).to_have_text("100%")
                    toggle = (
                        q("#boxes .box").filter(has_text="负责人姓名").locator("button[data-edit]")
                    )

                    def decision(label):
                        expect(toggle).to_have_text(label)
                        expect(button).to_be_enabled()

                    toggle.press("Enter")
                    decision("恢复遮盖")
                    role.press("Control+z")
                    decision("保留")
                    role.press("Control+Shift+z")
                    decision("恢复遮盖")
                    role.press("Control+z")
                    decision("保留")
                    (a.out / "controls.txt").write_text(q("body").aria_snapshot(), encoding="utf8")
                    mark("keys")
            page.screenshot(path=a.out / f"review{n}.png")
            if n == 1:
                button.press("Control+Shift+Enter")
            else:
                button.click()
            mark("accepted" + str(n))
        q("#apply:enabled").click()
        if a.keys:
            expect(q("#question")).to_be_visible()
            q("#dismiss").press("Enter")
            expect(q("#question")).to_be_hidden()
            q("#apply:enabled").press("Enter")
            mark("dismissedAndReopened")
        with page.expect_response(lambda r: r.url.endswith("/api/apply")) as response:
            q("#accept").click()
        report["status"] = response.value.status
        if not response.value.ok:
            import re

            obj = response.value.json()
            report["keys"] = list(obj.keys())
            for key in ["code", "reasons", "error", "blockers", "reason"]:
                val = obj.get(key)
                if isinstance(val, str) and re.fullmatch("[a-z0-9_:-]+", val):
                    report[key] = val
                if isinstance(val, list):
                    report[key] = [
                        x for x in val if isinstance(x, str) and re.fullmatch("[a-z0-9_:-]+", x)
                    ]
            report["pages"] = obj.get("pages", [])
        assert response.value.ok
        mark("signed")
        with page.expect_download() as save:
            page.get_by_text("下载副本", exact=True).click()
        dest = a.out / "copy.pdf"
        save.value.save_as(dest)
        report["downloaded"] = sha(dest)
        mark("downloaded")
        page.locator("#exit").click()
        assert child.wait(timeout=30) == 0
        mark("closed")
    except Exception as exc:
        report.update(
            failure=type(exc).__name__,
            at=[
                f.lineno for f in traceback.extract_tb(exc.__traceback__) if f.filename == __file__
            ],
        )
        page.screenshot(path=a.out / "failure.png")
    finally:
        report.update(
            unchanged=sha(src) == spec["source"], external=len(external), pageErrors=len(issues)
        )
        (a.out / "result.json").write_text(json.dumps(report, indent=2) + "\n")
        if child.poll() is None:
            child.terminate()
            child.wait(timeout=15)
        browser.close()
assert "failure" not in report and not issues and not external and report["unchanged"]

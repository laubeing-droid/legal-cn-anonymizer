"""Exercise keyboard, clipboard, private backup and reversible removal in an empty synthetic vault."""
import json
import os
import re
import secrets
import subprocess
import sys
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

kit, out = (Path(p).resolve() for p in sys.argv[1:3])
out.mkdir()
text = "合成签收记录。联系电话：13812345678。核定金额 980 元。"
with tempfile.TemporaryDirectory() as private, sync_playwright() as pw:
    proc = subprocess.Popen([
        str(kit / ("node.exe" if os.name == "nt" else "node")),
        str(kit / "app/dist/cli/lca.js"), "studio",
    ], env=dict(os.environ, LCA_NO_BROWSER="1", LCA_VAULT_ROOT=str(Path(private)/"vault"),
                LCA_RELEASE_CHANNEL=str(kit/"models")), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    browser = pw.chromium.launch(executable_path=os.environ.get("LCA_CHROMIUM","/usr/bin/chromium"))
    page = browser.new_page(viewport={"width": 1024,"height": 720}, locale="zh-CN",
                            permissions=["clipboard-read","clipboard-write"])
    page.set_default_timeout(60000)
    external = []
    page.on("request", lambda r: external.append(r.resource_type)
            if r.url.startswith("http") and not r.url.startswith("http://127.0.0.1:") else None)
    report = {}
    def snapshot(name, area):
        (out/(name+".txt")).write_text(area.aria_snapshot(),encoding="utf8")
        page.screenshot(path=out/(name+".png"))
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
        assert not page.locator("button:visible").evaluate_all(
            "buttons => buttons.some(b => !b.textContent.trim() && !b.getAttribute('aria-label'))")
    def click(name):
        page.get_by_role("button", name=re.compile("^"+re.escape(name)+r"(?: · |$)")).click()
    try:
        page.goto(proc.stdout.readline().decode().split()[-1])
        page.locator("#jobs > *").first.wait_for()
        snapshot("home", page.locator("body"))
        page.keyboard.press("Control+k")
        search = page.locator("#commands input")
        search.fill("粘贴文字")
        snapshot("search", page.locator("#commands"))
        search.press("Enter")
        expect(page.locator("#text")).to_be_focused()
        page.evaluate("s => navigator.clipboard.writeText(s)",text)
        page.keyboard.press("Control+v")
        expect(page.locator("#text")).to_have_value(text)
        page.locator("#submit").press("Enter")
        frame = page.frame_locator("iframe")
        frame.locator("#srcDoc").wait_for()
        snapshot("review", frame.locator("body"))
        for i in range(15):
            if frame.locator('[data-act="sign"]').is_enabled():
                break
            previous = frame.locator('[data-act="confirm"]:enabled').first.element_handle()
            previous.press("Enter")
            previous.wait_for_element_state("hidden")
        report["confirmations"] = i
        frame.locator('[data-act="sign"]').press("Enter")
        frame.locator('[data-act="doExport"]').press("Enter")
        with page.expect_download() as item:
            click("下载副本")
        data = item.value.path().read_bytes()
        assert b"980" in data and b"13812345678" not in data
        (out/"copy.txt").write_bytes(data)
        click("还原代号")
        page.locator("#submit").click()
        expect(page.locator("#text[readonly]")).to_have_value(text)
        click_close = page.locator("#dismiss")
        click_close.click()
        report["exactRestore"] = True
        click("更多")
        click("个人加密备份")
        pw1 = page.locator("#password")
        pw2 = page.locator("#repeat")
        expect(pw1).to_have_attribute("type","password")
        expect(pw2).to_have_attribute("type","password")
        password = secrets.token_urlsafe(16)
        pw1.fill(password)
        pw2.fill(password)
        # Playwright's DOM snapshot reads raw input values even in password
        # fields. Do not persist it. Inspect Chromium's actual accessibility tree.
        cdp = page.context.new_cdp_session(page)
        tree = cdp.send("Accessibility.getFullAXTree")
        assert password not in json.dumps(tree)
        protected = [n for n in tree["nodes"] if n.get("role",{}).get("value")=="textbox"
                     and n.get("name",{}).get("value") in ("备份密码","再输入一次")]
        assert len(protected) == 2
        report["protectedFields"] = len(protected)
        page.screenshot(path=out/"private.png")
        with page.expect_download() as backup:
            page.locator("#transferGo").click()
        private_file = Path(private)/"synthetic.lcab"
        backup.value.save_as(private_file)
        assert text.encode() not in private_file.read_bytes()
        expect(pw1).to_have_value("")
        expect(pw2).to_have_value("")
        click("更多")
        page.once("dialog",lambda d:d.dismiss())
        click("移除记录")
        expect(page.get_by_text("下载副本",exact=True)).to_be_visible()
        click("更多")
        page.once("dialog",lambda d:d.accept())
        click("移除记录")
        expect(page.get_by_text("下载副本",exact=True)).to_have_count(0)
        page.locator("#scope").select_option("hidden")
        click("恢复记录")
        with page.expect_download() as again:
            click("下载副本")
        assert again.value.path().read_bytes() == data
        report.update(removalCancelled=True,restoredSameBytes=True,maskedPassword=True,external=len(external))
        assert not external
        page.once("dialog",lambda d:d.accept())
        page.locator("#exit").click()
        assert proc.wait(timeout=12)==0
        # A separate new vault simulates a move, without writing the backup to evidence.
        proc = subprocess.Popen(proc.args, env=dict(os.environ,LCA_NO_BROWSER="1",
            LCA_VAULT_ROOT=str(Path(private)/"second"),LCA_RELEASE_CHANNEL=str(kit/"models")),
            stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
        page.goto(proc.stdout.readline().decode().split()[-1])
        page.locator("#jobs > *").first.wait_for()
        assert not page.locator(".row").count()
        page.locator("#recover").click()
        page.locator("#backup").set_input_files(private_file)
        page.locator("#password").fill(secrets.token_urlsafe(16))
        with page.expect_response(lambda r:r.url.endswith("/recover")) as denied:
            page.locator("#transferGo").click()
        assert denied.value.status==422 and not page.locator(".row").count()
        page.locator("#password").fill(password)
        page.locator("#transferGo").click()
        page.get_by_text("取回历史副本",exact=True).wait_for()
        assert not page.get_by_text("下载副本",exact=True).count()
        click("还原代号")
        page.locator("#submit").click()
        expect(page.locator("#text[readonly]")).to_have_value(text)
        click_close.click()
        report.update(wrongPasswordRejected=True, historyOnly=True, recoveredExactly=True)
        assert not external
        page.once("dialog",lambda d:d.accept())
        page.locator("#exit").click()
        assert proc.wait(timeout=12)==0
        (out/"result.json").write_text(json.dumps(report))
    finally:
        browser.close()
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=15)

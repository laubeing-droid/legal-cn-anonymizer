"""Resume manual corrections through the desktop workbench. Synthetic only."""
from playwright.sync_api import sync_playwright
from pathlib import Path
from tempfile import TemporaryDirectory
import hashlib, json, os, subprocess, sys, time

word = "--word" in sys.argv
if word:
    import resume_embedded as image
out=Path(sys.argv[1])
out.mkdir(parents=True,exist_ok=True)
with TemporaryDirectory() as d, sync_playwright() as driver:
    browser=driver.chromium.launch(executable_path=os.environ.get('LCA_CHROMIUM','/usr/bin/chromium'),args=['--no-sandbox'])
    page=browser.new_page(viewport={"width":1180,"height":748}, locale='zh-CN')
    page.set_default_timeout(90000 if word else 20000)
    errors,external=[],[]
    page.on('pageerror',lambda exc:errors.append(str(exc)[:65]))
    page.on('request',lambda r:external.append(r.resource_type) if r.url.startswith('http') and not r.url.startswith('http://127.0.0.1:') else None)
    page.on('dialog',lambda dialog:dialog.accept())
    def boot(vault="vault"):
        global process
        process=subprocess.Popen([os.getenv('LCA_NODE','node'),os.getenv('LCA_TEST_CLI','packages/engine/dist/cli/lca.js'),'studio'],
            stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,env=dict(os.environ,LCA_NO_BROWSER='1',LCA_VAULT_ROOT=str(Path(d)/vault)))
        page.goto(process.stdout.readline().decode().strip().split()[-1])
        page.locator('#jobs > *').first.wait_for()
    def stop():
        if process.poll() is None:
            page.locator('#exit').click(timeout=3000)
            process.wait(timeout=20)
    frame=page.frame_locator('iframe')
    def shot(name):
        page.screenshot(path=out/(name+'.png'),full_page=name!='backup-project')
    def row(name):
        return page.locator('.row').filter(has_text=name)
    def download(name):
        with page.expect_download() as dl: row(name).get_by_text('下载副本',exact=True).click()
        return dl.value.path().read_bytes()
    def sign(name):
        frame.locator('#srcDoc').wait_for()
        assert name in page.locator('#label').inner_text()
        for step in range(20):
            if frame.locator('[data-act="sign"]').is_enabled():break
            with page.expect_response(lambda r:r.url.endswith('/api/decision')):
                frame.locator('[data-act="confirm"]:enabled').click()
            frame.locator('[data-act="confirm"]:enabled,[data-act="sign"]:enabled').first.wait_for()
        frame.locator('[data-act="sign"]').click()
        with page.expect_response(lambda r:r.url.endswith('/api/apply')) as result:
            frame.locator('[data-act="doExport"]').click()
        assert result.value.ok
        row(name).get_by_text("下载副本",exact=True).wait_for()
        print(json.dumps(dict(stage="signed",steps=step,ms=round(1000*(time.monotonic()-start)))),flush=True)
        return download(name)
    def decision(action):
        with page.expect_response(lambda r:r.url.endswith("/api/decision")) as receipt:
            frame.locator(f'[data-act="{action}"]:enabled').first.click()
        assert receipt.value.ok
        return receipt.value.json()
    def manual(data):
        return sum(s["provenance"]=="manual" for s in data["spans"])
    term = "橙色备忘录"
    phone = "13812345678"
    fact = "合同金额 38000 元，签订日为2026年4月9日。"
    src = Path(d)/"合成合同附记.txt"
    original = (f"附件一《{term}》。\n{fact}\n电话：{phone}。\n复印件《{term}》。\n另附《{term}》一式两份。").encode()
    if word:
        src = src.with_suffix(".docx")
        original = image.make(src, original)
    else:
        src.write_bytes(original)
    boot()
    try:
        start=time.monotonic()
        page.locator("#picker").set_input_files(src)
        frame.locator("#q").fill(term)
        frame.locator('[data-act="markSearch"]').click()
        frame.locator('[data-pact="fullMask"]').click()
        bulk = frame.locator('[data-act="patchAll"]')
        assert "3 处" in bulk.inner_text()
        assert "同时补标" in frame.locator(".patch").aria_snapshot()
        assert frame.locator("#patchMore").input_value()==""
        assert frame.locator(".patch").evaluate("e=>e.scrollWidth<=e.clientWidth")
        shot("choose")
        assert manual(decision("patchAll"))==3
        assert manual(decision("undo"))==0
        assert manual(decision("redo"))==3
        frame.locator("#q").fill("")
        if word:
            image.confirm(page, frame, True, out)
        for i in range(8):
            if frame.locator('[data-act="sign"]').is_enabled():break
            decision("confirm")
            frame.locator('[data-act="confirm"]:enabled,[data-act="sign"]:enabled').first.wait_for()
        assert frame.locator('[data-act="sign"]').is_enabled()
        first = round((time.monotonic()-start)*1000)
        draft, = Path(d).glob("vault/review/studio/*/draft.json")
        assert term.encode() not in draft.read_bytes() and phone.encode() not in draft.read_bytes()
        page.locator("#back").click()
        page.locator('[data-op="暂停"]').click()
        page.locator(".paused").wait_for()
        stop()
        start = time.monotonic()
        boot()
        with page.expect_response(lambda r:r.url.endswith("/api/state")) as resp:
            page.get_by_text("恢复补遮并核对",exact=True).click()
        frame.get_by_text("已恢复 4 处补遮" if word else "已恢复 3 处补遮",exact=False).first.wait_for()
        state = resp.value.json()
        assert manual(state)==3 and not frame.locator('[data-act="sign"]').is_enabled()
        assert not any(s["confirmed"] for s in state["spans"] if s["status"]=="active")
        resumed = round((time.monotonic()-start)*1000)
        shot("resume")
        if word:
            assert not state["images"][0]["confirmed"]
            image.confirm(page, frame, False, out)
        copy = sign(src.name)
        assert not draft.exists()
        target = out/("已核副本"+src.suffix)
        target.write_bytes(copy)
        stop()
        boot()
        assert copy==download(src.name)
        stop()
        reopened = image.readback(src, target, [term,phone]) if word else target.read_text()
        assert term not in reopened and phone not in reopened and fact in reopened
        assert reopened.count("《")==3 and reopened.count("》")==3 and "一式两份" in reopened
        assert src.read_bytes()==original and not errors and not external
        print(json.dumps(dict(bulk=3,undo=0,redo=3,restored=4 if word else 3,inheritedConfirmations=0,external=external,
            firstMs=first,resumeMs=resumed,originalUnchanged=True,redownloadIdentical=True,
            factsIntact=True,draftRemoved=True,sha256=hashlib.sha256(copy).hexdigest())))
    except Exception:
        shot("failed")
        print("errors",errors,flush=True)
        raise
    finally:
        if process.poll() is None:process.terminate()
        browser.close()

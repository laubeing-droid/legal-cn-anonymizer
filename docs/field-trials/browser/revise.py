"""Exercise a correction after signed PDF download in the offline browser.
Run from the repository root with arguments: extracted web folder, empty output folder.
"""
import hashlib
import json
import os
import subprocess
import sys
import time
from pathlib import Path
import psutil
from functools import partial
from http.server import ThreadingHTTPServer
from threading import Thread
from occurrences import Quiet
from PIL import Image
from pypdf import PdfReader
from playwright.sync_api import sync_playwright

dist = Path(sys.argv[1]).resolve()
out = Path(sys.argv[2]).resolve()
out.mkdir(parents=True, exist_ok=True)
source = out / "fixture.pdf"
subprocess.run(["node", "--input-type=module", "-e", """
import {PDFDocument} from '@cantoo/pdf-lib';
import fontkit from '@cantoo/fontkit';
import {readFileSync, writeFileSync} from 'node:fs';
const pdf = await PDFDocument.create();
pdf.registerFontkit(fontkit);
const font=await pdf.embedFont(readFileSync('../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf'),{subset:true});
for(let i=1;i<=4;i++){
 const page=pdf.addPage([560,280]);
 page.drawText("合同 第 "+i+" 页",{x:24,y:230,size:22,font});
 page.drawText("联系电话 13812345678",{x:24,y:170,size:22,font});
 page.drawText("约定支付 8000 元",{x:24,y:90,size:22,font});
}
pdf.setCreationDate(new Date(0));
pdf.setModificationDate(new Date(0));
writeFileSync(process.argv[1],await pdf.save());
""", str(source)], cwd="packages/engine", check=True)
original = hashlib.sha256(source.read_bytes()).hexdigest()
metrics = dict(sha256=original, externalRequests=0)
errors = []


def cpu_seconds():
    seconds = 0
    for proc in psutil.Process().children(recursive=True):
        try:
            t = proc.cpu_times()
            seconds += t.user + t.system
        except psutil.NoSuchProcess:
            pass
    return seconds


def confirm():
    for n in range(5):
        page.locator("#finish:enabled,#checked:enabled").first.wait_for()
        if page.locator("#finish").is_enabled():
            return n
        page.locator("#checked").click()
    raise AssertionError("review did not finish")


def download(stage):
    calls = page.evaluate("window.reads")
    page.locator("#finish").click()
    cpu = cpu_seconds()
    start = time.perf_counter()
    page.locator("#accept").click()
    with page.expect_download(timeout=120000) as event:
        page.locator("#download").click(timeout=120000)
    path = out / (stage + ".pdf")
    event.value.save_as(path)
    metrics[stage + "Ms"] = round(1000 * (time.perf_counter()-start))
    metrics[stage + "ChildrenCpuSeconds"] = round(cpu_seconds() - cpu, 2)
    metrics[stage + "Calls"] = page.evaluate("window.reads") - calls
    pdf = PdfReader(path)
    assert not pdf.attachments and len(pdf.pages) == 4
    images = []
    for sheet in pdf.pages:
        assert not sheet.extract_text() and not sheet.get("/Annots") and len(sheet.images) == 1
        im = sheet.images[0].image.convert("RGB")
        assert im.size == (1120, 560)
        assert im.crop((238, 186, 500, 223)).getextrema() == ((0, 0),)*3
        lo, hi = im.convert("L").crop((232, 338, 333, 385)).getextrema()
        assert lo < 80 and hi > 160
        images.append(im)
    return images


server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=dist))
Thread(target=server.serve_forever, daemon=True).start()
url = f"http://127.0.0.1:{server.server_port}/"
with sync_playwright() as w:
    browser = w.chromium.launch(executable_path=os.getenv("LCA_CHROMIUM", "/usr/bin/chromium"))
    metrics["chromium"] = browser.version
    page = browser.new_page(viewport={"width": 1366, "height": 900})
    page.on("pageerror", lambda _: errors.append("page"))
    page.on("request", lambda r: None if r.url.startswith((url, "blob:", "data:"))
            else errors.append("external"))
    page.add_init_script("""window.reads=0;
      const send = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function(...args) {
        if (args[0]?.onlyOCR) window.reads++;
        return send.apply(this,args);
      }""")
    page.route("**/*", lambda r: r.continue_() if r.request.url.startswith((url, "blob:", "data:")) else r.abort())
    page.goto(url)
    page.locator("#terms").fill("13812345678")
    page.locator("#files").set_input_files(source)
    page.locator("#checked:enabled").wait_for(timeout=120000)
    metrics["firstConfirm"] = confirm()
    before = download("first")
    page.locator("#coordinates").click()
    for i, value in enumerate([48, 55, 90, 60]):
        page.get_by_role("spinbutton").nth(i).fill(str(value))
    page.get_by_role("button", name="补框并预览").click()
    for key in ["edit", "undo", "redo"]:
        if key != "edit":
            page.locator("#" + key).click()
        page.locator("#checked:enabled").wait_for()
        assert page.locator("#download").is_hidden() and page.locator("#finish").is_disabled()
        metrics[key] = page.locator("#pageNo").text_content()
    page.screenshot(path=out / "changed.png")
    metrics["secondConfirm"] = confirm()
    after = download("second")
    for i, im in enumerate(before):
        if i == 3:
            assert im.tobytes() != after[i].tobytes()
            im.paste(Image.new("RGB", (90, 60)), (48, 55))
        assert im.tobytes() == after[i].tobytes()
    metrics["changedOnlyRequestedRectangle"] = True
    page.locator("#audience").select_option("同事")
    assert page.locator("#download").is_hidden()
    assert "已核 0 页" in page.locator("#pageNo").text_content()
    page.locator("#audience").select_option("AI")
    page.locator("#download").wait_for()
    # From page 4, add a term found only on page 2. Then change all pages.
    if "--check-jump" in sys.argv:
        page.locator("#q").fill("第2页")
        page.locator("#mark").click()
        page.locator("#checked:enabled").wait_for()
        assert page.locator("#download").is_hidden()
        metrics["singleHit"] = page.locator("#pageNo").text_content()
        assert metrics["singleHit"] == "第 2 / 4 页 · 已核 3 页"
        page.locator("#q").fill("联系电话")
        page.locator("#mark").click()
        metrics["allHit"] = page.locator("#pageNo").text_content()
        assert "已核 0 页" in metrics["allHit"]
        assert confirm() == 4
    assert not errors and hashlib.sha256(source.read_bytes()).hexdigest() == original
    print(json.dumps(metrics, ensure_ascii=False, indent=2))
    browser.close()
server.shutdown()

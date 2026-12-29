"""Synthetic long paste. Require local Chromium, Playwright, qrcode, Pillow and OpenCV."""
from pathlib import Path
from tempfile import TemporaryDirectory
import base64, hashlib, io, json, os, subprocess, sys, time
import cv2, qrcode
from playwright.sync_api import sync_playwright

out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
marker = 'urn:synthetic:contact:7C47T'
img = io.BytesIO()
qrcode.make(marker, box_size=8).save(img, format="PNG")
html = """<!doctype html><meta charset=utf-8>
<style>
body{margin:0;padding:30px;background:#f5f5f5;font:26px/44px sans-serif}
p{width:max-content;max-width:600px;padding:16px 26px;background:white;border-radius:12px;margin:34px 0}
p:nth-of-type(even){margin-left:auto;background:#d1ebfa}
h3{text-align:center} img{display:block}
</style><h3>租赁合同 · 合成聊天记录</h3>
<p>对账单已收到，正在核对。</p><p>请再看一下交接日期和发票。</p>
<p>交接日期是 2025年4月2日。</p><p>本月租金是 3,500 元，金额无误。</p>
<p>还有一份交接清单。</p><p>需要纸质原件吗？</p>
<p>先保留原件，明天再交接。</p><p>好的，收据也带上。</p>
<p>已通知财务核对。</p><p>合同原件一式两份。</p>
<p>请核对联系方式。</p><p>联系电话：13900001111</p>
<p>这是新的联系人名片。<img src="data:image/png;base64,""" + base64.b64encode(img.getvalue()).decode() + """"></p>
<p>收到。明天见。</p>"""

def read(f):
    data=cv2.imread(str(f))
    assert data is not None
    return data

def report(**values):
    print(json.dumps(values,ensure_ascii=False),flush=True)

with TemporaryDirectory() as vault, sync_playwright() as driver:
    browser=driver.chromium.launch(executable_path=os.environ.get("LCA_CHROMIUM","/usr/bin/chromium"),args=["--no-sandbox"])
    context=browser.new_context(permissions=["clipboard-read","clipboard-write"],locale="zh-CN",viewport=dict(width=760,height=650))
    src=context.new_page()
    src.set_content(html)
    qr=src.locator("img").bounding_box()
    original=out/"original.png"
    png=src.screenshot(path=original,full_page=True)
    src.close()
    x,y,w,h=(round(qr[k]) for k in ("x","y","width","height"))
    image=read(original)
    decode=lambda a:cv2.QRCodeDetector().detectAndDecode(a)[0]
    assert decode(image[y:y+h,x:x+w])==marker
    child=subprocess.Popen([os.getenv("LCA_NODE","node"),os.getenv("LCA_TEST_CLI","packages/engine/dist/cli/lca.js"),"studio"],
        stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,env=dict(os.environ,LCA_NO_BROWSER="1",LCA_VAULT_ROOT=vault))
    page=context.new_page()
    page.set_viewport_size(dict(width=1360,height=820))
    external=[]
    page.on("request",lambda r:external.append(r.resource_type) if r.url.startswith("http") and not r.url.startswith("http://127.0.0.1:") else None)
    try:
        page.goto(child.stdout.readline().decode().strip().split()[-1])
        page.locator(".empty").wait_for()
        page.evaluate("""async data=>{
          const b=new Blob([Uint8Array.from(atob(data), c=>c.charCodeAt(0))],{type:'image/png'});
          await navigator.clipboard.write([new ClipboardItem({'image/png':b})]);
        }""",base64.b64encode(png).decode())
        start=time.monotonic()
        ms=lambda:round((time.monotonic()-start)*1000)
        page.keyboard.press("Control+v")
        frame=page.frame_locator('iframe')
        frame.locator('#pageState:visible, #confirm:enabled, #boxes .box').first.wait_for(timeout=90000)
        frame.locator('#boxes .locate').filter(has_text='条码').first.click(timeout=7500)
        ready=ms()
        page.screenshot(path=out/'located.png')
        left,right=[frame.locator('#'+k).evaluate("x=>x.scrollTop") for k in ("left","right")]
        assert left>0 and abs(left-right)<=4
        frame.locator('#confirm:enabled').click(timeout=8000)
        frame.locator('#apply:enabled').click()
        with page.expect_response(lambda r:r.url.endswith('/api/apply'),timeout=90000) as applied:
            frame.locator('#accept').click()
        assert applied.value.ok
        with page.expect_download() as link: page.get_by_text('下载副本',exact=True).click()
        target=out/'chat.png'
        link.value.save_as(target)
        elapsed=ms()
        a=read(target)
        assert a.shape==image.shape
        phone=a[1377:1395,554:701]
        core=a[y+34:y+h-34,x+34:x+w-34]
        checks=dict(phoneSolid=not phone.any(),noCode=not decode(a[y:y+h,x:x+w]),solid=not core.any(),factsIntact=bool((a[:600]==image[:600]).all()),
            originalUnchanged=original.read_bytes()==png,noExternal=not external)
        report(clipboard=True,locatedMs=ready,downloadMs=elapsed,scrollY=[left,right],inputSha=hashlib.sha256(png).hexdigest(),
               outputSha=hashlib.sha256(target.read_bytes()).hexdigest(),height=len(a),**checks)
        assert all(checks.values())
    except Exception:
        page.screenshot(path=out/'failure.png')
        raise
    finally:
        browser.close()
        child.terminate()
        child.wait(timeout=15)

"""Use only with a synthetic desktop build and an empty vault."""
from pathlib import Path
import json, os, tempfile, subprocess, sys, time
from playwright.sync_api import sync_playwright

kit = Path(sys.argv[1]).resolve()
driver = os.getenv("LCA_CHROMIUM", "/usr/bin/chromium")
with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    source = Path(tmp)/"trial.txt"
    original = "合成样例。联系电话：13812345678。应付租金 980 元。".encode()
    source.write_bytes(original)
    env = {k:v for k,v in os.environ.items() if k.upper() != "PSMODULEPATH"}
    env.update(NODE_OPTIONS='--import='+Path(__file__).with_name('delay.mjs').resolve().as_uri(),
               LCA_NO_BROWSER="1", LCA_VAULT_ROOT=str(Path(tmp)/'vault'), LCA_RELEASE_CHANNEL=str(kit/'models'))
    disconnect="--disconnect" in sys.argv
    if disconnect:
        env["LCA_TEST_DISCONNECT"]="1"
    p=subprocess.Popen([str(kit/("node.exe" if os.name=="nt" else "node")),str(kit/"app/dist/cli/lca.js"),"studio"],
                         env=env,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
    browser = pw.chromium.launch(executable_path=driver)
    page=browser.new_page()
    page.set_default_timeout(90000)
    events=[]
    try:
        page.goto(p.stdout.readline().decode().split()[-1])
        page.locator("#picker").set_input_files(source)
        fr=page.frame_locator("iframe")
        fr.locator("#srcDoc").wait_for()
        for n in range(10):
            if fr.locator('[data-act="sign"]').is_enabled():break
            old=fr.locator('[data-act="confirm"]').element_handle()
            old.click()
            old.wait_for_element_state("hidden")
        fr.locator('[data-act="sign"]').click()
        def track(r,event):
            if r.url.endswith("/api/apply"):events.append((event,round((time.monotonic()-start)*1000)))
        start=time.monotonic()
        page.on("response",lambda r:track(r,str(r.status)))
        page.on("requestfailed",lambda r:track(r,"failed"))
        fr.locator('[data-act="doExport"]').click()
        button=page.get_by_text("下载副本",exact=True)
        button.wait_for()
        ready=round((time.monotonic()-start)*1000)
        with page.expect_download() as file:
            button.click()
        payload=file.value.path().read_bytes()
        assert source.read_bytes()==original and b"13812345678" not in payload and b"980" in payload
        print(json.dumps(dict(events=events,readyMs=ready,downloadChecked=True,unchanged=True)),flush=True)
        assert len(events)==1 and events[0][0]==("failed" if disconnect else "200")
        assert 1800<=events[0][1]<=ready
    finally:
        browser.close()
        p.terminate()
        p.wait(timeout=10)

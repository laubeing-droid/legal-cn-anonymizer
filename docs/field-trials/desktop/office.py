"""Desktop workbench synthetic actions. Chrome here does not certify the native window."""
import os, argparse, time, hashlib, json, subprocess, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

cli = argparse.ArgumentParser()
cli.add_argument("fixtures",type=Path)
cli.add_argument("out",type=Path)
cli.add_argument("--cli",default="packages/engine/dist/cli/lca.js")
cli.add_argument("--node",default="node")
cli.add_argument("--formats",nargs="+",default=["handover.docx","ledger.xlsx","receipt.pdf"])
cli.add_argument("--specified",action="store_true")
cli.add_argument("--counsel",action="store_true")
args=cli.parse_args()
args.out.mkdir(parents=True,exist_ok=True)
with tempfile.TemporaryDirectory() as d, sync_playwright() as drive:
    child=subprocess.Popen([args.node,args.cli,'studio'],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
        env=dict(os.environ,LCA_NO_BROWSER='1',LCA_VAULT_ROOT=str(Path(d)/'vault')))
    browser=drive.chromium.launch(executable_path=os.environ.get('LCA_CHROMIUM','/usr/bin/chromium'),args=['--no-sandbox'])
    page=browser.new_page(viewport={"width":1380,"height":900})
    page.set_default_timeout(25000)
    page.on('dialog',lambda dialog: dialog.accept())
    page.goto(child.stdout.readline().decode().strip().split()[-1])
    page.locator('.empty').wait_for()
    frame=page.frame_locator('iframe')
    page.screenshot(path=args.out/'start.png')
    try:
        for name in args.formats:
            path=args.fixtures/name
            sha=lambda:hashlib.sha256(path.read_bytes()).hexdigest()
            initial=sha()
            start=time.monotonic()
            elapsed=lambda:round((time.monotonic()-start)*1000)
            if args.specified:
                labels=json.loads((args.fixtures/'binary_labels.json').read_text(encoding='utf8'))[name]
                terms=list(dict.fromkeys("".join(t['surface'].split()) for t in labels['targets']))
                page.locator('#terms').fill('\n'.join(terms))
            if args.counsel:
                if not page.locator('#maskCounsel').is_visible(): page.locator('#preferences summary').click()
                page.locator('#maskCounsel').check()
            page.locator('#picker').set_input_files(path)
            row=page.locator('.row').filter(has_text=name)
            record=dict(name=name,sha256=initial)
            try:
                page.locator('#workspace:visible').or_(row.locator('.failed,.invalid')).first.wait_for(timeout=120000)
                if not page.locator('#workspace').is_visible():
                    record['failed']='preparation'
                    continue
                visual=name.endswith('.pdf')
                frame.locator('#confirm:enabled' if visual else '#srcDoc').wait_for(timeout=120000)
                record['readyMs']=elapsed()
                page.screenshot(path=args.out/(name+'.png'))
                if visual:
                    for i in range(2):
                        frame.locator('#confirm:enabled').click()
                        if i==0:
                            frame.locator('#next').click()
                            frame.locator('#confirm:enabled').wait_for()
                            page.screenshot(path=args.out/'scan.png')
                    frame.locator('#apply:enabled').click()
                else:
                    for i in range(80):
                        if frame.locator('[data-act="sign"]').is_enabled():break
                        with page.expect_response(lambda r:r.url.endswith('/api/decision')):
                            frame.locator('[data-act="confirm"]:enabled').click(timeout=5000)
                        frame.locator('[data-act="confirm"]:enabled,[data-act="sign"]:enabled').first.wait_for()
                    record["groups"]=i
                    frame.locator('[data-act="sign"]').click(timeout=6000)
                with page.expect_response(lambda r:r.url.endswith('/api/apply'),timeout=90000) as res:
                    frame.locator('#accept' if visual else '[data-act="doExport"]').click()
                if not res.value.ok:
                    record['failed']=res.value.json().get('error','apply')
                    continue
                with page.expect_download() as link: row.get_by_text("下载副本",exact=True).click()
                link.value.save_as(args.out/name)
                record['downloadMs']=elapsed()
            except Exception as e:
                record['failed']=type(e).__name__
            finally:
                if 'failed' in record:
                    page.screenshot(path=args.out/(name+'.fail.png'))
                    if page.locator('#workspace').is_visible():
                        page.locator('#back').click()
                        if row.get_by_text('暂停',exact=True).count(): row.get_by_text('暂停',exact=True).click()
                assert initial==sha()
                print(json.dumps(record),flush=True)
    finally:
        browser.close()
        child.terminate()
        child.wait(timeout=15)

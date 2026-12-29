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
cli.add_argument("--drop",action="store_true",help="Drag all three formats into one local project")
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
        if args.drop:
            assert not args.specified and not args.counsel
            page.keyboard.press("Control+k")
            page.get_by_role("dialog",name="工作台命令").wait_for()
            page.keyboard.press("Escape")
            page.select_option("#project","new")
            page.fill("#projectName","交接 · 合成")
            files=[str((args.fixtures/n).resolve()) for n in args.formats]
            hashes=[hashlib.sha256(Path(f).read_bytes()).hexdigest() for f in files]
            session=page.context.new_cdp_session(page)
            box=page.locator("#drop").bounding_box()
            for action in ("dragEnter","dragOver","drop"):
                session.send("Input.dispatchDragEvent",dict(type=action,x=box["x"]+50,y=box["y"]+50,
                    data=dict(items=[],files=files,dragOperationsMask=1)))
            page.locator(".row").nth(len(files)-1).wait_for(state="attached")
            page.screenshot(path=args.out/"queue.png")
        for n,name in enumerate(args.formats):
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
            if not args.drop:
                page.locator('#picker').set_input_files(path)
            elif n:
                page.locator('#nextReview:visible').wait_for(timeout=120000)
                page.locator('#nextReview').click()
            row=page.locator('.row').filter(has_text=name)
            record=dict(name=name,sha256=initial)
            try:
                page.locator('#workspace:visible').or_(row.locator('.failed,.invalid')).first.wait_for(timeout=120000)
                if not page.locator('#workspace').is_visible():
                    record['failed']='preparation'
                    continue
                assert name in page.locator("#label").inner_text()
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
        if args.drop:
            import zipfile
            assert hashes==[hashlib.sha256(Path(f).read_bytes()).hexdigest() for f in files]
            page.locator("#pack").click()
            assert page.locator("#packList input:checked").count()==len(files)
            with page.expect_download() as dl: page.locator("#savePack").click()
            archive=args.out/"mix.zip"
            dl.value.save_as(archive)
            with zipfile.ZipFile(archive) as z:
                assert not z.testzip() and len(z.infolist())==len(files)
                assert {z.read(i) for i in z.infolist()}=={(args.out/name).read_bytes() for name in args.formats}
            print(json.dumps(dict(drop=True,originalsMatch=True,zipMatchesSingles=True,files=len(files),
                sha256=hashlib.sha256(archive.read_bytes()).hexdigest())))
    finally:
        browser.close()
        child.terminate()
        child.wait(timeout=15)

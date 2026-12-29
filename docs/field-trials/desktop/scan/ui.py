"""用 Windows 工作台所用的本机复核界面实际签署并下载独立扫描件。只用合成材料。"""
import argparse, hashlib, json, os, shutil, subprocess, tempfile, time, sys, traceback
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

def report_error(kind, exc, trace):
    # The test machine may be unable to retrieve raw logs. Publish only
    # diagnostic stages and this file's line numbers, never URLs or paths.
    frames = [f.lineno for f in traceback.extract_tb(trace) if f.filename == __file__]
    if os.getenv('GITHUB_ACTIONS'):
        print(f"::error title=Scan review::{kind.__name__} ui.py {frames}", flush=True)
    else:
        sys.__excepthook__(kind, exc, trace)

sys.excepthook = report_error
cli = argparse.ArgumentParser()
cli.add_argument("input", type=Path, help="冻结的合成三页扫描 PDF")
cli.add_argument("out", type=Path)
cli.add_argument("--mixed", action="store_true", help="同批加入损坏的 Word 和一封正常通知")
cli.add_argument("--node", default="node")
cli.add_argument("--cli", default="src/cli/lca.ts", help="在 packages/engine 中运行或指定编译后的 CLI")
args = cli.parse_args()
src, out = args.input.resolve(), args.out.resolve()
out.mkdir(exist_ok=True, parents=True)
digest = lambda file: hashlib.sha256(file.read_bytes()).hexdigest()
before = digest(src)
assert before == "c0e2903aa5d54605d4a4062a7a26acc8d09040a599d0244341c930bc4e601893"
with tempfile.TemporaryDirectory() as vault, sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv('LCA_CHROMIUM') or shutil.which('chromium'))
    page = browser.new_page(viewport={'width': 1360, 'height': 840}, locale='zh-CN')
    page.set_default_timeout(150000)
    page.on("dialog", lambda dialog: dialog.accept())
    external, errors = [], []
    page.on('request', lambda r: external.append(r.resource_type) if r.url.startswith('http') and not r.url.startswith('http://127.0.0.1:') else None)
    page.on('pageerror', lambda e: errors.append(e.name))
    # os.environ on Windows folds key names to uppercase. Do not carry
    # PowerShell Core's PSMODULEPATH into the Windows PowerShell ACL helper.
    env = {k:v for k,v in os.environ.items() if k.upper() != 'PSMODULEPATH'}
    env.update(LCA_NO_BROWSER='1', LCA_VAULT_ROOT=str(Path(vault).resolve()/'vault'))
    child = subprocess.Popen([args.node, args.cli, 'studio'], stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, env=env)
    frame = page.frame_locator('iframe')
    loc = frame.locator
    start = time.perf_counter()
    receipt = []
    def log(event):
        item = dict(event=event, elapsedMs=round((time.perf_counter()-start)*1000))
        print(json.dumps(item), flush=True)
        receipt.append(item)
        if os.getenv('GITHUB_ACTIONS'):
            print(f"::notice title=Scan step::{event} {item['elapsedMs']} ms", flush=True)
    def snap(name):
        page.screenshot(path=out/(name+'.png'))
    try:
        line = child.stdout.readline().decode('utf-8', errors='replace').strip()
        if not line:
            code = child.wait(timeout=10)
            msg = child.stderr.read().decode('utf8', errors='replace')
            reason = 'vault' if '私有库' in msg else 'port' if '端口已占用' in msg else 'launcher'
            log(f'no-address-{reason}-{code}')
            raise RuntimeError('studio_address_missing')
        url = line.split()[-1]
        if not url.startswith('http://127.0.0.1:'):
            raise RuntimeError('studio_not_local')
        log('studio')
        page.goto(url)
        page.locator('#terms').fill('临澜桥实业有限公司\n沈明珂\n宋亦葵\n13800000462\n15700000674\n6200000000000745')
        inputs=[src]
        if args.mixed:
            damaged = out/'损坏文件.docx'
            note = out/'付款通知.txt'
            damaged.write_bytes(b'PK\x03\x04truncated-synthetic')
            note.write_text('收款人：沈明珂。联系电话：13800000462。付款日为2025年4月23日，金额86240.50元。',encoding='utf8')
            other = [digest(damaged),digest(note)]
            inputs += [damaged,note]
        page.locator('#picker').set_input_files(inputs)
        log('loaded')
        loc('#candidate[src]').wait_for()
        log('first')
        loc('#continue:enabled').wait_for()
        for _ in range(650):
            if loc('body').evaluate('e=>state.phase==="reviewing"'):
                break
            page.wait_for_timeout(200)
        assert loc('body').evaluate('e=>state.phase==="reviewing"')
        log('ready')
        loc('#continue:enabled').wait_for()
        (out/'footer.txt').write_text(loc('footer').aria_snapshot(), encoding='utf8')
        loc('#continue').focus()
        log('key-start')
        loc('#continue').press('Control+Shift+Enter')
        expect(loc('#jump')).to_have_value('2', timeout=15000)
        loc('#continue:enabled').wait_for()
        log('key-next')
        target = loc('#boxes .box').filter(has_text='指定必遮').last
        target.get_by_role('button', name='保留第', exact=False).click()
        expect(loc('#status')).to_contain_text('请恢复遮盖',timeout=12000)
        assert loc('#continue').is_disabled() and loc('#confirm').is_disabled()
        log('partial-warning')
        loc('#undo').click()
        loc('#continue:enabled').wait_for()
        log('undo')
        snap('second')
        log('click-start')
        loc('#continue').click()
        expect(loc('#jump')).to_have_value('3', timeout=15000)
        loc('#confirm:enabled').wait_for()
        log('click-next')
        snap('third')
        assert not loc('#continue').is_visible()
        loc('#confirm').click()
        loc('#apply:enabled').click()
        log('reviewed')
        with page.expect_response(lambda r: r.url.endswith('/api/apply')) as response:
            loc('#accept').click()
        assert response.value.ok, response.value.status
        log('signed')
        with page.expect_download() as got:
            page.get_by_text('下载副本', exact=True).click()
        dest = out/'copy.pdf'
        got.value.save_as(dest)
        log('saved')
        if args.mixed:
            failed = page.locator('#jobs .row').filter(has_text=damaged.name)
            ok = page.locator('#jobs .row').filter(has_text=note.name)
            failed.locator('.failed').wait_for(timeout=30000)
            assert not failed.get_by_text('下载副本',exact=True).count()
            log('bad-file-isolated')
            ok.get_by_text('开始核对',exact=True).click(timeout=30000)
            loc('#srcDoc').wait_for()
            assert note.name in page.locator('#label').inner_text()
            for step in range(20):
                if loc('[data-act="sign"]').is_enabled():
                    break
                with page.expect_response(lambda r:r.url.endswith('/api/decision')):
                    loc('[data-act="confirm"]:enabled').click()
                loc('[data-act="confirm"]:enabled,[data-act="sign"]:enabled').first.wait_for()
            loc('[data-act="sign"]').click()
            with page.expect_response(lambda r:r.url.endswith('/api/apply')) as signed:
                loc('[data-act="doExport"]').click()
            assert signed.value.ok
            with page.expect_download() as text_file:
                ok.get_by_text('下载副本',exact=True).click()
            text_file.value.save_as(out/'received.txt')
            result=(out/'received.txt').read_text(encoding='utf-8-sig')
            assert '沈明珂' not in result and '13800000462' not in result
            assert '86240.50元' in result and '2025年4月23日' in result
            assert other==[digest(damaged),digest(note)]
            log('next-file-verified')
            snap('mixed')
        page.locator('#exit').click()
        assert child.wait(timeout=30) == 0
        log('closed')
        assert digest(src)==before and not external and not errors
        data = dict(browser=browser.version, original=before, downloaded=digest(dest), preserved=True, external=len(external), errors=len(errors), events=receipt)
        (out/'ui.json').write_text(json.dumps(data,indent=2)+'\n')
    except Exception:
        snap('last')
        raise
    finally:
        if child.poll() is None:
            child.terminate()
            child.wait(timeout=15)
        browser.close()

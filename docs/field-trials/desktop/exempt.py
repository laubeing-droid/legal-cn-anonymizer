"""Exercise the local exemption and a new edition without using a personal clipboard."""
import json, os, subprocess, sys, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

out=Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
org="晴川公共交通有限公司"
name="方芷棠"
facts="2025年4月2日，金额3500元。"
court="晴川市人民法院"
raw=f"被告：{org}。\n原告：{name}。\n{org}应支付票款。\n{court}\n{facts}"
with tempfile.TemporaryDirectory() as d, sync_playwright() as pw:
    vault=str(Path(d)/'vault')
    p=subprocess.Popen(['node','packages/engine/dist/cli/lca.js','studio'],env=dict(os.environ,LCA_NO_BROWSER='1',LCA_VAULT_ROOT=vault),
        stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
    browser=pw.chromium.launch(executable_path=os.getenv('LCA_CHROMIUM','/usr/bin/chromium'),args=['--no-sandbox'])
    page=browser.new_page(viewport={'width':1240,'height':820})
    page.set_default_timeout(15000)
    page.on("dialog",lambda dlg:dlg.accept())
    frame=page.frame_locator("iframe")
    def cmd(label):
        page.keyboard.press('Control+k')
        page.get_by_role('searchbox',name='查找命令').fill(label)
        page.keyboard.press('Enter')
    def pick():
        target=frame.locator('#srcDoc [data-i]').filter(has_text=org)
        assert target.count()==2
        target.first.click()
    try:
        page.goto(p.stdout.readline().decode().strip().split()[-1])
        page.locator('.empty').wait_for()
        cmd("切换深色外观")
        page.screenshot(path=out/'dark.png')
        cmd("切换浅色外观")
        for i in range(2):
            cmd('粘贴文字')
            page.keyboard.insert_text(raw)
            page.keyboard.press('Tab')
            page.locator('#submit').press("Enter")
            frame.locator('#srcDoc').wait_for(timeout=100000)
            assert org not in frame.locator('#outDoc').inner_text()
            if i==0:
                pick()
                frame.locator('[data-act=exempt]').click()
                frame.locator('[data-act=unexempt]').wait_for()
                assert frame.locator('#outDoc').inner_text().count(org)==2
                frame.locator('[data-act=undo]:enabled').click()
                frame.locator('[data-act=redo]:enabled').wait_for()
                assert org not in frame.locator('#outDoc').inner_text()
                frame.locator('[data-act=redo]:enabled').click()
                frame.locator('[data-act=unexempt]').wait_for()
                assert frame.locator('#outDoc').inner_text().count(org)==2
                page.screenshot(path=out/'exemption.png')
                frame.locator('[data-act=next]').click()
            for _ in range(20):
                if frame.locator('[data-act=sign]').is_enabled(): break
                frame.locator('[data-act=confirm]:enabled').click()
                frame.locator('[data-act=confirm]:enabled,[data-act=sign]:enabled').first.wait_for()
            frame.locator('[data-act=sign]').click()
            with page.expect_response(lambda r:r.url.endswith('/api/apply'),timeout=60000) as result:
                frame.locator('[data-act=doExport]').click()
            assert result.value.ok
            page.locator('.row .done').nth(i).wait_for()
            with page.expect_download() as link:
                page.locator('.row').first.get_by_text("下载副本",exact=True).click()
            copy=link.value.path().read_text(encoding="utf-8")
            print(json.dumps(dict(independentItem=i+1, exemptOccurrences=copy.count(org),nameHidden=name not in copy,
                facts=facts in copy,court=court in copy)),flush=True)
            assert copy.count(org)==(0 if i else 2) and name not in copy and facts in copy and court in copy
    except Exception:
        page.screenshot(path=out/'failed.png')
        raise
    finally:
        browser.close()
        p.terminate()
        p.wait(timeout=20)

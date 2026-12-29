"""Real workbench cancel, continue the queue, restart, retry and restore."""
from pathlib import Path
from tempfile import TemporaryDirectory
from playwright.sync_api import sync_playwright
import json, os, subprocess, sys

kit = Path(sys.argv[1]).resolve()
with TemporaryDirectory() as tmp, sync_playwright() as pw:
    root = Path(tmp)
    names = ['模拟复函.txt', '模拟附件.txt']
    inputs = ['收件人：林霁禾。应付租金 369 元。', '原告张三于2026年2月4日支付房款 8000 元。']
    for name, text in zip(names, inputs):
        (root/name).write_text(text, encoding='utf8')
    browser = pw.chromium.launch(executable_path=os.getenv('LCA_CHROMIUM','/usr/bin/chromium'))
    page = browser.new_page(viewport={'width':1280, 'height':780})
    page.set_default_timeout(25000)
    issues = []
    page.on('pageerror',lambda _:issues.append(1))
    page.on('request',lambda r:issues.append(1) if r.url.startswith('http') and not r.url.startswith('http://127.0.0.1:') else None)
    frame = page.frame_locator('iframe')
    env = {k:v for k,v in os.environ.items() if k.upper()!='PSMODULEPATH'}
    env.update(LCA_NO_BROWSER='1',LCA_RELEASE_CHANNEL=str(kit/'models'),LCA_VAULT_ROOT=str(root/'vault'))
    def boot():
        global proc
        proc=subprocess.Popen([str(kit/('node.exe' if os.name=='nt' else 'node')),str(kit/'app/dist/cli/lca.js'),'studio'],
            env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        page.goto(proc.stdout.readline().decode().strip().split()[-1])
        page.locator('#jobs > *').first.wait_for()
    def row(i):
        return page.locator('.row').filter(has_text=names[i])
    def sign(i):
        frame.locator('#srcDoc').wait_for()
        assert names[i] in page.locator('#label').inner_text()
        for _ in range(12):
            if frame.locator('[data-act="sign"]').is_enabled(): break
            with page.expect_response(lambda r:r.url.endswith('/api/decision')) as response:
                frame.locator('[data-act="confirm"]:enabled').click()
            assert response.value.ok
            frame.locator('[data-act="confirm"]:enabled,[data-act="sign"]:enabled').first.wait_for()
        frame.locator('[data-act="sign"]').click()
        frame.locator('[data-act="doExport"]').click()
        with page.expect_download() as file:
            row(i).get_by_text('下载副本',exact=True).click()
        content=file.value.path().read_text(encoding='utf8')
        assert ('林霁禾' if i==0 else '张三') not in content
        assert ('369 元' if i==0 else '8000 元') in content
        row(i).get_by_text('还原代号',exact=True).click()
        page.locator('#submit').click()
        page.locator('#text[readonly]').wait_for()
        assert page.locator('#text').input_value()==inputs[i]
        page.locator('#dismiss').click()
    def close():
        page.once("dialog", lambda dialog: dialog.accept() if "确认退出" in dialog.message else dialog.dismiss())
        page.locator('#exit').click()
        assert proc.wait(timeout=25)==0
    try:
        boot()
        page.locator('#picker').set_input_files([root/n for n in names])
        row(0).locator('.pill.processing').wait_for()
        row(0).get_by_text('暂停',exact=True).click()
        row(0).get_by_text('重新识别',exact=True).wait_for()
        row(1).get_by_text('开始核对',exact=True).click()
        sign(1)
        close()
        boot()
        row(0).get_by_text('重新识别',exact=True).click()
        sign(0)
        assert all((root/n).read_text(encoding='utf8')==t for n,t in zip(names,inputs))
        close()
        assert not issues
        print(json.dumps(dict(pausedWhileProcessing=True,continued=1,retriedAfterRestart=1,restored=2,external=0,originalsUnchanged=True)))
    finally:
        if proc.poll() is None:
            proc.terminate(); proc.wait(timeout=15)
        browser.close()

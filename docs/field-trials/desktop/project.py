"""Project sharing through the studio UI. Synthetic only, never on a personal vault."""
from playwright.sync_api import sync_playwright
from pathlib import Path
from tempfile import TemporaryDirectory
import hashlib, json, os, subprocess, sys, time, zipfile

out=Path(sys.argv[1])
out.mkdir(parents=True,exist_ok=True)
with TemporaryDirectory() as d, sync_playwright() as driver:
    browser=driver.chromium.launch(executable_path=os.environ.get('LCA_CHROMIUM','/usr/bin/chromium'),args=['--no-sandbox'])
    page=browser.new_page(viewport={"width":1270,"height":820}, locale='zh-CN')
    page.set_default_timeout(60000)
    errors,external=[],[]
    page.on('pageerror',lambda exc:errors.append(str(exc)[:65]))
    page.on('request',lambda r:external.append(r.resource_type) if r.url.startswith('http') and not r.url.startswith('http://127.0.0.1:') else None)
    page.on('dialog',lambda dialog:dialog.accept())
    def boot():
        global process
        process=subprocess.Popen([os.getenv('LCA_NODE','node'),os.getenv('LCA_TEST_CLI','packages/engine/src/cli/lca.ts'),'studio'],
            stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,env=dict(os.environ,LCA_NO_BROWSER='1',LCA_VAULT_ROOT=str(Path(d)/'vault')))
        page.goto(process.stdout.readline().decode().strip().split()[-1])
        page.locator('#jobs > *').first.wait_for()
    def stop():
        if process.poll() is None:
            page.locator('#exit').click(timeout=3000)
            process.wait(timeout=20)
    frame=page.frame_locator('iframe')
    def shot(name):
        page.screenshot(path=out/(name+'.png'),full_page=True)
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
    def project(name):
        page.select_option('#project','new')
        page.fill('#projectName',name)
    def add(*names):
        files=[]
        for name in names:
            path=Path(d)/name
            path.write_bytes(samples[name])
            files.append(path)
        page.locator('#picker').set_input_files(files)
    lead='原告：陆秀禾。'
    fact='合同金额 38000 元，签订日为2026年4月9日。'
    a,b,c,e=['合成'+name+'.txt' for name in ['起诉状','清单','催告函','对账单']]
    samples={n:(lead+fact+f'第{i}份。').encode() for i,n in enumerate([a,b,c,e],1)}
    def check(data):
        assert lead.encode() not in data and fact.encode() in data
        assert b'<' in data and data.startswith('原告：'.encode())
        return data.split(b'<',1)[1].split(b'>',1)[0]
    boot()
    try:
        page.keyboard.press('Control+k')
        page.keyboard.press('Escape')
        project('甲项目')
        shot('new-project')
        start=time.monotonic()
        add(a,b)
        one=sign(a)
        page.locator('#nextReview').click()
        two=sign(b)
        assert check(one)==check(two)
        stop()
        boot()
        row(a).get_by_text('下载副本',exact=True).wait_for()
        assert download(a)==one
        page.select_option('#project',index=2)
        page.locator('.choice label').filter(has_text='同事').click()
        add(c)
        three=sign(c)
        assert check(three)!=check(one)
        project('乙项目')
        page.locator('.choice label').filter(has_text='AI').click()
        add(e)
        four=sign(e)
        assert len({check(four),check(three),check(one)})==3
        page.locator('#pack').click()
        page.select_option('#packProject',index=2)
        assert page.locator('#packList input:checked').count()==2
        page.keyboard.press('Escape')
        page.locator('#pack').click()
        page.select_option('#packProject',index=2)
        shot('select-copies')
        with page.expect_download() as dl: page.locator('#savePack').click()
        dl.value.save_as(out/'copies.zip')
        with zipfile.ZipFile(out/'copies.zip') as z:
            assert not z.testzip() and len(z.namelist())==2
            assert all('合成' not in n and n.endswith('.txt') for n in z.namelist())
            assert set(z.read(n) for n in z.namelist())=={one,two}
        for name,src in samples.items():
            assert (Path(d)/name).read_bytes()==src
        row(a).get_by_text('还原代号',exact=True).click()
        page.locator('#submit').click()
        page.locator('#text[readonly]').wait_for()
        assert page.locator('#text').input_value().encode()==samples[a]
        page.locator('#dismiss').click()
        assert not external and not errors, (external,errors)
        (out/'accessibility.txt').write_text(page.locator('main').aria_snapshot(),encoding='utf8')
        print(json.dumps(dict(sameProject=True,differentRecipients=True,differentProjects=True,restored=True,
              originalUnchanged=True,external=0,zipEntries=2,sha256=hashlib.sha256((out/'copies.zip').read_bytes()).hexdigest())))
        stop()
    except Exception:
        shot("failure")
        raise
    finally:
        browser.close()
        if process.poll() is None: process.terminate(); process.wait(timeout=15)

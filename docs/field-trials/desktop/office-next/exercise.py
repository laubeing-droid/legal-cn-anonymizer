"""Sign fixed synthetic fixtures via the actual workbench and re-download after restart."""
import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
from playwright.sync_api import sync_playwright

here = Path(__file__).resolve().parent
repo = here.parents[3]
parser = argparse.ArgumentParser()
parser.add_argument('out', type=Path)
parser.add_argument('--specified', action='store_true', help='separate run specifying the complete split company name')
parser.add_argument('--node', default='node')
parser.add_argument('--only')
parser.add_argument('--codes', action='store_true', help='exercise QR and linear barcodes in embedded images')
args = parser.parse_args()
fixtures = here / ('codes' if args.codes else 'frozen')
labels = json.loads((fixtures / 'labels.json').read_text('utf8'))
if args.only and args.only not in labels:
    parser.error('unknown exercise')
args.out.mkdir(parents=True, exist_ok=False)
digest = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()


@contextmanager
def session(browser, scratch):
    env = {k:v for k,v in os.environ.items() if k.upper() != 'PSMODULEPATH'}
    env.update(LCA_NO_BROWSER='1', LCA_VAULT_ROOT=str(Path(scratch) / 'vault'))
    child = subprocess.Popen([args.node, os.environ.get('LCA_TEST_CLI', 'packages/engine/src/cli/lca.ts'), 'studio'], env=env,
                             cwd=repo, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    page = browser.new_page(viewport={'width': 1430, 'height': 930})
    page.set_default_timeout(20000)
    page.on('dialog', lambda dialog: dialog.dismiss())
    try:
        url = child.stdout.readline().decode().strip().split()[-1]
        assert re.fullmatch(r'http://127\.0\.0\.1:\d+/#[0-9a-f]{64}', url)
        page.goto(url)
        yield page
    finally:
        page.close()
        child.terminate()
        child.wait(timeout=20)


def step(page, button, endpoint='decision'):
    with page.expect_response(lambda response: response.url.endswith('/api/' + endpoint), timeout=90000) as got:
        button.click(timeout=8000)
    if not got.value.ok:
        code = got.value.json().get('error', '')
        raise RuntimeError(code if re.fullmatch('[a-z_0-9]{1,100}', code) else 'request_failed')


def download(page, name, destination):
    row = page.locator('.row').filter(has_text=name)
    with page.expect_download(timeout=90000) as event:
        row.get_by_text('下载副本', exact=True).click(timeout=60000)
    event.value.save_as(destination)
    return digest(destination)


def run(browser, name, expected, scratch, result):
    src = fixtures / name
    assert digest(src) == expected['sha256']
    started = time.monotonic()
    elapsed = lambda: round((time.monotonic() - started) * 1000)
    with session(browser, scratch) as page:
        page.locator('.empty').wait_for()
        if args.specified:
            terms = [t['value'] for t in expected['hide'] if t['fragments']]
            page.locator('#terms').fill('\n'.join(terms))
        page.locator('#picker').set_input_files(src)
        row = page.locator('.row').filter(has_text=name)
        result['stage'] = 'prepare'
        page.locator('#workspace:visible').or_(row.locator('.failed,.invalid')).first.wait_for(timeout=120000)
        if not page.locator('#workspace').is_visible():
            raise RuntimeError('preparation_failed')
        assert name in page.locator('#label').inner_text()
        frame = page.frame_locator('iframe')
        frame.locator('#srcDoc').wait_for(timeout=120000)
        result['readyMs'] = elapsed()
        result['stage'] = 'embedded_picture'
        frame.locator('button[data-tab=images]').click()
        assert frame.locator('[data-imgblock]').count() == 1
        for view in ['original', 'preview']:
            with page.expect_response(lambda response: '/api/image?' in response.url) as got:
                frame.locator(f'[data-imgview={view}]').click()
            assert got.value.ok
        frame.locator('[data-imgcand]').evaluate('(im) => im.decode()')
        result['suggestedImageRegions'] = frame.locator('[data-boxop=remove]').count()
        if args.codes:
            chooser = frame.get_by_role('combobox', name='图 1 原图标记')
            original = frame.locator('[data-imgcanvas]')
            preview = frame.locator('[data-imgcand]')
            before = original.evaluate('el => el.toDataURL()')
            fixed = preview.get_attribute('src')
            chooser.focus()
            chooser.press('Home')
            chooser.press('ArrowDown')
            assert chooser.input_value() == 'codes'
            assert '5 处' in chooser.locator('option:checked').inner_text()
            codes = original.evaluate('el => el.toDataURL()')
            assert codes != before
            page.screenshot(path=args.out / (name+'.png'))
            (args.out / (name+'.ax.txt')).write_text(frame.locator('[data-imgblock]').aria_snapshot(), encoding='utf8')
            button = frame.locator('[data-imgview=locate]').filter(has_text='二维码或条码').last
            button.click()
            assert chooser.input_value() == button.get_attribute('data-boxid')
            assert original.evaluate('el => el.toDataURL()') not in (codes, before)
            chooser.press('Home')
            assert chooser.input_value() == '' and original.evaluate('el => el.toDataURL()') == before
            assert fixed == preview.get_attribute('src')
            result['keyboardAndLocate'] = True
            initial = int(frame.locator('[data-imgconfirm]').get_attribute('data-rev'))
            step(page, frame.locator('[data-boxop=remove]').last)
            frame.locator('[data-boxop=restore]').wait_for()
            assert frame.locator('[data-imgconfirm]').is_disabled()
            step(page, frame.locator('[data-boxop=undo]'))
            frame.locator('[data-boxop=restore]').wait_for(state='detached')
            assert frame.locator('[data-imgconfirm]').is_disabled()
            revision = frame.locator('[data-imgconfirm]').get_attribute('data-rev')
            assert int(revision) == initial + 2
            with page.expect_response(lambda response: response.url.endswith('/api/image?image=0&revision='+revision)) as got:
                frame.locator('[data-imgview=preview]').click()
            assert got.value.ok
            frame.locator('[data-imgconfirm]:enabled').wait_for()
            assert original.evaluate('el => el.toDataURL()') == before
            result['undoAndFreshPreview'] = True
        step(page, frame.locator('[data-imgconfirm]'))
        frame.locator('[data-imgconfirm]:disabled').wait_for()
        frame.locator('button[data-tab=items]').click()
        result['stage'] = 'text_review'
        for count in range(80):
            if frame.locator('[data-act=sign]').is_enabled():
                break
            step(page, frame.locator('[data-act=confirm]:enabled'))
            frame.locator('[data-act=sign]:enabled,[data-act=confirm]:enabled').first.wait_for()
        result['decisions'] = count
        result['stage'] = 'sign'
        frame.locator('[data-act=sign]:enabled').click()
        step(page, frame.locator('[data-act=doExport]'), 'apply')
        result['stage'] = 'download'
        result['copySha256'] = download(page, name, args.out / name)
        result['signedMs'] = elapsed()
        if args.codes:
            from PIL import Image
            from zipfile import ZipFile
            with ZipFile(args.out / name) as received:
                pictures = [f for f in received.infolist() if '/media/' in f.filename and not f.is_dir()]
                assert len(pictures) == 1 and received.testzip() is None
                with received.open(pictures[0]) as stream:
                    pixels = Image.open(stream).convert('RGB')
                assert pixels.size == (1060, 710)
                result['rgbSha256'] = hashlib.sha256(pixels.tobytes()).hexdigest()
    result['stage'] = 'restart'
    with session(browser, scratch) as page:
        again = download(page, name, Path(scratch) / name)
        assert result['copySha256'] == again
    result['redownloadIdentical'] = True
    result['stage'] = 'downloaded_twice'


with sync_playwright() as driver:
    browser = driver.chromium.launch(executable_path=os.getenv('LCA_CHROMIUM', '/usr/bin/chromium'),
                                     args=['--no-sandbox', '--disable-background-networking'])
    for name, expected in labels.items():
        if args.only and name != args.only:
            continue
        result = dict(name=name, specified=args.specified, stage='start')
        with tempfile.TemporaryDirectory() as scratch:
            try:
                run(browser, name, expected, scratch, result)
            except Exception as exc:
                result['failure'] = str(exc) if type(exc) is RuntimeError and re.fullmatch('[a-z_0-9]{1,100}', str(exc)) else type(exc).__name__
            result['sourceUnchanged'] = digest(fixtures / name) == expected['sha256']
            print(json.dumps(result), flush=True)
            if args.codes:
                assert result.get('redownloadIdentical') and result['sourceUnchanged'] and result.get('undoAndFreshPreview')
                if os.getenv('GITHUB_ACTIONS'):
                    print('::notice title=Windows embedded ' + Path(name).suffix[1:] + '::' +
                          'signed, restarted, identical download; RGB ' + result['rgbSha256'], flush=True)
    browser.close()

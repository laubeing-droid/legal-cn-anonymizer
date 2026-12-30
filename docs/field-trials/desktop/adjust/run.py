"""Exercise the local workbench in Chromium with a synthetic Chinese letter."""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument('output', type=Path)
parser.add_argument('--chromium', default=shutil.which('chromium'))
parser.add_argument('--cli', default='src/cli/lca.ts')
parser.add_argument('--dark', action='store_true')
args = parser.parse_args()
out = args.output.resolve()
out.mkdir(parents=True, exist_ok=True)
os.chdir(Path(__file__).resolve().parents[4] / 'packages' / 'engine')

organization = '林阔长桥财产保险股份有限公司南江支公司' if args.dark else '星川春晓有限公司'
original = '致' + organization + '：\n贵司应于2026年4月3日支付货款900元。'
end = 1 + len(organization)
source = out / '合成催款函.txt'
source.write_bytes(original.encode())
before = hashlib.sha256(source.read_bytes()).hexdigest()
with tempfile.TemporaryDirectory() as vault, sync_playwright() as p:
    browser = p.chromium.launch(executable_path=args.chromium)
    page = browser.new_page(viewport={'width': 1410, 'height': 880})
    page.emulate_media(color_scheme='dark' if args.dark else 'light')
    page.set_default_timeout(45000)
    errors, external = [], []
    page.on('pageerror', lambda exc: errors.append(True))
    page.on('request', lambda req: external.append(req.resource_type)
            if req.url.startswith('http') and not req.url.startswith('http://127.0.0.1:') else None)
    child = subprocess.Popen(['node', args.cli, 'studio'], stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, env=dict(os.environ,
                             LCA_NO_BROWSER='1', LCA_VAULT_ROOT=vault))
    frame = page.frame_locator('iframe')

    def act(action):
        return frame.locator('[data-act="' + action + '"]')

    def decide(button):
        with page.expect_response(lambda r: r.url.endswith('/api/decision')) as response:
            button.click()
        assert response.value.ok

    def revision():
        return frame.locator('body').evaluate('()=>data.eventCount')

    try:
        page.goto(child.stdout.readline().decode().strip().split()[-1])
        page.locator('#picker').set_input_files(source)
        frame.locator('#srcDoc').wait_for()
        hit = frame.locator('#srcDoc [data-i="0"]')
        expect(hit).to_have_text(original[:end])
        decide(act('confirm'))
        expect(act('adjust')).to_have_count(0)  # The next span is a legal date.
        hit.click()
        rev = revision()
        act('adjust').click()
        frame.locator('#leftLess').click()
        frame.locator('#adjustCancel').click()
        assert revision() == rev
        expect(hit).to_have_text(original[:end])
        act('adjust').focus()
        page.keyboard.press('Enter')
        frame.get_by_role('button', name='左侧少遮一字').click()
        expect(frame.locator('#adjustSummary')).to_have_text(f'遮盖「{organization}」，保留「致」。')
        colors = frame.locator('#adjustExample mark').evaluate('''el=>[
          getComputedStyle(el).color, getComputedStyle(el).backgroundColor]''')
        assert colors[0] == 'rgb(23, 23, 23)'
        assert colors[1] == ('rgb(255, 138, 48)' if args.dark else 'rgb(255, 178, 107)')
        assert frame.locator('#adjustReview').evaluate('el=>el.scrollWidth<=el.clientWidth')
        page.screenshot(path=out / 'preview.png')
        decide(frame.get_by_role('button', name='确认调整'))
        expect(hit).to_have_text(original[1:end])
        assert revision() == rev + 1
        decide(act('undo'))
        expect(hit).to_have_text(original[:end])
        decide(act('redo'))
        expect(hit).to_have_text(original[1:end])
        expect(act('sign')).to_be_disabled()
        page.screenshot(path=out / 'adjusted.png')
        for step in range(5):
            if act('sign').is_enabled():
                break
            decide(act('confirm'))
            frame.locator('[data-act="confirm"]:enabled,[data-act="sign"]:enabled').first.wait_for()
        assert step == 3
        act('sign').click()
        with page.expect_response(lambda r: r.url.endswith('/api/apply')) as apply:
            act('doExport').click()
        assert apply.value.ok
        with page.expect_download() as download:
            page.get_by_text('下载副本', exact=True).click()
        copy = out / '催款函副本.txt'
        download.value.save_as(copy)
        text = copy.read_text(encoding='utf-8-sig')
        assert text.startswith('致') and text.endswith(original[end:])
        assert re.fullmatch(r"<机构名[A-Z]+>", text[1:-len(original[end:])])
        assert hashlib.sha256(source.read_bytes()).hexdigest() == before
        assert not external and not errors
        print(json.dumps(dict(sourceSHA256=before, copySHA256=hashlib.sha256(copy.read_bytes()).hexdigest(),
                              cancelledUnchanged=True, undoRedo=True, afterEditConfirmations=step,
                              addresseePrefixRetained=True, recipientBodyIntact=True,
                              previewColors=colors, nonLocalHTTP=len(external), pageErrors=len(errors))))
    except Exception:
        page.screenshot(path=out / 'failed.png')
        print(json.dumps(dict(pageErrors=len(errors))))
        raise
    finally:
        child.terminate()
        child.wait(timeout=20)
        browser.close()

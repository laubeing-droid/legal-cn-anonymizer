from pathlib import Path
import subprocess, os, tempfile, hashlib, json, argparse, re, shutil
from playwright.sync_api import sync_playwright
from PIL import Image, ImageDraw, ImageFont
parser = argparse.ArgumentParser(description='工作台补框中断恢复验证，未连接任何真实案卷')
parser.add_argument('output', type=Path)
parser.add_argument('--cli', default='src/cli/lca.ts')
parser.add_argument('--chromium', default=shutil.which('chromium'))
parser.add_argument('--corrupt-jpeg', action='store_true', help='用 JPEG 重新运行并改动已签名草稿，检查失败提示')
args = parser.parse_args()
out = args.output.resolve()
out.mkdir(exist_ok=True, parents=True)
os.chdir(Path(__file__).resolve().parents[4] / 'packages' / 'engine')
src = out / ('付款凭证.jpg' if args.corrupt_jpeg else '付款凭证.png')
image = Image.new('RGB', (970, 570), 'white')
draw = ImageDraw.Draw(image)
font = ImageFont.truetype('../../models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf', 32)
for i, t in enumerate(['收款凭证（合成测试）', '付款日期：2026年6月1日', '维修金额：900元', '归档标记：', '双方确认收款。']):
    draw.text((75, 55 + i * 92), t, fill='black', font=font)
draw.polygon([(336, 350), (379, 380), (420, 350), (443, 370), (379, 411), (317, 370)], fill='#14817C')
image.save(src, quality=95)

def digest(f):
    return hashlib.sha256(f.read_bytes()).hexdigest()
before = digest(src)
with tempfile.TemporaryDirectory() as d, sync_playwright() as p:
    browser = p.chromium.launch(executable_path=args.chromium)
    page = browser.new_page(viewport={'width': 1470, 'height': 880})
    page.set_default_timeout(90000)
    page.on('dialog', lambda dialog: dialog.accept())
    external = []
    page.on('request', lambda r: external.append(r.resource_type) if r.url.startswith('http') and (not r.url.startswith('http://127.0.0.1:')) else None)

    def boot():
        global child
        child = subprocess.Popen(['node', args.cli, 'studio'], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=dict(os.environ, LCA_NO_BROWSER='1', LCA_VAULT_ROOT=d))
        page.goto(child.stdout.readline().decode().strip().split()[-1])

    def stop():
        child.terminate()
        child.wait(timeout=20)

    def snap(name):
        page.screenshot(path=out / (name + '.png'))

    def wait():
        frame.locator('#candidate[src]').wait_for()
        frame.locator('#original').wait_for()
    frame = page.frame_locator('iframe')

    def state():
        return frame.locator('body').evaluate('el=>({manual:current().boxes.filter(x=>x.kind==="manual"&&x.decision==="mask").length,confirmed:current().confirmed,applied:state.phase==="applied",automatic:current().boxes.filter(b=>b.kind!=="manual").length,autoKept:current().boxes.filter(b=>b.kind!=="manual"&&b.decision==="keep").length,manualOnly:current().boxes.every(b=>b.kind==="manual"||b.x+b.width<=60||b.y+b.height<=422||b.x>=145||b.y>=490)})')
    try:
        boot()
        page.locator('#picker').set_input_files(src)
        wait()
        px = frame.locator('#original').bounding_box()
        loc = lambda x, y: (px['x'] + px['width'] * x / 970, px['y'] + px['height'] * y / 570)
        page.mouse.move(*loc(60, 422))
        page.mouse.down()
        page.mouse.move(*loc(145, 490), steps=8)
        with page.expect_response(lambda r: r.url.endswith('/api/decision')):
            page.mouse.up()
        with page.expect_response(lambda r: r.url.endswith('/api/decision')):
            frame.locator('#boxes').get_by_text('保留', exact=True).first.click()
        frame.locator('#confirm:enabled').wait_for()
        frame.locator('#confirm').click()
        frame.locator('#apply:enabled').wait_for()
        first = state()
        assert first['manual'] == 1 and first['confirmed']
        snap('added')
        page.locator('#back').click()
        page.locator('[data-op="暂停"]').click()
        page.locator('.paused').wait_for()
        stop()
        if args.corrupt_jpeg:
            path = next(Path(d).glob('review/studio/*/draft.json'))
            envelope = json.loads(path.read_text(encoding='utf8'))
            envelope['payload'] = envelope['payload'] + ' '
            path.write_text(json.dumps(envelope), encoding='utf8')
        boot()
        page.locator('.paused').wait_for()
        page.locator('.row').get_by_role('button', name=re.compile('恢复补遮并核对|重新识别|继续核对')).first.click()
        wait()
        snap('reopened')
        second = state()
        print(json.dumps(dict(first=first, reopened=second, originalIntact=before == digest(src), external=len(external)), ensure_ascii=False), flush=True)
        if args.corrupt_jpeg:
            feedback = frame.locator('#draft').inner_text()
            print(json.dumps(dict(warning=feedback), ensure_ascii=False))
            assert not second['manual'] and (not second['confirmed']) and (second['autoKept'] == 0) and ('无法核验' in feedback)
            assert frame.locator('#apply').is_disabled()
            raise SystemExit(0)
        assert second['manual'] == 1
        assert first['manualOnly'] and first['automatic'] == second['automatic']
        assert first['autoKept'] == 1 and second['autoKept'] == 0 and second['manualOnly']
        assert not second['confirmed'] and (not second['applied'])
        assert frame.locator('#apply').is_disabled()
        frame.locator('#confirm:enabled').click()
        frame.locator('#apply:enabled').click()
        with page.expect_response(lambda r: r.url.endswith('/api/apply')) as check:
            frame.locator('#accept').click()
        if not check.value.ok:
            print('签署失败', check.value.status)
        assert check.value.ok
        dest = out / '复核后付款凭证.png'
        with page.expect_download() as item:
            page.get_by_text('下载副本', exact=True).click()
        item.value.save_as(dest)
        copy = Image.open(dest).convert('RGB')
        black = all((hi == 0 for lo, hi in copy.crop((72, 432, 137, 478)).getextrema()))
        unchanged = copy.crop((65, 142, 605, 281)).tobytes() == image.crop((65, 142, 605, 281)).tobytes()
        print(json.dumps(dict(outputSha=digest(dest), black=black, factsIntact=unchanged, originalIntact=before == digest(src), external=len(external)), ensure_ascii=False))
        assert black and unchanged and (before == digest(src)) and (not external)
    except Exception:
        snap('last')
        raise
    finally:
        if child.poll() is None:
            stop()
        browser.close()

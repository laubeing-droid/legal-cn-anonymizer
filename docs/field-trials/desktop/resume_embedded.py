"""Mixed manual recovery in Word. Caller provides a disposable working directory."""
from io import BytesIO
import json
from zipfile import ZipFile
from docx import Document
from docx.shared import Inches
from PIL import Image, ImageDraw, ImageFont, ImageChops, ImageStat

area = (666, 53, 750, 135)
text_area = (0, 0, 545, 186)
metadata = "SYNTHETIC-EXIF-14426"

def make(src, original):
    image = Image.new("RGB",(800,192),"white")
    pen = ImageDraw.Draw(image)
    font = ImageFont.truetype("models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf",32)
    pen.text((20,25),"到账金额 38000 元",font=font,fill="black")
    pen.text((20,99),"付款日期 2026年4月9日",font=font,fill="black")
    pen.text((674,67),"双方",font=font,fill="black")
    exif = Image.Exif()
    exif[315] = metadata
    stream = BytesIO()
    image.save(stream,format="JPEG",quality=96,exif=exif)
    doc = Document()
    doc.core_properties.author = metadata
    for paragraph in original.decode().splitlines():
        doc.add_paragraph(paragraph)
    doc.add_picture(stream,width=Inches(5.4))
    doc.save(src)
    return src.read_bytes()

def confirm(page, frame, first, out):
    frame.locator("[data-tab=images]").click()
    canvas = frame.locator("[data-imgcanvas]")
    def view(which):
        with page.expect_response(lambda r:"/api/image?" in r.url) as got:
            frame.locator("[data-imgview="+which+"]").click()
        assert got.value.ok
        if which=="original":
            canvas.evaluate("""el=>new Promise(resolve=>{
              const check=()=>el.width===800&&el.height===192?resolve(true):requestAnimationFrame(check);
              check()})""")
        else:
            frame.locator("[data-imgcand]").evaluate("im=>im.decode()")
    assert frame.locator("[data-imgconfirm]").is_disabled()
    assert not canvas.is_visible()
    assert not frame.locator("[data-imgcand]").is_visible()
    if first:
        view("original")
        assert frame.locator("[data-imgconfirm]").is_disabled()
        canvas.scroll_into_view_if_needed()
        b = canvas.bounding_box()
        def loc(x,y):
            return b["x"]+x*b["width"]/800,b["y"]+y*b["height"]/192
        with page.expect_response(lambda r:r.url.endswith("/api/decision")) as resp:
            page.mouse.move(*loc(658,44))
            page.mouse.down()
            page.mouse.move(*loc(760,148), steps=10)
            page.mouse.up()
        assert resp.value.ok
        boxes = resp.value.json()["images"][0]["boxes"]
        print(json.dumps(dict(boxes=[(b["kind"],b["x"],b["y"],b["width"],b["height"]) for b in boxes])),flush=True)
        assert sum(b["kind"]=="manual" for b in boxes)==1
        assert all(b["kind"]=="manual" or b["x"]+b["width"]<area[0] or b["y"]>area[3] for b in boxes)
        revision = resp.value.json()["images"][0]["revision"]
        frame.locator(f"[data-imgconfirm][data-rev='{revision}']").wait_for()
        canvas.wait_for()
        assert frame.locator("[data-imgconfirm]").is_disabled()
        view("preview")
    else:
        frame.get_by_role("button",name="对照查看").click()
        canvas.wait_for()
        frame.locator("[data-imgcand]").wait_for()
        frame.locator("[data-imgcand]").evaluate("im=>im.decode()")
        assert "手工" in frame.locator("#images-panel").aria_snapshot()
        page.screenshot(path=out/"image-recovered.png")
    assert canvas.bounding_box()["width"]>480
    assert frame.locator("[data-imgconfirm]").is_enabled()
    frame.locator("[data-imgconfirm]").click()
    frame.locator("[data-imgconfirm]:disabled").wait_for()
    frame.locator("[data-tab=items]").click()

def readback(src, dst, secrets):
    with ZipFile(src) as before, ZipFile(dst) as after:
        assert after.testzip() is None
        def photo(archive):
            names = [n for n in archive.namelist() if n.startswith("word/media/") and not n.endswith("/")]
            assert len(names)==1
            return Image.open(BytesIO(archive.read(names[0]))).convert("RGB")
        a,b = photo(before),photo(after)
        assert a.size==b.size==(800,192)
        assert sum(metadata.encode() in before.read(n) for n in before.namelist())>=2
        assert not any(t.encode() in after.read(n) for n in after.namelist() for t in [metadata,*secrets])
        assert a.crop(area).getbbox() and not b.crop(area).getbbox()
        error = max(ImageStat.Stat(ImageChops.difference(a.crop(text_area),b.crop(text_area))).mean)
        assert error<1
        print(json.dumps(dict(embedded="JPEG",targetPixels=(area[2]-area[0])*(area[3]-area[1]),
                    maxMeanError=error,hiddenMarkerRecovered=False)))
    return "\n".join(p.text for p in Document(dst).paragraphs)

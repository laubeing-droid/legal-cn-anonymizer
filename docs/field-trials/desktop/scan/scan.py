"""Independent synthetic scans. Run from a new working directory with --help for options."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

W, H = 1190, 1684
DARK = (39, 43, 48)
RED = (173, 52, 49)


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def font_path():
    if "LCA_SCAN_FONT" in os.environ:
        return Path(os.environ["LCA_SCAN_FONT"])
    name = "models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf"
    for root in [Path.cwd(), *Path(__file__).resolve().parents]:
        if (root / name).is_file():
            return root / name
    raise SystemExit("Set LCA_SCAN_FONT to NotoSansSC-Regular.otf")


class Sheet:
    def __init__(self, title, number):
        self.paper = Image.new("RGB", (W, H), "#fffefc")
        self.pen = ImageDraw.Draw(self.paper)
        self.zones = {"hide": [], "keep": []}
        self.text(84, 64, "合成练习材料    供货争议证据", 27)
        self.text(930, 64, f"第 {number} 页 / 共 3 页", 26)
        self.pen.line((80, 118, 1110, 118), fill=DARK, width=2)
        self.text(84, 158, title, 54)

    def zone(self, side, tag, kind, rect):
        x0, y0, x1, y1 = rect
        box = [x0 - 3, y0 - 3, x1 + 3, y1 + 3]
        assert 0 < box[0] < box[2] < W and 0 < box[1] < box[3] < H
        for zones in self.zones.values():
            for zone in zones:
                a, b, c, d = zone["box"]
                assert box[2] < a or box[3] < b or c < box[0] or d < box[1]
        self.zones[side].append(dict(id=tag, kind=kind, box=box))

    def text(self, x, y, value, size=38, *, hide="", keep="", kind=""):
        font = ImageFont.truetype(str(font_path()), size)
        self.pen.text((x, y), value, font=font, anchor="lt", fill=DARK)
        rect = self.pen.textbbox((x, y), value, font=font, anchor="lt")
        assert rect[2] < W - 45 and rect[3] < H - 20
        if hide or keep:
            self.zone("hide" if hide else "keep", hide or keep, kind, rect)

    def line(self, y, label, value, **kwargs):
        self.text(90, y, label)
        self.text(362, y, value, **kwargs)

    def mark(self, x, y):
        # A fictitious stamp with no real organization name.
        for margin in (0, 10):
            self.pen.ellipse((x+margin, y+margin, x+184-margin, y+184-margin),
                             outline=RED, width=5 if margin == 0 else 2)
        for i, row in enumerate(["合成", "签收"]):
            self.pen.text((x+92, y+68+i*47), row, anchor="mm",
                          font=ImageFont.truetype(str(font_path()), 38), fill=RED)
        self.zone("hide", "stamp", "seal", [x, y, x+185, y+185])

    def sign(self, x, y):
        # Free strokes, not a person's signature.
        lines = [
            [(5, 60), (38, 9), (46, 40), (8, 49), (66, 25), (27, 87), (93, 32)],
            [(82, 26), (165, 4), (110, 78), (145, 25), (134, 56), (214, 49)],
            [(56, 93), (227, 66)],
        ]
        for points in lines:
            self.pen.line([(x+a, y+b) for a, b in points], fill=(32, 48, 109), width=5, joint="curve")
        self.zone("hide", "stroke", "ink", [x, y, x+231, y+97])


def sheets():
    a = Sheet("供货合同补充协议", 1)
    a.line(312, "供货单位：", "临澜桥实业有限公司", hide="org", kind="organization")
    a.line(422, "经办人：", "沈明珂", hide="person1", kind="name")
    a.line(532, "联系电话：", "138 0000 0462", hide="phone1", kind="phone")
    a.line(642, "交货日期：", "2025年4月19日", keep="delivery", kind="date")
    a.line(752, "结算金额：", "86,240.50 元", keep="price", kind="money")
    a.text(90, 940, "双方约定货款在验收后七日内付清。")
    a.text(90, 1048, "如有质量异议，收货方应将书面清单另行送达。")
    a.text(90, 1156, "本协议与原合同约定不一致的，以本协议为准。")
    a.text(90, 1434, "附件一为送货签收单，附件二为汇款确认函。", 33)
    a.line(1550, "供货单位：", "临澜桥实业", hide="joint", kind="organization")

    b = Sheet("附件一    送货签收单", 2)
    b.text(90, 269, "有限公司", hide="joint", kind="organization")
    b.text(90, 382, "以下为交货当日现场点收记录。")
    xs = [80, 310, 700, 1110]
    for x in xs:
        b.pen.line((x, 503, x, 943), fill=DARK, width=2)
    for y in range(503, 944, 110):
        b.pen.line((80, y, 1110, y), fill=DARK, width=2)
    for j, label in enumerate(["经办人", "手机", "签收日期", "实收金额"]):
        b.text(105, 541+110*j, label, 34)
    for x, role, name, number, money, key in [
        (336, "交货", "沈明珂", "13800000462", "36,240.50 元", "1"),
        (733, "验收", "宋亦葵", "15700000674", "50,000.00 元", "2"),
    ]:
        b.text(x, 541, role, 33)
        b.text(x+110, 541, name, 34, hide="person"+key, kind="name")
        b.text(x, 651, number, 34, hide="phone"+key, kind="phone")
        b.text(x, 761, "2025-04-19", 34, keep="receipt"+key, kind="date")
        b.text(x, 871, money, 34, keep="sum"+key, kind="money")
    b.text(90, 1040, "签收人签字及收货章如下。")
    b.sign(182, 1257)
    b.mark(770, 1199)
    b.text(90, 1520, "注：两项实收金额合计与协议约定一致。", 33)

    c = Sheet("附件二    汇款确认函", 3)
    c.text(90, 311, "根据供货合同补充协议，现确认下列转账信息。", 35)
    c.line(474, "收款人：", "宋亦葵", hide="person2", kind="name")
    c.line(581, "银行账号：", "6200000000000745", hide="account", kind="account")
    c.line(688, "汇款日：", "2025年4月23日", keep="bankdate", kind="date")
    c.line(795, "实付货款：", "86,240.50 元", keep="paid", kind="money")
    c.line(902, "联系电话：", "157-0000-0674", hide="phone2", kind="phone")
    c.text(90, 1114, "本函仅证明转账信息，是否到账以银行记录为准。", 33)
    c.text(90, 1230, "如有异议，请在收到本函后书面提出。", 33)
    # One fax-like copy. Keep the physical coordinate grid unchanged.
    reduced = c.paper.resize((595, 842), Image.Resampling.LANCZOS).filter(ImageFilter.GaussianBlur(.45))
    data = BytesIO()
    reduced.save(data, "JPEG", quality=68, optimize=False)
    c.paper = Image.open(BytesIO(data.getvalue())).resize((W, H), Image.Resampling.BICUBIC)
    return [a, b, c]


def make():
    src, marks = Path("input.pdf"), Path("truth.json")
    if src.exists() or marks.exists():
        raise SystemExit("Use a fresh directory")
    document = Canvas(str(src), pagesize=(W/2, H/2), invariant=True, pageCompression=1)
    pages = sheets()
    for page in pages:
        document.drawImage(ImageReader(page.paper), 0, 0, W/2, H/2)
        document.showPage()
    document.save()
    truth = dict(sourceSha256=digest(src), fontSha256=digest(font_path()), width=W, height=H,
                 pages=[page.zones for page in pages])
    marks.write_text(json.dumps(truth, indent=2)+"\n", encoding="utf-8")
    print(json.dumps(dict(source=digest(src), marks=digest(marks),
                         counts=[[len(t["hide"]), len(t["keep"])] for t in truth["pages"]])))


def inspect(source, output, zones):
    import numpy as np

    a = np.asarray(source.convert("RGB"), dtype=np.int16)
    b = np.asarray(output.convert("RGB"), dtype=np.int16)
    dark = a.min(2) < 170
    filled = b.max(2) <= 4
    changes = np.abs(a-b).max(2)
    outside = np.ones((H, W), dtype=bool)
    hidden, kept = [], []
    for ix, tag in enumerate(zones["hide"]):
        l, t, r, bottom = tag["box"]
        roi = np.s_[t:bottom, l:r]
        outside[max(0,t-22):bottom+22, max(0,l-22):r+22] = False
        ink = int(dark[roi].sum())
        assert ink > 10
        hidden.append(dict(index=ix, id=tag["id"], kind=tag["kind"], ink=ink,
                           unmasked=int((dark[roi] & ~filled[roi]).sum()),
                           nonBlackInsideFrame=int((~filled[roi]).sum())))
    for ix, tag in enumerate(zones["keep"]):
        l, t, r, bottom = tag["box"]
        roi = np.s_[t:bottom, l:r]
        assert int(dark[roi].sum()) > 10
        kept.append(dict(index=ix, id=tag["id"], changed=int((changes[roi] > 25).sum())))
    return dict(hidden=hidden, kept=kept,
                outsideChanged=int((outside & (changes > 25)).sum()),
                outsideCoveredInk=int((outside & dark & filled).sum()))


def check(result):
    import pypdf
    import pypdfium2 as pdfium

    src = Path("input.pdf")
    truth = json.loads(Path("truth.json").read_text(encoding="utf-8"))
    assert digest(src) == truth["sourceSha256"] and [truth["width"], truth["height"]] == [W,H]
    pages = truth["pages"]
    decoded = pypdf.PdfReader(result, strict=True)
    doc = pdfium.PdfDocument(str(result))
    orig = pypdf.PdfReader(src, strict=True)
    out = dict(source=digest(src), output=digest(result), pages=[], missing=0, changed=0, warnings=[])
    warnings = out["warnings"]
    if len(doc) != len(pages) or len(decoded.pages) != len(pages):
        warnings.append("page_count")
    if any(k in decoded.root_object for k in ["/AcroForm", "/OCProperties", "/Names", "/Metadata"]):
        warnings.append("additional_catalog_data")
    if decoded.attachments:
        warnings.append("embedded_files")
    for i in range(min(len(doc), len(decoded.pages), len(pages))):
        page = decoded.pages[i]
        ref = orig.pages[i].images[0].image
        record = {"page": i+1}
        out["pages"].append(record)
        if page.extract_text().strip() or page.get("/Annots") or page.get("/Metadata"):
            warnings.append(f"page_{i+1}_non_image_data")
        if doc[i].get_size() != (W/2, H/2):
            warnings.append(f"page_{i+1}_size")
        visible = doc[i].render(scale=2).to_pil().copy()
        if visible.size != (W,H):
            warnings.append(f"page_{i+1}_raster")
            visible = visible.resize((W,H))
        record["rendered"] = inspect(ref, visible, pages[i])
        pixels = page.images
        if len(pixels) == 1 and pixels[0].image.size == (W,H):
            record["stored"] = inspect(ref, pixels[0].image, pages[i])
        else:
            warnings.append(f"page_{i+1}_unverified_images")
        views = [record[k] for k in ("rendered", "stored") if k in record]
        out["missing"] += sum(any(mark["unmasked"] for mark in pair)
                              for pair in zip(*(v["hidden"] for v in views)))
        out["changed"] += sum(any(mark["changed"] for mark in pair)
                              for pair in zip(*(v["kept"] for v in views)))
        if any(v["outsideChanged"] for v in views):
            warnings.append(f"page_{i+1}_outside_changes")
    out["passed"] = not warnings and out["missing"] == out["changed"] == 0
    print(json.dumps(out, indent=2))
    return 0 if out["passed"] else 1


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    actions = cli.add_subparsers(dest="action", required=True)
    actions.add_parser("make")
    actions.add_parser("check").add_argument("file", type=Path)
    args = cli.parse_args()
    if args.action == "make":
        make()
    else:
        raise SystemExit(check(args.file))

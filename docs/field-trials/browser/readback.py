"""Inspect downloads from packages/browser/browser.test.mjs as a recipient.
Run with Python 3, Pillow, pypdf and Poppler. These checks apply only to the
fixed synthetic layout in that fixture, not to an arbitrary uploaded contract.
"""
import hashlib
import json
import subprocess
import sys
from pathlib import Path

from PIL import Image
from pypdf import PdfReader

root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent
files = [root / s for s in ["synthetic.txt", "chat.png", "contract.pdf"]]
report = {f.name: hashlib.sha256(f.read_bytes()).hexdigest() for f in files}
text, png, pdf = files
lines = text.read_text(encoding="utf-8").splitlines()
assert lines == [
    "合同履行记录", "原告＊＊，联系电话 ＊＊＊＊＊＊＊＊＊＊＊。",
    "约定于2026年4月10日支付8000元。", "货品标记：＊ ＊＊。", "另页标记：＊", "＊＊。",
]
doc = PdfReader(pdf)
assert len(doc.pages) == 3 and not doc.attachments and not doc.metadata.title
assert not subprocess.check_output(["pdftotext", str(pdf), "-"]).strip()
assert not doc.trailer["/Root"].get("/AcroForm")
assert all(key not in pdf.read_bytes() for key in
           ("13812345678".encode(enc) for enc in ("ascii", "utf-16le", "utf-16be")))


def image_test(im, size, phone, fact):
    assert im.size == size
    if "A" in im.getbands():
        assert im.getchannel("A").getextrema() == (255, 255)
    black = im.convert("RGB").crop(phone)
    assert black.getextrema() == ((0, 0),) * 3
    # Verify contrast in the amount region. Read the actual digits visually as well.
    lo, hi = im.convert("L").crop(fact).getextrema()
    assert lo < 80 and hi > 160
    return {"size": size, "opaquePhoneRegion": phone, "amountRegionContrast": hi - lo}


with Image.open(png) as im:
    assert not im.getexif() and not getattr(im, "text", {}) and im.n_frames == 1
    report["longScreenshot"] = image_test(im, (700, 2490), (286, 669, 472, 695), (347, 250, 420, 295))
report["pageImages"] = []
for i, p in enumerate(doc.pages):
    assert not p.extract_text().strip() and not p.get("/Annots")
    assert len(p.images) == 1
    raw = p.images[0]
    assert not raw.indirect_reference.get_object().get("/SMask")
    if i < 2:
        sample = image_test(raw.image, (1120, 560), (237, 186, 500, 223), (232, 338, 333, 385))
    else:
        sample = image_test(raw.image, (563, 2000), (230, 537, 379, 560), (279, 202, 335, 241))
    report["pageImages"].append(sample)
print(json.dumps(report, indent=2))

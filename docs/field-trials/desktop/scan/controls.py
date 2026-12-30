"""Receiver self-test. Fixtures stay inside the temporary directory."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile

from PIL import ImageDraw
import pypdf
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

from scan import W, H, digest


def exercise(document, pages, mode, path):
    pdf = Canvas(str(path), pagesize=(W/2, H/2), invariant=True)
    for index, (page, marks) in enumerate(zip(document.pages, pages)):
        image = page.images[0].image.copy()
        carrier = ImageReader(image)
        if mode == "overlay":
            pdf.drawImage(carrier, 0, 0, W/2, H/2)
        zones = list(marks["hide"])
        if index == 2 and mode == "damaged":
            zones.append(marks["keep"][0])
        for zone in zones:
            l, t, r, b = zone["box"]
            if mode == "overlay":
                pdf.rect(l/2, (H-b)/2, (r-l)/2, (b-t)/2, stroke=0, fill=1)
            else:
                ImageDraw.Draw(image).rectangle((l, t, r-1, b-1), fill="black")
        if mode != "overlay":
            pdf.drawImage(ImageReader(image), 0, 0, W/2, H/2)
        pdf.showPage()
    pdf.save()


def run():
    source = Path("input.pdf")
    checker = Path(__file__).resolve().with_name("scan.py")
    pages = json.loads(Path("truth.json").read_text())["pages"]
    count = sum(len(p["hide"]) for p in pages)
    replies = []
    with tempfile.TemporaryDirectory() as temp:
        for mode, missing, changed in [("original",count,0), ("masked",0,0),
                                       ("overlay",count,0), ("damaged",0,1)]:
            path = source if mode == "original" else Path(temp) / (mode + ".pdf")
            if path != source:
                exercise(pypdf.PdfReader(source), pages, mode, path)
            result = subprocess.run([sys.executable, "-B", checker, "check", path], stdout=subprocess.PIPE)
            outcome = json.loads(result.stdout)
            assert result.returncode == int(mode != "masked")
            assert outcome["missing"] == missing and outcome["changed"] == changed
            views = {view: sum(bool(z["unmasked"]) for p in outcome["pages"]
                               for z in p[view]["hidden"]) for view in ("rendered", "stored")}
            if mode == "overlay":
                assert views["rendered"] == 0 and views["stored"] == count
            replies.append(dict(mode=mode, sha256=digest(path), missing=missing,
                                changed=changed, missesByView=views, accepted=outcome["passed"]))
    print(json.dumps(replies, indent=2))


if __name__ == "__main__":
    run()

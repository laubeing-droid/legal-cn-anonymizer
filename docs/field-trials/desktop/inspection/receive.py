"""Independent recipient's copy check. The frozen annotations define appearance, not detection output."""

import hashlib, json, sys, subprocess
from pathlib import Path
import pypdf, pypdfium2, numpy as np

src = Path("in.pdf")
out = Path(sys.argv[1])
copy = out / "copy.pdf"
truth = json.loads(Path("expect.json").read_bytes())
report = json.load(open(out / "result.json"))
digest = lambda b: hashlib.sha256(b).hexdigest()
assert digest(src.read_bytes()) == truth["source"] == report["source"]
assert digest(copy.read_bytes()) == report["downloaded"]
s = pypdf.PdfReader(src)
p = pypdf.PdfReader(copy)
doc = pypdfium2.PdfDocument(src)
assert len(s.pages) == len(p.pages) == 3
h = truth["hidden"]
assert h["metadata"] in s.metadata.author
assert any(h["annotation"] == a.get_object()["/Contents"] for a in s.pages[0]["/Annots"])
assert any(h["attachment"].encode() in b for bb in s.attachments.values() for b in bb)
markers = set(h.values()) | {a["token"] for a in truth["targets"] if a["kind"] == "hide"}
data = [copy.read_bytes()]
image_ids = set()
for gen, entries in p.xref.items():
    for idx in entries:
        if not idx:
            continue
        obj = pypdf.generic.IndirectObject(idx, gen, p).get_object()
        if isinstance(obj, dict):
            data.append(str(obj).encode())
            if hasattr(obj, "get_data"):
                data.append(obj.get_data())
            if obj.get("/Subtype") == "/Image":
                image_ids.add((idx, gen))
bad = sum(
    any(t.encode(enc) in b for b in data for enc in ("utf8", "utf-16-be", "utf-16-le"))
    for t in markers
)
rendered = pypdfium2.PdfDocument(copy)
text = b"".join(pg.get_textpage().get_text_bounded().encode("utf8") for pg in rendered)
if sys.platform != "win32":
    text += subprocess.check_output(
        ["pdftotext", str(copy), "-"], stderr=subprocess.DEVNULL
    ).strip()
root = p.trailer["/Root"]
results = dict(
    sha256=report["downloaded"],
    annotations=sum(len(x.get("/Annots", [])) for x in p.pages),
    attachments=len(p.attachments),
    textBytes=len(text),
    markers=bad,
    images=len(image_ids),
    author=bool(p.metadata and p.metadata.author),
    extra=sum(k in root for k in ["/Names", "/Metadata", "/AcroForm", "/OpenAction"]),
    pages=[],
)
for idx, page in enumerate(p.pages):
    assert len(page.images) == 1
    b = np.asarray(page.images[0].image.convert("RGB"))
    scale = b.shape[1] / truth["dimensions"][0]
    a = np.asarray(doc[idx].render(scale=scale, draw_annots=False).to_pil().convert("RGB"))
    c = np.asarray(rendered[idx].render(scale=scale).to_pil().convert("RGB"))
    assert a.shape == b.shape == c.shape
    dark = a.min(2) < 170
    black = b.max(2) == 0
    ink = (b.min(2) < 170) & ~black
    stats = dict(page=idx + 1, pixels=list(b.shape[:2]), targets=[])
    for item in truth["targets"]:
        if item["page"] != idx + 1:
            continue
        x, y, r, d = [round(z * scale) for z in item["box"]]

        def area(m):
            return int(m[y:d, x:r].sum())

        stats["targets"].append(
            dict(
                id=item["number"],
                kind=item["kind"],
                src=area(dark),
                renderedInk=area(c.min(2) < 170),
                renderedVisible=area((c.min(2) < 170) & (c.max(2) > 0)),
                visible=area(ink),
                obscured=area(dark & black),
                outsideMask=area(dark & ~black),
            )
        )
    results["pages"].append(stats)
rows = [r for s in results["pages"] for r in s["targets"]]
results.update(
    uncovered=[r["id"] for r in rows if r["kind"] == "hide" and r["outsideMask"]],
    visible=[r["id"] for r in rows if r["kind"] == "hide" and r["visible"]],
    maskedKeep=[r["id"] for r in rows if r["kind"] == "keep" and r["obscured"]],
    lostKeep=[r["id"] for r in rows if r["kind"] == "keep" and not r["visible"]],
)
with open(out / "readback.json", "x") as f:
    json.dump(results, f, indent=2)
print({k: v for k, v in results.items() if k != "pages"})

assert len(rows) == 38 and all(r["src"] for r in rows)
assert sum(r["kind"] == "hide" for r in rows) == 11
assert all(
    r["renderedInk"] and not r["renderedVisible"] if r["kind"] == "hide" else r["renderedVisible"]
    for r in rows
)
assert results["images"] == 3 and not any(
    results[k]
    for k in (
        "annotations",
        "attachments",
        "author",
        "extra",
        "markers",
        "textBytes",
        "uncovered",
        "visible",
        "maskedKeep",
        "lostKeep",
    )
)

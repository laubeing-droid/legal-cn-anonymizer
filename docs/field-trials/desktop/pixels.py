"""Synthetic receipt only. Derive source-ink coordinates independently of recognizer boxes."""
from pathlib import Path
import json,sys,hashlib
import fitz
from PIL import Image

root=Path(__file__).parent
dest=Path(sys.argv[1])
labels=json.loads((root/'frozen/binary_labels.json').read_text())['receipt.pdf']
def render(page):
    pix=page.get_pixmap(matrix=fitz.Matrix(3,3),colorspace=fitz.csGRAY,alpha=False)
    return Image.frombytes('L',(pix.width,pix.height),pix.samples)
def boxes(p):
    # In this vector fixture the first three targets share a line with
    # a known prefix, and each China-S glyph advances 15 PDF points.
    for prefix,baseline,t in zip([4,5,6],[198,242,420],labels['targets'][:3]):
        assert t['where']=='p1'
        x=54+prefix*15
        yield tuple(v*3 for v in (x,baseline-18,x+15*len(t['surface']),baseline+4))
with fitz.open(root/'frozen/receipt.pdf') as src,fitz.open(dest) as out:
    assert len(src)==len(out)==2
    rows=[]
    for i in range(2):
        a,b=render(src[i]),render(out[i])
        assert a.size==b.size==(1785,2526)
        regions=boxes(src[i]) if i==0 else [t['box_px'] for t in labels['targets'] if t['where']=='p2']
        for n,r in enumerate(regions,1):
            old,new=a.crop(r).tobytes(),b.crop(r).tobytes()
            ink=[v for u,v in zip(old,new) if u<128]
            assert ink
            rows.append(dict(page=i+1,index=n,darkSourcePixels=len(ink),nonBlackAtSourceInk=sum(v>16 for v in ink)))
    print(json.dumps(dict(outputSha256=hashlib.sha256(dest.read_bytes()).hexdigest(),dpi=216,regions=rows),indent=2))
    assert not any(s['nonBlackAtSourceInk'] for s in rows)

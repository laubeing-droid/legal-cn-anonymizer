"""Reopen the two synthetic Office exercises. The scanner here uses ZBar, not ZXing."""
from pathlib import Path
from zipfile import ZipFile
from io import BytesIO
from hashlib import sha256
import json
import sys

from PIL import Image
from pyzbar.pyzbar import decode
import docx
import openpyxl

here = Path(__file__).resolve().parent
labels = json.loads((here/'labels.json').read_bytes())
regions = json.loads((here/'regions.json').read_bytes())
count = 0
for name, expected in labels.items():
    original, copy = here / name, Path(sys.argv[1]) / name
    assert sha256(original.read_bytes()).hexdigest() == expected['sha256']
    with ZipFile(original) as src, ZipFile(copy) as out:
        assert out.testzip() is None
        media = [n for n in out.namelist() if '/media/' in n and not out.getinfo(n).is_dir()]
        assert len(media) == 1
        before = src.read(media[0])
        assert not any(before in out.read(n) for n in out.namelist())
        a = Image.open(BytesIO(before)).convert('L')
        b = Image.open(BytesIO(out.read(media[0]))).convert('L')
        assert a.size == b.size
        for item in regions:
            area = tuple(item['rect'])
            assert len(decode(a.crop(area))) == 1
            assert not decode(b.crop(area))
            # On this white background, a white module inside a code could
            # still retain a signal. Count every mixed pixel in its ink hull.
            ink = a.crop(area).point(lambda x: 255 if x < 128 else 0).getbbox()
            assert ink is not None
            left, top, right, bottom = ink
            interior = (left + 2, top + 2, right - 2, bottom - 2)
            assert b.crop(area).crop(interior).getextrema() == (0, 0)
            count += 1
        assert not decode(b)
    if name.endswith('.docx'):
        def text(path):
            return [p.text for p in docx.Document(path).paragraphs]
        assert text(original) == text(copy)
    else:
        def table(path):
            wb = openpyxl.load_workbook(path)
            try:
                return [(c.value, c.number_format) for row in wb.active for c in row if c.value is not None]
            finally:
                wb.close()
        assert table(original) == table(copy)
    print(json.dumps(dict(name=name, readableBefore=len(regions), readableAfter=0, businessValuesUnchanged=True,
                          sha256=sha256(copy.read_bytes()).hexdigest())))
assert count == 10

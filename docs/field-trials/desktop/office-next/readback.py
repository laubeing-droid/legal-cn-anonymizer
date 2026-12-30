"""Independent recipient check for these two synthetic files. Never log recovered values."""
from datetime import datetime
from io import BytesIO
import hashlib
import json
from pathlib import Path
import re
import sys
from zipfile import ZipFile
import docx
from lxml import etree
import openpyxl
from PIL import Image, ImageChops

here = Path(__file__).resolve().parent
frozen = here / 'frozen'
labels = json.loads((frozen / 'labels.json').read_text('utf8'))
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
clean = lambda s: re.sub(r'[\s\u200b\ufeff]+', '', s)


def parts(path):
    text = []
    pictures = []
    with ZipFile(path) as z:
        assert z.testzip() is None
        assert len(z.namelist()) == len(set(z.namelist()))
        text.append(z.comment.decode(errors='ignore'))
        for item in z.infolist():
            blob = z.read(item)
            text.extend([item.filename, item.comment.decode(errors='ignore'), blob.decode('utf8', errors='ignore')])
            if item.filename.endswith(('.xml', '.rels', '.vml')):
                tree = etree.fromstring(blob, parser=etree.XMLParser(resolve_entities=False, no_network=True))
                text.append(''.join(tree.itertext()))
                text.extend(v for e in tree.iter() for v in e.attrib.values())
            if "/media/" in item.filename and not item.is_dir():
                im = Image.open(BytesIO(blob))
                im.load()
                text.extend(str(v) for v in im.info.values())
                pictures.append(im.convert('RGB'))
    assert len(pictures) == 1
    return clean(''.join(text)), pictures[0]


def word(path, expected):
    d = docx.Document(path)
    assert len(d.tables) == 1 and len(d.inline_shapes) == 1
    visible = ''.join(r.text for p in d.paragraphs for r in p.runs if not r.font.hidden)
    table = ''.join(c.text for row in d.tables[0].rows for c in row.cells)
    return [i for i, k in enumerate(expected['keep']) if k['value'] not in (
        visible if k['where'] == 'body' else table)]


def sheet(path, expected):
    b = openpyxl.load_workbook(path)
    cached = openpyxl.load_workbook(path, data_only=True)
    assert len(b.sheetnames) == 2 and len(b.worksheets[0]._images) == 1
    assert b.worksheets[1].sheet_state == 'veryHidden'
    assert b.worksheets[0].column_dimensions['F'].hidden
    misses = []
    for i, item in enumerate(expected['keep']):
        point, want = item['where'], item['value']
        sheet = cached.worksheets[0] if '.cache' in point else b.worksheets[int('!' in point)]
        cell = sheet[point.split('!')[-1].split('.')[0]]
        actual = cell.value
        if isinstance(actual, datetime):
            actual = actual.date().isoformat()
        if isinstance(want, float):
            valid = actual == want and cell.number_format == '#,##0.00"元"'
        elif point in ('C2', 'C3'):
            valid = actual == want and cell.number_format == 'yyyy"年"m"月"d"日"'
        elif point == 'D4':
            valid = actual == want
        else:
            valid = want in (actual or '')
        if not valid:
            misses.append(i)
    return misses


def split_pairs(path, expected):
    # Follow-up check: a full marker can disappear with part of its distinctive
    # stem still readable at the original source location. Retain the first test.
    marker = next(t for t in expected['hide'] if t['fragments'])['value'][:-4]
    if path.suffix == '.xlsx':
        ws = openpyxl.load_workbook(path).worksheets[0]
        text = ''.join(ws[addr].value or '' for addr in ('A2', 'B2'))
    else:
        text = docx.Document(path).paragraphs[2].text
    return [j for j in range(len(marker)-1) if marker[j:j+2] in clean(text)]


def layout(path):
    with ZipFile(path) as z:
        if path.suffix == '.docx':
            root = etree.fromstring(z.read('word/document.xml'))
            return [dict(node.attrib) for node in root.findall('.//{*}inline/{*}extent')]
        root = etree.fromstring(z.read('xl/drawings/drawing1.xml'))
        anchor = root.find('{*}twoCellAnchor')
        assert anchor is not None
        coords = []
        for key in ['from', 'to']:
            coords.append([int(anchor.findtext('{*}' + key + '/{*}' + field)) for field in ['col','colOff','row','rowOff']])
        transform = anchor.find('{*}pic/{*}spPr/{*}xfrm')
        assert transform is not None
        return [anchor.get('editAs'), coords, dict(transform.find('{*}off').attrib), dict(transform.find('{*}ext').attrib)]


def check(path, expected):
    source = frozen / path.name
    assert sha(source) == expected['sha256']
    initial, original = parts(source)
    checkFacts = word if path.suffix == '.docx' else sheet
    assert not checkFacts(source, expected)
    for i, label in enumerate(expected['hide']):
        assert clean(label['value']) in initial, i
        assert all(f in initial for f in label['fragments']), i
    if not path.exists():
        return dict(result='no_download', passed=False)
    content, picture = parts(path)
    missing = checkFacts(path, expected)
    retained = [i for i, t in enumerate(expected['hide']) if clean(t['value']) in content]
    fragments = [[i, j] for i, t in enumerate(expected['hide'])
                 for j, fragment in enumerate(t['fragments']) if fragment in content]
    pixel = expected['png']
    assert picture.size == original.size == tuple(pixel['size'])
    target = original.crop(pixel['box']).convert('L')
    out = picture.crop(pixel['box']).convert('L')
    ink = target.point(lambda c: 255 if c < 150 else 0)
    dark = ink.histogram()[255]
    assert dark > 10
    remaining = ImageChops.multiply(ink, out.point(lambda c: 255 if c != 0 else 0)).histogram()[255]
    facts = ImageChops.difference(original.crop(pixel['keepBox']), picture.crop(pixel['keepBox']))
    changed = sum(bool(r or g or b) for r, g, b in zip(*[band.tobytes() for band in facts.split()]))
    assert split_pairs(source, expected)
    pairs = split_pairs(path, expected)
    geometry = layout(source)
    assert geometry
    sameLayout = geometry == layout(path)
    accepted = not (missing or retained or fragments or remaining or changed or pairs) and sameLayout
    return dict(result='recipient_checked', passed=accepted, sha256=sha(path), textTargets=len(expected['hide']),
                retainedIndices=retained, retainedFragmentIndices=fragments, keepFields=len(expected['keep']),
                changedKeepIndices=missing, sourceNameInk=dark, residualNameInk=remaining,
                changedFactPixels=changed, pictureSize=list(picture.size), splitPairIndices=pairs,
                anchorUnchanged=sameLayout, anchor=geometry)


if __name__ == '__main__':
    folder = Path(sys.argv[1])
    success = True
    names = sys.argv[2:] or list(labels)
    for name in names:
        expected = labels[name]
        try:
            result = check(folder / name, expected)
        except Exception as e:
            result = dict(result='reader_failed', passed=False, code=type(e).__name__)
        print(json.dumps(dict(file=name, **result)), flush=True)
        success = success and result['passed']
    raise SystemExit(0 if success else 1)

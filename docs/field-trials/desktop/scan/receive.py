"""Inspect the actual PNG upload bodies saved by host-ocr.mjs, without using the sender's recognizer."""
import json
from pathlib import Path
import sys
from PIL import Image
import pypdf
from scan import W,H,digest,inspect

truth = json.loads(Path('truth.json').read_text())
receipt = json.loads(Path(sys.argv[1]).read_text())['results'][0]
assert receipt['scenario']=='approved' and len(receipt['uploaded'])==3
original = pypdf.PdfReader('input.pdf')
assert truth['sourceSha256'] == digest(Path('input.pdf'))
out = []
for i, upload in enumerate(receipt['uploaded']):
    path = Path(sys.argv[2])/f'received-{i+1}.png'
    assert upload['page']==i+1 and upload['sha256']==digest(path)
    with Image.open(path) as received:
        assert received.size==(W,H) and received.format=='PNG'
        record=inspect(original.pages[i].images[0].image,received,truth['pages'][i])
        out.append(record)
print(json.dumps(out,indent=2))
assert all(not z['unmasked'] for page in out for z in page['hidden'])
assert all(not z['changed'] for page in out for z in page['kept'])
assert all(not page['outsideChanged'] for page in out)

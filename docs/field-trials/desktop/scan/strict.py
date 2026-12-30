"""Independent Poppler check on the frozen scan, with no margin around annotated targets."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import tempfile

import numpy as np
from PIL import Image


def compare(input_pdf, annotations, copy, previous=None):
    assert sha256(input_pdf.read_bytes()).hexdigest() == annotations['sourceSha256']
    with tempfile.TemporaryDirectory() as scratch:
        def decode(path, name):
            prefix = Path(scratch) / name
            subprocess.run(['pdfimages', '-png', str(path), str(prefix)], check=True)
            frames = sorted(Path(scratch).glob(name+'-*.png'))
            assert len(frames) == len(annotations['pages'])
            return [np.asarray(Image.open(img).convert('RGB')) for img in frames]

        original, actual = decode(input_pdf, 'source'), decode(copy, 'copy')
        text = subprocess.check_output(['pdftotext', str(copy), '-'])
        before = decode(previous, 'old') if previous else None
        out = dict(output=sha256(copy.read_bytes()).hexdigest(),
                   textBytesAfterStrip=len(text.strip()), pages=[])
        for index, page in enumerate(annotations['pages']):
            a, b = original[index], actual[index]
            assert a.shape == b.shape
            dark = a.min(2)
            black = b.max(2) == 0
            target = np.zeros(black.shape, bool)
            for item in page['hide']:
                x,y,r,d = item['box']
                target[y:d,x:r] = True
            delta = np.abs(a.astype(np.int16) - b).max(2)
            preserved = [int(delta[y:d, x:r].max()) for x,y,r,d in
                         (q['box'] for q in page['keep'])]
            stats = dict(page=index+1, keptMaxChannelDelta=preserved,
                         inkLeftInTargets=int((target & ~black & (dark < 245)).sum()),
                         coveredOutsideTargets={str(t):int((black & ~target & (dark < t)).sum())
                                                for t in [170,225,245]})
            if before is not None:
                prior = before[index]
                prior_black = prior.max(2) == 0
                restored = prior_black & ~black
                added = ~prior_black & black
                stats.update(removedMaskPixels=int(restored.sum()),
                             restoredNotOriginal=int((restored & (delta > 0)).sum()),
                             restoredMinRGB=a[restored].min(0).tolist() if restored.any() else None,
                             restoredMaxRGB=a[restored].max(0).tolist() if restored.any() else None,
                             addedMaskPixels=int(added.sum()),
                             addedInkPixels=int((added & (dark < 170)).sum()))
            out['pages'].append(stats)
        return out


if __name__ == '__main__':
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('copy', type=Path)
    args.add_argument('--previous', type=Path)
    opt = args.parse_args()
    print(json.dumps(compare(Path('input.pdf'), json.loads(Path('truth.json').read_text()),
                             opt.copy, opt.previous), indent=2))

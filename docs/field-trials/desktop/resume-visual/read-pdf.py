"""Render both pages as the recipient. No producer code is imported."""
import json
import pathlib
import sys

import fitz
from PIL import Image, ImageChops, ImageStat


def render(document, page):
    pix = document[page].get_pixmap(matrix=fitz.Matrix(2, 2), colorspace=fitz.csRGB, alpha=False)
    return Image.frombytes('RGB', (pix.width, pix.height), pix.samples)


def black(img, box):
    return max(hi for lo, hi in img.crop(box).getextrema()) < 6


def difference(left, right, box):
    # Allow the tiny pixel differences caused by re-rendering the PDF.
    a, b = left.crop(box).convert('L'), right.crop(box).convert('L')
    return ImageStat.Stat(ImageChops.difference(a, b)).mean[0]


bounds = [(66, 427, 138, 478), (68, 56, 138, 103)]
root = pathlib.Path(sys.argv[1])
with fitz.open(root / 'twins.pdf') as before, fitz.open(root / 'output.pdf') as after:
    assert len(before) == len(after) == 2
    for i in range(2):
        left, right = render(before, i), render(after, i)
        result = dict(
            page=i + 1,
            sourceWasReadable=all(not black(left, box) for box in bounds),
            targetBlack=black(right, bounds[i]),
            otherMarkMeanGrayDelta=difference(left, right, bounds[1 - i]),
            dateAmountMeanGrayDelta=difference(left, right, (65, 142, 605, 281)),
            embeddedTextLength=len(after[i].get_text()),
        )
        print(json.dumps(result))
        assert result['sourceWasReadable'] and result['targetBlack']
        assert result['otherMarkMeanGrayDelta'] < 1 and result['dateAmountMeanGrayDelta'] < 1
        assert result['embeddedTextLength'] == 0

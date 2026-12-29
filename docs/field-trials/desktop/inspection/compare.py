"""Independent final-to-final pixel comparison for the old recovered and fixed signed copies."""

import pypdf, numpy as np, json, sys
from pathlib import Path

a, b = Path("second"), Path(sys.argv[1])
old, new = [pypdf.PdfReader(x / "copy.pdf") for x in (a, b)]
assert len(old.pages) == len(new.pages) == 3
rects = json.load(open(a / "result.json"))
zones = rects["pages"] + rects["retryPages"]
results = []
for i, (s, t) in enumerate(zip(old.pages, new.pages)):
    x, y = (np.asarray(k.images[0].image.convert("RGB")) for k in (s, t))
    assert x.shape == y.shape
    changed = (x != y).any(2)
    region = np.zeros(changed.shape, bool)
    for z in zones:
        if z["page"] != i + 1:
            continue
        for q in z["boxes"]:
            l, r = q["x"], q["y"]
            region[r : r + q["height"], l : l + q["width"]] = 1
    results.append(
        dict(
            n=i + 1,
            changed=int(changed.sum()),
            outside=int((changed & ~region).sum()),
            recoveredFromBlack=int((changed & (x.max(2) == 0)).sum()),
        )
    )
print(results)
with open(b / "compared.json", "x") as f:
    json.dump(results, f, indent=2)

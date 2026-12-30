"""Expand independent phrase annotations to positions for the existing desktop score.py."""
import json
import hashlib
from pathlib import Path
import re
import sys

here = Path(__file__).resolve().parent
raw = (here / "cases.json").read_bytes()
assert hashlib.sha256(raw).hexdigest() == (here / "SHA256SUMS.txt").read_text().split()[0]
cases = json.loads(raw)
for case in cases:
    case["targets"] = sorted(
        (dict(surface=s, start=m.start(), end=m.end())
         for s in case["mask"] for m in re.finditer(re.escape(s), case["text"])),
        key=lambda x: x["start"])
assert sum(len(c["targets"]) for c in cases) == 30
Path(sys.argv[1]).write_text(json.dumps(cases, ensure_ascii=False, indent=1), encoding="utf-8")

"""Read synthetic signed outputs only. Do not import the redaction engine."""
import hashlib
import json
import re
import sys
import unicodedata
from pathlib import Path

here = Path(__file__).resolve().parent
raw = (here / "cases.json").read_bytes()
assert hashlib.sha256(raw).hexdigest() == (here / "SHA256SUMS.txt").read_text().split()[0]
cases = json.loads(raw)
dest = Path(sys.argv[1])
assert len(list(dest.glob("*.txt"))) == len(cases)


def folded(s):
    return re.sub(r"[\s\u200b\ufeff]", "", unicodedata.normalize("NFKC", s)).casefold()


report = []
for i, item in enumerate(cases, 1):
    source = item["text"]
    packet = (dest / f"{i}.txt").read_bytes()
    received = packet.decode("utf-8")
    expected = sum(source.count(term) for term in item["mask"])
    residual = sum(folded(received).count(folded(term)) for term in item["mask"])
    keep = sum(source.count(term) for term in item["keep"])
    lost = sum(max(0, source.count(t) - received.count(t)) for t in item["keep"])
    added = sum(max(0, received.count(t) - source.count(t)) for t in item["keep"])
    report.append(dict(number=i, sha256=hashlib.sha256(packet).hexdigest(),
                       targets=expected, residual=residual, keep=keep, lost=lost, added=added))
print(json.dumps(dict(cases=report, **{
    k: sum(r[k] for r in report) for k in ["targets", "residual", "keep", "lost", "added"]
}), indent=2))
sys.exit(int(any(r["residual"] or r["lost"] for r in report)))

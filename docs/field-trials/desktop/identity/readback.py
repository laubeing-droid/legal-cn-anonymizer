"""Inspect delivered UTF-8 artifacts without loading recognizers or signing data."""
from hashlib import sha256
from pathlib import Path
import json, re, sys, unicodedata

root = Path(__file__).resolve().parent
data = (root / 'secret.json').read_bytes()
assert sha256(data).hexdigest() == (root / 'SHA256SUMS').read_text().split()[0]
sources = json.loads(data)
directory = Path(sys.argv[1])
assert len(list(directory.glob('*.txt'))) == len(sources)

def compact(s):
    return re.sub(r'[\s\u200b\ufeff]', '', unicodedata.normalize('NFKC', s)).casefold()

result = []
for i, doc in enumerate(sources, 1):
    content = (directory / f'{i}.txt').read_bytes()
    text = content.decode('utf-8', errors='strict')
    plain = compact(text)
    targets = doc['targets']
    # Role aliases may ADD instances of the role. Report increases separately.
    differences = {j: text.count(s) - doc['text'].count(s) for j, s in enumerate(doc['preserve'])}
    result.append(dict(number=i, sha256=sha256(content).hexdigest(), bytes=len(content),
        required=len(targets),
        residual=[j for j,t in enumerate(targets) if compact(t['surface']) in plain],
        preserved=sum(doc['text'].count(s) for s in doc['preserve']),
        missing={j:-n for j,n in differences.items() if n < 0},
        additional={j:n for j,n in differences.items() if n > 0}))
print(json.dumps(dict(documents=result, required=sum(r['required'] for r in result),
    residual=sum(len(r['residual']) for r in result), preservedExpected=sum(r['preserved'] for r in result),
    missing=sum(sum(r['missing'].values()) for r in result)),indent=2))
sys.exit(int(any(r['residual'] or r['missing'] for r in result)))

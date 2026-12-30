"""Recheck fresh signed downloads and local restoration using the frozen independent labels."""
from pathlib import Path
from hashlib import sha256
import json, re, sys, unicodedata
from batch import run

base = Path(__file__).resolve().parents[1]/'frozen'
kit, out = map(Path, sys.argv[1:3])
agency = '--agency' in sys.argv
if agency:
    base = base.parents[1]/'agency'
audit = '--audit-only' in sys.argv
out.mkdir(parents=True,exist_ok=audit)
source = (base/'cases.json').read_bytes()
expected = ('b64119aa9caa6fd72d426afb30ac4c99c69fb49bf97bc16adcdb9d96941342a3' if agency else
            '6378f5897166785cafecc834308fe4f5827eff7f3a24f5e3a1d8a2f4759abda3')
assert sha256(source).hexdigest() == expected
cases = json.loads(source)
sample = {c['id']+'.txt':c['text'].encode() for c in cases}
record = dict(rows=[],revision=json.loads((kit/'PORTABLE.json').read_text())['sourceRevision'])
def compact(t):
    return re.sub(r'[\s\u200b\ufeff]', '', unicodedata.normalize('NFKC',t)).casefold()

try:
    if audit:
        record=json.loads((out/'result.json').read_text())
        assert all(record['restored']) and len(record['restored'])==len(cases)
    else:
        run(kit, out, sample, record, restore=True)
    assert record['originalsUnchanged']
    assert not (record['externalHTTP'] or record['failedRows'] or record['pageErrors'] or record['studioExit'])
    checks = record['received'] = []
    for i,c in enumerate(cases,1):
        data = (out/f'copy-{i}.txt').read_bytes()
        content = data.decode()
        hits = sum(compact(v) in compact(content) for v in c['hide'])
        missing = sum(content.count(v)<c['text'].count(v) for v in c['keep'])
        # Verify every unchanged byte of text and the exact position of
        # each alias. Both pieces must have the SAME display, in order.
        pattern, offset = '', 0
        for n,term in enumerate(c['hide']):
            start = c['text'].index(term, offset)
            pattern += re.escape(c['text'][offset:start])
            pattern += rf'(?P<code{n}><[^<>\r\n]+>)'
            if '\n' in term:
                assert term.count('\n')==1
                pattern += rf'〔1〕\n(?P=code{n})〔2〕'
            offset = start+len(term)
        pattern += re.escape(c['text'][offset:])
        checks.append(dict(number=i,sha256=sha256(data).hexdigest(),required=len(c['hide']),
                           residual=hits,protected=len(c['keep']),missing=missing,
                           breaks=c['text'].count('\n')==content.count('\n'),
                           surrounding=bool(re.fullmatch(pattern,content))))
    assert all(not (r['residual'] or r['missing']) and r['breaks'] and r['surrounding'] for r in checks)
    record['passed']=True
finally:
    (out/'result.json').write_text(json.dumps(record,indent=2)+'\n')

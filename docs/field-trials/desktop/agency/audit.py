from pathlib import Path
from hashlib import sha256
import json,sys,re
d=Path(sys.argv[1]);p=Path(__file__).resolve().parent
data=(p/'cases.json').read_bytes()
assert sha256(data).hexdigest()=='b64119aa9caa6fd72d426afb30ac4c99c69fb49bf97bc16adcdb9d96941342a3'
cases=json.loads(data)
report=json.loads((d/'result.json').read_text())
res=[]
for i,c in enumerate(cases,1):
    a=(d/f'copy-{i}.txt')
    entry=dict(number=i,targets=len(c['hide']),protected=len(c['keep']),downloaded=a.is_file())
    res.append(entry)
    if not a.is_file():continue
    text=c['text']
    assert sha256(text.encode()).hexdigest()==next(r['inputSha256'] for r in report['rows'] if r['number']==i)
    entry['sha256']=sha256(a.read_bytes()).hexdigest()
    out=a.read_bytes().decode('utf-8-sig')
    def locate(values):
        pos=0
        for v in values:
            i=text.index(v,pos)
            pos=i+len(v)
            yield set(range(i,pos))
    targets=list(locate(c['hide']))
    protected=list(locate(c['keep']))
    expected=set.union(*targets)
    assert not expected.intersection(set.union(*protected))
    marker=r'<[^<>\r\n]+>'
    clean=re.sub(marker,'¤',out)
    pat=''.join('(.+?)' if x=='¤' else re.escape(x) for x in clean)
    greedy=pat.replace('(.+?)','(.+)')
    first,last=[re.fullmatch(test,text) for test in (pat,greedy)]
    if not first or first.regs!=last.regs:
        entry['ambiguous']=True
        continue
    masked=set().union(*(set(range(a,b)) for a,b in first.regs[1:]))
    entry['misses']=[j for j,t in enumerate(targets,1) if t-masked]
    entry['completeMiss']=[j for j,t in enumerate(targets,1) if not t & masked]
    entry['changed']=[j for j,t in enumerate(protected,1) if t&masked]
    entry['excess']=len(masked-expected)
    entry['partial']=len(expected-masked)-sum(len(targets[j-1]) for j in entry['completeMiss'])
    entry['boundaries']=[list(g) for g in first.regs[1:] if set(range(*g))-expected]
    entry['lineBreaks']=text.count('\n')==out.count('\n')
    entry['literalFound']=[j for j,x in enumerate(c['hide'],1) if x in out]
print(json.dumps(res,indent=2))

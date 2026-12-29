import json,pathlib,hashlib
s=pathlib.Path('cases.json').read_bytes()
assert hashlib.sha256(s).hexdigest()=='6378f5897166785cafecc834308fe4f5827eff7f3a24f5e3a1d8a2f4759abda3'
cases=json.loads(s)
for c in cases:
 p=0
 c['targets']=[]
 for x in c['hide']:
  i=c['text'].find(x,p)
  assert i>=0,c['id']
  p=i+len(x)
  c['targets'].append(dict(start=i,end=p,surface=x))
pathlib.Path('frozen.json').write_text(json.dumps(cases,ensure_ascii=False))

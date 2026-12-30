"""Run in an isolated cloud fixture directory containing node, app and models."""
import io,os,json,http.client,tempfile,time,subprocess,traceback,sys
from pathlib import Path
from PIL import Image,ImageFont,ImageDraw
from urllib.parse import urlsplit
root=Path.cwd()
report={}
def call(base,path,body=b'',get=False,disconnect=False,headers=None):
 url=urlsplit(base)
 c=http.client.HTTPConnection(url.hostname,url.port,timeout=20)
 h={'origin':'http://'+url.netloc,'x-lca-token':url.fragment.removeprefix('studio='),'x-lca-review':'1',**(headers or {})}
 if isinstance(body,dict):body=json.dumps(body).encode()
 c.request('GET' if get else 'POST',url.path.rstrip('/')+'/'+path,body=body,headers=h)
 if disconnect:
  c.close()
  return
 r=c.getresponse();raw=r.read();c.close()
 return r.status,raw
def getj(*a,**kw):
 code,raw=call(*a,**kw)
 if not 200<=code<300:raise ValueError(str(code))
 return json.loads(raw)
def wait(fn,timeout=65):
 t0=time.monotonic()
 while not fn():
  if time.monotonic()-t0>timeout:raise TimeoutError
  time.sleep(.12)
def start():
 p=subprocess.Popen([str(root/'node'),str(root/'app/dist/cli/lca.js'),'studio'],env=env,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
 children.append(p)
 return p.stdout.readline().decode().strip().split()[-1]
def state(base):return {x['id']:x for x in getj(base,'list')}
def confirm(panel):
 s=getj(panel,'api/state',get=True)
 for _ in range(24):
  pending=[x['index'] for x in s['spans'] if not x['confirmed']]
  if not pending:break
  s=getj(panel,'api/decision',dict(op='confirm',index=pending[0]))
children=[]
with tempfile.TemporaryDirectory(dir=root) as tmp:
 env=dict(os.environ,LCA_NO_BROWSER="1",LCA_VAULT_ROOT=str(Path(tmp)/"vault"),LCA_RELEASE_CHANNEL=str(root/"models"))
 try:
  a=start();jobs=[]
  img=Image.new("RGB",(960,540),'white');draw=ImageDraw.Draw(img);font=ImageFont.truetype('/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',34,index=2)
  for i,line in enumerate(['合成测试收款单','联系电话：13800000112','金额：980 元','付款日：2025年6月14日']):draw.text((80,50+i*98),line,font=font,fill='#202020')
  raw=io.BytesIO();img.save(raw,format='PNG')
  for n,b in [('a.txt','联系电话：13800000111，应付 860 元。'.encode()),('b.png',raw.getvalue()),('c.txt','联系电话：13800000113，应付 720 元。'.encode())]:
   jobs.append(getj(a,'import',b,headers={'x-name':n})['id'])
  wait(lambda:sum(j['state']=='review' for j in state(a).values())==2)
  x,y,z=jobs
  report['initial']=[state(a)[j]['state'] for j in jobs]
  pane=state(a)[x]['panel']
  confirm(pane)
  call(pane,'api/apply',{},disconnect=True)
  wait(lambda:state(a)[x]['state']=='done',12)
  wait(lambda:state(a)[z]['state']=='review')
  report['afterTextDrop']=[state(a)[j]['state'] for j in jobs]
  code,copy=call(a,'download/'+x)
  report['textReadback']=code==200 and b'860' in copy and b'13800000111' not in copy
  pane=state(a)[y]['panel']
  wait(lambda:getj(pane,'api/state',get=True)['phase']=='reviewing',10)
  s=getj(pane,'api/state',get=True)
  rev=s['pages'][0]['revision']
  report['imageBoxes']=len(s['pages'][0]['boxes'])
  code,original=call(pane,'api/page?page=0&revision='+str(rev)+'&view=original',get=True)
  assert code==200 and Image.open(io.BytesIO(original)).tobytes()==img.tobytes()
  code,preview=call(pane,'api/page?page=0&revision='+str(rev)+'&view=candidate',get=True)
  assert code==200
  code,resp=call(pane,'api/decision',dict(page=0,revision=rev,op='confirm'))
  if code!=200:report['manualRequired']=json.loads(resp).get('error')=='visual_unresolved_page_requires_disposition'
  assert code==200
  call(pane,'api/apply',{},disconnect=True)
  wait(lambda:state(a)[y]['state']=='done',30)
  report['afterImageDrop']=[state(a)[j]['state'] for j in jobs]
  code,copy=call(a,'download/'+y)
  report['imageReadback']=code==200 and Image.open(io.BytesIO(copy)).tobytes()==Image.open(io.BytesIO(preview)).tobytes()!=img.tobytes()
  pane=state(a)[z]['panel'];confirm(pane)
  report['normal']=call(pane,'api/apply',{})[0]
  wait(lambda:state(a)[z]['state']=='done',15)
  b=start();wait(lambda:all(j['state']=='done' for j in state(b).values()),15)
  report['secondWorkbenchCount']=len(state(b))
  report['forgetInB']=call(b,'forget/'+x)[0]
  report['hiddenInB']=state(b)[x]['hidden']
  report['downloadInB']=call(b,'download/'+x)[0]
  report['downloadFromA']=call(a,'download/'+x)[0]
  report['bundleFromA']=call(a,'bundle',{'ids':jobs,'recipient':state(a)[x]['recipient']})[0]
  report['hiddenInA']=state(a)[x]['hidden']
  report['originalFromA']=call(a,'original/'+x)[0]
  report['unhideInB']=call(b,'unhide/'+x)[0]
  report['downloadAgainFromA']=call(a,'download/'+x)[0]
  report['stopFromB']=call(b,'retire/'+z)[0]
  report['downloadStoppedFromA']=call(a,'download/'+z)[0]
  report['prepareStoppedFromA']=call(a,'prepare/'+z)[0]
  for session in [b,a]:call(session,'exit')
 except Exception as exc:
  report['failure']=type(exc).__name__
  if type(exc)==ValueError and str(exc).isdigit():report['status']=str(exc)
  report['line']=[f.lineno for f in traceback.extract_tb(exc.__traceback__) if f.filename==__file__]
 finally:
  for p in children:
   if 'failure' in report and p.poll() is None:p.terminate()
   try:p.wait(timeout=10)
   except subprocess.TimeoutExpired:p.kill();p.wait()
  report['exits']=[p.returncode for p in children]
  print(json.dumps(report))

assert 'failure' not in report and report['exits']==[0,0]
assert report['initial']==['review','review','queued'] and report['afterImageDrop']==['done','done','review']
assert report['textReadback'] and report['imageReadback'] and report['normal']==200
assert report['hiddenInA'] and report['hiddenInB']
assert all(report[k]==409 for k in ('downloadInB','downloadFromA','originalFromA','bundleFromA','downloadStoppedFromA'))
assert report['unhideInB']==200 and report['downloadAgainFromA']==200

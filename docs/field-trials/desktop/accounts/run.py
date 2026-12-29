from playwright.sync_api import sync_playwright
from contextlib import contextmanager
from pathlib import Path
import os,sys,tempfile,re,json,subprocess,hashlib,time,traceback
from urllib.parse import urlparse
from openpyxl import load_workbook
here=Path(__file__).resolve().parent
kit=Path(os.environ['KIT']).resolve()
node=kit/('node.exe' if os.name=='nt' else 'node')
out=here/sys.argv[1]
out.mkdir(exist_ok=False)
digest=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
src=here/'evidence.xlsx'
fixed=json.loads((here/'fixed.json').read_bytes())
assert digest(src)==fixed['source']
start=time.monotonic()
elapsed=lambda:round((time.monotonic()-start)*1000)
r={'stage':'start','specified':'--specified' in sys.argv,'source':digest(src),'external':0,'failed':[]}
@contextmanager
def studio():
 env={k:v for k,v in os.environ.items() if k.upper()!='PSMODULEPATH'}
 env.update(LCA_NO_BROWSER='1',LCA_VAULT_ROOT=str(Path(scratch)/'vault'),LCA_RELEASE_CHANNEL=str(kit/'models'))
 child=subprocess.Popen([str(node),os.getenv('CLI',str(kit/'app/dist/cli/lca.js')),'studio'],env=env,cwd=here,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
 page=browser.new_page(viewport={'width':1380,'height':900})
 def net(route):
  if urlparse(route.request.url).hostname=='127.0.0.1':route.continue_()
  else:r['external']+=1;route.abort()
 page.route('**/*',net)
 def track(response):
  if not response.ok:r['failed'].append(response.status)
 page.on('response',track)
 page.on('dialog',lambda dialog:dialog.dismiss())
 page.set_default_timeout(10000)
 try:
  u=child.stdout.readline().decode().strip().split()[-1]
  assert re.fullmatch(r'http://127\.0\.0\.1:\d+/#[0-9a-f]{64}',u)
  page.goto(u)
  yield page
 finally:
  page.close()
  child.terminate()
  child.wait(timeout=15)
def take(page,dst):
 row=page.locator('.row').filter(has_text=src.name)
 with page.expect_download(timeout=45000) as download:row.get_by_text('下载副本',exact=True).click(timeout=20000)
 download.value.save_as(dst)
 return digest(dst)
def step(page,button,action):
 with page.expect_response(lambda res:res.url.endswith('/api/'+action),timeout=60000) as got:button.click(timeout=6000)
 if not got.value.ok:
  code=got.value.json().get('error','')
  if re.fullmatch('[A-Za-z_0-9]{1,100}',code):r['response']=code
  raise RuntimeError()
def run():
 with studio() as page:
  page.locator('.empty').wait_for()
  if r['specified']:
   wt=load_workbook(src);terms=[wt.worksheets[0][k].value for k in ['B3','C3']]+[wt.worksheets[1][k].value for k in ['B2','C2','C3']]
   page.locator('#terms').fill('\n'.join(terms))
  r['stage']='prepare'
  page.locator('#picker').set_input_files(src)
  row=page.locator('.row').filter(has_text=src.name)
  page.locator('#workspace:visible').or_(row.locator('.failed,.invalid')).first.wait_for(timeout=90000)
  if not page.locator('#workspace').is_visible():
   txt=row.inner_text()
   r['flags']=[k for k in ('图表','格式','数据','公式','隐藏','不支持','原件','失败','导出','签署','不可') if k in txt]
   raise RuntimeError()
  assert src.name in page.locator('#label').inner_text()
  f=page.frame_locator('iframe')
  f.locator('#srcDoc').wait_for(timeout=90000)
  r['stage']='review'
  r['readyMs']=elapsed()
  if '--screen' in sys.argv:
   page.screenshot(path=out/'review.png')
  if '--align' in sys.argv:
   original=f.locator('#srcDoc')
   columns=f.locator('#work')
   def check_rows():
    page.wait_for_timeout(200)
    return columns.evaluate("""grid=>{
      const rows=id=>Array.from(grid.querySelectorAll(id+' .locator'));
      const a=rows('#srcDoc'),b=rows('#outDoc');
      const gap=Math.max(...a.map((item,i)=>Math.abs(item.getBoundingClientRect().top-b[i].getBoundingClientRect().top)));
      const side=grid.querySelector('aside').getBoundingClientRect(), button=grid.querySelector('[data-act=confirm]').getBoundingClientRect();
      const visible=side.right<=innerWidth && button.bottom<=side.bottom && button.right<=side.right;
      const once=a.filter(el=>/工作表 *1 *· *[A-H]1$/.test(el.innerText)).length;
      return {rows:a.length,visible,once,labels:a.length===b.length && a.every((el,i)=>el.innerText===b[i].innerText),
         translated:a[0].innerText.includes('作者') && a[1].innerText.includes('最后修改者'),gap};
    }""")
   r['align']=[check_rows()]
   page.set_viewport_size({'width':1110,'height':760})
   r['align'].append(check_rows())
   original.hover(position={'x':80,'y':60})
   page.mouse.wheel(0,440)
   page.wait_for_timeout(400)
   r['align'].append(check_rows())
   r['scrolled']=f.locator('#srcBody .scroll').evaluate('el=>Math.round(el.scrollTop)')
   if '--screen' in sys.argv:page.screenshot(path=out/'scrolled.png')
   assert r['scrolled']>100 and all(m['gap']<=1 and m['translated'] and m['labels'] and m['visible'] and m['once']==1 for m in r['align'])
   f.locator('#srcBody .scroll').evaluate('el=>el.scrollTop=0')
   page.set_viewport_size({'width':1380,'height':900})
   page.wait_for_timeout(220)
   # Select two unmarked characters in the note after the translated labels.
   original.evaluate("""el=>{
     const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
     while(walk.nextNode()){
       const n=walk.currentNode;
       if(n.parentElement.closest('.locator'))continue;
       const start=n.nodeValue.indexOf('核对');
       if(start<0)continue;
       const range=new Range();range.setStart(n,start);range.setEnd(n,start+2);
       const sel=getSelection();sel.removeAllRanges();sel.addRange(range);return;
     }
     throw Error('selection');
   }""")
   f.locator('.patch-head').get_by_text('补标「核对」').wait_for(timeout=4000)
   step(page,f.locator('[data-act=patchAdd]'),'decision')
   f.locator('#srcDoc [data-i]').get_by_text('核对',exact=True).or_(f.locator('#srcDoc [data-i]').filter(has_text=re.compile('^核对$'))).first.wait_for(timeout=3000)
   step(page,f.locator('[data-act=undo]'),'decision')
   f.locator('#srcDoc [data-i]').filter(has_text=re.compile('^核对$')).first.wait_for(state='detached')
   r['selectionUndone']=True
  if '--keep-title' in sys.argv:
   label=load_workbook(src).active.title[2:4]
   assert len(label)==2
   title=f.locator('#srcDoc [data-i]').filter(has_text=re.compile('^'+re.escape(label)+'$'))
   r['titleHits']=title.count()
   assert r['titleHits']==2
   title.first.click()
   step(page,f.locator('[data-act=exempt]'),'decision')
   f.locator('[data-act=unexempt]').wait_for()
   assert f.locator('#outDoc').inner_text().count(label)==f.locator('#srcDoc').inner_text().count(label)
   f.locator('[data-act=next]').click()
   r['titleKept']=True
   f.locator('[data-act=sign]:enabled,[data-act=confirm]:enabled').first.wait_for()
  for count in range(100):
   if f.locator('[data-act=sign]').is_enabled():break
   step(page,f.locator('[data-act=confirm]:enabled'),'decision')
   f.locator('[data-act=sign]:enabled,[data-act=confirm]:enabled').first.wait_for()
   r['decisions']=count+1
  r['stage']='sign'
  f.locator('[data-act=sign]:enabled').click()
  step(page,f.locator('[data-act=doExport]'),'apply')
  r['stage']='download'
  r['sha256']=take(page,out/src.name)
  r['signedMs']=elapsed()
 r['stage']='restart'
 with studio() as page:
  r['same']=take(page,Path(scratch)/src.name)==r['sha256']
  assert r['same']
 r['stage']='downloaded_twice'
with sync_playwright() as driver:
 browser=driver.chromium.launch(executable_path=os.getenv('LCA_CHROMIUM','/usr/bin/chromium'),args=['--no-sandbox','--disable-background-networking'])
 with tempfile.TemporaryDirectory(dir=out) as scratch:
  try:run()
  except Exception as exc:
   r['failure']=type(exc).__name__;r['at']=[x.lineno for x in traceback.extract_tb(exc.__traceback__) if x.filename==__file__]
  r['unchanged']=digest(src)==fixed['source']
  r['totalMs']=elapsed()
  data=json.dumps(r)
  (out/'run.json').write_text(data+'\n')
  print(data)
 browser.close()

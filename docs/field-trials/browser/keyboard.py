from pathlib import Path
from playwright.sync_api import sync_playwright
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from threading import Thread
from functools import partial
import json, os, sys
out=Path(sys.argv[1])
out.mkdir(exist_ok=True,parents=True)
class Silent(SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
srv=ThreadingHTTPServer(('127.0.0.1',0),partial(Silent,directory=sys.argv[2]))
Thread(target=srv.serve_forever,daemon=True).start()
url='http://127.0.0.1:'+str(srv.server_port)+'/'
with sync_playwright() as w:
 b=w.chromium.launch(executable_path=os.getenv("LCA_CHROMIUM","/usr/bin/chromium"))
 p=b.new_page(viewport={"width":640,"height":420},device_scale_factor=2)
 p.route("**/*",lambda r:r.continue_() if r.request.url.startswith((url,"blob:","data:")) else r.abort())
 p.goto(url+'index.html')
 p.set_default_timeout(120000)
 stats={"browser":b.version,"dpr":2,"tabs":{}}
 k=p.keyboard
 def tab(name):
  for i in range(50):
   if p.evaluate('document.activeElement.id')==name:
    stats['tabs'][name]=i
    return
   k.press('Tab')
  raise Exception("unable to tab: "+name)
 def command(name):
  k.press('Control+k')
  k.insert_text(name)
  k.press('Enter')
 tab('source')
 original=('依约履行，具体以双方确认的清单为准。\n'*45)+'原告张三，联系电话13812345678，收货标记白 芍乙。\n于2026年4月10日支付8000元。收货标记白\n芍乙。'
 k.insert_text(original)
 command('开始识别')
 p.locator('#original:not(:empty)').wait_for()
 assert p.locator('#original').text_content()==original
 tab("q")
 k.insert_text("白芍乙")
 tab("mark")
 k.press('Enter')
 assert '芍乙' not in p.locator('#result').text_content()
 command("切换原件和副本")
 command('核对并签署')
 p.locator('#accept').wait_for()
 tab("accept")
 k.press("Enter")
 p.locator("#download").wait_for()
 tab("download")
 with p.expect_download() as event:
  k.press('Enter')
 raw=event.value.path().read_text()
 assert '2026年4月10日支付8000元' in raw and '芍乙' not in raw and '张三' not in raw and '13812345678' not in raw
 stats.update(chars=len(raw),keyboardDownload=True)
 print(stats,flush=True)
 p.locator("#create").click()
 name="合成材料_"+'LONGFILENAME0987654321'*8+'.txt'
 p.locator('#files').set_input_files({"name":name,"mimeType":"text/plain","buffer":original.encode()})
 p.locator('#original:not(:empty)').wait_for()
 p.get_by_role('heading',name=name,exact=True).wait_for()
 stats['layout']=[]
 for width,height in ((640,420),(375,750),(1024,620)):
  p.set_viewport_size(dict(width=width,height=height))
  p.evaluate("window.scrollTo(0,0)")
  row=p.evaluate("""()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,
  clipped:[...document.querySelectorAll('button,h1,textarea,label')].filter(x=>x.clientWidth>0&&x.scrollWidth>x.clientWidth+2).map(x=>x.id||x.tagName)})""")
  stats['layout'].append(row)
  assert row['width'] == row['scrollWidth'] and not row['clipped']
  p.screenshot(path=out/f"long{width}.png",full_page=True,scale="css")
 (out/'key.json').write_text(json.dumps(stats, indent=2)+'\n')
 b.close()
srv.shutdown()

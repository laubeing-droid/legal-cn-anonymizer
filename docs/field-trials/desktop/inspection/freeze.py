"""Generate only synthetic material. Brackets mark targets before this repository is invoked."""
from io import BytesIO
from hashlib import sha256
from pathlib import Path
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfgen import canvas
from reportlab.lib.utils import ImageReader
from PIL import Image,ImageDraw,ImageFont,ImageFilter
from pypdf import PdfWriter,PdfReader
from pypdf.annotations import Text
import json,re,numpy as np
font='STSong-Light'
pdfmetrics.registerFont(UnicodeCIDFont(font))
face='/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
W,H=595,842
C=3
output=BytesIO()
c=canvas.Canvas(output,pagesize=(W,H),invariant=1,pageCompression=1)
boxes=[]
def line(page,y,t,img=None,x=61,size=14):
 d=ImageDraw.Draw(img) if img else None
 if img: f=ImageFont.truetype(face,size*C,index=2)
 else:c.setFont(font,size)
 parts=re.split(r'([〖〈][^〗〉]+[〗〉])',t)
 for i,part in enumerate(parts):
  if not part:continue
  text=part[1:-1] if i%2 else part
  if img:
   d.text((x*C,y*C),text,font=f,fill='#16181B',anchor='ls');width=d.textlength(text,font=f)/C
  else:
   c.drawString(x,H-y,text);width=pdfmetrics.stringWidth(text,font,size)
  if i%2:
   rect=[round(v,2) for v in (x,y-size,x+width,y+size*.24)]
   boxes.append(dict(number=len(boxes)+1,page=page,kind='hide' if part[0]=='〖' else 'keep',medium='scan' if img else 'text',box=rect,token=text))
  x+=width
 assert x<W-25,(page,y,x)
def scene(page,title):
 c.setFillColorRGB(.08,.1,.12)
 line(page,44,"合成测试材料    /    幕墙修缮工程结算争议",size=10)
 line(page,102,title,x=177,size=21)
 c.setLineWidth(.6)
 c.line(60,H-60,535,H-60)
 line(page,798,'证据材料    /    第 '+str(page)+' 页，共 3 页',x=228,size=10)
scene(1,'工程尾款支付补充协议')
line(1,164,'〈甲方〉：〖澄津市泊岚景观工程有限公司〗')
line(1,201,'〈乙方〉：〖仲雨宁〗')
line(1,238,'〈联系电话〉：〖13600005374〗')
line(1,304,'经双方核验，工程已于〈2026年7月12日〉验收合格。')
line(1,351,'一、甲方应向乙方支付剩余工程款〈人民币28,650.00元〉。')
line(1,398,'二、乙方须于收到款项后的〈三个工作日〉内开具收据。')
line(1,445,'三、后附验收单和收款确认记录，均为本协议附件。')
line(1,571,'收款联系人：〖仲雨宁〗')
line(1,619,'〈签署日期〉：〈2026年7月15日〉')
c.showPage()
scan=Image.new('RGB',(W*C,H*C),'#fbfbf9')
sd=ImageDraw.Draw(scan)
sd.line((60*C,65*C,530*C,65*C),fill='#707478',width=2)
line(2,44,'合成测试材料    /    现场交接记录',scan,size=10)
line(2,125,'工程完工验收单',scan,x=212,size=22)
line(2,205,'〈建设单位〉：〖澄津市泊岚景观工程有限公司〗',scan)
line(2,270,'〈现场负责人〉：〖常雪吟〗',scan)
line(2,335,'〈手机号码〉：〖18700006428〗',scan)
line(2,405,'〈验收日期〉：〈2026年7月12日〉',scan)
line(2,472,'已完成全部维修项目，复查合格，同意结算。',scan)
line(2,538,'〈待付尾款〉：〈28650元〉',scan)
line(2,626,'〈签收人〉：〖仲雨宁〗',scan)
line(2,798,'证据材料    /    第 2 页，共 3 页',scan,x=228,size=10)
rng=np.random.default_rng(7303)
a=np.asarray(scan.filter(ImageFilter.GaussianBlur(.52)),dtype='int16')
noise=rng.integers(-4,5,size=(a.shape[0],a.shape[1],1),dtype='int16')
scan=Image.fromarray(np.clip(a+noise,0,255).astype('uint8'))
j=BytesIO();scan.save(j,format='JPEG',quality=82)
c.drawImage(ImageReader(BytesIO(j.getvalue())),0,0,W,H)
c.showPage()
scene(3,'工程款到账确认记录')
line(3,170,'〈交易日期〉：〈2026年7月21日〉')
line(3,224,'〈入账金额〉：〈人民币28,650.00元〉')
line(3,279,'〈以下为收款人发送的确认截图〉')
screen=Image.new('RGB',(W*C,H*C),'#f3f5f6')
sd=ImageDraw.Draw(screen)
sd.rounded_rectangle((59*C,346*C,536*C,552*C),radius=14*C,fill='white')
line(3,390,'〈联系人〉：〖仲雨宁〗',screen,x=85,size=16)
line(3,437,'〈电话〉：〖13600005374〗',screen,x=85,size=16)
line(3,484,'〈已收到全部尾款〉，请核对收据。',screen,x=85,size=16)
c.drawImage(ImageReader(screen.crop((43*C,321*C,551*C,574*C))),43,H-574,508,253)
line(3,636,'〈核对人〉：〖常雪吟〗')
line(3,686,'〈存档时间〉：〈2026年7月22日〉')
c.showPage()
c.save()
src=PdfReader(BytesIO(output.getvalue()));w=PdfWriter()
for p in src.pages:w.add_page(p)
hidden={'metadata':'SYNTH-OWNER-713105','annotation':'SYNTH-NOTE-628944','attachment':'SYNTH-EXHIBIT-879912'}
w.add_metadata({'/Author':hidden['metadata']})
w.add_annotation(0,Text(rect=(536,360,552,376),text=hidden['annotation'],open=False,flags=2))
w.add_attachment('synthetic-note.txt',hidden['attachment'].encode())
with open('in.pdf','xb') as fh:w.write(fh)
spec=dict(dimensions=[W,H],targets=boxes,hidden=hidden,source=sha256(Path('in.pdf').read_bytes()).hexdigest())
with open('expect.json','x') as f:json.dump(spec,f,ensure_ascii=False,indent=1)
print('pages',len(w.pages),'hide',sum(t['kind']=='hide' for t in boxes),'keep',sum(t['kind']=='keep' for t in boxes))

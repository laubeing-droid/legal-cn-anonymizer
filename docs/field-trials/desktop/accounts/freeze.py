from datetime import datetime
import hashlib,json,re
from io import BytesIO
from zipfile import ZipFile,ZipInfo,ZIP_DEFLATED
from pathlib import Path
import openpyxl as xl
from openpyxl.styles import Alignment,Font,PatternFill
from openpyxl.chart import BarChart,Reference
from openpyxl.comments import Comment

def sha(b): return hashlib.sha256(b).hexdigest()
def st(v): return v.isoformat() if isinstance(v,datetime) else str(v)
wb=xl.Workbook()
s=wb.active;s.title='往来核对'
h=wb.create_sheet('凭证索引');h.sheet_state='hidden'
a='星港市雾桥机电设备有限公司'
b='墨津市叶脉冷链物流有限公司'
c='榆影市雪舟工程服务有限公司'
d='甘栀雯'
e='施北辰'
secret=[a,b,c,d,e]
wb.properties.creator=e
wb.properties.lastModifiedBy=d
wb.properties.created=wb.properties.modified=datetime(2025,1,4,8,30)
s.append(['承揽合同争议 · 代付与冲抵明细（虚构演练）']);s.merge_cells('A1:H1')
s.append(['证据号','付款人','收款人','支付日期','应付金额','实付金额','未抵扣','代理关系与举证说明'])
s.append(['附表-01',a,b,datetime(2025,1,6),110402.38,80201.27,'=E3-F3',f'被告{a}委托{c}代付，原告{b}已签收。'])
s.append(['附表-02',a[:6]+'\n'+a[6:],b,datetime(2025,2,17),91200.40,80101.20,'=E4-F4',f'经办人：{d}。复核人：{e}。其中 5,000.00 元由{c}代收。'])
s.append(['附表-03',a,b[:4]+' '+b[4:],datetime(2025,3,22),55601.23,55601.23,'=E5-F5',f'受托人：{c}。原告确认前两笔费用于2025年3月22日冲抵。'])
s.append(['合计',None,None,None,'=SUM(E3:E5)','=SUM(F3:F5)','=SUM(G3:G5)','利率 3.45%，不计复利。'])
s['F4'].comment=Comment(f'请{d}跟进，核对{a}原始凭证。',e)
s.freeze_panes='B3';s.auto_filter.ref='A2:H5'
for c0,w in zip('ABCDEFGH',[16,35,35,17,18,18,18,66]):s.column_dimensions[c0].width=w
for cell in s[2]:
 cell.font=Font(color='FFFFFFFF',bold=True)
 cell.fill=PatternFill('solid',fgColor='FF243854')
for i in [3,4,5,6]:
 s.row_dimensions[i].height=60
 for col in 'BCH': s[f'{col}{i}'].alignment=Alignment(vertical='center',wrap_text=True)
 for col in 'EFG': s[f'{col}{i}'].number_format='#,##0.00'
 if i<6:s[f'D{i}'].number_format='yyyy-mm-dd'
chart=BarChart();chart.title='应付与实付对照';chart.type='col';chart.add_data(Reference(s,min_col=5,max_col=6,min_row=2,max_row=5),titles_from_data=True);chart.set_categories(Reference(s,min_col=1,min_row=3,max_row=5));s.add_chart(chart,'B8')
h.append(['证据号','代付单位','经办人','复核结论'])
h.append(['附表-01',c,d,'验收日期 2025年1月6日'])
h.append(['附表-02',c,e,'另附付款单原件'])
h.append(['附表-03',c,d,'未重复抵扣'])
valid={'targets':[],'exact':[],'fragments':[]}
def mark(loc,v,metadata=False):
 v=st(v)
 spots=[]
 for i,x in enumerate(secret):
  for m in re.finditer(r'\s*'.join(x),v):spots.append((m.start(),m.end(),i))
 spots.sort()
 if not spots: assert not metadata;valid['exact'].append([*loc,sha(v.encode())]);return
 k=0
 for start,end,i in spots:
  if not metadata and v[k:start]:valid['fragments'].append([*loc,k,start,sha(v[k:start].encode())])
  valid['targets'].append([*loc,start,end,i,sha(v[start:end].encode())]);k=end
 if not metadata and v[k:]: valid['fragments'].append([*loc,k,len(v),sha(v[k:].encode())])
for i,t in enumerate([s,h]):
 for row in t.rows:
  for x in row:
   if x.value is not None:mark((i,x.coordinate),x.value)
mark((0,'F4.comment'),s['F4'].comment.text,True);mark((0,'F4.author'),e,True)
mark((-1,'creator'),e,True);mark((-1,'lastModifiedBy'),d,True)
out=BytesIO();wb.save(out)
with ZipFile(out) as src,ZipFile('evidence.xlsx','x') as dst:
 for name in sorted(src.namelist()):
  data=src.read(name)
  if name=='docProps/core.xml': data=re.sub(rb'<dcterms:modified ([^>]+)>[^<]+',rb'<dcterms:modified \g<1>>2025-01-04T08:30:00Z',data)
  dst.writestr(ZipInfo(name,(2025,1,4,8,30,0)),data,compress_type=ZIP_DEFLATED)
valid['source']=sha(Path('evidence.xlsx').read_bytes())
Path('fixed.json').write_text(json.dumps(valid,ensure_ascii=False,indent=1)+'\n')
print({k:len(v) for k,v in valid.items() if k!='source'})

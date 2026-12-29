from pathlib import Path
from io import BytesIO
import json
from datetime import datetime
import fitz,docx,xlsxwriter
from docx.shared import Pt
from docx.oxml.ns import qn
from docx.oxml import OxmlElement
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from PIL import Image,ImageDraw,ImageFont
here=Path(__file__).resolve().parent
manifest={}
def start(name):
    global labels
    labels=manifest[name]={'targets':[],'keep':[]}
    return here/name
def item(s,where,group='targets',**kw):
    labels[group].append(dict(surface=s,where=where,**kw))
    return s
def keep(s,where,**kw):
    return item(s,where,'keep',**kw)
out=start('receipt.pdf')
pdf=fitz.open()
p=pdf.new_page(width=595,height=842)
def line(y,words,size=15):
    p.insert_text((54,y),words,fontsize=size,fontname='china-s')
line(94,'财产损害赔偿纠纷调解笔录',23)
p.draw_line((54,112),(538,112),color=(.2,.2,.2))
line(153,'案号：'+keep('（2025）晴06民终177号','p1'))
line(198,'申请人：'+item('韩澄杉','p1'))
line(242,'被申请人：'+item('丰雨萤石展陈有限公司','p1'))
line(287,'调解日期：'+keep('2025年7月19日','p1'))
line(334,'双方确认被申请人分两期支付展品修复款。')
line(373,'首期支付金额：'+keep('18,720.00元','p1'))
line(420,'收款人邮箱：'+item('pay7@exhibit.example.invalid','p1'))
line(480,'第二页所附签收单作为本笔录附件。')
line(734,keep('书记员：于初棠','p1'))
line(788,'第 1 页',11)
pdf.set_metadata({'title':'财产损害赔偿纠纷调解笔录','author':item('严松岚','metadata.author')})
im=Image.new('RGB',(1785,2526),'white')
d=ImageDraw.Draw(im)
def font(sz):
    return ImageFont.truetype('/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',sz,index=2)
f=font(51)
d.text((171,197),'首期修复款签收单',font=font(78),fill='#141414')
d.line((171,363,1600,363),fill='#222222',width=3)
def scan(y,key,value,group='targets'):
    d.text((171,y),key,font=f,fill='#131313')
    xy=(586,y)
    d.text(xy,value,font=f,fill='#171717')
    box=list(d.textbbox(xy,value,font=f))
    item(value,'p2',group,box_px=box)
scan(470,'收款人：','季砚蕊')
scan(686,'付款单位：','岚沚乐器修复有限公司')
scan(902,'经办人：','沈初杭')
scan(1118,'电子邮箱：','bill82@cello.example.invalid')
scan(1334,'收款日期：','2025年7月21日','keep')
scan(1550,'实收金额：','18,720.00元','keep')
d.text((171,1814),'首期款已收讫，余款依约支付。',font=f,fill='#171717')
d.text((171,2290),'第 2 页',font=font(36),fill='#171717')
buf=BytesIO()
im.save(buf,format='PNG')
p=pdf.new_page(width=595,height=842)
p.insert_image(p.rect,stream=buf.getvalue())
pdf.save(out,deflate=True,garbage=4,no_new_id=True)
pdf.close()
labels['scan']={'page':2,'width':1785,'height':2526,'box_convention':'left, top, right, bottom in pixels at 216 dpi, origin top left, right and bottom exclusive'}
out=start('handover.docx')
doc=docx.Document()
doc.styles['Normal'].font.size=Pt(12)
doc.styles['Normal'].font.name='Noto Sans CJK SC'
doc.styles['Normal']._element.rPr.rFonts.set(qn('w:eastAsia'),'Noto Sans CJK SC')
sec=doc.sections[0]
sec.header.paragraphs[0].text='移交单位：'+item('浅涧苔泉园艺有限公司','header1')
sec.footer.paragraphs[0].text='回执邮箱：'+item('ack8@paper.example.invalid','footer1')
doc.add_heading('园林工程竣工资料移交单',0)
doc.add_paragraph('移交日期：'+keep('2024年10月16日','document'))
p=doc.add_paragraph('建设单位：')
org=item('南沄星湖实业有限公司','document, styled runs')
p.add_run(org[:4]).bold=True
p.add_run(org[4:7]).italic=True
p.add_run(org[7:])
tbl=doc.add_table(rows=0,cols=2)
tbl.style='Table Grid'
for k,v in [('资料名称','竣工图及验收单'),('移交人',item('任雅岚','document, table')),('签收人',item('梅书潭','document, table')),('保修金余额',keep('29,350.00元','document, table'))]:
    c=tbl.add_row().cells
    c[0].text=k
    c[1].text=v
p=doc.add_paragraph()
anchor=p.add_run('原件一式两份，双方各执一份。')
doc.add_comment(anchor,text='复核联系人：'+item('卓清野','comments')+'，补正材料请寄至'+item('proof9@folio.example.invalid','comments')+'。',author=item('柳霜岚','comments, author'),initials='LSL')
p=doc.add_paragraph('点击发送补正通知：')
link=OxmlElement('w:hyperlink')
link.set(qn('r:id'),p.part.relate_to('mailto:'+item('rev3@copy.example.invalid','document.xml.rels, mailto'),RT.HYPERLINK,is_external=True))
r=OxmlElement('w:r')
t=OxmlElement('w:t')
t.text='预留邮箱'
r.append(t)
link.append(r)
p._p.append(link)
doc.add_paragraph('原件保管人：'+item('龚如屿','document, hidden')).runs[-1].font.hidden=True
doc.core_properties.author=item('温溪珩','docProps/core, creator')
doc.save(out)
out=start('ledger.xlsx')
wb=xlsxwriter.Workbook(out)
wb.set_properties({'author':item('郭岸澄','docProps/core, creator'),'created':datetime(2025,9,2,10,0,0)})
sh=wb.add_worksheet('分期付款')
hidden=wb.add_worksheet('联系人底册')
vhidden=wb.add_worksheet('登记备份')
label=wb.add_format({'bold':True,'font_color':'#FFFFFF','bg_color':'#253950'})
money=wb.add_format({'num_format':'#,##0.00"元"'})
date=wb.add_format({'num_format':'yyyy"年"m"月"d"日"'})
sh.set_column('A:D',23)
sh.merge_range('A1:D1','执行和解分期台账',label)
sh.write_row('A2',['期次','应付日期','应付金额','签收人'],label)
sh.write_row('A3',['第一期',datetime(2025,9,16),48352.75,item('段若岚','分期付款!D3')])
sh.write_datetime('B3',datetime(2025,9,16),date)
sh.write_number('C3',48352.75,money)
keep('2025年9月16日','分期付款!B3',value='2025-09-16')
keep('48,352.75元','分期付款!C3',value=48352.75)
sh.write_row('A4',['第二期',datetime(2025,10,16),22000])
sh.write_datetime('B4',datetime(2025,10,16),date)
sh.write_number('C4',22000,money)
sh.write_rich_string('D4','签收人：',wb.add_format({'bold':True}),item('金荷初','分期付款!D4, rich string'))
sh.write('A5','合计')
sh.write_formula('C5','=SUM(C3:C4)',money,70352.75)
keep('=SUM(C3:C4)','分期付款!C5')
sh.write('A7','核对日期：'+keep('2025年9月18日','分期付款!A7'))
sh.write('C7','已收：'+keep('48,352.75元','分期付款!C7'))
sh.write('A8','指定收款账号联系人')
sh.write_formula('B8','="'+item('龚星榆','分期付款!B8, formula and cache')+'"',None,'龚星榆')
sh.write('F3','邮箱：'+item('plan6@term.example.invalid','分期付款!F3, hidden column'))
sh.set_column('F:F',30,None,{'hidden':True})
sh.write('A10','原经办人：'+item('邬诗桐','分期付款!A10, hidden row'))
sh.set_row(9,None,None,{'hidden':True})
sh.write_comment('C3','核验人：'+item('夏霁舟','分期付款!C3, note'),{'author':item('戴清晗','分期付款!C3, note author')})
sh.set_footer('&L复核人：'+item('顾晓篱','分期付款, printed footer')+'&R第&P页')
chart=wb.add_chart({'type':'column'})
chart.add_series({'name':'付款计划','categories':['分期付款',2,0,3,0],'values':['分期付款',2,2,3,2]})
chart.set_title({'name':'付款单位：'+item('逸棠启帆文具有限公司','chart1, title')})
sh.insert_chart('A12',chart)
sh.freeze_panes(2,0)
hidden.write_row('A1',['债务人','联系邮箱'])
hidden.write_row('A2',[item('柏汀服饰有限公司','联系人底册!A2, hidden sheet'),item('desk72@debt.example.invalid','联系人底册!B2, hidden sheet')])
hidden.hide()
vhidden.write('A1','登记人：'+item('苏倚琛','登记备份!A1, veryHidden sheet'))
vhidden.very_hidden()
wb.close()
(here/'binary_labels.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
for name,part in manifest.items():
    print(name,len(part['targets']),len(part['keep']))

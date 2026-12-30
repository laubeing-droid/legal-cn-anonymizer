"""Synthetic Office cases and recipient requirements. No anonymizer imports."""
import hashlib
import io
import json
from datetime import datetime
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from PIL import Image, ImageDraw, ImageFont, PngImagePlugin
import docx
from docx.shared import Inches
from docx.oxml.ns import qn
import xlsxwriter

base = Path(__file__).resolve().parent
frozen = base / 'frozen'
fontfile = base.parents[3] / 'models/pdf-font-noto-sans-sc/NotoSansSC-Regular.otf'
date = datetime(2025, 5, 17, 8, 30)
rules = {}


def case(name):
    rules[name] = dict(hide=[], keep=[])
    return rules[name]


def hide(where, value, fragments=None):
    current['hide'].append(dict(where=where, value=value, fragments=fragments or []))
    return value


def keep(where, value):
    current['keep'].append(dict(where=where, value=value))
    return value


def receipt(person, amount, when, meta):
    im = Image.new('RGB', (1120, 300), 'white')
    d = ImageDraw.Draw(im)
    font = ImageFont.truetype(str(fontfile), 47)
    for xy, text in [((62, 14), '收款人：'), ((246, 14), person),
                     ((62, 107), '实收金额：' + amount), ((62, 200), '签收日期：' + when)]:
        d.text(xy, text, fill=(26, 26, 26), font=font)
    current['png'] = dict(hide=person, box=list(d.textbbox((246, 14), person, font=font)),
                          keep=[amount, when], keepBox=[36, 103, 1095, 295], size=list(im.size))
    png = io.BytesIO()
    extra = PngImagePlugin.PngInfo()
    extra.add_itxt('Author', hide('png.iTXt', meta))
    im.save(png, format='PNG', pnginfo=extra)
    png.seek(0)
    return png


def save(name, stream):
    path = frozen / name
    # Deterministic ZIP timestamps so hashes are meaningful across reruns.
    with ZipFile(stream) as source, ZipFile(path, 'x', compression=ZIP_DEFLATED) as target:
        for filename in source.namelist():
            member = source.getinfo(filename)
            member.date_time = (2025, 5, 17, 8, 30, 0)
            target.writestr(member, source.read(member))
    current['sha256'] = hashlib.sha256(path.read_bytes()).hexdigest()


name = 'arbitration.docx'
current = case(name)
doc = docx.Document()
doc.core_properties.created = doc.core_properties.modified = date
doc.core_properties.author = hide('core.creator', '巩秋梨')
doc.sections[0].header.paragraphs[0].text = '送达专员：' + hide('header', '段秋砚')
doc.sections[0].footer.paragraphs[0].text = '异议邮箱：' + hide('footer', 'note65@pavilion.example.invalid')
doc.add_heading('设备返还仲裁和解协议', 0)
doc.add_paragraph(keep('body', '（2025）沙洲仲字第147号'))
line = doc.add_paragraph(keep('body', '申请人：'))
parts = ['泽涧川晖', '精工设备', '有限公司']
hide('body.run-break', ''.join(parts), parts[:2])
line.add_run(parts[0]).bold = True
line.add_run().add_break()
line.add_run(parts[1]).italic = True
line.add_run(parts[2])
doc.add_paragraph('被申请人：' + hide('body', '佟见南') + '。')
doc.add_paragraph('约定' + keep('body', '2025年5月28日') + '前返还设备并支付违约金' + keep('body', '83,025.60元') + '。')
t = doc.add_table(rows=2, cols=2)
t.style = 'Table Grid'
t.cell(0, 0).text, t.cell(0, 1).text = '担保人', '保证金余额'
t.cell(1, 0).text = hide('table', '梅照亭')
t.cell(1, 1).text = keep('table', '3,500.00元')
anchor = doc.add_paragraph().add_run('附件为首期款项收据。')
doc.add_comment(anchor, text='复核人：' + hide('comment', '云溪茹'),
                author=hide('comment.author', '封书音'), initials='FSY')
doc.add_paragraph('原经办人：' + hide('hidden', '卓雁薇')).runs[0].font.hidden = True
image = receipt('沈心苒', '21,250.00元', '2025年5月18日', '柳欣笙')
pic = doc.add_picture(image, width=Inches(5.6))
pic._inline.docPr.set('descr', '制单人：' + hide('picture.alt', '尹春珑'))
data = io.BytesIO()
doc.save(data)
save(name, data)

name = 'retainer.xlsx'
current = case(name)
data = io.BytesIO()
book = xlsxwriter.Workbook(data, {'in_memory': True})
book.set_properties(dict(author=hide('core.creator', '桂漪澄'), created=date))
s = book.add_worksheet('工程结算')
s.set_column('A:D', 24)
s.write_row('A1', ['履约方名称（上）', '履约方名称（下）', '付款日期', '应付金额'])
parts = ['听泉翠汀', '营造工程有限公司']
hide('A2+B2', ''.join(parts), [parts[0], '营造工程'])
s.write_row('A2', parts)
s.write('A3', '签收人：' + hide('A3', '晏清庐'))
s.write('B3', '负责人：' + hide('B3', '霍暄舟'))
currency = book.add_format({'num_format': '#,##0.00"元"'})
datefmt = book.add_format({'num_format': 'yyyy"年"m"月"d"日"'})
s.write_datetime('C2', datetime.fromisoformat(keep('C2', '2025-04-19')), datefmt)
s.write_datetime('C3', datetime.fromisoformat(keep('C3', '2025-05-09')), datefmt)
s.write_number('D2', keep('D2', 127500.42), currency)
s.write_number('D3', keep('D3', 14704.16), currency)
s.write_formula('D4', keep('D4', '=SUM(D2:D3)'), currency, keep('D4.cache', 142204.58))
s.write('A5', '质保金：' + keep('A5', '9,307.40元'))
s.write('C5', '复查日：' + keep('C5', '2025年6月11日'))
s.write_comment('D2', '转交人：' + hide('note', '顾旭笙'), {'author': hide('note.author', '舒秋宜')})
s.write('F4', '备用邮箱：' + hide('hidden.column', 'stone.18@gate.example.invalid'))
s.set_column('F:F', 25, None, {'hidden': True})
s.set_header('&C核算人：' + hide('print.header', '苗采云'))
hidden = book.add_worksheet('归档')
hidden.very_hidden()
hidden.write('A1', '收件人：' + hide('veryHidden!A1', '席知晴'))
hidden.write('B1', keep('veryHidden!B1', '2025年5月13日'))
image = receipt('阮栖雯', '14,704.16元', '2025年5月9日', '尹檐杉')
s.insert_image('A8', 'receipt.png', {'image_data': image, 'x_scale': .55, 'y_scale': .55,
                                   'description': '记录人：' + hide('picture.alt', '湛孤松')})
book.close()
save(name, data)
(frozen / 'labels.json').open('x', encoding='utf8').write(json.dumps(rules, ensure_ascii=False, indent=2) + '\n')

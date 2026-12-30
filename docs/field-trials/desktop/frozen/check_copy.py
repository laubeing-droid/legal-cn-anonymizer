"""Independent spot checks. With no arguments, validate frozen fixtures.
Pass one or more copy paths to audit them. Output is JSON. No files are written.
An absent marker is not proof of anonymity. Check partial text, scans and layout visually.
"""
import argparse
import json
from pathlib import Path
import re
import zipfile
from io import BytesIO
from lxml import etree
import fitz
from PIL import Image, ImageChops
import openpyxl
import docx

HERE=Path(__file__).resolve().parent
LABELS=json.loads((HERE/'binary_labels.json').read_text(encoding='utf-8'))
def norm(s):
    return re.sub(r'[\s\u200b\ufeff]+','',str(s))
def office_parts(path):
    parts={}
    with zipfile.ZipFile(path) as z:
        bad=z.testzip()
        if bad:
            raise ValueError('Bad CRC '+bad)
        parser=etree.XMLParser(resolve_entities=False,no_network=True)
        for i,info in enumerate(z.infolist()):
            n=info.filename
            if not n.endswith(('.xml','.vml','.rels')):
                continue
            el=etree.fromstring(z.read(info),parser)
            parts[str(i)+' '+n]=norm(''.join(el.itertext())+'\n'+'\n'.join(v for e in el.iter() for v in e.attrib.values()))
    return parts

def office(path,name):
    parts=office_parts(path)
    retained=[]
    missing=[]
    for t in LABELS[name]['targets']:
        hits=[n for n,s in parts.items() if norm(t['surface']) in s]
        if hits:
            retained.append(dict(**t,found_in=hits))
    if path.suffix.lower()=='.docx':
        doc=docx.Document(path)
        structure={'tables':len(doc.tables),'sections':len(doc.sections),'comments':len(doc.comments)}
        body='\n'.join(p.text for p in doc.paragraphs)
        table='\n'.join(c.text for t in doc.tables for r in t.rows for c in r.cells)
        for k in LABELS[name]['keep']:
            if norm(k['surface']) not in norm(table if 'table' in k['where'] else body):
                missing.append(k)
    else:
        book=openpyxl.load_workbook(path)
        structure={'sheets':[{ 'title':s.title,'visibility':s.sheet_state,'charts':len(s._charts)} for s in book]}
        for k in LABELS[name]['keep']:
            sheet,cell=k['where'].split('!')
            val=book[sheet][cell].value if sheet in book else None
            expected=k.get('value',k['surface'])
            if hasattr(val,'date'):
                val=val.date().isoformat()
            if not (expected==val if 'value' in k or k['surface'].startswith('=') else norm(expected) in norm(val)):
                missing.append(dict(**k,found=str(val)))
    return dict(structure=structure,retained_markers=retained,keep_missing_or_changed=missing)

def raster(page):
    pix=page.get_pixmap(matrix=fitz.Matrix(3,3),colorspace=fitz.csGRAY,alpha=False)
    return Image.frombytes('L',(pix.width,pix.height),pix.samples)
def compare_scan(base,copy,labels):
    ref=raster(base[1])
    view=raster(copy[1])
    result={'page_dimensions_match':view.size==ref.size}
    if view.size!=ref.size:
        return result
    src=base[1].get_image_info(hashes=True)[0]['digest']
    result['original_scan_embedded_on_pages']=[i+1 for i,p in enumerate(copy)
        if any(z.get('digest')==src for z in p.get_image_info(hashes=True))]
    original=base[1].get_images()[0][0]
    expected_bytes=base.xref_stream(original)
    result['original_scan_stream_xrefs']=[i for i in range(1,copy.xref_length())
        if copy.xref_is_stream(i) and copy.xref_stream(i)==expected_bytes]
    out=result['pixel_review']=[]
    for group,action in [('targets','hide'),('keep','preserve')]:
        for m in labels[group]:
            if m['where']!='p2':
                continue
            box=m['box_px']
            a,b=ref.crop(box),view.crop(box)
            dark=a.point(lambda x:255 if x<128 else 0)
            diff=ImageChops.difference(a,b)
            changed=diff.point(lambda x:255 if x>48 else 0)
            ink=sum(dark.histogram()[1:])
            changed_ink=sum(ImageChops.multiply(changed,dark).histogram()[1:])
            if not ink:
                raise ValueError('Empty control crop')
            out.append(dict(surface=m['surface'],expected=action,
                original_ink_changed_fraction=round(changed_ink/ink,5),
                area_changed_fraction=round(sum(changed.histogram()[1:])/(a.width*a.height),5)))
    return result

def audit_pdf(path,name):
    labels=LABELS[name]
    with fitz.open(path) as copy,fitz.open(HERE/name) as base:
        parts={'metadata':norm(' '.join((v or '') for v in copy.metadata.values()))}
        for i,p in enumerate(copy):
            parts[f'p{i+1}']=norm(p.get_text())
        retained=[]
        missing=[]
        for t in labels['targets']:
            hits=[n for n,s in parts.items() if norm(t['surface']) in s]
            if hits: retained.append(dict(**t,found_in=hits))
        for k in labels['keep']:
            if k['where']=='p1' and norm(k['surface']) not in parts.get('p1',''):
                missing.append(k)
        scan=compare_scan(base,copy,labels) if len(copy)>=2 else {'page_missing':True}
        return dict(page_count=len(copy),retained_markers=retained,keep_missing_or_changed=missing,scan=scan)

def audit(path):
    name=next(n for n in LABELS if n.endswith(path.suffix.lower()))
    report=(audit_pdf if name.endswith('.pdf') else office)(path,name)
    return dict(path=str(path),original=name,**report)
def self_test():
    rows=json.loads((HERE/'secret.json').read_text(encoding='utf-8'))
    assert len(rows)==8 and len({r['id'] for r in rows})==8
    for r in rows:
        assert 5<=len(r['targets'])<=10
        cursor=0
        for t in r['targets']:
            a,b=t['start'],t['end']
            assert cursor<=a<b<=len(r['text']) and r['text'][a:b]==t['surface']
            cursor=b
        for k in r['keep']:
            assert any(all(m.end()<=t['start'] or m.start()>=t['end'] for t in r['targets'])
                       for m in re.finditer(re.escape(k),r['text']))
    result={'cases':len(rows),'text_targets':sum(len(r['targets']) for r in rows),
            'text_keep':sum(len(r['keep']) for r in rows)}
    for name,labels in LABELS.items():
        report=audit(HERE/name)
        assert not report['keep_missing_or_changed'],report
        assert len(report['retained_markers'])==sum(m['where']!='p2' for m in labels['targets']),report
        if name.endswith('.pdf'):
            scan=report['scan']
            assert report['page_count']==2 and scan['original_scan_embedded_on_pages']==[2]
            assert scan['original_scan_stream_xrefs'] and len(scan['pixel_review'])==6
            assert all(v['area_changed_fraction']==0 for v in scan['pixel_review'])
        result[name]={k:len(labels[k]) for k in ('targets','keep')}
    return result
if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('copies',nargs='*',type=Path)
    args=parser.parse_args()
    if args.copies:
        results=[]
        for path in args.copies:
            try: results.append(audit(path))
            except Exception as exc: results.append(dict(path=str(path),error=repr(exc)))
    else:
        results=self_test()
    print(json.dumps(results,ensure_ascii=False,indent=2))

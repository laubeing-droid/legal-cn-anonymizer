"""Recipient only. No raw content is written to reports."""
import hashlib,json,re,sys
from pathlib import Path
from datetime import datetime
from zipfile import ZipFile
from openpyxl import load_workbook
from lxml import etree as et
sha=lambda b:hashlib.sha256(b).hexdigest()
def st(v):return v.isoformat() if isinstance(v,datetime) else str(v) if v is not None else ''
def value(w,i,k):
 if i<0:return st(getattr(w.properties,k,None))
 if '.' in k:
  cell,tag=k.split('.')
  note=w.worksheets[i][cell].comment
  return st(getattr(note,'author' if tag=='author' else 'text',None))
 return st(w.worksheets[i][k].value)
def norm(x):return re.sub(r'[\s\u200b\u200c\u200d\ufeff]+','',x)
def part(z,tag):return [n for n in z.namelist() if re.fullmatch(tag,n)]
def chart(z):
 out=[]
 for name in part(z,r'xl/charts/chart[0-9]+\.xml'):
  t=et.fromstring(z.read(name));series=[]
  for item in t.iter():
   local=et.QName(item).localname
   if local in {'t','f','v'}:series.append((local,item.text))
   if local in {'barDir','grouping','gapWidth','dispBlanksAs','axId','crossAx','orientation','axPos','legendPos','prstDash'}:series.append((local,item.get('val')))
  out.append(series)
 return out
def anchor(z):
 out=[]
 for name in part(z,r'xl/drawings/drawing[0-9]+\.xml'):
  t=et.fromstring(z.read(name))
  for obj in t:
   if not obj.xpath('.//*[local-name()="chart"]'):continue
   pos=[]
   for x in obj.iter():
    key=et.QName(x).localname
    if key in ('col','colOff','row','rowOff'):pos.append((key,x.text))
    if key=='ext':pos.append(('ext',x.get('cx'),x.get('cy')))
   out.append((et.QName(obj).localname,pos))
 return out
def widths(sheet):
 columns={}
 for col in sheet.column_dimensions.values():
  for i in range(col.min,col.max+1):
   assert i not in columns
   columns[i]=(col.width,col.hidden,col.outlineLevel)
 return columns
def run(src,copy):
 f=json.loads((src.parent/'fixed.json').read_bytes())
 assert sha(src.read_bytes())==f['source']
 w=load_workbook(src,read_only=False,data_only=False)
 r=load_workbook(copy,read_only=False,data_only=False)
 assert w.sheetnames==r.sheetnames
 check={'source':f['source'],'copy':sha(copy.read_bytes()),'sheetNames':True,'targetCount':len(f['targets']),'exactCount':len(f['exact']),'fragmentCount':len(f['fragments'])}
 terms={};remaining=[];pairs=[]
 for i,k,a,b,n,digest in f['targets']:
  before=value(w,i,k)[a:b]
  assert sha(before.encode())==digest
  orig=norm(before)
  assert terms.setdefault(n,orig)==orig
  after=norm(value(r,i,k))
  if orig in after:remaining.append([i,k,a])
  shared=[j for j in range(len(orig)-1) if orig[j:j+2] in after]
  if shared:pairs.append([i,k,a,shared])
 check['residualAtSource']=remaining;check['adjacentAtSource']=pairs
 changed=[];fragments=[]
 for i,k,digest in f['exact']:
  before=value(w,i,k)
  assert sha(before.encode())==digest
  if before!=value(r,i,k):changed.append([i,k])
 for i,k,a,b,digest in f['fragments']:
  before=value(w,i,k)[a:b]
  assert sha(before.encode())==digest
  if before not in value(r,i,k):fragments.append([i,k,a,b])
 check['exactChanged']=changed;check['fragmentsChanged']=fragments
 check['wrapRetained']=value(w,0,'B4').count('\n')==value(r,0,'B4').count('\n')==1
 check['formulas']=sum(x.data_type=='f' for sh in w for row in sh for x in row)
 check['dates']=sum(getattr(x,'is_date',False) for sh in w for row in sh for x in row)
 check['moneyAmountOrFormulaFormatChanged']=[x.coordinate for row in w.active for x in row if (getattr(x,'is_date',False) or x.data_type=='f' or x.value is not None and x.data_type=='n') and x.number_format!=r.active[x.coordinate].number_format]
 check['hiddenRetained']=w.worksheets[1].sheet_state==r.worksheets[1].sheet_state=='hidden'
 check['structure']={'filter':w.active.auto_filter.ref==r.active.auto_filter.ref,
 'freeze':w.active.freeze_panes==r.active.freeze_panes,
 'columns':widths(r.active)==widths(w.active),
 'rows':all(r.active.row_dimensions[k].height==v.height for k,v in w.active.row_dimensions.items()),
 'merged':set(w.active.merged_cells.ranges)==set(r.active.merged_cells.ranges),
 'wrapStyle':all(r.active[k].alignment.wrap_text==w.active[k].alignment.wrap_text for k in ('B4','C5','H3','H4','H5')),
 'chartCount':len(r.active._charts)==len(w.active._charts)}
 check['notesBefore']=sum(1 for row in w.active for c in row if c.comment)
 check['notesAfter']=sum(1 for row in r.active for c in row if c.comment)
 check['aliasSameAfterWhitespace']={k:norm(value(r,0,k))==norm(value(r,0,m)) for k,m in [('B4','B3'),('B5','B3'),('C5','C3'),('C4','C3')]}
 check['aliasSameAfterRemovingPartNumbers']={k:re.sub(r'〔\d+〕','',norm(value(r,0,k)))==norm(value(r,0,m)) for k,m in [('B4','B3'),('C5','C3')]}
 check['aliasWidth']={k:len(norm(value(r,0,k))) for k in ('B3','B4','C3','C5')}
 # Physical edit pieces have one-based numbers. A logical code may
 # differ for another spelling when the reversible source differs.
 wrap=re.fullmatch(r'(<[^<>\r\n]+>)〔1〕\n\1〔2〕',value(r,0,'B4'))
 check['foldOneCodeTwoPieces']=bool(wrap)
 check['foldSameAsCompact']=bool(wrap and wrap.group(1)==value(r,0,'B3'))
 check['spacedSingleCode']=bool(re.fullmatch(r'<[^<>\r\n]+>',value(r,0,'C5')))
 # Supplemental check added after noticing the omitted verb in a note.
 # Preserve the original ten pre-labelled fragment denominator separately.
 note=value(w,0,'F4.comment')
 noteSpans=[(a,b) for i,k,a,b,_,_ in f['targets'] if i==0 and k=='F4.comment']
 notePieces=[(a,b) for a,b in zip([0]+[end for _,end in noteSpans],[start for start,_ in noteSpans]+[len(note)]) if a<b]
 check['supplementalNoteParts']=len(notePieces)
 check['supplementalNoteChanged']=[(a,b) for a,b in notePieces if note[a:b] not in value(r,0,'F4.comment')]
 check['wholeInPackage']=0
 with ZipFile(src) as orig,ZipFile(copy) as z:
  assert z.testzip() is None
  check['chartCount']=len(chart(orig))
  check['chartDataAndStylesSame']=chart(orig)==chart(z)
  check['chartPositionSame']=anchor(orig)==anchor(z)
  for n in z.namelist():
   if n.endswith('/'):continue
   raw=z.read(n)
   blobs=[n,raw.decode('utf8','ignore'),raw.decode('utf-16le','ignore')]
   if n.endswith(('.xml','.rels','.vml')):
    doc=et.fromstring(raw,parser=et.XMLParser(resolve_entities=False,no_network=True))
    blobs+=[''.join(doc.itertext())]+[str(x) for x in doc.xpath('//@*')]
   for term in terms.values():
    if any(term in norm(blob) for blob in blobs):check['wholeInPackage']+=1
 check['privacyChecked']=not (remaining or pairs or check['wholeInPackage'])
 check['retentionChecked']=not (check['supplementalNoteChanged'] or changed or fragments or check['moneyAmountOrFormulaFormatChanged']) and check['wrapRetained'] and check['hiddenRetained'] and all(check['structure'].values()) and check['chartDataAndStylesSame'] and check['chartPositionSame']
 return check
if __name__=='__main__':
 print(json.dumps(run(Path(sys.argv[1]),Path(sys.argv[2])),ensure_ascii=False,indent=1))

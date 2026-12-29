"""Reopen existing test downloads independently and compare non-target text verbatim."""
import argparse
from pathlib import Path
from batch import fixtures, receiver
from docx import Document
from io import BytesIO
from difflib import SequenceMatcher
import hashlib
import json
import re

parser=argparse.ArgumentParser()
parser.add_argument('out',type=Path)
parser.add_argument('--lease',type=Path,default=Path('docs/field-trials/desktop/machine/lease.docx'))
a=parser.parse_args()
targets = ['张三','李四','13812345678','notice42@example.net','110105199003074210','北京宏图科技有限公司','林晓梅','江州市临江区幸福路八十八号三栋二单元','HT-2024-0317']
sample=fixtures(a.lease)
report=json.loads((a.out/'result.json').read_text())
checked=receiver(a.out,sample)
for i,(name,source) in enumerate(sample.items(),1):
    ext=Path(name).suffix
    out=(a.out/f'copy-{i}{ext}').read_bytes()
    assert hashlib.sha256(source).hexdigest()==next(r['inputSha256'] for r in report['rows'] if r['number']==i)
    assert hashlib.sha256(out).hexdigest()==next(r['outputSha256'] for r in report['receiver']['copies'] if r['number']==i)
    def txt(data):
        if ext=='.docx':
            return '\n'.join(x.text for x in Document(BytesIO(data)).paragraphs)
        return data.decode('utf-8-sig')
    expected=txt(source)
    for t in targets:
        expected=expected.replace(t,'◆')
    actual=re.sub(r'<[^<>\n]+>', '◆',txt(out))
    edits=[(a,j-i,l-k) for a,i,j,k,l in SequenceMatcher(None,expected,actual,autojunk=False).get_opcodes() if a!='equal']
    checked['copies'][i-1].update(exactNonTargetText=actual==expected,alignmentEdits=len(edits),
                                  unexpectedChars=sum(e[2] for e in edits),missingChars=sum(e[1] for e in edits),
                                  expectedPositions=expected.count('◆'),maskedPositions=actual.count('◆'))
print(json.dumps(checked,indent=2))

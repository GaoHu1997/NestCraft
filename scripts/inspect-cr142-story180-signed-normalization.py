"""Inventory the namespace-qualified static normalization added by real synthetic native signed save."""
from pathlib import Path
from lxml import etree as E
import zipfile,json
ROOT=Path(__file__).resolve().parents[1];out=ROOT/'docs/Test/evidence-cr142/ole180/desktop/run-2026-12-07T20-10-36-233Z';p=out/'failed-output-b988e97c-f88d-4e9b-a169-af622505425a.docx';W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';MC='http://schemas.openxmlformats.org/markup-compatibility/2006'
with zipfile.ZipFile(p) as z:x=E.fromstring(z.read('word/document.xml'))
rows=[]
for alt in x.findall('.//{'+MC+'}AlternateContent'):
 for n in alt.iter():
  if not isinstance(n.tag,str):continue
  rows.append({'node':n.tag,'parent':n.getparent().tag if n.getparent() is not None else None,'attrs':dict(n.attrib)})
# Deduplicate only inventory rows, never product XML or validation semantics.
unique={json.dumps(r,sort_keys=True):r for r in rows};(out/'static-normalization-inventory.json').write_text(json.dumps(list(unique.values()),ensure_ascii=False,indent=2)+'\n',encoding='utf-8');print('nodes',len(unique))

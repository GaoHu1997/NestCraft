"""Generate ordinary DOCX synthetic control by removing only inert OLE object, relationship, type and bytes."""
from pathlib import Path
from lxml import etree as E
import zipfile,hashlib,json
ROOT=Path(__file__).resolve().parents[1];src=ROOT/'docs/tmp/cr142-ole-native/host.docx';out=ROOT/'docs/Test/evidence-cr142/ole180/normal-control';out.mkdir(parents=True,exist_ok=True)
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();before=sha(src)
with zipfile.ZipFile(src) as z:parts={n:z.read(n) for n in z.namelist()}
W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';x=E.fromstring(parts['word/document.xml']);objects=x.findall('.//{'+W+'}object');assert len(objects)==1
for n in objects:n.getparent().remove(n)
parts['word/document.xml']=E.tostring(x,encoding='utf-8',xml_declaration=True)
r=E.fromstring(parts['word/_rels/document.xml.rels'])
for n in list(r):
 if n.get('Type','').endswith('/oleObject'):r.remove(n)
parts['word/_rels/document.xml.rels']=E.tostring(r,encoding='utf-8',xml_declaration=True)
t=E.fromstring(parts['[Content_Types].xml'])
for n in list(t):
 if n.get('PartName')=='/word/embeddings/oleObject1.bin':t.remove(n)
parts['[Content_Types].xml']=E.tostring(t,encoding='utf-8',xml_declaration=True);del parts['word/embeddings/oleObject1.bin']
target=out/'normal-control.docx'
with zipfile.ZipFile(target,'w',zipfile.ZIP_DEFLATED) as z:
 for n,b in parts.items():z.writestr(n,b)
report={'source':str(src.relative_to(ROOT)),'sourceSha256':before,'sourceUnchanged':sha(src)==before,'output':str(target.relative_to(ROOT)),'outputSha256':sha(target),'removed':'Only OLE element, oleObject relation, matching ContentType override and CFB part; body/table retained','productionGuard':'Pending independent production-module assertion, not inferred from XML'}
(out/'fixture.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8');print(json.dumps(report,ensure_ascii=False))

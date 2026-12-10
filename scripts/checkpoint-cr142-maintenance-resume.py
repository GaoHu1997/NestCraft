"""Capture owned old maintenance run sources without changing them before candidate repair."""
from pathlib import Path
import hashlib,json,datetime
root=Path(__file__).resolve().parents[1];run=root/'docs/Test/cr142-feat045/native/2026-12-07T16-44-17-853Z';r=json.loads((run/'result.json').read_text(encoding='utf-8'));base=Path(r['base']).resolve();library=Path(r['libraryRoot']).resolve();assert base.parent==root/'docs/tmp'and base.name.startswith('cr142-f045-native-')and base in library.parents;assert r.get('finishedAt')
files=['01-claim.md','02-concept.docx','03-method.pptx','04-spreadsheet.xlsx','05-text.pdf'];rows=[]
for name in files:
 p=library/name;rows.append({'name':name,'bytes':p.stat().st_size,'sha256':hashlib.sha256(p.read_bytes()).hexdigest(),'sameAsInitialFixture':hashlib.sha256(p.read_bytes()).hexdigest()==r['fixtureHashes'][name]})
record={'at':datetime.datetime.now().astimezone().isoformat(),'scope':'read-only checkpoint of ended synthetic maintenance run; no reset of rewritten source','base':str(base),'libraryRoot':str(library),'libraryId':r['libraryId'],'priorPid':r['pid'],'failurePhase':r['fatal']['phase'],'sources':rows,'note':'01-claim.md was deliberately rewritten in failed maintenance stage, so reuse must compare against this captured version rather than original fixture'}
(run/'resume-source-checkpoint.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(record,ensure_ascii=True))

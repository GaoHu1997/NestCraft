"""CR-142范围内本地文档路径核对；不冒充全仓链接/标题锚点检查。"""
from pathlib import Path
from urllib.parse import unquote, urlsplit
import re, json, datetime
root=Path(__file__).resolve().parents[1]
paths=[]
for folder in ['PRD','LLD','DB','Plan/Story','Test','UI/文档']:
 for p in (root/'docs'/folder).glob('*CR*142*.md'): paths.append(p)
for number in [178,179,180,181]: paths.extend((root/'docs/Plan/Story').glob(f'STORY-{number}-*.md'))
paths=list(dict.fromkeys(paths)); errors=[]; checked=0
for p in paths:
 text=p.read_text(encoding='utf-8')
 for match in re.finditer(r'\[[^\]\n]*\]\(([^)]+)\)',text):
  target=match.group(1).strip().strip('<>')
  parsed=urlsplit(target)
  if parsed.scheme or target.startswith('#'):continue
  local=unquote(parsed.path)
  if not local:continue
  checked+=1
  if not (p.parent/local).exists():errors.append({'source':str(p.relative_to(root)),'line':text[:match.start()].count('\n')+1,'target':target})
record={'checkedAt':datetime.datetime.now().astimezone().isoformat(),'scope':'CR142专属md文档和STORY178至181的本地路径；不检查标题锚点，不代表全仓层级/链接通过','documents':len(paths),'links':checked,'errors':errors}
out=root/'docs/Test/evidence-cr142/doc-links-final.json';out.parent.mkdir(parents=True,exist_ok=True);out.write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(record,ensure_ascii=True));raise SystemExit(bool(errors))

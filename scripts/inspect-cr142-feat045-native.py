"""Read-only inspection of the single script-created FEAT045 smoke DB."""
import sqlite3,json,sys
from pathlib import Path
root=Path(__file__).resolve().parents[1]
result=Path(sys.argv[1]).resolve(); data=json.loads(result.read_text(encoding='utf-8'));base=Path(data['base']).resolve()
assert base.parent==root/'docs/tmp' and base.name.startswith('cr142-f045-native-')
db=base/'data/db/workbench-smoke.db';conn=sqlite3.connect(db.as_uri()+'?mode=ro',uri=True);conn.row_factory=sqlite3.Row
lib=data['libraryId'];out={'scope':'read-only SQLite mode=ro, synthetic smoke DB only','database':str(db),'libraryId':lib,'tables':{}}
for table in ['kb_card_auto_document','kb_snap_control','kb_snap_generation','kb_snap_job','kb_auto_index','kb_perf_task','kb_canonical_locator','kb_snap_member','kb_snap_chunk','kb_card','kb_card_anchor']:
 cols=[row[1]for row in conn.execute(f'PRAGMA table_info({table})')]
 if not cols:continue
 if 'libraryId' in cols:rows=conn.execute(f'SELECT * FROM {table} WHERE libraryId=?',[lib]).fetchall()
 else:rows=conn.execute(f'SELECT * FROM {table}').fetchall()
 out['tables'][table]=[dict(row)for row in rows]
conn.close()
library_root=Path(data['libraryRoot']).resolve();assert base in library_root.parents
cards_dir=library_root/'.cards';import hashlib
out['authorityFiles']=[{'relativeUri':str(p.relative_to(library_root)).replace('\\','/'),'sha256':hashlib.sha256(p.read_bytes()).hexdigest(),'bytes':p.stat().st_size,'text':p.read_text(encoding='utf-8')}for p in cards_dir.glob('*.card.md')]
p=result.parent/'sqlite-readonly.json';p.write_text(json.dumps(out,ensure_ascii=False,indent=2),encoding='utf-8');print(str(p));print(json.dumps(out['tables'].get('kb_card_auto_document'),ensure_ascii=False));print('authorityFiles=',len(out['authorityFiles']))

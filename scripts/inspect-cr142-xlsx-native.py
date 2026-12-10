"""Read valid XLSX ZIP relations and parser status from script-owned artifacts only."""
from pathlib import Path
import zipfile,json,sqlite3
root=Path(__file__).resolve().parents[1];run=root/'docs/Test/cr142-feat045/native/2026-12-07T15-45-36-321Z';r=json.loads((run/'result.json').read_text(encoding='utf-8'));base=Path(r['base']);conn=sqlite3.connect((base/'data/db/workbench-smoke.db').as_uri()+'?mode=ro',uri=True);conn.row_factory=sqlite3.Row
record={'scope':'read-only synthetic XLSX and smoke DB; no product source changes','xlsx':str(root/'docs/Test/cr142-feat045/native-fixtures/04-spreadsheet.xlsx'),'relations':{},'statusTables':{}}
with zipfile.ZipFile(record['xlsx'])as z:
 for p in ['xl/_rels/workbook.xml.rels','xl/workbook.xml','xl/worksheets/sheet1.xml']:
  record['relations'][p]=z.read(p).decode()
for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'"):
 table=row['name'];cols=[r[1]for r in conn.execute(f'PRAGMA table_info("{table}")')]
 if 'libraryId'in cols and ('warning'in cols or 'error'in cols or 'parseStatus'in cols):
  try:record['statusTables'][table]=[dict(v)for v in conn.execute(f'SELECT * FROM "{table}" WHERE libraryId=?',[r['libraryId']])]
  except sqlite3.Error:pass
conn.close();(run/'xlsx-failure-readonly.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(record,ensure_ascii=True))

"""Two-connection WAL test of exact cards SQL seam. Not a substitute for Rust/native validation."""
from pathlib import Path
import sqlite3,threading,time,json,re,hashlib,tempfile
root=Path(__file__).resolve().parents[1];src=(root/'src-tauri/src/commands/kb_cards.rs').read_text(encoding='utf-8');out=root/'docs/Test/cr142-feat045/graph-lock-diagnosis';out.mkdir(parents=True,exist_ok=True);base=Path(tempfile.mkdtemp(prefix='cr142-card-lock-',dir=root/'docs/tmp'));db=base/'matrix.db'
schema=re.search(r'fn ensure_schema\(.*?r#"(.*?)"#',src,re.S).group(1);projection='CREATE TABLE IF NOT EXISTS kb_card_file_projection(libraryId TEXT NOT NULL,cardId TEXT NOT NULL,fileHash TEXT NOT NULL,PRIMARY KEY(libraryId,cardId));'
upsert=re.search(r'fn upsert_from_file\(.*?tx.execute\("(INSERT INTO kb_card .*?)",\s*params!',src,re.S).group(1)
file=base/'c.card.md';old='---\nid: c\ntype: claim\ntitle: Old\norigin: rule\nstatus: active\nsources:\n---\n\nExact author content.\n';new=old.replace('title: Old','title: New');digest=lambda text:hashlib.sha256(text.encode()+b'\0').hexdigest();file.write_text(old,encoding='utf-8')
def conn():
 c=sqlite3.connect(db,timeout=.25,isolation_level=None);c.execute('PRAGMA foreign_keys=ON');return c
c=conn();c.execute('PRAGMA journal_mode=WAL');c.executescript(schema+projection+'CREATE TABLE IF NOT EXISTS writer_marker(n INTEGER);INSERT INTO writer_marker VALUES(0);');c.execute("INSERT INTO kb_card(libraryId,cardId,relativeUri,cardType,title,body,origin,status,assertionHash,contentHash,createdAt,updatedAt)VALUES('lib','c','.cards/c.card.md','claim','Old','Exact author content.','rule','active','a',?,1,1)",(digest(old),));c.execute('INSERT INTO kb_card_file_projection VALUES(?,?,?)',('lib','c',digest(old)));c.close()
records=[]
def reset():
 c=conn();c.execute("UPDATE kb_card SET title='Old',revision=0,contentHash=?",(digest(old),));c.execute('UPDATE kb_card_file_projection SET fileHash=?',(digest(old),));c.close();file.write_text(old,encoding='utf-8')
def run(kind,hold_ms,retry=False,reserve=False):
 reset();ready=threading.Event();writer_done=threading.Event();trace=[]
 def write():
  w=conn();w.execute('BEGIN IMMEDIATE');w.execute('UPDATE writer_marker SET n=n+1')
  if kind=='file-publish-before-projection-commit':
   file.write_text(new,encoding='utf-8');w.execute('UPDATE kb_card_file_projection SET fileHash=?',(digest(new),));w.execute("UPDATE kb_card SET title='New'")
  ready.set();time.sleep(hold_ms/1000);w.commit();w.close();writer_done.set()
 t=threading.Thread(target=write);t.start();ready.wait();reader=conn();reader.set_trace_callback(trace.append);started=time.perf_counter();before=reader.total_changes;attempts=0;error=None;unchanged=None
 try:
  if kind=='schema-noop':reader.executescript(schema+projection)
  else:
   if kind=='external-file-change':file.write_text(new,encoding='utf-8')
   while True:
    attempts+=1;text=file.read_text(encoding='utf-8');h=digest(text);unchanged=reader.execute('SELECT EXISTS(SELECT 1 FROM kb_card_file_projection WHERE libraryId=?1 AND cardId=?2 AND fileHash=?3)',('lib','c',h)).fetchone()[0]
    if unchanged:break
    try:
     reader.execute('BEGIN IMMEDIATE' if reserve else 'BEGIN DEFERRED')
     if reserve:
      latest=file.read_text(encoding='utf-8');h=digest(latest);unchanged=reader.execute('SELECT EXISTS(SELECT 1 FROM kb_card_file_projection WHERE libraryId=?1 AND cardId=?2 AND fileHash=?3)',('lib','c',h)).fetchone()[0]
      if unchanged:reader.rollback();break
     reader.execute(upsert,('lib','c','.cards/c.card.md','claim','','New','Exact author content.','','rule','active','assertion',h,2));reader.execute('INSERT INTO kb_card_file_projection VALUES(?1,?2,?3)ON CONFLICT(libraryId,cardId)DO UPDATE SET fileHash=excluded.fileHash',('lib','c',h));reader.commit();break
    except sqlite3.OperationalError as e:
     reader.rollback()
     if not retry or time.perf_counter()-started>.9:raise
     time.sleep(.025)
 except sqlite3.Error as e:error={'message':str(e),'code':getattr(e,'sqlite_errorcode',None),'name':getattr(e,'sqlite_errorname',None)}
 elapsed=(time.perf_counter()-started)*1000;changes=reader.total_changes-before;reader.close();t.join();check=conn();row=check.execute('SELECT title,revision FROM kb_card').fetchone();check.close();records.append({'case':kind,'writerHoldMs':hold_ms,'readerBusyTimeoutMs':250,'localRetry':retry,'reserveThenRecheck':reserve,'attempts':attempts,'lastUnchanged':bool(unchanged),'elapsedMs':round(elapsed,2),'error':error,'readerTotalChanges':changes,'finalCard':row,'trace':trace})
for hold in [150,350]:
 for kind in ['schema-noop','unchanged-file','external-file-change','file-publish-before-projection-commit']:run(kind,hold)
run('file-publish-before-projection-commit',350,True)
run('file-publish-before-projection-commit',350,True,True)
(out/'matrix-attempt.json').write_text(json.dumps(records,ensure_ascii=False,indent=2),encoding='utf-8')
assert all(r['error'] is None and r['readerTotalChanges']==0 for r in records if r['case']in['schema-noop','unchanged-file'])
assert any(r['error']and r['error']['name']=='SQLITE_BUSY' for r in records if r['case']=='file-publish-before-projection-commit'and not r['localRetry'])
last=records[-1];assert last['error'] is None and last['lastUnchanged']and last['readerTotalChanges']==0,'retry should re-read committed projection rather than write duplicate'
report={'scope':'exact production DDL/no-op/projection check/card UPSERT SQL copied into new SQLite WAL seam; file parsing/permission/hydration not executed and no production patch','productionSourceSha256':hashlib.sha256(src.encode()).hexdigest(),'base':str(base),'sqliteVersion':sqlite3.sqlite_version,'records':records,'conclusions':['existing ensure_schema DDL is no-op and does not request writer in these tests','unchanged authority file hash returns read-only even while writer holds lock','new authority file published before projection transaction commits can trigger redundant graph upsert; 350ms writer exceeds existing 250ms timeout','bounded local retry re-checks projection after rollback and avoids redundant write; requires production regression and authority/security review']};(out/'result.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps([{k:v for k,v in r.items()if k!='trace'}for r in records],ensure_ascii=True))

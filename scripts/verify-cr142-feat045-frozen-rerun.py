"""Refresh only owned production card files in the already reviewed frozen host."""
from pathlib import Path
import hashlib,json,shutil,subprocess,os,datetime
root=Path(__file__).resolve().parents[1]; evidence=root/'docs/Test/cr142-feat045'
record=json.loads((evidence/'rust-frozen-host.json').read_text(encoding='utf-8'));lab=Path(record['lab'])
assert lab.parent==root/'docs/tmp' and lab.name.startswith('cr142-feat045-host-')
stamp=datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
for name in ['rust-frozen-host.json','rust-frozen-host.log']:
 if (evidence/name).exists():shutil.copy2(evidence/name,evidence/(name.replace('.', '-history-'+stamp+'.',1)))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
for name in ['kb_cards.rs','kb_cards_cr142_tests.rs']:
 shutil.copy2(root/'src-tauri/src/commands'/name,lab/'src/commands'/name)
for row in record['hashes']:
 row['production']=sha(root/'src-tauri'/row['path']);row['frozen']=sha(lab/row['path']);assert row['production']==row['frozen'],row
record.pop('exitCode',None);record.pop('completedAt',None);record.pop('productionStillEqual',None)
record['createdAt']=datetime.datetime.now().astimezone().isoformat();record['round']='corrected production rerun; same frozen host'
(evidence/'rust-frozen-host.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf-8')
env=os.environ.copy();env['NESTCRAFT_TEST_MANIFEST']='1'
print('Running corrected production card files:',json.dumps(record['hashes'],ensure_ascii=False),flush=True)
with (evidence/'rust-frozen-host.log').open('w',encoding='utf-8')as log:result=subprocess.run(record['command'],cwd=root,env=env,stdout=log,stderr=log)
record['exitCode']=result.returncode;record['completedAt']=datetime.datetime.now().astimezone().isoformat();record['productionStillEqual']=[{'path':r['path'],'equal':sha(root/'src-tauri'/r['path'])==r['production']}for r in record['hashes']]
(evidence/'rust-frozen-host.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf-8')
print('test exit:',result.returncode,flush=True);raise SystemExit(result.returncode)

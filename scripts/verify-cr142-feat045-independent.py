from pathlib import Path
import json,shutil,subprocess,os,datetime,hashlib
root=Path(__file__).resolve().parents[1];evidence=root/'docs/Test/cr142-feat045';record=json.loads((evidence/'rust-frozen-host.json').read_text(encoding='utf-8'));lab=Path(record['lab']);target=root/'docs/tmp/cr142-cards-target';source=root/'src-tauri/target';stamp=datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
assert lab.parent==root/'docs/tmp' and target==root/'docs/tmp/cr142-cards-target'
for name in ['rust-frozen-host.json','rust-frozen-host.log']:
 if(evidence/name).exists():shutil.copy2(evidence/name,evidence/(name.replace('.', '-history-'+stamp+'.',1)))
entries=[];total=0
for dirname in ['deps','.fingerprint','build']:
 folder=source/'debug'/dirname
 for child in folder.iterdir():
  if child.name.startswith(('agent_workbench','agent-workbench','libagent_workbench')) or child.name=='.cargo-lock':continue
  size=sum(p.stat().st_size for p in child.rglob('*')if p.is_file())if child.is_dir()else child.stat().st_size
  entries.append((child,target/'debug'/dirname/child.name));total+=size
print('cache bytes:',total,'entries:',len(entries),flush=True)
assert total<180*1024**3,'cache budget exceeded'
for src,dst in entries:
 dst.parent.mkdir(parents=True,exist_ok=True)
 try:
  if src.is_dir():shutil.copytree(src,dst,dirs_exist_ok=True,copy_function=shutil.copy2)
  elif not dst.exists()or dst.stat().st_size!=src.stat().st_size:shutil.copy2(src,dst)
 except FileNotFoundError:pass
if(source/'CACHEDIR.TAG').exists():shutil.copy2(source/'CACHEDIR.TAG',target/'CACHEDIR.TAG')
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
for name in ['kb_cards.rs','kb_cards_cr142_tests.rs']:shutil.copy2(root/'src-tauri/src/commands'/name,lab/'src/commands'/name)
for row in record['hashes']:
 row['production']=sha(root/'src-tauri'/row['path']);row['frozen']=sha(lab/row['path']);assert row['production']==row['frozen']
record['command'][record['command'].index('--target-dir')+1]=str(target)
for key in ['exitCode','completedAt','productionStillEqual']:record.pop(key,None)
record.update(createdAt=datetime.datetime.now().astimezone().isoformat(),round='corrected production independent target',cacheBytes=total,cacheEntries=len(entries),cacheCopy='physical copies, excluded project outputs and incremental, no shared lock')
(evidence/'rust-frozen-host.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf-8')
print('running independent target',target,flush=True)
env=os.environ.copy();env['NESTCRAFT_TEST_MANIFEST']='1'
with(evidence/'rust-frozen-host.log').open('w',encoding='utf-8')as log:result=subprocess.run(record['command'],cwd=root,env=env,stdout=log,stderr=log)
record.update(exitCode=result.returncode,completedAt=datetime.datetime.now().astimezone().isoformat(),productionStillEqual=[{'path':r['path'],'equal':sha(root/'src-tauri'/r['path'])==r['production']}for r in record['hashes']]);(evidence/'rust-frozen-host.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf-8');print('exit:',result.returncode,flush=True);raise SystemExit(result.returncode)

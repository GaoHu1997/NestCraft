"""STORY-179 frozen-host regression; never patches unrelated production files."""
from pathlib import Path
import hashlib,json,shutil,subprocess,os,re,datetime
root=Path(__file__).resolve().parents[1]
source=root/'src-tauri'
stamp=datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
lab=root/'docs/tmp'/('cr142-feat045-host-'+stamp)
evidence=root/'docs/Test/cr142-feat045'
evidence.mkdir(parents=True,exist_ok=True)
lab.mkdir(parents=True)
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
copy_dirs=['src','tests','managed-runner-release','icons','seed','capabilities','semantic','third-party']
for name in copy_dirs:
 if (source/name).is_dir():shutil.copytree(source/name,lab/name)
for name in ['Cargo.toml','Cargo.lock','build.rs','tauri.conf.json']:
 shutil.copy2(source/name,lab/name)
# Minimal frontend embed resource is not exercised by these unit tests.
(lab/'dist').mkdir(exist_ok=True)
(lab/'dist/index.html').write_text('<!doctype html><title>isolated card unit tests</title>',encoding='utf-8')
paths=['src/commands/kb_cards.rs','src/commands/kb_cards_cr142_tests.rs','src/commands/kb_snapshot.rs','src/commands/kb_tantivy.rs','src/commands/kb_index.rs']
hashes=[{'path':p,'production':sha(source/p),'frozen':sha(lab/p)}for p in paths]
assert all(r['production']==r['frozen']for r in hashes)
patches=[]
# Concurrent FEAT025 may have already supplied its validator. If still absent,
# only the isolated unreachable host helper is replaced with fail-closed Err.
cli=lab/'src/commands/cli_ssh_approval.rs'
ai=lab/'src/commands/ai_tools.rs'
if 'super::ai_tools::validate_cli_ssh_approval(' in cli.read_text(encoding='utf-8') and not re.search(r'fn\s+validate_cli_ssh_approval\s*\(',ai.read_text(encoding='utf-8')):
 before=cli.read_text(encoding='utf-8')
 after=before.replace('super::ai_tools::validate_cli_ssh_approval(&authority.context, &args)?','Result::<(String,String),String>::Err("ISOLATED_HOST_DISABLED: unrelated SSH approval excluded".to_string())?')
 cli.write_text(after,encoding='utf-8');patches.append({'path':'src/commands/cli_ssh_approval.rs','change':'missing unrelated validator replaced by fail-closed typed Err; no approval tests run'})
chat=lab/'src/commands/chat.rs'
before=chat.read_text(encoding='utf-8')
after=re.sub(r'(StreamFailure::new\("[^"\n]*")\.into\(\)',r'\1.to_string()',before)
if after!=before:
 chat.write_text(after,encoding='utf-8');patches.append({'path':'src/commands/chat.rs','change':'String type disambiguation only: StreamFailure::new(literal.into()) -> literal.to_string()'})
manifest=lab/'Cargo.toml';before=manifest.read_text(encoding='utf-8');after=before.replace('crate-type = ["staticlib", "cdylib", "rlib"]','crate-type = ["rlib"]')
if after!=before:manifest.write_text(after,encoding='utf-8');patches.append({'path':'Cargo.toml','change':'temporary unit-test host emits rlib only, no staticlib/cdylib'})
for row in hashes:assert sha(lab/row['path'])==row['production']
record={'createdAt':datetime.datetime.now().astimezone().isoformat(),'lab':str(lab),'hashes':hashes,'hostPatches':patches,'scope':'only commands::knowledge::cards:: production tests; no SSH/chat/approval conclusions','command':['cargo','test','--locked','--offline','--manifest-path',str(manifest),'--target-dir',str(source/'target'),'--lib','commands::knowledge::cards::','--','--test-threads=1','--nocapture']}
(evidence/'rust-frozen-host.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf-8')
# Save reviewable temporary host diff before the build.
with (evidence/'rust-host-diff.log').open('w',encoding='utf-8')as log:
 for patch in patches:
  subprocess.run(['git','diff','--no-index','--',str(source/patch['path']),str(lab/patch['path'])],stdout=log,stderr=log,cwd=root)
env=os.environ.copy();env['NESTCRAFT_TEST_MANIFEST']='1'
print(json.dumps({'lab':str(lab),'command':record['command'],'hashes':hashes,'patches':patches},ensure_ascii=False),flush=True)
with (evidence/'rust-frozen-host.log').open('w',encoding='utf-8')as log:
 result=subprocess.run(record['command'],cwd=root,env=env,stdout=log,stderr=log)
record['exitCode']=result.returncode
record['completedAt']=datetime.datetime.now().astimezone().isoformat()
record['productionStillEqual']=[{'path':r['path'],'equal':sha(source/r['path'])==r['production']}for r in hashes]
(evidence/'rust-frozen-host.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf-8')
print('test exit:',result.returncode,'log:',evidence/'rust-frozen-host.log',flush=True)
raise SystemExit(result.returncode)

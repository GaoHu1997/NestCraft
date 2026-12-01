from pathlib import Path
import re,subprocess,json,hashlib
root=Path(__file__).resolve().parents[1];host=root/'docs/tmp/cr120-test-host';host.mkdir(parents=True,exist_ok=True)
(host/'Cargo.toml').write_text('[package]\nname="cr120-test-host"\nversion="0.1.0"\nedition="2024"\n[lib]\npath="lib.rs"\n[dependencies]\nserde={version="1",features=["derive"]}\nserde_json="1"\nsha2="0.10"\nregex="1"\nuuid={version="1",features=["v4"]}\nureq={version="2",features=["json"]}\n',encoding='utf-8')
source=(root/'src-tauri/src/commands/model_probe.rs').read_text(encoding='utf-8')
def function(name):
 start=re.search(r'(?m)^(?:pub )?fn '+name+r'\(',source).start()
 next=re.search(r'(?m)^(?:pub )?fn |^// -{5}|^#\[derive|^struct |^enum ',source[start+1:])
 return source[start:start+1+next.start()].strip()
helpers='\n\n'.join(function(n) for n in ['redact','apply_auth','build_body','normalize_model_name','family_of','random_num','text_of_non_stream'])
lib='use serde_json::{json,Value};\nuse std::time::Duration;\nstruct Target{url:String,protocol:String,key:String,extra_headers:Vec<(String,String)>}\nstruct JsonResponse{status:u16,body:Value,headers:Vec<(String,String)>,ttfb_ms:u64}\n#[derive(Debug)] enum Status{Na}\nstruct ProbeOutcome{status:Status,ms:u64,note:String}\n'+helpers+'\n#[path="'+(root/'src-tauri/src/commands/model_probe/fingerprint/mod.rs').as_posix()+'"]\nmod fingerprint;\n'
(host/'lib.rs').write_text(lib,encoding='utf-8')
result=subprocess.run(['cargo','test','--offline','--manifest-path',str(host/'Cargo.toml'),'--target-dir',str(root/'docs/tmp/cr120-test-target'),'--','--test-threads=1'],cwd=root,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,timeout=240)
(root/'docs/Test/cr120-isolated-tests.log').write_bytes(result.stdout)
print(result.stdout.decode(errors='replace')[-2000:])
(root/'docs/Test/cr120-isolated-test-result.json').write_text(json.dumps({'exitCode':result.returncode,'kind':'same production fingerprint module, parent helpers extracted verbatim; no Tauri host/DB integration','moduleSha256':hashlib.sha256((root/'src-tauri/src/commands/model_probe/fingerprint/mod.rs').read_bytes()).hexdigest()},ensure_ascii=False,indent=2),encoding='utf-8')
raise SystemExit(result.returncode)

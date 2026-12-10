"""记录实际主库定向测试退出与输入，不把局部结果扩大为整仓验收。"""
from pathlib import Path
import hashlib,json,re,datetime,shutil
r=Path(__file__).resolve().parents[1]
out=r/'docs/Test/evidence-cr142/native-round1d'
exe=r/'src-tauri/target/debug/deps/agent_workbench_lib-60f737e381dd8a8a.exe'
logs=[('cards','docs/tmp/cr142-native-round1d-cards-tests.log',35),('registration','docs/tmp/cr142-native-round1d-registration-tests.log',6),('namespace','docs/tmp/cr142-native-round1d-namespace-tests.log',2),('ownership_cleanup','docs/tmp/cr142-native-round1d-entity-cleanup-tests.log',1),('direct_namespace','docs/tmp/cr142-native-round1d-direct-namespace-tests.log',1),('registration_cleanup','docs/Test/evidence-cr142/native-round1d/registration-directory-rollback.log',1)]
rows=[]
for name,rel,count in logs:
 p=r/rel;text=p.read_text(encoding='utf-8-sig')
 match=re.search(r'test result: ok\. (\d+) passed; (\d+) failed; (\d+) ignored;.*finished in ([\d.]+)s',text)
 assert match and tuple(map(int,match.groups()[:3]))==(count,0,0),(name,match.groups()if match else 'missing result')
 dest=out/(name+'-main-tests.log')
 if dest!=p:shutil.copy2(p,dest)
 rows.append({'scope':name,'passed':count,'failed':0,'ignored':0,'seconds':float(match.group(4)),'log':str(dest.relative_to(r)).replace('\\','/'),'logSha256':hashlib.sha256(dest.read_bytes()).hexdigest()})
record={'at':datetime.datetime.now().astimezone().isoformat(),'object':'actual main-worktree Rust lib test executable, no frozen-host chat patch','testExecutable':str(exe),'testExecutableSha256':hashlib.sha256(exe.read_bytes()).hexdigest(),'compiledInputs':'docs/Test/evidence-cr142/native-round1d/source-build-input.json','candidate':'docs/Test/evidence-cr142/native-round1d/candidate.json','results':rows,'limitation':'Separate exact filters, not all workspace tests or native UI acceptance; source changes after capture are not proved by this executable.'}
(out/'main-test-results.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps({'record':str(out/'main-test-results.json'),'scopes':[(row['scope'],row['passed'])for row in rows]},ensure_ascii=False))

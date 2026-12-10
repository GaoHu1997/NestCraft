"""Standalone compile of the exact production SessionView and its field test, not a mock schema."""
from pathlib import Path
import json,subprocess
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'docs/tmp/cr142-ole-session-field';OUT.mkdir(parents=True,exist_ok=True)
s=(ROOT/'src-tauri/src/commands/kb_onlyoffice.rs').read_text(encoding='utf-8');view=s[s.index('#[derive(Clone, Serialize)]',s.index('pub async fn kb_onlyoffice_control')):s.index('struct Session {')]
p=OUT/'harness.rs';p.write_text('use serde::Serialize;\n'+view+f'\n#[path="{(ROOT/"src-tauri/src/commands/kb_onlyoffice_session_view_tests.rs").as_posix()}"] mod tests;\n',encoding='utf-8')
deps=ROOT/'src-tauri/target/debug/deps';args=['rustc','--edition=2021','--test',str(p),'-L',f'dependency={deps}','-o',str(OUT/'tests.exe')]
for n in ['serde','serde_json']:lib=max(deps.glob('lib'+n+'-*.rlib'),key=lambda p:p.stat().st_mtime);args+=['--extern',f'{n}={lib}']
r=subprocess.run(args,cwd=ROOT,capture_output=True);(OUT/'build.log').write_bytes(r.stdout+r.stderr);print((r.stdout+r.stderr).decode('utf-8','replace'))
if r.returncode:raise SystemExit(r.returncode)
r=subprocess.run([str(OUT/'tests.exe'),'--nocapture'],cwd=ROOT,capture_output=True);(OUT/'test.log').write_bytes(r.stdout+r.stderr);print((r.stdout+r.stderr).decode('utf-8','replace'));raise SystemExit(r.returncode)

"""Compile isolated visual red test using the already-read production harness source and externs."""
from pathlib import Path
import json,subprocess,os
ROOT=Path(__file__).resolve().parents[1];BASE=ROOT/'docs/tmp/cr142-ole-harness';OUT=ROOT/'docs/tmp/cr142-ole-visual-probe';p=OUT/'visual-red-harness.rs'
s=(BASE/'harness.rs').read_text(encoding='utf-8');at=s.index('mod embedded_tests;')+len('mod embedded_tests;');s=s[:at]+f'\n#[path="{(ROOT/"src-tauri/src/commands/kb_office_ole_visual_tests.rs").as_posix()}"] mod visual_tests;'+s[at:];p.write_text(s,encoding='utf-8')
args=json.loads((BASE/'build.json').read_text(encoding='utf-8'))['command'];args[args.index('--test')+1]=str(p);exe=OUT/'visual-red.exe';args[args.index('-o')+1]=str(exe)
r=subprocess.run(args,cwd=ROOT,capture_output=True,env={**os.environ,'CR142_VISUAL_ROOT':str(ROOT)});(OUT/'visual-red-build.log').write_bytes(r.stdout+r.stderr)
if r.returncode:print((r.stdout+r.stderr).decode('utf-8','replace'));raise SystemExit(r.returncode)
r=subprocess.run([str(exe),'cr142_visual_','--ignored','--nocapture'],cwd=ROOT,capture_output=True,env={**os.environ,'CR142_VISUAL_ROOT':str(ROOT)});(ROOT/'docs/Test/evidence-cr142/ole180/visual-probe/production-visual-red.log').write_bytes(r.stdout+r.stderr);print((r.stdout+r.stderr).decode('utf-8','replace'));raise SystemExit(r.returncode)

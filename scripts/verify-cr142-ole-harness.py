"""Compile a targeted harness from exact production guard functions, not replacements.
Only cancellation/copy I/O is adapted to standalone execution; no DB, GUI or kernel is mocked as passing.
"""
from pathlib import Path
import subprocess, hashlib, json
ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'docs/tmp/cr142-ole-harness'; OUT.mkdir(parents=True,exist_ok=True)
src=ROOT/'src-tauri/src/commands'; preview=(src/'kb_preview.rs').read_text(encoding='utf-8')
functions=preview[preview.index('fn le16('):preview.index('/// All local files share')]
zip_name=preview[preview.index('fn zip_name<'):preview.index('#[tauri::command]',preview.index('fn zip_name<'))]
mods='\n'.join(f'#[path="{(src/file).as_posix()}"] {visibility}mod {name};' for name,file,visibility in [('openxml_parts','kb_openxml_parts.rs',''),('chart_links','kb_office_chart_links.rs','pub(crate) '),('embedded_tests','kb_openxml_embedded_tests.rs','')])
harness='''#![allow(dead_code,unused_imports)]
mod onlyoffice { pub mod open_task {
pub fn checkpoint()->Result<(),String>{Ok(())}
pub fn copy_checked<R:std::io::Read,W:std::io::Write>(r:&mut R,w:&mut W)->Result<u64,String>{std::io::copy(r,w).map_err(|e|e.to_string())}
}}
mod preview {
use std::{fs::File,io::{Read,Seek,SeekFrom},path::Path,collections::{HashMap,HashSet}};
'''+mods+'\n'+functions+zip_name+'\n}\n'
path=OUT/'harness.rs';path.write_text(harness,encoding='utf-8')
deps=ROOT/'src-tauri/target/debug/deps'
args=['rustc','--edition=2021','--test',str(path),'-L',f'dependency={deps}','-o',str(OUT/'ole-tests.exe')]
for dep in ['zip','cfb','quick_xml','sha2','serde_json','uuid']:
    libs=sorted(deps.glob(f'lib{dep}-*.rlib'),key=lambda p:p.stat().st_mtime,reverse=True)
    wanted={'zip':'zip-2.','quick_xml':'quick-xml-0.38.4','cfb':'cfb-0.14.0'}.get(dep)
    if wanted: libs=[p for p in libs if wanted in (deps/(p.name[3:-5]+'.d')).read_text(encoding='utf-8',errors='replace')]
    args+=['--extern',f'{dep}={libs[0]}']
report={'command':args,'sourceHashes':{str(p.relative_to(ROOT)):hashlib.sha256(p.read_bytes()).hexdigest() for p in [src/'kb_preview.rs',src/'kb_openxml_parts.rs',src/'kb_office_chart_links.rs',src/'kb_openxml_embedded_tests.rs',src/'kb_office_ole.rs'] if p.exists()}}
result=subprocess.run(args,cwd=ROOT,capture_output=True)
(OUT/'build.log').write_bytes(result.stdout+result.stderr)
report['exitCode']=result.returncode;(OUT/'build.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
print((result.stdout+result.stderr).decode('utf-8','replace'));raise SystemExit(result.returncode)

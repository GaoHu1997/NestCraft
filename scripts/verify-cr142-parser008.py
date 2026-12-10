"""Exact production parser + original pure chunker slice; no parser/chunker stand-ins."""
from pathlib import Path
import hashlib,json,subprocess,sys,datetime
r=Path(__file__).resolve().parents[1];out=r/'docs/Test/evidence-cr142/parser008';out.mkdir(parents=True,exist_ok=True);lab=r/'docs/tmp/cr142-parser008';lab.mkdir(parents=True,exist_ok=True)
label=sys.argv[1] if len(sys.argv)>1 else 'red'
src=r/'src-tauri/src/commands';idx=(src/'kb_index.rs').read_text(encoding='utf-8');chunk=idx[idx.index('/// 字节区间 `[start,end)`'):idx.index('/// metadata-only 兜底块')]
harness='#![allow(dead_code,unused_imports)]\nmod commands { pub mod kb_index { const CHUNK_TARGET_BYTES:usize=2048;const CHUNK_HARD_CAP_BYTES:usize=4096;\n'+chunk+'\n}\n#[path="'+(src/'kb_parser.rs').as_posix()+'"] pub mod parser; }\n#[test] fn cr142_existing_openpyxl_fixture_public_parse() {let path=std::path::Path::new("'+(r/'docs/Test/cr142-feat045/native-fixtures/04-spreadsheet.xlsx').as_posix()+'");let p=commands::parser::parse(&mut std::fs::File::open(path).unwrap(),"04-spreadsheet.xlsx",&std::sync::atomic::AtomicBool::new(false)).unwrap();assert_eq!(p.coverage,"text_ready","{}",p.warning);assert!(p.blocks.iter().any(|b|b.text.contains("数据卡片是指保留原始单元格来源")));assert_eq!(p.blocks[0].locator["cellRange"],"A1");}\n'
p=lab/'harness.rs';p.write_text(harness,encoding='utf-8');deps=r/'src-tauri/target/debug/deps';args=['rustc','--edition=2021','--test',str(p),'-L',f'dependency={deps}','-o',str(lab/f'parser-{label}.exe')]
for name in ['serde_json','quick_xml','zip','pdf_extract','lopdf','uuid']:
 libs=sorted(deps.glob(f'lib{name}-*.rlib'),key=lambda p:p.stat().st_mtime,reverse=True)
 wanted={'zip':'zip-2.','quick_xml':'quick-xml-0.38.4','lopdf':'lopdf-0.42.'}.get(name)
 if wanted:libs=[p for p in libs if (deps/(p.name[3:-5]+'.d')).exists() and wanted in (deps/(p.name[3:-5]+'.d')).read_text(encoding='utf-8',errors='replace')]
 if not libs:raise SystemExit('missing rlib '+name)
 args+=['--extern',f'{name}={libs[0]}']
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
record={'at':datetime.datetime.now().astimezone().isoformat(),'command':args,'sources':{str(p.relative_to(r)):sha(p)for p in [src/'kb_parser.rs',src/'kb_parser_tests.rs',src/'kb_index.rs']},'fixtureSha256':sha(r/'docs/Test/cr142-feat045/native-fixtures/04-spreadsheet.xlsx'),'scope':'production parser complete module/tests plus exact pure chunker slice; no DB/Tauri/publication inference'}
build=subprocess.run(args,cwd=r,capture_output=True);(out/f'{label}-build.log').write_bytes(build.stdout+build.stderr);record['buildExit']=build.returncode
if build.returncode==0:
 result=subprocess.run([str(lab/f'parser-{label}.exe'),'--test-threads=1','--nocapture'],cwd=r,capture_output=True);log=result.stdout+result.stderr;(out/f'{label}-tests.log').write_bytes(log);record['testExit']=result.returncode;record['verdicts']=[s for s in log.decode('utf-8','replace').splitlines()if s.startswith(('running ','test result:'))];record['exeSha256']=sha(lab/f'parser-{label}.exe')
else:print((build.stdout+build.stderr).decode('utf-8','replace'))
(out/f'{label}.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(record,ensure_ascii=False));raise SystemExit(record.get('testExit',build.returncode))

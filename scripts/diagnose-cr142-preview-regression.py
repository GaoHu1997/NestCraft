"""Read exact existing guard test bodies/helpers and run diagnostic against production slices."""
from pathlib import Path
import json,subprocess
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'docs/tmp/cr142-preview-regression';OUT.mkdir(parents=True,exist_ok=True);src=(ROOT/'src-tauri/src/commands/kb_preview.rs').read_text(encoding='utf-8')
zipfn=src[src.index('    fn stored_zip('):src.index('    #[test]',src.index('    fn stored_zip('))]
module='''mod regression {
use super::*;
'''+zipfn+'''
#[test] fn actual_existing_contracts(){
let mut types=openxml_parts::ContentTypes::default();types.record("Default Extension=\\"bin\\" ContentType=\\"application/vnd.openxmlformats-officedocument.oleObject\\"").unwrap();let names=HashSet::from(["word/document.xml".to_string(),"word/embeddings/object.bin".to_string()]);eprintln!("TYPES_ONLY={:?}",types.validate(&names,&HashSet::new()));
let mut tmp=openxml_parts::EmbeddedTemp::new().unwrap();let bytes=stored_zip(&[("[Content_Types].xml",b"<Types/>"),("_rels/.rels",b"<Relationships/>"),("word/document.xml",b"<document/>"),("word/embeddings/oleObject1.bin",b"unsafe")]);std::io::Write::write_all(tmp.file(),&bytes).unwrap();let result=check_office(tmp.file(),"docx");eprintln!("FULL_PACKAGE={:?}",result);assert!(result.is_err());
}
}
'''
adapter='''\nstruct Fixture{root:std::path::PathBuf}\nimpl Fixture{fn new()->Self{let root=std::env::temp_dir().join(format!("nestcraft-preview-regression-{}",uuid::Uuid::new_v4()));std::fs::create_dir(&root).unwrap();Self{root}}}\nimpl Drop for Fixture{fn drop(&mut self){let _=std::fs::remove_dir_all(&self.root);}}\nuse std::fs;\n'''
selected=''
for name in ['unused_ole_default_is_inert_but_real_binary_parts_stay_restricted','bug022_restricted_errors_identify_the_actual_part']:
 at=src.index('    fn '+name+'(');end=src.find('    #[test]',at)
 if end<0:end=src.index('\n}',at)
 selected+='\n#[test]\n'+src[at:end]
module=module[:-2]+adapter+selected+'\n}\n'
h=(ROOT/'docs/tmp/cr142-ole-harness/harness.rs').read_text(encoding='utf-8');at=h.index('mod embedded_tests;')+len('mod embedded_tests;');h=h[:at]+module+h[at:];p=OUT/'harness.rs';p.write_text(h,encoding='utf-8');args=json.loads((ROOT/'docs/tmp/cr142-ole-harness/build.json').read_text(encoding='utf-8'))['command'];args[args.index('--test')+1]=str(p);exe=OUT/'tests.exe';args[args.index('-o')+1]=str(exe);r=subprocess.run(args,cwd=ROOT,capture_output=True);(OUT/'build.log').write_bytes(r.stdout+r.stderr)
if r.returncode:print((r.stdout+r.stderr).decode('utf-8','replace'));raise SystemExit(r.returncode)
r=subprocess.run([str(exe),'regression::','--nocapture'],cwd=ROOT,capture_output=True);(OUT/'diagnostic.log').write_bytes(r.stdout+b'\n'+r.stderr);print((r.stdout+r.stderr).decode('utf-8','replace'));raise SystemExit(r.returncode)

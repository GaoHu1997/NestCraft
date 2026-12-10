"""Build proposed Word visual changes in isolated copies while production sources remain frozen."""
from pathlib import Path
import json,subprocess,os,hashlib
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'docs/tmp/cr142-ole-visual-probe/shadow';OUT.mkdir(parents=True,exist_ok=True);src=ROOT/'src-tauri/src/commands'
s=(src/'kb_office_ole.rs').read_text(encoding='utf-8');before=hashlib.sha256((src/'kb_office_ole.rs').read_bytes()).hexdigest()
s=s.replace('const LABEL: &str = "嵌入式对象 · 暂不支持预览";','const LABEL: &str = "嵌入式对象 · 暂不支持预览";\nconst DETAIL: &str = "原件中的对象已保留；可下载原件后用本机 Office 打开。";')
s=s.replace('    dependencies: Vec<Dependency>,','    dependencies: Vec<Dependency>,\n    word_extent: Option<[u64;2]>,',1).replace('            let (kind, node, placeholder)','            let mut word_extent=None;\n            let (kind, node, placeholder)',1)
a=s.index('                (Kind::Word,node,format!(');b=s.index('\n            } else if source.starts_with("ppt/")',a)
s=s[:a]+'''                let extent=word_placeholder_extent(&xml,node)?;
                word_extent=Some(extent);
                (Kind::Word,node,word_placeholder(&marker,bookmark_id,extent).into_bytes())
'''+s[b:]
s=s.replace('                dependencies,\n','                dependencies,\n                word_extent,\n',1).replace('                if child_text(bytes, xml, &span)? != LABEL {\n                    return Err(CONFLICT.into());\n                }','                validate_word_placeholder(bytes,xml,&span,object.word_extent.ok_or(CONFLICT)?)?;',1)
s=s.replace('fn id(node:',(ROOT/'docs/tmp/cr142-ole-visual-functions.txt').read_text(encoding='utf-8')+'fn id(node:',1)
s+='\n'+(ROOT/'docs/tmp/cr142-ole-visual-unit-tests.txt').read_text(encoding='utf-8')
(OUT/'kb_office_ole.rs').write_text(s,encoding='utf-8')
chart=(src/'kb_office_chart_links.rs').read_text(encoding='utf-8').replace('#[path = "kb_office_ole.rs"]',f'#[path = "{(OUT/"kb_office_ole.rs").as_posix()}"]');(OUT/'kb_office_chart_links.rs').write_text(chart,encoding='utf-8')
embedded=(src/'kb_openxml_embedded_tests.rs').read_text(encoding='utf-8').replace('#[path = "kb_office_ole_tests.rs"]',f'#[path = "{(src/"kb_office_ole_tests.rs").as_posix()}"]').replace('.replace("before","edited body")','.replace(">before<",">edited body<")');(OUT/'kb_openxml_embedded_tests.rs').write_text(embedded,encoding='utf-8')
h=(ROOT/'docs/tmp/cr142-ole-harness/harness.rs').read_text(encoding='utf-8').replace((src/'kb_office_chart_links.rs').as_posix(),(OUT/'kb_office_chart_links.rs').as_posix()).replace((src/'kb_openxml_embedded_tests.rs').as_posix(),(OUT/'kb_openxml_embedded_tests.rs').as_posix());at=h.index('mod embedded_tests;')+len('mod embedded_tests;');h=h[:at]+f'\n#[path="{(src/"kb_office_ole_visual_tests.rs").as_posix()}"] mod visual_tests;'+h[at:];(OUT/'harness.rs').write_text(h,encoding='utf-8')
args=json.loads((ROOT/'docs/tmp/cr142-ole-harness/build.json').read_text(encoding='utf-8'))['command'];args[args.index('--test')+1]=str(OUT/'harness.rs');args[args.index('-o')+1]=str(OUT/'tests.exe')
r=subprocess.run(args,cwd=ROOT,capture_output=True);(OUT/'build.log').write_bytes(r.stdout+r.stderr);print((r.stdout+r.stderr).decode('utf-8','replace'));assert hashlib.sha256((src/'kb_office_ole.rs').read_bytes()).hexdigest()==before
if r.returncode:raise SystemExit(r.returncode)
for label,extra in [('ordinary',[]),('native-visual',['cr142_visual_','--ignored'])]:
 r=subprocess.run([str(OUT/'tests.exe'),*extra,'--test-threads=1','--nocapture'],cwd=ROOT,capture_output=True,env={**os.environ,'CR142_VISUAL_ROOT':str(ROOT)});(OUT/(label+'.log')).write_bytes(r.stdout+r.stderr);print((r.stdout+r.stderr).decode('utf-8','replace'))
print('PRODUCTION_UNCHANGED',hashlib.sha256((src/'kb_office_ole.rs').read_bytes()).hexdigest()==before)

"""Freeze CR142 native candidate; compare critical source hashes before/after build."""
from pathlib import Path
import datetime,json,hashlib,shutil,sys
root=Path(__file__).resolve().parents[1]
round_id=sys.argv[2] if len(sys.argv)>2 else 'native-round1'
assert round_id.startswith('native-round') and round_id.replace('-','').isalnum()
out=root/'docs/Test/evidence-cr142'/round_id;out.mkdir(parents=True,exist_ok=True)
files=['src-tauri/src/lib.rs','src-tauri/src/main.rs','src-tauri/Cargo.toml','src-tauri/Cargo.lock','src-tauri/tauri.conf.json','src-tauri/src/commands/kb_cards.rs','src-tauri/src/commands/kb_cards_cr142_tests.rs','src-tauri/src/commands/kb_cards_cr142_lock_tests.rs','src-tauri/src/commands/kb_cards_cr142_rule_tests.rs','src-tauri/src/commands/kb_preview.rs','src-tauri/src/commands/kb_openxml_parts.rs','src-tauri/src/commands/kb_office_chart_links.rs','src-tauri/src/commands/kb_office_ole.rs','src-tauri/src/commands/kb_onlyoffice.rs','src-tauri/src/commands/kb_onlyoffice_session_view_tests.rs','src-tauri/src/commands/kb_openxml_embedded_tests.rs','src-tauri/src/commands/kb_office_ole_tests.rs','src-tauri/src/commands/kb_parser.rs','src-tauri/src/commands/kb_parser_tests.rs','src-tauri/src/commands/kb_snapshot.rs','src-tauri/src/commands/kb_live_directory.rs','src-tauri/src/commands/knowledge_files.rs','src-tauri/src/commands/kb_performance.rs','src-tauri/src/commands/kb_tantivy.rs','src-tauri/src/commands/kb_tantivy_registration_tests.rs','src/modules/knowledge/markdownInputRules.ts','src/modules/knowledge/MarkdownInlineEditor.tsx','src/modules/knowledge/DocumentOpenWait.tsx','src/modules/knowledge/OnlyOfficeDocument.tsx','src/modules/knowledge/PagedDocumentPreview.tsx','src/modules/knowledge/Reader.tsx','src/modules/knowledge/CardGraph.tsx','src/modules/knowledge/card-graph.css','src/modules/knowledge/knowledge-workbench.css','src/modules/knowledge/document-preview.css','src/api/knowledge-cards.ts','package.json','package-lock.json']
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
current={p:sha(root/p)for p in files}
mode=sys.argv[1] if len(sys.argv)>1 else 'begin'
if mode=='begin':
 record={'at':datetime.datetime.now().astimezone().isoformat(),'kind':'critical source capture while compile running; owned source writers frozen' if round_id=='native-round1' else 'critical source capture before build start; owned source writers frozen','sources':current}
 (out/'source-build-input.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf-8');print('critical source hashes captured')
elif mode=='freeze':
 before=json.loads((out/'source-build-input.json').read_text(encoding='utf-8'))
 assert before['sources']==current,'critical source changed during build; candidate cannot be attributed automatically'
 candidate=root/'src-tauri/target/debug/agent-workbench.exe'; dest=out/'NestCraft-CR142-native.exe'
 assert not dest.exists(),'never overwrite frozen candidate'
 shutil.copy2(candidate,dest);assert sha(dest)==sha(candidate)
 for log in [f'cr142-{round_id}-frontend.log',f'cr142-{round_id}-build.log']:shutil.copy2(root/'docs/tmp'/log,out/log)
 record={'at':datetime.datetime.now().astimezone().isoformat(),'candidate':str(dest),'candidateSha256':sha(dest),'candidateBytes':dest.stat().st_size,'criticalSourcesUnchangedSinceInFlightCapture':True,'captureLimitation':('First capture was taken during compilation, not before build start; owned CR142 inputs also match prior frozen fingerprints, concurrent unrelated sources are not asserted frozen' if round_id=='native-round1' else 'Critical sources captured before build and matched at freeze; unrelated concurrent sources outside this list are not asserted frozen'),'sources':current,'frontEndIndexSha256':sha(root/'src-tauri/dist/index.html'),'scope':'native isolated testing only, not release or portable replacement; other concurrent worktree sources not asserted frozen'}
 (out/'candidate.json').write_text(json.dumps(record,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps({'candidate':str(dest),'sha256':sha(dest)},ensure_ascii=False))
else:raise SystemExit('use begin or freeze')

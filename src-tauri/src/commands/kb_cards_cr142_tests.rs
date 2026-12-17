//! STORY-179 regression tests. Every operation calls the production cards module.
use super::*;
use std::cell::Cell;
struct Fixture {
    conn: Connection,
    root: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let conn = Connection::open_in_memory().unwrap();
        let root = std::env::temp_dir().join(new_id("cr142-formal"));
        fs::create_dir_all(&root).unwrap();
        conn.execute_batch("CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,name TEXT,sourceKind TEXT,sourceRef TEXT,revision INTEGER,enabled INTEGER,createdAt INTEGER);CREATE TABLE knowledge_note_index(libraryId TEXT,noteId TEXT,title TEXT,relativeUri TEXT,contentHash TEXT,updatedAt INTEGER,PRIMARY KEY(libraryId,noteId));CREATE TABLE kb_chunk(chunkKey INTEGER PRIMARY KEY,libraryId TEXT,noteId TEXT,relativeUri TEXT,parseGeneration TEXT,sourceHash TEXT,ordinal INTEGER,kind TEXT,startByte INTEGER,endByte INTEGER,text TEXT,title TEXT,heading TEXT,startLine INTEGER,endLine INTEGER);CREATE TABLE project_library_grant(projectId TEXT,libraryId TEXT,readAllowed INTEGER,revision INTEGER DEFAULT 0,PRIMARY KEY(projectId,libraryId));").unwrap();
        conn.execute(
            "INSERT INTO knowledge_library VALUES('lib','Library','managed-directory',?1,0,1,0)",
            [root.to_string_lossy().as_ref()],
        )
        .unwrap();
        ensure_schema(&conn).unwrap();
        Self { conn, root }
    }
    fn note(&self, index: usize, text: &str) {
        self.note_path(index, &format!("{index:03}.md"), text);
    }
    fn note_path(&self, index: usize, path: &str, text: &str) {
        let id = format!("n{index}");
        let hash = digest(&[text]);
        self.conn
            .execute(
                "INSERT OR REPLACE INTO knowledge_note_index VALUES('lib',?1,?2,?3,?4,0)",
                params![id, format!("文档{index}"), path, hash],
            )
            .unwrap();
        self.conn
            .execute("DELETE FROM kb_chunk WHERE noteId=?1", [&id])
            .unwrap();
        self.conn.execute("INSERT INTO kb_chunk(libraryId,noteId,relativeUri,parseGeneration,sourceHash,ordinal,kind,startByte,endByte,text,title,heading,startLine,endLine) VALUES('lib',?1,?2,'g1',?3,0,'body',0,?4,?5,?6,'',1,1)",params![id,path,hash,text.len()as i64,text,format!("文档{index}")]).unwrap();
    }
    fn cards(&self) -> Vec<Card> {
        graph(&self.conn, "lib", None).unwrap().cards
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
#[test]
fn old_v2_zero_candidate_completion_reprocesses_once_for_case_without_duplicate() {
    let f = Fixture::new();
    let text="# 案例复盘：旧完成回执的真实原文\n\n该团队在隔离环境完成分阶段交付演练并保留每轮验收依据。\n";
    f.note(1, text);
    fs::write(f.root.join("001.md"), text).unwrap();
    let doc = source_documents(&f.conn, "lib").unwrap().remove(0);
    let mut legacy = Sha256::new();
    for value in ["0", "body", "0", text] {
        legacy.update((value.len() as u64).to_le_bytes());
        legacy.update(value.as_bytes());
    }
    let legacy = format!("{:x}", legacy.finalize());
    let old_fingerprint = digest(&[
        "cards-rule-v2",
        &doc.source_hash,
        &doc.parse_generation,
        &doc.title,
        &doc.relative_uri,
        &legacy,
    ]);
    f.conn
        .execute(
            "INSERT INTO kb_card_auto_document VALUES('lib','n1',?1,'cards-rule-v2','done','',0)",
            [old_fingerprint],
        )
        .unwrap();
    let first = auto_run(&f.conn, "lib", 50).unwrap();
    assert_eq!(first.documents_done, 1);
    assert_eq!(first.created, 1);
    let cards = f.cards();
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0].card_type, "case");
    assert!(text.contains(&cards[0].anchors[0].quote));
    let id = cards[0].card_id.clone();
    let second = auto_run(&f.conn, "lib", 50).unwrap();
    assert_eq!(second.documents_skipped, 1);
    assert_eq!(second.created, 0);
    assert_eq!(f.cards()[0].card_id, id);
    assert_eq!(fs::read_to_string(f.root.join("001.md")).unwrap(), text);
    let version: String = f
        .conn
        .query_row(
            "SELECT ruleVersion FROM kb_card_auto_document WHERE noteId='n1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(version, "cards-rule-v3");
}
const RULE: &str = "知识卡片是指能够独立引用的一条知识断言，必须保留逐字来源证据。";
#[test]
fn windows_crlf_authority_keeps_body_and_last_source() {
    let text="---\r\nid: c_test\r\ntype: claim\r\ntitle: 标题\r\norigin: owner\r\nsources:\r\n  - note: 原文.md\r\n    quote: 可独立引用的逐字证据\r\n---\r\n\r\n正文第一行\r\n第二行\r\n";
    let (scalars, sources, body) = parse_card_file(text).unwrap();
    assert_eq!(scalars.get("origin").map(String::as_str), Some("owner"));
    assert_eq!(sources.len(), 1);
    assert_eq!(sources[0].get("note").map(String::as_str), Some("原文.md"));
    assert_eq!(
        body.trim_start_matches(['\r', '\n']),
        "正文第一行\r\n第二行\r\n"
    );
}

#[test]
fn zero_candidate_documents_have_completion_and_do_not_loop() {
    let f = Fixture::new();
    f.note(
        1,
        "普通正文不包含任何抽取规则，因此前半句不会满足长度条件。",
    );
    f.note(2, "普通段落没有任何关键词也应该有可靠完成记录。");
    let first = auto_run(&f.conn, "lib", 50).unwrap();
    assert_eq!(first.documents_done, 2, "{first:?}");
    let second = auto_run(&f.conn, "lib", 50).unwrap();
    assert_eq!(second.documents_done, 0);
    assert_eq!(second.documents_skipped, 2);
    assert_eq!(second.documents_remaining, 0);
}
#[test]
fn three_rounds_progress_past_fifty_and_skip_before_counting_remaining() {
    let f = Fixture::new();
    for i in 0..117 {
        f.note(i, "普通段落没有任何关键词也应该有可靠完成记录。");
    }
    let a = auto_run(&f.conn, "lib", 999).unwrap();
    assert_eq!((a.documents_done, a.documents_remaining), (50, 67));
    let b = auto_run(&f.conn, "lib", 50).unwrap();
    assert_eq!(
        (b.documents_done, b.documents_skipped, b.documents_remaining),
        (50, 50, 17)
    );
    let c = auto_run(&f.conn, "lib", 50).unwrap();
    assert_eq!((c.documents_done, c.documents_remaining), (17, 0));
}
#[test]
fn authority_files_are_real_and_rebuild_the_projection() {
    let f = Fixture::new();
    f.note(1, RULE);
    let a = auto_run(&f.conn, "lib", 50).unwrap();
    assert!(a.created > 0, "{a:?}");
    let cards = f.cards();
    let id = cards[0].card_id.clone();
    let text = fs::read_to_string(f.root.join(&cards[0].relative_uri)).unwrap();
    assert!(text.contains("origin: rule"));
    assert!(text.contains(&format!("ruleVersion: {}", AUTO_RULE_VERSION)));
    assert!(text.contains("sourceHash:"));
    f.conn.execute_batch("DELETE FROM kb_card;DELETE FROM kb_card_anchor;DELETE FROM kb_card_entity;DELETE FROM kb_card_file_projection;").unwrap();
    let rebuilt = f.cards();
    assert!(rebuilt
        .iter()
        .any(|c| c.card_id == id && c.origin == "rule" && !c.anchors.is_empty()));
}
#[test]
fn rule_version_and_changed_document_invalidate_only_their_completion() {
    let f = Fixture::new();
    f.note(1, RULE);
    f.note(2, "普通段落没有任何关键词也应该有可靠完成记录。");
    auto_run(&f.conn, "lib", 50).unwrap();
    f.conn
        .execute(
            "UPDATE kb_card_auto_document SET fingerprint='old-rule-version' WHERE noteId='n1'",
            [],
        )
        .unwrap();
    let a = auto_run(&f.conn, "lib", 50).unwrap();
    assert_eq!((a.documents_done, a.documents_skipped), (1, 1));
    f.note(2, "这一篇新加入的概念是指只在第二篇出现的确定性内容。");
    let b = auto_run(&f.conn, "lib", 50).unwrap();
    assert_eq!((b.documents_done, b.documents_skipped), (1, 1));
    assert!(b.created > 0);
}
#[test]
fn cancellation_is_confirmed_between_atomic_documents_and_can_resume() {
    let f = Fixture::new();
    for i in 0..4 {
        f.note(
            i,
            &format!("概念{i}是指在当前文档中独立出现并能够引用的内容。"),
        );
    }
    let cancel = Cell::new(false);
    let a = auto_run_scoped(
        &f.conn,
        "lib",
        50,
        None,
        &|| {
            if cancel.get() {
                Err("KB_CARD_CANCELLED".into())
            } else {
                Ok(())
            }
        },
        &|s| {
            if s.documents_done == 1 {
                cancel.set(true);
            }
            true
        },
    )
    .unwrap();
    assert!(a.cancelled);
    assert_eq!(a.documents_done, 1);
    assert_eq!(f.cards().len(), 1);
    let b = auto_run(&f.conn, "lib", 50).unwrap();
    assert_eq!(b.documents_done, 3);
    assert_eq!(f.cards().len(), 4);
    assert!(!fs::read_dir(f.root.join(CARD_DIR)).unwrap().any(|e| e
        .unwrap()
        .file_name()
        .to_string_lossy()
        .ends_with("pending")));
}
#[test]
fn cancellation_before_commit_leaves_no_card_projection_or_file() {
    let f = Fixture::new();
    f.note(1, RULE);
    let n = Cell::new(0);
    let docs = source_documents(&f.conn, "lib").unwrap();
    let result = extract_document(&f.conn, "lib", &docs[0], None, &|| {
        n.set(n.get() + 1);
        if n.get() >= 3 {
            Err("KB_CARD_CANCELLED".into())
        } else {
            Ok(())
        }
    });
    assert!(result.unwrap_err().contains("CANCELLED"));
    assert!(f.cards().is_empty());
    assert!(
        !f.root.join(CARD_DIR).exists()
            || fs::read_dir(f.root.join(CARD_DIR)).unwrap().count() == 0
    );
}
#[test]
fn missing_body_is_failure_and_next_round_does_not_starve_unattempted_docs() {
    let f = Fixture::new();
    for i in 0..55 {
        f.note(i, RULE);
    }
    f.conn.execute("DELETE FROM kb_chunk WHERE noteId IN (SELECT noteId FROM knowledge_note_index ORDER BY relativeUri LIMIT 50)",[]).unwrap();
    let a = auto_run(&f.conn, "lib", 50).unwrap();
    assert_eq!(a.failed.len(), 50);
    assert_eq!(a.documents_done, 0);
    let b = auto_run(&f.conn, "lib", 50).unwrap();
    assert_eq!(
        b.documents_done, 5,
        "unattempted docs must be visited first: {b:?}"
    );
    assert_eq!(quality(&f.conn, "lib").unwrap().auto_failed, 50);
}
#[test]
fn ambiguous_quote_is_not_silently_bound_to_first_occurrence() {
    let f = Fixture::new();
    f.note(1, RULE);
    auto_run(&f.conn, "lib", 50).unwrap();
    let card = f.cards().remove(0);
    f.note(1, &format!("前置移动文字。{RULE}{RULE}"));
    let summary = recheck(&f.conn, "lib").unwrap();
    assert_eq!(summary.stale, 1, "{summary:?}");
    assert_eq!(
        get_card(&f.conn, "lib", &card.card_id).unwrap().status,
        "stale"
    );
    assert!(locate_anchor(&f.conn, "lib", "n1", &card.anchors[0].quote)
        .unwrap_err()
        .contains("AMBIGUOUS"));
}
#[test]
fn recheck_aggregates_all_anchors_and_preserves_stale_through_file_sync() {
    let f = Fixture::new();
    f.note(1, RULE);
    f.note(2, RULE);
    auto_run(&f.conn, "lib", 50).unwrap();
    let card = f.cards().remove(0);
    assert_eq!(card.anchors.len(), 2);
    f.note(1, "原句已经完全删除，这个内容不能再提供原来的引文。");
    let summary = recheck(&f.conn, "lib").unwrap();
    assert_eq!(summary.stale, 1, "{summary:?}");
    assert_eq!(f.cards()[0].status, "stale");
    assert_eq!(f.cards()[0].anchors.len(), 2);
    let file = fs::read_to_string(f.root.join(&card.relative_uri)).unwrap();
    assert!(file.contains("status: active"));
    assert!(!file.contains("status: stale"));
    f.note(1, RULE);
    recheck(&f.conn, "lib").unwrap();
    assert_eq!(f.cards()[0].status, "active");
}
#[test]
fn relocation_updates_authority_sources_and_keeps_owner_body_bytes() {
    let f = Fixture::new();
    f.note(1, RULE);
    auto_run(&f.conn, "lib", 50).unwrap();
    let card = f.cards().remove(0);
    let file = f.root.join(&card.relative_uri);
    let old = fs::read_to_string(&file)
        .unwrap()
        .replace("origin: rule", "origin: owner")
        .replace("\n\n知识卡片", "\n\n<!-- owner formatting -->\n知识卡片");
    fs::write(&file, &old).unwrap();
    let _ = f.cards();
    let body = old.split_once("---\n\n").unwrap().1;
    f.note(1, &format!("移动后的前置句子。{RULE}"));
    let summary = recheck(&f.conn, "lib").unwrap();
    assert_eq!(summary.relocated, 1, "{summary:?}");
    let current = fs::read_to_string(&file).unwrap();
    assert!(current.contains("origin: owner"));
    assert_eq!(current.split_once("---\n\n").unwrap().1, body);
    assert!(current.contains(&format!("startByte: {}", "移动后的前置句子。".len())));
    assert_eq!(f.cards()[0].origin, "owner");
}
#[test]
fn deleted_note_keeps_the_old_quote_and_marks_stale() {
    let f = Fixture::new();
    f.note(1, RULE);
    auto_run(&f.conn, "lib", 50).unwrap();
    f.conn
        .execute("DELETE FROM knowledge_note_index WHERE noteId='n1'", [])
        .unwrap();
    f.conn
        .execute("DELETE FROM kb_chunk WHERE noteId='n1'", [])
        .unwrap();
    let summary = recheck(&f.conn, "lib").unwrap();
    assert_eq!(summary.stale, 1);
    let cards = f.cards();
    assert_eq!(cards[0].status, "stale");
    assert_eq!(cards[0].anchors.len(), 1);
    assert!(!cards[0].anchors[0].quote.is_empty());
}
#[test]
fn file_cas_and_rollback_preserve_third_party_changes() {
    let f = Fixture::new();
    let path = f.root.join("test.card.md");
    fs::write(&path, b"owner").unwrap();
    assert!(atomic_card_file(&path, Some(b"old"), b"new")
        .unwrap_err()
        .contains("CONFLICT"));
    assert_eq!(fs::read(&path).unwrap(), b"owner");
    {
        let mut batch = FileBatch::new();
        batch.add(path.clone(), Some(b"owner".to_vec()), b"ours".to_vec());
        batch.publish().unwrap();
    }
    assert_eq!(fs::read(&path).unwrap(), b"owner");
    {
        let mut batch = FileBatch::new();
        batch.add(path.clone(), Some(b"owner".to_vec()), b"ours".to_vec());
        batch.publish().unwrap();
        fs::write(&path, b"third party").unwrap();
    }
    assert_eq!(fs::read(&path).unwrap(), b"third party");
}
#[test]
fn model_proposals_are_never_accepted_by_auto_or_visible_in_graph_search() {
    let f = Fixture::new();
    f.note(1, RULE);
    extract_rules(&f.conn, "lib", Some("n1")).unwrap();
    f.conn
        .execute("UPDATE kb_card SET origin='model'", [])
        .unwrap();
    let a = auto_run(&f.conn, "lib", 50).unwrap();
    assert_eq!(a.created, 0);
    assert!(f.cards().is_empty());
    assert!(search(&f.conn, "lib", "知识", None)
        .unwrap()
        .cards
        .is_empty());
    let proposed: i64 = f
        .conn
        .query_row(
            "SELECT COUNT(*) FROM kb_card WHERE origin='model' AND status='proposed'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(proposed, 1);
}
#[test]
fn denied_project_gets_no_progress_and_revocation_stops_next_document() {
    let f = Fixture::new();
    f.note(1, RULE);
    f.note(2, RULE);
    let calls = Cell::new(0);
    let err = auto_run_scoped(&f.conn, "lib", 50, Some("p"), &|| Ok(()), &|_| {
        calls.set(calls.get() + 1);
        true
    })
    .unwrap_err();
    assert!(err.contains("KB_ACCESS_DENIED"));
    assert_eq!(calls.get(), 0);
    f.conn
        .execute(
            "INSERT INTO project_library_grant VALUES('p','lib',1,0)",
            [],
        )
        .unwrap();
    let err = auto_run_scoped(&f.conn, "lib", 50, Some("p"), &|| Ok(()), &|s| {
        if s.documents_done == 1 {
            f.conn
                .execute("UPDATE project_library_grant SET readAllowed=0", [])
                .unwrap();
        }
        true
    })
    .unwrap_err();
    assert!(err.contains("KB_ACCESS_DENIED"));
    assert_eq!(f.cards().len(), 1);
}
#[test]
fn owner_assertion_is_preserved_when_automatic_sources_are_added() {
    let f = Fixture::new();
    f.note(1, RULE);
    auto_run(&f.conn, "lib", 50).unwrap();
    let card = f.cards().remove(0);
    let file = f.root.join(&card.relative_uri);
    let text = fs::read_to_string(&file)
        .unwrap()
        .replace("origin: rule", "origin: owner");
    fs::write(&file, &text).unwrap();
    let _ = f.cards();
    f.note(2, RULE);
    let a = auto_run(&f.conn, "lib", 50).unwrap();
    assert_eq!(a.created, 0);
    let c = f.cards().remove(0);
    assert_eq!(c.origin, "owner");
    assert_eq!(c.title, card.title);
    assert_eq!(c.body, card.body);
    assert_eq!(c.anchors.len(), 2);
}
#[test]
fn all_office_and_pdf_paths_are_selected_without_markdown_only_filter() {
    let f = Fixture::new();
    for (i, extension) in ["docx", "pptx", "pdf", "xlsx"].into_iter().enumerate() {
        f.note_path(
            i,
            &format!("{i}.{extension}"),
            &format!("文档{i}是指当前格式中能够被精确引用的原始内容。"),
        );
    }
    let a = auto_run(&f.conn, "lib", 50).unwrap();
    assert_eq!(a.documents_done, 4, "{a:?}");
    assert_eq!(f.cards().len(), 4);
}
// Real snapshot reader fixture: canonical bodies live only in published snapshot
// tables; the legacy knowledge_note_index deliberately has no rows.
#[test]
fn published_snapshot_reader_extracts_word_ppt_pdf_excel_and_detects_disk_changes() {
    let f = Fixture::new();
    f.conn.execute_batch("CREATE TABLE kb_snap_control(libraryId TEXT PRIMARY KEY,activeGeneration INTEGER,epoch INTEGER,sourceFence INTEGER);CREATE TABLE kb_snap_generation(id INTEGER PRIMARY KEY,libraryId TEXT,state TEXT,completedAt INTEGER,startedAt INTEGER,publishedEpoch INTEGER,engineKind TEXT,engineSchemaVersion INTEGER,tokenizerVersion TEXT,engineFormat TEXT,engineOptionsHash TEXT);CREATE TABLE kb_snap_member(libraryId TEXT,generation INTEGER,noteId TEXT,relativeUri TEXT,title TEXT,parseGeneration TEXT,sourceHash TEXT,legacyHash TEXT,sourceSize TEXT,coverage TEXT,contextVersion TEXT,parserVersion TEXT,chunkerVersion TEXT,encodingVersion TEXT,optionsHash TEXT);CREATE TABLE kb_snap_chunk(chunkKey INTEGER PRIMARY KEY,libraryId TEXT,noteId TEXT,parseGeneration TEXT,ordinal INTEGER,kind TEXT,text TEXT,searchText TEXT,startByte INTEGER,endByte INTEGER,searchEndByte INTEGER,startLine INTEGER,endLine INTEGER,heading TEXT);").unwrap();
    f.conn
        .execute("INSERT INTO kb_snap_control VALUES('lib',1,1,0)", [])
        .unwrap();
    f.conn
        .execute(
            "INSERT INTO kb_snap_generation VALUES(1,'lib','active',0,0,1,'sqlite',1,?1,NULL,NULL)",
            [crate::commands::kb_index::TOKENIZER_VERSION],
        )
        .unwrap();
    let options = format!(
        "sha256:{:x}",
        Sha256::digest(b"stream-text-v1;chunk=2048;lookahead=512;eol=preserve;heading=512")
    );
    for (i, ext) in ["docx", "pptx", "pdf", "xlsx"].iter().enumerate() {
        // Raw bytes stand for original assets, while the supplied canonical text
        // is an isolated parser result. This verifies the real snapshot reader,
        // not the four format parsers themselves.
        let raw = format!("isolated original bytes for {ext}");
        let hash = format!("sha256:{:x}", Sha256::digest(raw.as_bytes()));
        let path = format!("{i}.{ext}");
        let id = format!("snapshot-{i}");
        fs::write(f.root.join(&path), raw).unwrap();
        f.conn.execute("INSERT INTO kb_snap_member VALUES('lib',1,?1,?2,?3,'parse-1',?4,'',1,'text_ready','forward-512-owned-start-v2','canonical-text-pdf-ooxml-v2','scalar-line-2048-v1','strict-utf8-bom-utf16-keep-eol-v1',?5)",params![id,path,format!("格式{i}"),hash,options]).unwrap();
        let text = format!("格式{i}是指已经经过本地解析并可以被精确引用的正文内容。");
        f.conn.execute("INSERT INTO kb_snap_chunk VALUES(?1,'lib',?2,'parse-1',0,'body',?3,'',0,?4,?4,1,1,'')",params![i as i64+1,id,text,text.len()as i64]).unwrap();
    }
    let summary = auto_run(&f.conn, "lib", 50).unwrap();
    assert_eq!(summary.documents_done, 4, "{summary:?}");
    assert_eq!(summary.created, 4, "{summary:?}");
    assert_eq!(f.cards().len(), 4);
    fs::write(f.root.join("0.docx"), "disk changed before publication").unwrap();
    let check = recheck(&f.conn, "lib").unwrap();
    assert_eq!(check.stale, 1, "{check:?}");
    assert_eq!(f.cards().iter().filter(|c| c.status == "stale").count(), 1);
}

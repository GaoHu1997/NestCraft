//! Synthetic originals and actual ONNX inference through the verified AI gateway.
use super::*;
use serde_json::json;

const BODY: &str = "# 购货售后\n\n退换商品请打开订单详情，提交退货申请，审核通过后款项原路退回。";
const QUERY: &str = "如何申请退款";

fn embed_schema(conn: &Connection) {
    conn.execute_batch("CREATE TABLE kb_embed(libraryId TEXT,noteId TEXT,chunkKey TEXT,sourcePath TEXT,revision TEXT,modelId TEXT,modelVersion TEXT,dim INTEGER,vector BLOB,preview TEXT,updatedAt INTEGER,PRIMARY KEY(libraryId,noteId,chunkKey));").unwrap();
}
struct Fixture {
    conn: Connection,
    path: std::path::PathBuf,
    note: String,
}
impl Fixture {
    fn new(body: &str) -> Self {
        let path = std::fs::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(crate::models::new_id("kb-verified-semantic"));
        std::fs::create_dir(&path).unwrap();
        std::fs::write(path.join("note.md"), body).unwrap();
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE project(id TEXT PRIMARY KEY,name TEXT); INSERT INTO project VALUES('p','Project');
            CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,name TEXT,sourceKind TEXT,sourceRef TEXT,revision INTEGER,enabled INTEGER,createdAt INTEGER);
            CREATE TABLE knowledge_note_index(libraryId TEXT,noteId TEXT,title TEXT,relativeUri TEXT,contentHash TEXT,updatedAt INTEGER,PRIMARY KEY(libraryId,noteId),UNIQUE(libraryId,relativeUri));
            CREATE TABLE project_library_grant(projectId TEXT,libraryId TEXT,readAllowed INTEGER,revision INTEGER);
            CREATE TABLE schema_version(version INTEGER PRIMARY KEY,appliedAt INTEGER);").unwrap();
        crate::commands::kb_index::migrate_cr030_knowledge_index(&conn).unwrap();
        super::super::snapshot::migrate(&conn).unwrap();
        embed_schema(&conn);
        conn.execute(
            "INSERT INTO knowledge_library VALUES('kb','Test','managed-directory',?1,0,1,0)",
            [path.to_string_lossy().as_ref()],
        )
        .unwrap();
        conn.execute("INSERT INTO project_library_grant VALUES('p','kb',1,1)", [])
            .unwrap();
        let note = super::super::publish_note(&conn, "kb", "note.md", body).unwrap();
        Self { conn, path, note }
    }
    fn search(&self, query: &str) -> serde_json::Value {
        super::super::ai::gateway_conn(
            &self.conn,
            "p",
            "knowledge.search",
            &json!({"query":query,"libIds":["kb"]}),
        )
        .unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

#[test]
fn verified_semantic_real_query_returns_protected_reference_and_revokes() {
    if super::super::semantic::ensure_model().is_err() {
        eprintln!("UNEXECUTED real semantic gateway: no local model");
        return;
    }
    let f = Fixture::new(BODY);
    assert!(
        super::super::search_candidates_bounded(&f.conn, &["kb".into()], QUERY, 20)
            .unwrap()
            .0
            .is_empty(),
        "fixture must require semantic recall"
    );
    assert!(
        f.conn
            .query_row("SELECT count(*) FROM kb_embed", [], |r| r.get::<_, i64>(0))
            .unwrap()
            > 0
    );
    f.conn
        .execute("UPDATE kb_embed SET preview='FORGED_VECTOR_PREVIEW'", [])
        .unwrap();
    let out = f.search(QUERY);
    assert_eq!(out["semantic"], "available", "{out}");
    let hit = &out["hits"][0];
    assert_eq!(hit["noteId"], f.note);
    assert_eq!(hit["source"], "semantic");
    assert_eq!(hit["sourceVerified"], true);
    assert_eq!(hit["semanticScope"], "document");
    assert!(!out.to_string().contains("FORGED_VECTOR_PREVIEW"));
    assert!(serde_json::to_vec(&out).unwrap().len() <= 8192);
    let read = super::super::ai::gateway_conn(
        &f.conn,
        "p",
        "knowledge.read",
        &json!({"libraryId":"kb","hitRef":hit["hitRef"]}),
    )
    .unwrap();
    assert_eq!(read["content"], BODY);
    assert_eq!(read["sourceVerified"], true);
    let duplicate =
        search_scoped(&f.conn, Some("p"), QUERY, Some(&["kb".into(), "kb".into()])).unwrap();
    assert_eq!(duplicate["hits"].as_array().unwrap().len(), 1);
    let both = f.search("退换商品");
    assert_eq!(both["hits"][0]["source"], "both");
    assert_eq!(both["hits"].as_array().unwrap().len(), 1);
    assert!(
        search_scoped(&f.conn, Some("p"), QUERY, Some(&["not-granted".into()]))
            .unwrap_err()
            .contains("KNOWLEDGE_DENIED")
    );
    f.conn
        .execute(
            "UPDATE project_library_grant SET readAllowed=0,revision=revision+1",
            [],
        )
        .unwrap();
    assert!(super::super::ai::gateway_conn(
        &f.conn,
        "p",
        "knowledge.search",
        &json!({"query":QUERY,"libIds":["kb"]})
    )
    .unwrap_err()
    .contains("KNOWLEDGE_DENIED"));
    assert!(super::super::ai::gateway_conn(
        &f.conn,
        "p",
        "knowledge.read",
        &json!({"libraryId":"kb","hitRef":hit["hitRef"]})
    )
    .is_err());
}

#[test]
fn verified_semantic_long_natural_query_keeps_semantic_channel_bounded() {
    if super::super::semantic::ensure_model().is_err() {
        eprintln!("UNEXECUTED long semantic query: no local model");
        return;
    }
    let f=Fixture::new("# 用户故事拆分\n\n一个需求拆成独立可验收故事，并按正常、异常与权限场景定义客观验收。记录各项实现位置和运行证据。");
    let query = "怎样把一个大需求拆成能够各自验收的小点";
    let parsed = crate::commands::kb_index::parse_query(query).unwrap();
    assert!(parsed.keyword_limited);
    let out = f.search(query);
    assert_eq!(out["semantic"], "available", "{out}");
    assert_eq!(out["incomplete"], true, "{out}");
    assert!(
        out["degraded"]
            .as_array()
            .unwrap()
            .iter()
            .any(|x| x == "KEYWORD_QUERY_LIMIT: 超出全文词项预算，使用有界语义召回"),
        "{out}"
    );
    let hit = out["hits"]
        .as_array()
        .unwrap()
        .iter()
        .find(|h| h["noteId"] == f.note)
        .expect("semantic channel should retain the long natural-language query");
    assert_eq!(hit["sourceVerified"], true);
    assert_eq!(hit["source"], "semantic");
    assert_eq!(hit["semanticScope"], "document");
    assert!(serde_json::to_vec(&out).unwrap().len() <= 8192);
    let read = super::super::ai::gateway_conn(
        &f.conn,
        "p",
        "knowledge.read",
        &json!({"libraryId":"kb","hitRef":hit["hitRef"]}),
    )
    .unwrap();
    assert!(read["content"].as_str().unwrap().contains("独立可验收故事"));
}

#[test]
fn verified_semantic_long_query_with_partial_stale_vectors_remains_degraded() {
    if super::super::semantic::ensure_model().is_err() {
        eprintln!("UNEXECUTED partial-stale semantic query: no local model");
        return;
    }
    let f = Fixture::new(BODY);
    f.conn.execute("INSERT INTO kb_embed SELECT libraryId,noteId,chunkKey||'-stale',sourcePath,'old-revision',modelId,modelVersion,dim,vector,preview,updatedAt FROM kb_embed",[]).unwrap();
    let query = "怎样把一个大需求拆成能够各自验收的小点";
    assert!(
        crate::commands::kb_index::parse_query(query)
            .unwrap()
            .keyword_limited
    );
    let out = f.search(query);
    assert_eq!(out["semantic"], "degraded", "{out}");
    assert_eq!(out["incomplete"], true, "{out}");
    let reasons = out["degraded"].as_array().unwrap();
    assert!(
        reasons
            .iter()
            .any(|v| v == "KEYWORD_QUERY_LIMIT: 超出全文词项预算，使用有界语义召回"),
        "{out}"
    );
    assert!(
        reasons
            .iter()
            .any(|v| v == "SEMANTIC_STALE_ROWS: 旧修订或模型向量未参与召回"),
        "{out}"
    );
    assert!(
        out["hits"]
            .as_array()
            .unwrap()
            .iter()
            .any(|hit| hit["noteId"] == f.note
                && hit["sourceVerified"] == true
                && hit["source"] == "semantic"),
        "{out}"
    );
    assert!(serde_json::to_vec(&out).unwrap().len() <= 8192);
}

#[test]
fn verified_semantic_real_stale_vectors_and_changed_original_are_rejected() {
    if super::super::semantic::ensure_model().is_err() {
        eprintln!("UNEXECUTED real stale semantic: no local model");
        return;
    }
    let f = Fixture::new(BODY);
    let revision = super::super::semantic::source_revision(BODY.as_bytes());
    for sql in ["UPDATE kb_embed SET revision='onnx-int8-v1'", "UPDATE kb_embed SET revision='fnv1a64:1234'",
        "UPDATE kb_embed SET revision='sha256:0000000000000000000000000000000000000000000000000000000000000000'",
        "UPDATE kb_embed SET modelVersion='old-model'", "UPDATE kb_embed SET sourcePath='../outside.md'", "UPDATE kb_embed SET dim=3"] {
        f.conn.execute(sql,[]).unwrap();let out=f.search(QUERY);
        assert!(out["hits"].as_array().unwrap().is_empty(),"{sql}: {out}");assert_eq!(out["semantic"],"unavailable");assert!(!out["degraded"].as_array().unwrap().is_empty());
        f.conn.execute("UPDATE kb_embed SET revision=?1,modelVersion=?2,sourcePath='note.md',dim=?3",params![revision,super::super::semantic::MODEL_VERSION,super::super::semantic::EMBED_DIM]).unwrap();
    }
    // Same byte count forces SHA verification rather than only the size guard.
    std::fs::write(f.path.join("note.md"), BODY.replace("商品", "货物")).unwrap();
    assert!(super::super::ai::gateway_conn(
        &f.conn,
        "p",
        "knowledge.search",
        &json!({"query":QUERY})
    )
    .unwrap_err()
    .contains("SOURCE_CHANGED"));
    std::fs::remove_file(f.path.join("note.md")).unwrap();
    assert!(super::super::ai::gateway_conn(
        &f.conn,
        "p",
        "knowledge.search",
        &json!({"query":QUERY})
    )
    .is_err());
}

#[test]
fn verified_semantic_missing_model_keeps_verified_keyword_channel() {
    if super::super::semantic::model_available() {
        eprintln!("UNEXECUTED missing-model branch: run a fresh process without model resources");
        return;
    }
    let f = Fixture::new("# note\nneedle source");
    let out = f.search("needle");
    assert_eq!(out["semantic"], "unavailable");
    assert!(out["degraded"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v == "SEMANTIC_MODEL_UNAVAILABLE"));
    assert_eq!(out["hits"][0]["sourceVerified"], true);
    assert_eq!(out["hits"][0]["source"], "keyword");
}

#[test]
fn verified_semantic_missing_model_long_query_reports_both_channel_limits() {
    if super::super::semantic::model_available() {
        eprintln!(
            "UNEXECUTED missing-model long query: run a fresh process without model resources"
        );
        return;
    }
    let f = Fixture::new(BODY);
    let query = "怎样把一个大需求拆成能够各自验收的小点";
    assert!(
        crate::commands::kb_index::parse_query(query)
            .unwrap()
            .keyword_limited
    );
    let out = f.search(query);
    assert_eq!(out["semantic"], "unavailable", "{out}");
    assert_eq!(out["incomplete"], true, "{out}");
    assert!(out["hits"].as_array().unwrap().is_empty(), "{out}");
    let reasons = out["degraded"].as_array().unwrap();
    assert!(
        reasons
            .iter()
            .any(|v| v == "KEYWORD_QUERY_LIMIT: 超出全文词项预算，使用有界语义召回"),
        "{out}"
    );
    assert!(
        reasons.iter().any(|v| v == "SEMANTIC_MODEL_UNAVAILABLE"),
        "{out}"
    );
    assert!(serde_json::to_vec(&out).unwrap().len() <= 8192);
    assert!(
        search_scoped(&f.conn, Some("p"), query, Some(&["not-granted".into()]))
            .unwrap_err()
            .contains("KNOWLEDGE_DENIED")
    );
}

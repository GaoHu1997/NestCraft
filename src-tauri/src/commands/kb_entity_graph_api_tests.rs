use super::*;
struct Fixture {
    conn: Connection,
    root: std::path::PathBuf,
    quote: String,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}
impl Fixture {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("nestcraft-graph-api-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let quote = "证据中的实体甲使用实体乙。".repeat(80);
        let source = format!("xxx{quote}");
        std::fs::write(root.join("source.md"), &source).unwrap();
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,enabled INTEGER,sourceKind TEXT,sourceRef TEXT);CREATE TABLE project_library_grant(projectId TEXT,libraryId TEXT,readAllowed INTEGER,revision INTEGER);").unwrap();
        conn.execute(
            "INSERT INTO knowledge_library VALUES('l',1,'managed-directory',?1)",
            [root.to_string_lossy().as_ref()],
        )
        .unwrap();
        conn.execute("INSERT INTO project_library_grant VALUES('p','l',1,1)", [])
            .unwrap();
        migrate(&conn).unwrap();
        let graph = EntityGraph {
            nodes: vec![
                EntityNode {
                    id: "a".into(),
                    label: "实体甲".into(),
                    kind: "fixture".into(),
                    qualifier: "test".into(),
                    note_id: "note".into(),
                },
                EntityNode {
                    id: "b".into(),
                    label: "实体乙".into(),
                    kind: "fixture".into(),
                    qualifier: "test".into(),
                    note_id: "note".into(),
                },
            ],
            edges: vec![EntityEdge {
                id: "ab".into(),
                source: "a".into(),
                target: "b".into(),
                predicate: "使用".into(),
                origin: "model".into(),
                directed: true,
                score: None,
                evidence: vec![Evidence {
                    kind: "quote".into(),
                    note_id: "note".into(),
                    relative_uri: "source.md".into(),
                    title: "source".into(),
                    heading: "fixture".into(),
                    chunk_id: "chunk-original".repeat(15),
                    quote: quote.clone(),
                    source_hash: format!("sha256:{:x}", Sha256::digest(source.as_bytes())),
                    source_revision: "r1-original".into(),
                    model_id: "fixture".into(),
                    provider_id: "fixture".into(),
                    rule_version: "fixture".into(),
                    status: "pending-review".into(),
                    quote_start_byte: 3,
                    quote_end_byte: 3 + quote.len(),
                }],
            }],
            source_revision: "r1".into(),
            generation: 1,
            status: "ready".into(),
            message: String::new(),
            truncated: false,
            similarity: SimilarityCoverage::default(),
        };
        conn.execute(
            "INSERT INTO kb_entity_generation VALUES('l',1,1,?1,?2)",
            params![
                config_hash(&EntityConfig::default()),
                serde_json::to_string(&graph).unwrap()
            ],
        )
        .unwrap();
        conn.execute("INSERT INTO kb_entity_active VALUES('l',1,1)", [])
            .unwrap();
        Self { conn, root, quote }
    }
    fn query(&self) -> Result<EntityGraphAiResult, String> {
        query_graph_conn(&self.conn, "p", "l", &EntityQueryAi::default())
    }
}
#[test]
fn bounded_quote_preserves_original_locator_and_explicit_range() {
    let f = Fixture::new();
    let result = f.query().unwrap();
    let e = &result.edges[0].evidence[0];
    assert!(e.quote.chars().count() <= AI_GRAPH_QUOTE_MAX);
    assert!(e.quote_truncated);
    assert_eq!(e.chunk_id, "chunk-original".repeat(15));
    assert_eq!(e.relative_uri, "source.md");
    assert_eq!(e.original_range.start_byte, 3);
    assert_eq!(e.original_range.end_byte, 3 + f.quote.len());
    assert_eq!(
        e.source_hash,
        format!(
            "sha256:{:x}",
            Sha256::digest(format!("xxx{}", f.quote).as_bytes())
        )
    );
}
#[test]
fn enabled_and_grant_checks_precede_graph_state() {
    let f = Fixture::new();
    f.conn
        .execute(
            "UPDATE project_library_grant SET readAllowed=0,revision=revision+1",
            [],
        )
        .unwrap();
    assert!(f.query().unwrap_err().starts_with("KB_ACCESS_DENIED"));
    f.conn
        .execute("DROP TABLE kb_entity_generation", [])
        .unwrap();
    assert!(f.query().unwrap_err().starts_with("KB_ACCESS_DENIED"));
}
#[test]
fn empty_publication_is_not_generation_changed() {
    let f = Fixture::new();
    f.conn.execute("DELETE FROM kb_entity_active", []).unwrap();
    let result = f.query().unwrap();
    assert_eq!(result.status, "not-built");
    assert_eq!(result.generation, 0);
    assert!(result.nodes.is_empty());
    assert!(result.edges.is_empty());
}
#[test]
fn canonical_table_missing_is_read_only_empty_annotation() {
    let f = Fixture::new();
    f.conn
        .execute_batch("DROP TABLE kb_entity_resolution;DROP TABLE kb_entity_canonical;")
        .unwrap();
    let result = f.query().unwrap();
    assert!(result.nodes.iter().all(|n| n.canonical_id.is_none()));
    assert_eq!(
        f.conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name='kb_entity_resolution'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        0
    );
}
#[test]
fn source_change_after_projection_is_rejected() {
    let f = Fixture::new();
    let err = query_graph_conn_with(&f.conn, "p", "l", &EntityQueryAi::default(), || {
        std::fs::write(f.root.join("source.md"), "changed").unwrap()
    })
    .unwrap_err();
    assert!(err.starts_with("KB_ENTITY_SOURCE_STALE"), "{err}");
}
#[test]
fn revoke_or_regrant_during_projection_is_rejected() {
    let f = Fixture::new();
    let err = query_graph_conn_with(&f.conn, "p", "l", &EntityQueryAi::default(), || {
        f.conn
            .execute(
                "UPDATE project_library_grant SET readAllowed=0,revision=revision+1",
                [],
            )
            .unwrap();
        f.conn
            .execute(
                "UPDATE project_library_grant SET readAllowed=1,revision=revision+1",
                [],
            )
            .unwrap();
    })
    .unwrap_err();
    assert!(err.starts_with("KB_ACCESS_DENIED"), "{err}");
}
#[test]
fn generation_change_after_projection_is_rejected() {
    let f = Fixture::new();
    let err = query_graph_conn_with(&f.conn, "p", "l", &EntityQueryAi::default(), || {
        f.conn
            .execute("UPDATE kb_entity_active SET generation=2", [])
            .unwrap();
    })
    .unwrap_err();
    assert!(err.starts_with("KB_ENTITY_GENERATION_CHANGED"), "{err}");
}
#[test]
fn config_change_after_projection_is_rejected() {
    let f = Fixture::new();
    let cfg = EntityConfig {
        input_char_budget: 1,
        ..Default::default()
    };
    let err = query_graph_conn_with(&f.conn, "p", "l", &EntityQueryAi::default(), || {
        f.conn
            .execute(
                "INSERT INTO kb_entity_config VALUES('l',?1)",
                [serde_json::to_string(&cfg).unwrap()],
            )
            .unwrap();
    })
    .unwrap_err();
    assert!(err.starts_with("KB_ENTITY_GENERATION_CHANGED"), "{err}");
}
#[test]
fn source_budget_exhaustion_is_explicit_for_overview() {
    let f = Fixture::new();
    let mut bytes = 0;
    let mut files = 0;
    let graph =
        graph_read_full_budget(&f.conn, "l", Some("p"), None, &mut bytes, &mut files).unwrap();
    assert_eq!(graph.status, "stale");
    let result = query_graph(graph, &EntityQuery::default()).unwrap();
    assert!(result.budget_exhausted);
    assert!(result.coverage.contains("不能据此断言不存在路径"));
}
#[test]
fn similarity_cannot_make_a_directed_path() {
    let f = Fixture::new();
    let raw: String = f
        .conn
        .query_row("SELECT graphJson FROM kb_entity_generation", [], |r| {
            r.get(0)
        })
        .unwrap();
    let mut graph: EntityGraph = serde_json::from_str(&raw).unwrap();
    graph.edges[0].origin = "similarity".into();
    graph.edges[0].directed = false;
    let result = query_graph(
        graph,
        &EntityQuery {
            kind: "path".into(),
            start: Some("a".into()),
            end: Some("b".into()),
            include_similarity: true,
            ..Default::default()
        },
    )
    .unwrap();
    assert!(!result.found);
    assert!(result.path_edges.is_empty());
}
#[test]
fn read_admission_returns_busy_before_db_open() {
    let _guard = GRAPH_READ.lock().unwrap();
    let err = knowledge_graph_ai_query("p", "l", &EntityQueryAi::default()).unwrap_err();
    assert!(err.starts_with("KB_ENTITY_BUSY"));
}

#[test]
fn excerpt_range_matches_exact_utf8_prefix() {
    let f = Fixture::new();
    let r = f.query().unwrap();
    let e = &r.edges[0].evidence[0];
    assert!(f.quote.starts_with(&e.quote));
    assert_eq!(e.quote_end_byte - e.quote_start_byte, e.quote.len());
    assert!(e.original_range.end_byte > e.quote_end_byte);
}
#[test]
fn stale_before_query_is_explicit_error() {
    let f = Fixture::new();
    std::fs::write(f.root.join("source.md"), "changed").unwrap();
    assert!(f.query().unwrap_err().starts_with("KB_ENTITY_SOURCE_STALE"));
}
#[test]
fn disabled_library_cannot_reveal_status() {
    let f = Fixture::new();
    f.conn
        .execute("UPDATE knowledge_library SET enabled=0", [])
        .unwrap();
    assert!(f.query().unwrap_err().starts_with("KB_ACCESS_DENIED"));
}
#[test]
fn empty_path_query_returns_not_built() {
    let f = Fixture::new();
    f.conn.execute("DELETE FROM kb_entity_active", []).unwrap();
    let r = query_graph_conn(
        &f.conn,
        "p",
        "l",
        &EntityQueryAi {
            kind: "path".into(),
            start: Some("a".into()),
            end: Some("b".into()),
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(r.status, "not-built");
    assert!(!r.found);
}

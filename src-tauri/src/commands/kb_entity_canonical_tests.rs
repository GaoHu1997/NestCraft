use super::*;
struct Owner;
impl OwnerAuthority for Owner {
    fn authorize_owner(&self, _: &str) -> Result<String, String> {
        Ok("fixture-owner".into())
    }
}
struct Denied;
impl OwnerAuthority for Denied {
    fn authorize_owner(&self, _: &str) -> Result<String, String> {
        Err("KB_CANONICAL_OWNER_REQUIRED".into())
    }
}
struct Fixture {
    conn: Connection,
    root: std::path::PathBuf,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}
impl Fixture {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("nestcraft-canonical-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("PRAGMA foreign_keys=ON;CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,enabled INTEGER,sourceKind TEXT,sourceRef TEXT);CREATE TABLE project_library_grant(projectId TEXT,libraryId TEXT,readAllowed INTEGER,revision INTEGER);").unwrap();
        conn.execute(
            "INSERT INTO knowledge_library VALUES('l',1,'managed-directory',?1)",
            [root.to_string_lossy().as_ref()],
        )
        .unwrap();
        conn.execute("INSERT INTO project_library_grant VALUES('p','l',1,1)", [])
            .unwrap();
        super::super::migrate(&conn).unwrap();
        let nodes = (0..4)
            .map(|i| EntityNode {
                id: format!("m{i}"),
                label: "Alice".into(),
                kind: "person".into(),
                qualifier: "fixture-engineer".into(),
                note_id: format!("note{i}"),
            })
            .collect();
        let edges = (0..4)
            .map(|i| {
                let name = format!("source{i}.md");
                let quote = format!("Alice is fixture engineer {i}.");
                std::fs::write(root.join(&name), &quote).unwrap();
                let source_hash = canon_hash(&quote);
                EntityEdge {
                    id: format!("e{i}"),
                    source: format!("m{i}"),
                    target: format!("m{}", (i + 1) % 4),
                    predicate: "knows".into(),
                    origin: "model".into(),
                    directed: true,
                    score: None,
                    evidence: vec![Evidence {
                        kind: "quote".into(),
                        note_id: format!("note{i}"),
                        relative_uri: name,
                        title: "fixture".into(),
                        heading: "fixture".into(),
                        chunk_id: format!("chunk{i}"),
                        quote: quote.clone(),
                        source_hash,
                        source_revision: "r1".into(),
                        model_id: "fixture".into(),
                        provider_id: "fixture".into(),
                        rule_version: "fixture".into(),
                        status: "pending-review".into(),
                        quote_start_byte: 0,
                        quote_end_byte: quote.len(),
                    }],
                }
            })
            .collect();
        let graph = EntityGraph {
            nodes,
            edges,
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
        Self { conn, root }
    }
    fn request(&self, action: &str, ids: &[&str], key: &str) -> ResolutionActionRequest {
        ResolutionActionRequest {
            action: action.into(),
            mention_ids: ids.iter().map(|id| id.to_string()).collect(),
            groups: vec![],
            target_canonical_id: None,
            method: "manual".into(),
            expected_generation: 1,
            expected_graph_hash: active_graph(&self.conn, "l").unwrap().1,
            idempotency_key: key.into(),
            reason: "isolated fixture".into(),
            undo_of: None,
        }
    }
    fn apply(&self, r: &ResolutionActionRequest) -> Result<ResolutionReceipt, String> {
        apply_owner_resolution(&self.conn, "l", &Owner, r)
    }
    fn count(&self, table: &str) -> i64 {
        self.conn
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    }
}
#[test]
fn migration_creates_receipt_column_and_is_idempotent() {
    let c = Connection::open_in_memory().unwrap();
    migrate(&c).unwrap();
    migrate(&c).unwrap();
    c.execute("INSERT INTO kb_entity_resolution_op(libraryId,operationId,idempotencyKey,requestDigest,action,actor,reason,expectedGeneration,expectedGraphHash,beforeJson,afterJson,reversible,resultJson) VALUES('l','op','key','digest','merge','owner','test',1,'hash','{}','{}',1,'{\"status\":\"accepted\"}')",[]).unwrap();
    assert_eq!(
        c.query_row("SELECT resultJson FROM kb_entity_resolution_op", [], |r| {
            r.get::<_, String>(0)
        })
        .unwrap(),
        "{\"status\":\"accepted\"}"
    );
}
#[test]
fn migration_upgrades_real_older_schema() {
    let c = Connection::open_in_memory().unwrap();
    c.execute_batch("CREATE TABLE kb_entity_resolution_op(libraryId TEXT NOT NULL,operationId TEXT NOT NULL,idempotencyKey TEXT NOT NULL,requestDigest TEXT NOT NULL,action TEXT NOT NULL,actor TEXT NOT NULL,reason TEXT NOT NULL,expectedGeneration INTEGER NOT NULL,expectedGraphHash TEXT NOT NULL,beforeJson TEXT NOT NULL,afterJson TEXT NOT NULL,reversible INTEGER NOT NULL,undoOf TEXT,createdAt TEXT,PRIMARY KEY(libraryId,operationId),UNIQUE(libraryId,idempotencyKey));").unwrap();
    migrate(&c).unwrap();
    assert!(c.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('kb_entity_resolution_op') WHERE name='resultJson')",[],|r|r.get::<_,bool>(0)).unwrap());
}
#[test]
fn missing_schema_lookup_never_creates_tables() {
    let c = Connection::open_in_memory().unwrap();
    assert!(accepted_map_conn(&c, "l", &["m".into()])
        .unwrap()
        .is_empty());
    assert_eq!(
        c.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}
#[test]
fn owner_only_and_strict_qualifier_candidates() {
    let f = Fixture::new();
    assert!(canonical_candidates_conn(&f.conn, "l", &Denied, 10).is_err());
    let a = canonical_candidates_conn(&f.conn, "l", &Owner, 10).unwrap();
    assert_eq!(a.len(), 1);
    assert_eq!(a[0].status, "proposed");
    assert_eq!(f.count("kb_entity_resolution"), 0);
    let (mut graph, _) = active_graph(&f.conn, "l").unwrap();
    for n in &mut graph.nodes {
        n.qualifier.clear();
    }
    f.conn
        .execute(
            "UPDATE kb_entity_generation SET graphJson=?1",
            [serde_json::to_string(&graph).unwrap()],
        )
        .unwrap();
    assert!(canonical_candidates_conn(&f.conn, "l", &Owner, 10)
        .unwrap()
        .is_empty());
}
#[test]
fn merge_idempotency_revoke_and_undo_preserve_mentions() {
    let f = Fixture::new();
    let r = f.request("merge", &["m0", "m1"], "merge");
    assert!(apply_owner_resolution(&f.conn, "l", &Denied, &r).is_err());
    let receipt = f.apply(&r).unwrap();
    assert_eq!(f.apply(&r).unwrap(), receipt);
    assert_eq!(f.count("kb_entity_resolution_op"), 1);
    let mut conflict = r.clone();
    conflict.reason = "changed".into();
    assert!(f
        .apply(&conflict)
        .unwrap_err()
        .contains("IDEMPOTENCY_CONFLICT"));
    let mut undo = f.request("undo", &[], "undo");
    undo.undo_of = Some(receipt.operation_id);
    let undone = f.apply(&undo).unwrap();
    assert!(!undone.reversible);
    assert_eq!(undone.status, "undone");
    assert_eq!(f.count("kb_entity_resolution"), 0);
    assert_eq!(f.count("kb_entity_canonical"), 0);
    assert_eq!(active_graph(&f.conn, "l").unwrap().0.nodes.len(), 4);
}
#[test]
fn undo_refuses_subsequent_edits_and_revoke_preserves_other_members() {
    let f = Fixture::new();
    let merge = f
        .apply(&f.request("merge", &["m0", "m1"], "merge"))
        .unwrap();
    f.apply(&f.request("revoke", &["m0"], "revoke")).unwrap();
    assert_eq!(
        f.conn
            .query_row("SELECT status FROM kb_entity_canonical", [], |r| r
                .get::<_, String>(0))
            .unwrap(),
        "active"
    );
    let mut undo = f.request("undo", &[], "undo-merge");
    undo.undo_of = Some(merge.operation_id);
    assert!(f.apply(&undo).unwrap_err().contains("UNDO_CONFLICT"));
    assert_eq!(f.count("kb_entity_resolution_op"), 2);
}
#[test]
fn split_requires_complete_disjoint_membership_and_undo_restores() {
    let f = Fixture::new();
    f.apply(&f.request("merge", &["m0", "m1", "m2"], "merge"))
        .unwrap();
    let mut split = f.request("split", &["m0", "m1"], "partial");
    split.groups = vec![
        ResolutionGroup {
            canonical_id: None,
            mention_ids: vec!["m0".into()],
        },
        ResolutionGroup {
            canonical_id: None,
            mention_ids: vec!["m1".into()],
        },
    ];
    assert!(f.apply(&split).unwrap_err().contains("WHOLE_CANONICAL"));
    split.mention_ids.push("m2".into());
    split.groups[1].mention_ids.push("m2".into());
    split.idempotency_key = "split".into();
    let receipt = f.apply(&split).unwrap();
    assert_eq!(receipt.canonical_ids.len(), 2);
    let mut undo = f.request("undo", &[], "undo-split");
    undo.undo_of = Some(receipt.operation_id);
    f.apply(&undo).unwrap();
    assert_eq!(
        accepted_map_conn(&f.conn, "l", &["m0".into(), "m1".into(), "m2".into()])
            .unwrap()
            .values()
            .collect::<BTreeSet<_>>()
            .len(),
        1
    );
}
#[test]
fn generation_hash_and_source_changes_never_reuse_mapping() {
    let f = Fixture::new();
    f.apply(&f.request("merge", &["m0", "m1"], "merge"))
        .unwrap();
    assert_eq!(
        accepted_map_conn(&f.conn, "l", &["m0".into()])
            .unwrap()
            .len(),
        1
    );
    let (mut g, _) = active_graph(&f.conn, "l").unwrap();
    g.source_revision = "r2".into();
    f.conn
        .execute(
            "UPDATE kb_entity_generation SET graphJson=?1",
            [serde_json::to_string(&g).unwrap()],
        )
        .unwrap();
    assert!(accepted_map_conn(&f.conn, "l", &["m0".into()])
        .unwrap()
        .is_empty());
    std::fs::write(f.root.join("source0.md"), "changed").unwrap();
    assert!(f
        .apply(&f.request("merge", &["m2", "m3"], "stale"))
        .unwrap_err()
        .contains("SOURCE_STALE"));
    assert_eq!(f.count("kb_entity_resolution_op"), 1);
}

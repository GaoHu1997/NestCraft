use super::*;
use std::path::PathBuf;

struct Fixture {
    conn: Connection,
    path: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("kb-graph-v4-{}.sqlite", crate::models::new_id("t")));
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,name TEXT,sourceKind TEXT,sourceRef TEXT,revision INTEGER,enabled INTEGER);
            INSERT INTO knowledge_library VALUES('kb','Knowledge','managed-directory','synthetic-root',1,1);
            CREATE TABLE project_library_grant(projectId TEXT,libraryId TEXT,readAllowed INTEGER,revision INTEGER);INSERT INTO project_library_grant VALUES('p','kb',1,1);
            CREATE TABLE knowledge_note_index(libraryId TEXT,noteId TEXT,title TEXT,relativeUri TEXT,PRIMARY KEY(libraryId,noteId));
            CREATE TABLE kb_library_state(libraryId TEXT PRIMARY KEY,indexEpoch INTEGER);INSERT INTO kb_library_state VALUES('kb',1);
            CREATE TABLE kb_snap_control(libraryId TEXT PRIMARY KEY,activeGeneration INTEGER,epoch INTEGER,sourceFence INTEGER);INSERT INTO kb_snap_control VALUES('kb',NULL,0,0);").unwrap();
        super::super::super::links::ensure_schema(&conn).unwrap();
        GRAPH_ROWS.with(|n| n.set(0));
        Self { conn, path }
    }
    fn node(&self, id: &str) {
        self.conn
            .execute(
                "INSERT OR IGNORE INTO knowledge_note_index VALUES('kb',?1,?2,?3)",
                params![id, format!("标题{id}"), format!("{id}.md")],
            )
            .unwrap();
    }
    fn edge(&self, from: &str, to: Option<&str>, name: &str, ordinal: usize) {
        self.node(from);
        if let Some(to) = to {
            self.node(to);
        }
        self.conn.execute("INSERT INTO kb_link(libraryId,sourceNoteId,sourcePath,sourceRevision,ordinal,rawTarget,name,targetPath,targetNoteId,heading,state,snippet) VALUES('kb',?1,'source.md','derived',?2,'[[link]]',?3,'target.md',?4,NULL,?5,'BODY_CANARY_MUST_NOT_RETURN')",params![from,ordinal as i64,name,to,if to.is_some(){"resolved"}else{"unresolved"}]).unwrap();
    }
    fn call(&self, id: Option<&str>, depth: usize, unresolved: bool) -> Result<Value, String> {
        graph(
            &self.conn,
            &json!({"projectId":"p","libraryId":"kb","noteId":id,"depth":depth,"onlyUnresolved":unresolved}),
        )
    }
    fn hook(&self, sql: &str) {
        let path = self.path.clone();
        let sql = sql.to_owned();
        BEFORE_GRAPH_HANDOFF.with(|h| {
            *h.borrow_mut() = Some(Box::new(move || {
                Connection::open(path).unwrap().execute_batch(&sql).unwrap()
            }))
        });
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        BEFORE_GRAPH_HANDOFF.with(|h| h.borrow_mut().take());
        let c = std::mem::replace(&mut self.conn, Connection::open_in_memory().unwrap());
        let _ = c.close();
        let _ = std::fs::remove_file(&self.path);
    }
}
fn valid(out: &Value) {
    assert!(size(out).unwrap() <= RESPONSE_BYTES);
    assert_eq!(out["source"], "derived-index");
    assert_eq!(out["sourceVerified"], false);
    assert_eq!(out["resolutionVerified"], false);
    assert!(!out.to_string().contains("BODY_CANARY"));
    let ids = out["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n["id"].as_str().unwrap())
        .collect::<BTreeSet<_>>();
    for edge in out["edges"].as_array().unwrap() {
        assert!(ids.contains(edge["from"].as_str().unwrap()));
        assert!(ids.contains(edge["to"].as_str().unwrap()));
    }
}
#[test]
fn graph_normal_outgoing_incoming_and_depth_preserve_real_edge_direction() {
    let f = Fixture::new();
    f.edge("a", Some("b"), "b", 0);
    f.edge("b", Some("c"), "c", 0);
    for center in ["a", "b"] {
        let out = f.call(Some(center), 1, false).unwrap();
        valid(&out);
        assert!(out["edges"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["from"] == "a" && e["to"] == "b"));
        assert!(!out["edges"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["from"] == e["to"]));
    }
    let d1 = f.call(Some("a"), 1, false).unwrap();
    assert_eq!(d1["nodeCount"], 2);
    assert_eq!(d1["edgeCount"], 1);
    let d2 = f.call(Some("a"), 2, false).unwrap();
    assert_eq!(d2["nodeCount"], 3);
    assert_eq!(d2["edgeCount"], 2);
    let overview = f.call(None, 3, false).unwrap();
    valid(&overview);
    assert_eq!(overview["nodeCount"], 3);
    assert_eq!(overview["edgeCount"], 2);
}
#[test]
fn graph_unresolved_virtual_nodes_are_bounded_and_do_not_recurse() {
    let f = Fixture::new();
    f.edge("a", None, "待补充文档", 0);
    f.edge("a", Some("b"), "b", 1);
    let out = f.call(Some("a"), 3, true).unwrap();
    valid(&out);
    assert_eq!(out["edgeCount"], 1);
    assert_eq!(out["nodeCount"], 2);
    assert!(out["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["id"] == "missing:待补充文档" && n["kind"] == "missing"));
}
#[test]
fn graph_long_multibyte_metadata_is_explicitly_incomplete_and_envelope_bounded() {
    let f = Fixture::new();
    f.edge("a", Some("b"), "b", 0);
    f.conn
        .execute(
            "UPDATE knowledge_note_index SET title=?1 WHERE noteId='a'",
            [format!("OversizedTitle{}", "界😀".repeat(4000))],
        )
        .unwrap();
    let out = f.call(Some("a"), 1, false).unwrap();
    valid(&out);
    assert_eq!(out["incomplete"], true);
    assert_eq!(out["edgeCount"], 1);
    f.conn
        .execute(
            "UPDATE knowledge_note_index SET relativeUri=?1 WHERE noteId='a'",
            ["路径".repeat(4000)],
        )
        .unwrap();
    let out = f.call(Some("a"), 1, false).unwrap();
    valid(&out);
    assert_eq!(out["incomplete"], true);
    assert_eq!(out["nodes"][0]["path"], "");
    f.conn
        .execute("UPDATE kb_link SET name=?1", ["长边名".repeat(4000)])
        .unwrap();
    let out = f.call(Some("a"), 1, false).unwrap();
    valid(&out);
    assert_eq!(out["incomplete"], true);
    assert_eq!(out["edgeCount"], 0);
}
#[test]
fn graph_json_escaping_never_exceeds_budget_or_leaves_dangling_edges() {
    let f = Fixture::new();
    for i in 0..100 {
        f.edge("center", Some(&format!("n{i}")), &"\u{0001}".repeat(500), i);
    }
    f.conn
        .execute(
            "UPDATE knowledge_note_index SET title=?1,relativeUri=?2",
            params!["\u{0001}".repeat(200), "\\\"".repeat(200)],
        )
        .unwrap();
    let out = f.call(Some("center"), 1, false).unwrap();
    valid(&out);
    assert_eq!(out["incomplete"], true);
    assert!(out["nodeCount"].as_u64().unwrap() <= 50);
    assert!(out["edgeCount"].as_u64().unwrap() <= 100);
}
#[test]
fn graph_many_unrelated_edges_are_not_loaded_for_a_small_neighborhood() {
    let f = Fixture::new();
    f.edge("center", Some("target"), "target", 0);
    for i in 0..5000 {
        f.edge(&format!("z{i}"), Some(&format!("t{i}")), "unrelated", 0);
    }
    GRAPH_ROWS.with(|n| n.set(0));
    let out = f.call(Some("center"), 1, false).unwrap();
    valid(&out);
    assert_eq!(out["edgeCount"], 1);
    assert_eq!(GRAPH_ROWS.with(|n| n.get()), 1);
}
#[test]
fn graph_shared_row_budget_is_not_reset_by_depth_or_frontier() {
    let f = Fixture::new();
    for i in 0..20 {
        f.edge("center", Some(&format!("n{i}")), "n", i);
        for j in 0..30 {
            f.edge(
                &format!("n{i}"),
                Some(&format!("n{}", (i + j) % 20)),
                "cycle",
                j,
            );
        }
    }
    GRAPH_ROWS.with(|n| n.set(0));
    let out = f.call(Some("center"), 3, false).unwrap();
    valid(&out);
    assert!(GRAPH_ROWS.with(|n| n.get()) <= CANDIDATE_ROWS);
    assert_eq!(out["incomplete"], true);
}
#[test]
fn graph_single_neighborhood_stops_materializing_after_candidate_limit() {
    let f = Fixture::new();
    f.node("center");
    f.node("target");
    let tx = f.conn.unchecked_transaction().unwrap();
    for i in 0..5000 {
        tx.execute("INSERT INTO kb_link(libraryId,sourceNoteId,sourcePath,sourceRevision,ordinal,rawTarget,name,targetPath,targetNoteId,heading,state,snippet) VALUES('kb','center','center.md','derived',?1,'[[target]]','target','target.md','target',NULL,'resolved','')",[i]).unwrap();
    }
    tx.commit().unwrap();
    GRAPH_ROWS.with(|n| n.set(0));
    let out = f.call(Some("center"), 3, false).unwrap();
    valid(&out);
    assert_eq!(out["edgeCount"], 1);
    assert_eq!(out["incomplete"], true);
    assert_eq!(GRAPH_ROWS.with(|n| n.get()), CANDIDATE_ROWS);
}
#[test]
fn graph_shared_candidate_byte_budget_stops_before_row_limit() {
    let f = Fixture::new();
    let from = "a".repeat(500);
    let to = "b".repeat(500);
    let name = "c".repeat(500);
    for i in 0..200 {
        f.edge(&from, Some(&to), &name, i);
    }
    GRAPH_ROWS.with(|n| n.set(0));
    let out = f.call(Some(&from), 3, false).unwrap();
    valid(&out);
    assert_eq!(out["incomplete"], true);
    assert!(GRAPH_ROWS.with(|n| n.get()) < CANDIDATE_ROWS);
}
#[test]
fn graph_long_identifiers_are_not_cut_into_different_node_identities() {
    let f = Fixture::new();
    let long = "x".repeat(8000);
    f.edge("center", Some(&long), "target", 0);
    let out = f.call(Some("center"), 1, false).unwrap();
    valid(&out);
    assert_eq!(out["incomplete"], true);
    assert_eq!(out["edgeCount"], 0);
    assert!(f.call(Some(&long), 1, false).is_err());
}
#[test]
fn graph_authorization_disable_and_wrong_library_fail_closed() {
    let f = Fixture::new();
    f.edge("a", Some("b"), "b", 0);
    assert!(graph(
        &f.conn,
        &json!({"projectId":"other","libraryId":"kb","noteId":"a"})
    )
    .is_err());
    assert!(graph(
        &f.conn,
        &json!({"projectId":"p","libraryId":"other","noteId":"a"})
    )
    .is_err());
    f.conn
        .execute(
            "UPDATE project_library_grant SET readAllowed=0,revision=revision+1",
            [],
        )
        .unwrap();
    assert!(f.call(Some("a"), 1, false).is_err());
    f.conn
        .execute(
            "UPDATE project_library_grant SET readAllowed=1,revision=revision+1",
            [],
        )
        .unwrap();
    f.conn
        .execute("UPDATE knowledge_library SET enabled=0", [])
        .unwrap();
    assert!(f.call(Some("a"), 1, false).is_err());
}
#[test]
fn graph_rechecks_grant_library_and_generations_after_read_transaction() {
    for sql in [
        "UPDATE project_library_grant SET readAllowed=0,revision=revision+1",
        "UPDATE project_library_grant SET revision=revision+1",
        "UPDATE knowledge_library SET enabled=0",
        "UPDATE knowledge_library SET sourceRef='moved'",
        "UPDATE knowledge_library SET revision=revision+1",
        "UPDATE kb_library_state SET indexEpoch=indexEpoch+1",
        "UPDATE kb_snap_control SET epoch=epoch+1",
    ] {
        let f = Fixture::new();
        f.edge("a", Some("b"), "b", 0);
        f.hook(sql);
        assert!(f.call(Some("a"), 1, false).is_err(), "must reject {sql}");
    }
}
#[test]
fn graph_missing_schema_is_read_only_and_does_not_create_it() {
    let f = Fixture::new();
    f.node("a");
    f.conn.execute("DROP TABLE kb_link", []).unwrap();
    assert!(f.call(Some("a"), 1, false).is_err());
    let exists: bool = f
        .conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='kb_link')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(!exists);
}

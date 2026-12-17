//! CR-137 P3 local probe: seeds a temporary SQLite DB and calls the real
//! model-extraction path against the configured local model endpoint.
use agent_workbench_lib::commands::knowledge::cards::{extract_model, graph};
use rusqlite::Connection;

fn main() {
    let path = std::env::temp_dir().join(format!("kb-card-probe-{}.sqlite", std::process::id()));
    let conn = Connection::open(&path).expect("open db");
    conn.execute_batch(
        "CREATE TABLE knowledge_library(id TEXT PRIMARY KEY,name TEXT,sourceKind TEXT,sourceRef TEXT,revision INTEGER,enabled INTEGER,createdAt INTEGER,icon TEXT,iconColor TEXT);
         CREATE TABLE knowledge_note_index(libraryId TEXT,noteId TEXT,title TEXT,relativeUri TEXT,contentHash TEXT,updatedAt INTEGER,PRIMARY KEY(libraryId,noteId));
         CREATE TABLE kb_chunk(chunkKey INTEGER PRIMARY KEY,libraryId TEXT,noteId TEXT,relativeUri TEXT,parseGeneration TEXT,sourceHash TEXT,ordinal INTEGER,kind TEXT,startByte INTEGER,endByte INTEGER,text TEXT,title TEXT,heading TEXT,startLine INTEGER,endLine INTEGER);
         CREATE TABLE project_library_grant(projectId TEXT,libraryId TEXT,readAllowed INTEGER,updatedAt INTEGER,actor TEXT,revision INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(projectId,libraryId));",
    ).expect("schema");
    conn.execute("INSERT INTO knowledge_library VALUES('lib','L','managed-directory','C:/tmp/kb-probe',0,1,0,NULL,NULL)", []).unwrap();
    conn.execute("INSERT INTO knowledge_note_index VALUES('lib','n1','知识库检索改造复盘','retrieval.md','h1',0)", []).unwrap();
    let text = "# 知识库检索改造复盘\n\n## 方法：枢纽优先检索\n1. 先构建方法卡与概念卡，作为跨文档关系的枢纽。\n2. 查询先命中枢纽卡，再沿「使用方法」「提供数据」展开到案例与数据。\n3. 最后回到原文片段取证。\n\n## 数据\n改造后抽象问题首屏命中率从 42% 提升到 71%，样本为 120 个真实问题。\n\n## 结论\n因此，先找方法再找证据的检索方式明显优于直接切片检索。\n\n## 开放问题\n问题：枢纽卡由谁维护、多久复核一次？";
    conn.execute("INSERT INTO kb_chunk VALUES(1,'lib','n1','retrieval.md','g1','h1',0,'body',0,?1,?2,'知识库检索改造复盘','方法：枢纽优先检索',1,10)", rusqlite::params![text.len() as i64, text]).unwrap();
    let summary = extract_model(&conn, "lib", Some("n1")).expect("extract");
    println!(
        "created={} skipped={} by_type={:?}",
        summary.created, summary.skipped, summary.by_type
    );
    let graph = graph(&conn, "lib", None).expect("graph");
    for card in graph.cards.iter().filter(|card| card.status == "proposed") {
        println!(
            "[{}] {} | quote={}",
            card.card_type,
            card.title,
            card.anchors
                .first()
                .map(|anchor| anchor.quote.clone())
                .unwrap_or_default()
        );
    }
    drop(conn);
    let _ = std::fs::remove_file(path);
}

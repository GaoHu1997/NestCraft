use super::*;
fn chunk(note: &str, path: &str, text: &str) -> SourceChunk {
    SourceChunk {
        note_id: note.into(),
        relative_uri: path.into(),
        title: path.into(),
        heading: String::new(),
        chunk_id: format!("c-{note}"),
        source_hash: format!("sha256:{:x}", Sha256::digest(text.as_bytes())),
        legacy_hash: super::super::super::files::hash(text.as_bytes()),
        text: text.into(),
    }
}
fn cancelled_no() -> AtomicBool {
    AtomicBool::new(false)
}
#[test]
fn default_local_gate_and_legacy_model_consent() {
    assert!(EntityConfig::default().validate().is_ok());
    assert!(!EntityConfig::default().model_enabled());
    let legacy:EntityConfig=serde_json::from_value(json!({"providerId":"p","modelId":"local-3b","protocol":"openai","sendBodyConsent":false,"inputCharBudget":1000,"outputTokenBudget":512,"maxRequests":2})).unwrap();
    assert!(legacy.model_enabled());
    assert!(legacy.validate().is_err());
    assert!(EntityConfig {
        send_body_consent: true,
        ..legacy
    }
    .validate()
    .is_ok());
}
#[test]
fn no_links_no_model_still_has_true_structure_and_isolated_document() {
    let chunks = [
        chunk(
            "a",
            "技术/架构.md",
            "# 架构\n\n## 存储\n\n普通正文，无双链。",
        ),
        chunk("b", "无标题.md", "纯正文"),
    ];
    let g = build("l", "r1", &chunks, &cancelled_no()).unwrap();
    assert_eq!(g.nodes.iter().filter(|n| n.kind == "文档").count(), 2);
    assert_eq!(g.nodes.iter().filter(|n| n.kind == "章节").count(), 2);
    assert!(g
        .edges
        .iter()
        .all(|e| e.origin == "structure" && e.directed));
    assert!(g.edges.iter().all(|e| e.evidence[0].model_id.is_empty()));
    assert!(build("l", "empty", &[], &cancelled_no())
        .unwrap()
        .nodes
        .is_empty());
}
#[test]
fn headings_links_cross_chunks_crlf_fences_and_duplicate_titles() {
    let base = chunk("a", "技术/a.md", "");
    let parts = [
        "# 相同\r\n\n## 小",
        "节\r\n[[b",
        "]]\r\n~~~~md\r\n## 假标题\r\n[[fake]]\r\n~~~\r\n",
        "## 仍假\r\n~~~~\r\n## 相同\r\n[[missing]]\n",
    ];
    let mut chunks = parts
        .iter()
        .enumerate()
        .map(|(i, text)| SourceChunk {
            text: (*text).into(),
            chunk_id: format!("c{i}"),
            ..base.clone()
        })
        .collect::<Vec<_>>();
    chunks.push(chunk("b", "技术/b.md", "# 相同\n"));
    let g = build("l", "r1", &chunks, &cancelled_no()).unwrap();
    assert_eq!(g.nodes.iter().filter(|n| n.kind == "章节").count(), 4);
    assert!(!g.nodes.iter().any(|n| n.label.contains("假")));
    assert_eq!(
        g.edges
            .iter()
            .filter(|e| e.origin == "explicit-link")
            .count(),
        1
    );
    assert!(g.nodes.iter().any(|n| n.label == "小节"));
    assert!(g.message.contains("1处未解析"));
}
#[test]
fn escaped_and_code_wikilinks_do_not_generate_confirmed_relationships() {
    let a = chunk(
        "a",
        "a.md",
        "`[[b]]` \\[[b]] <code class=\"x\">[[b]]</code> <!-- [[b]] --> 文本 [[b]]，再 [[b]]\n",
    );
    let b = chunk("b", "b.md", "# 真实目标\n");
    let g = build("l", "r", &[a, b], &cancelled_no()).unwrap();
    let edge = g
        .edges
        .iter()
        .find(|e| e.origin == "explicit-link")
        .unwrap();
    let quotes: Vec<_> = edge.evidence.iter().filter(|e| e.kind == "quote").collect();
    assert_eq!(quotes.len(), 2);
    assert!(quotes[1].quote_start_byte > quotes[0].quote_start_byte);
    assert!(edge
        .evidence
        .iter()
        .any(|e| e.kind == "path" && e.note_id == "b"));
}
fn db() -> Connection {
    let c = Connection::open_in_memory().unwrap();
    c.execute_batch("CREATE TABLE kb_embed(libraryId TEXT,noteId TEXT,chunkKey TEXT,sourcePath TEXT,revision TEXT,modelId TEXT,modelVersion TEXT,dim INTEGER,vector BLOB,preview TEXT);").unwrap();
    c
}
fn vector(c: &Connection, s: &SourceChunk, key: &str, revision: &str, version: &str, v: Vec<u8>) {
    c.execute(
        "INSERT INTO kb_embed VALUES('l',?1,?2,?3,?4,?5,?6,512,?7,'合成向量预览')",
        params![
            s.note_id,
            key,
            s.relative_uri,
            revision,
            super::super::super::semantic::MODEL_ID,
            version,
            v
        ],
    )
    .unwrap();
}
#[test]
fn stored_vectors_reuse_raw_hash_without_onnx_or_network_and_skip_stale() {
    // BOM/CRLF/Unicode are hashed as raw bytes by both producer and snapshot.
    let a = chunk("a", "a.md", "\u{feff}# 中文\r\n正文。\r\n");
    let b = chunk("b", "b.md", "# 另一篇\n正文。\n");
    let c = db();
    let values = vec![1u8; 512];
    vector(
        &c,
        &a,
        "b0000",
        &a.legacy_hash,
        super::super::super::semantic::MODEL_VERSION,
        values.clone(),
    );
    vector(
        &c,
        &b,
        "b0000",
        &b.legacy_hash,
        super::super::super::semantic::MODEL_VERSION,
        values.clone(),
    );
    let mut g = build("l", "r1", &[a.clone(), b.clone()], &cancelled_no()).unwrap();
    similarity(
        &mut g,
        "l",
        read_vectors(&c, "l", &[a.clone(), b.clone()]),
        &cancelled_no(),
    )
    .unwrap();
    let es: Vec<_> = g
        .edges
        .iter()
        .filter(|e| e.origin == "similarity")
        .collect();
    assert_eq!(es.len(), 1);
    assert!(!es[0].directed);
    assert_eq!(es[0].evidence.len(), 2);
    assert_eq!(g.similarity.vector_documents, 2);
    c.execute(
        "UPDATE kb_embed SET revision=?1 WHERE noteId='a'",
        [&a.source_hash],
    )
    .unwrap();
    let sample = [a.clone(), b.clone()];
    let v = read_vectors(&c, "l", &sample);
    assert_eq!(v.coverage.vector_documents, 1);
    assert_eq!(v.vectors.len(), 1);
    c.execute(
        "UPDATE kb_embed SET revision=?1,modelVersion='old' WHERE noteId='a'",
        [&a.legacy_hash],
    )
    .unwrap();
    assert_eq!(read_vectors(&c, "l", &[a, b]).coverage.vector_documents, 1);
}
#[test]
fn similarity_budget_zero_vectors_top_degree_and_non_fact_path() {
    let c = db();
    let mut chunks = vec![];
    for i in 0..140 {
        let s = chunk(&format!("n{i:03}"), &format!("{i}.md"), "正文");
        for j in 0..5 {
            vector(
                &c,
                &s,
                &format!("b{j:04}"),
                &s.legacy_hash,
                super::super::super::semantic::MODEL_VERSION,
                vec![1; 512],
            );
        }
        chunks.push(s);
    }
    let stored = read_vectors(&c, "l", &chunks);
    assert!(stored.coverage.truncated);
    assert_eq!(stored.vectors.len(), 512);
    let mut g = build("l", "r1", &chunks, &cancelled_no()).unwrap();
    similarity(&mut g, "l", stored, &cancelled_no()).unwrap();
    let edges: Vec<_> = g
        .edges
        .iter()
        .filter(|e| e.origin == "similarity")
        .collect();
    assert!(edges.len() <= 128);
    let mut degree = BTreeMap::<&str, usize>::new();
    for e in &edges {
        *degree.entry(&e.source).or_default() += 1;
        *degree.entry(&e.target).or_default() += 1;
    }
    assert!(degree.values().all(|&d| d <= 3));
    let edge = edges[0];
    let query = super::super::EntityQuery {
        kind: "path".into(),
        start: Some(edge.source.clone()),
        end: Some(edge.target.clone()),
        origin: Some("similarity".into()),
        include_similarity: true,
        ..Default::default()
    };
    assert!(!super::super::query_graph(g, &query).unwrap().found);
    c.execute("UPDATE kb_embed SET vector=zeroblob(512)", [])
        .unwrap();
    assert_eq!(read_vectors(&c, "l", &chunks).coverage.vector_chunks, 0);
}
#[test]
fn unavailable_embedding_table_is_nonblocking_and_does_not_initialize_model() {
    let c = Connection::open_in_memory().unwrap();
    let s = chunk("a", "a.md", "正文");
    let sample = [s];
    let stored = read_vectors(&c, "l", &sample);
    assert_eq!(stored.coverage.vector_chunks, 0);
    let mut g = build("l", "r1", &sample, &cancelled_no()).unwrap();
    similarity(&mut g, "l", stored, &cancelled_no()).unwrap();
    assert!(!g.nodes.is_empty());
    assert!(g.similarity.message.contains("无匹配向量不重算"));
}

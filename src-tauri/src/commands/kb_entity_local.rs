//! CR-113: deterministic structure + read-only, bounded stored-vector similarity.
//! Never loads a model, resolves a provider, schedules indexing or writes sources.
use super::*;
const MAX_NODES: usize = 10_000;
const MAX_EDGES: usize = 20_000;
const VECTOR_DOCS: usize = 128;
const VECTOR_BLOCKS: usize = 4;
const SIM_THRESHOLD: f64 = 0.82;
const SIM_TOP: usize = 3;
const SIM_EDGES: usize = 128;

fn document_id(library: &str, note: &str) -> String {
    digest(&format!("local-doc\0{library}\0{note}"))
}
fn directory_id(library: &str, path: &str) -> String {
    digest(&format!("local-dir\0{library}\0{path}"))
}
fn edge_id(source: &str, predicate: &str, target: &str) -> String {
    digest(&format!("local-edge\0{source}\0{predicate}\0{target}"))
}
fn evidence(
    chunk: &SourceChunk,
    revision: &str,
    kind: &str,
    quote: String,
    start: usize,
    rule: &str,
) -> Evidence {
    Evidence {
        kind: kind.into(),
        note_id: chunk.note_id.clone(),
        relative_uri: chunk.relative_uri.clone(),
        title: chunk.title.clone(),
        heading: chunk.heading.clone(),
        chunk_id: chunk.chunk_id.clone(),
        quote_end_byte: start + quote.len(),
        quote_start_byte: start,
        quote,
        source_hash: chunk.source_hash.clone(),
        source_revision: revision.into(),
        model_id: String::new(),
        provider_id: String::new(),
        rule_version: rule.into(),
        status: "resolved".into(),
    }
}
fn node(
    nodes: &mut BTreeMap<String, EntityNode>,
    id: String,
    label: &str,
    kind: &str,
    path: &str,
    note: &str,
) -> String {
    nodes.entry(id.clone()).or_insert_with(|| EntityNode {
        id: id.clone(),
        label: label.chars().take(200).collect(),
        kind: kind.into(),
        qualifier: path.into(),
        note_id: note.into(),
    });
    id
}
fn connect(
    edges: &mut BTreeMap<String, EntityEdge>,
    source: String,
    target: String,
    predicate: &str,
    origin: &str,
    ev: Evidence,
) {
    let id = edge_id(&source, predicate, &target);
    let edge = edges.entry(id.clone()).or_insert_with(|| EntityEdge {
        id,
        source,
        target,
        predicate: predicate.into(),
        origin: origin.into(),
        directed: true,
        score: None,
        evidence: vec![],
    });
    if !edge.evidence.iter().any(|e| {
        e.note_id == ev.note_id
            && e.chunk_id == ev.chunk_id
            && e.quote_start_byte == ev.quote_start_byte
            && e.quote == ev.quote
    }) {
        edge.evidence.push(ev);
    }
}
fn located(
    chunks: &[&SourceChunk],
    offset: usize,
    text: &str,
    revision: &str,
    kind: &str,
    rule: &str,
) -> Evidence {
    let mut base = 0;
    for chunk in chunks {
        if offset < base + chunk.text.len() {
            let start = offset - base;
            // A heading/link may cross parser chunks. Quote only the exact primary
            // substring in this immutable chunk; the heading/path describes context.
            let mut length = text.len().min(chunk.text.len() - start).min(4000);
            while !text.is_char_boundary(length) {
                length -= 1;
            }
            return evidence(chunk, revision, kind, text[..length].into(), start, rule);
        }
        base += chunk.text.len();
    }
    evidence(chunks[0], revision, kind, String::new(), 0, rule)
}

/// Conservative lexical gate for explicit wiki links. Delimiters in code,
/// escaped openers and HTML comments/raw code must not become graph facts.
#[derive(Default)]
struct LinkSyntax {
    ticks: usize,
    raw: Option<&'static str>,
}
impl LinkSyntax {
    fn links(&mut self, line: &str) -> Vec<(usize, super::super::links::ParsedLink)> {
        let bytes = line.as_bytes();
        let mut at = 0;
        let mut found = Vec::new();
        let lower = line.to_ascii_lowercase();
        while at < bytes.len() {
            if let Some(end) = self.raw {
                let Some(pos) = lower[at..].find(end) else {
                    break;
                };
                at += pos + end.len();
                self.raw = None;
                continue;
            }
            match bytes[at] {
                b'`' => {
                    let n = bytes[at..].iter().take_while(|&&b| b == b'`').count();
                    if self.ticks == n {
                        self.ticks = 0;
                    } else if self.ticks == 0 {
                        self.ticks = n;
                    }
                    at += n;
                }
                b'\\' if self.ticks == 0 => {
                    at += 1;
                    if at < bytes.len() && bytes[at].is_ascii_punctuation() {
                        at += 1;
                    }
                }
                b'<' if self.ticks == 0 => {
                    if lower[at..].starts_with("<!--") {
                        self.raw = Some("-->");
                        at += 4;
                        continue;
                    }
                    for (tag, end) in [("<code", "</code>"), ("<pre", "</pre>")] {
                        if lower[at..].strip_prefix(tag).is_some_and(|rest| {
                            rest.starts_with('>') || rest.starts_with(char::is_whitespace)
                        }) {
                            self.raw = Some(end);
                            break;
                        }
                    }
                    at += 1;
                }
                b'[' if self.ticks == 0 && bytes.get(at + 1) == Some(&b'[') => {
                    if let Some(end) = line[at + 2..].find("]]") {
                        let limit = at + 4 + end;
                        if let Some(link) = super::super::links::extract_links(&line[at..limit])
                            .into_iter()
                            .next()
                        {
                            found.push((at, link));
                        }
                        at = limit;
                    } else {
                        break;
                    }
                }
                _ => {
                    at += 1;
                }
            }
        }
        found
    }
}

pub(super) fn build(
    library: &str,
    revision: &str,
    chunks: &[SourceChunk],
    cancel: &AtomicBool,
) -> Result<EntityGraph, String> {
    let mut documents: BTreeMap<&str, Vec<&SourceChunk>> = BTreeMap::new();
    for chunk in chunks {
        documents.entry(&chunk.note_id).or_default().push(chunk);
    }
    let paths: Vec<String> = documents
        .values()
        .filter(|v| super::super::files::markdown(std::path::Path::new(&v[0].relative_uri)))
        .map(|v| v[0].relative_uri.clone())
        .collect();
    let by_path: BTreeMap<&str, &str> = documents
        .iter()
        .map(|(note, c)| (c[0].relative_uri.as_str(), *note))
        .collect();
    let mut nodes = BTreeMap::new();
    let mut edges = BTreeMap::new();
    let mut unresolved = 0;
    for (note, parts) in &documents {
        cancelled(cancel)?;
        let first = parts[0];
        let path = &first.relative_uri;
        let doc = node(
            &mut nodes,
            document_id(library, note),
            if first.title.is_empty() {
                path
            } else {
                &first.title
            },
            "文档",
            path,
            note,
        );
        let mut parent = node(
            &mut nodes,
            directory_id(library, ""),
            "知识库根目录",
            "目录",
            "",
            "",
        );
        let segments: Vec<_> = path.split('/').collect();
        let mut dir = String::new();
        for segment in segments.iter().take(segments.len().saturating_sub(1)) {
            if !dir.is_empty() {
                dir.push('/');
            }
            dir.push_str(segment);
            let next = node(
                &mut nodes,
                directory_id(library, &dir),
                segment,
                "目录",
                &dir,
                "",
            );
            connect(
                &mut edges,
                parent,
                next.clone(),
                "包含目录",
                "structure",
                evidence(first, revision, "path", String::new(), 0, "local-path-v1"),
            );
            parent = next;
        }
        connect(
            &mut edges,
            parent,
            doc.clone(),
            "包含文档",
            "structure",
            evidence(first, revision, "path", String::new(), 0, "local-path-v1"),
        );
        if super::super::files::markdown(std::path::Path::new(path)) {
            let text = parts.iter().map(|c| c.text.as_str()).collect::<String>();
            let mut offset = 0;
            let mut fence: Option<(char, usize)> = None;
            let mut stack: Vec<(usize, String)> = Vec::new();
            let mut heading_number = 0;
            let mut syntax = LinkSyntax::default();
            for line in text.split_inclusive('\n') {
                cancelled(cancel)?;
                if line.len() > 1024 * 1024 {
                    return Err(
                        "KB_ENTITY_LOCAL_LINE_LIMIT：本地关系单行超过1MiB，本轮未发布".into(),
                    );
                }
                let body = line.trim_end_matches(['\r', '\n']);
                let trimmed = body.trim_start_matches(' ');
                let indent = body.len() - trimmed.len();
                let marker = trimmed.chars().next();
                if indent <= 3 && matches!(marker, Some('`' | '~')) {
                    let marker = marker.unwrap();
                    let length = trimmed.chars().take_while(|&c| c == marker).count();
                    if length >= 3 {
                        let rest = &trimmed[length..];
                        match fence {
                            Some((old, min))
                                if old == marker && length >= min && rest.trim().is_empty() =>
                            {
                                fence = None
                            }
                            None if marker == '~' || !rest.contains('`') => {
                                fence = Some((marker, length))
                            }
                            _ => {}
                        }
                        offset += line.len();
                        continue;
                    }
                }
                if fence.is_none() && indent <= 3 {
                    let level = trimmed.bytes().take_while(|&c| c == b'#').count();
                    let rest = &trimmed[level..];
                    if (1..=6).contains(&level)
                        && (rest.is_empty() || rest.starts_with([' ', '\t']))
                    {
                        let mut title = rest.trim();
                        let without = title.trim_end_matches('#');
                        if without.ends_with([' ', '\t']) {
                            title = without.trim_end();
                        }
                        while stack.last().is_some_and(|(depth, _)| *depth >= level) {
                            stack.pop();
                        }
                        let id = node(
                            &mut nodes,
                            digest(&format!(
                                "local-heading\0{library}\0{note}\0{heading_number}\0{title}"
                            )),
                            title,
                            "章节",
                            path,
                            note,
                        );
                        heading_number += 1;
                        let mut ev = located(
                            parts,
                            offset,
                            body,
                            revision,
                            "heading",
                            "markdown-heading-v1",
                        );
                        ev.heading = title.into();
                        connect(
                            &mut edges,
                            stack
                                .last()
                                .map(|(_, id)| id.clone())
                                .unwrap_or_else(|| doc.clone()),
                            id.clone(),
                            if stack.is_empty() {
                                "包含章节"
                            } else {
                                "包含子章节"
                            },
                            "structure",
                            ev,
                        );
                        stack.push((level, id));
                    }
                    for (at, link) in syntax.links(line) {
                        let (state, target) =
                            super::super::links::resolve_target(&link.name, path, &paths);
                        if state == super::super::links::LinkState::Resolved {
                            if let Some(target) = target.as_deref().and_then(|p| by_path.get(p)) {
                                let mut ev = located(
                                    parts,
                                    offset + at,
                                    &link.raw,
                                    revision,
                                    "quote",
                                    "wikilink-v1",
                                );
                                ev.heading = stack
                                    .last()
                                    .and_then(|(_, id)| nodes.get(id))
                                    .map(|n| n.label.clone())
                                    .unwrap_or_default();
                                let target_id = document_id(library, target);
                                connect(
                                    &mut edges,
                                    doc.clone(),
                                    target_id.clone(),
                                    "引用文档",
                                    "explicit-link",
                                    ev,
                                );
                                let target_chunk = documents[*target][0];
                                connect(
                                    &mut edges,
                                    doc.clone(),
                                    target_id,
                                    "引用文档",
                                    "explicit-link",
                                    evidence(
                                        target_chunk,
                                        revision,
                                        "path",
                                        String::new(),
                                        0,
                                        "wikilink-target-v1",
                                    ),
                                );
                            }
                        } else {
                            unresolved += 1;
                        }
                    }
                }
                offset += line.len();
                if nodes.len() > MAX_NODES || edges.len() > MAX_EDGES {
                    return Err(
                        "KB_ENTITY_LOCAL_LIMIT：本地关系超过10000节点／20000边保护预算，本轮未发布"
                            .into(),
                    );
                }
            }
        }
        if nodes.len() > MAX_NODES || edges.len() > MAX_EDGES {
            return Err("KB_ENTITY_LOCAL_LIMIT：本地关系超过保护预算，本轮未发布".into());
        }
    }
    let empty = nodes.is_empty();
    Ok(EntityGraph {nodes:nodes.into_values().collect(),edges:edges.into_values().collect(),source_revision:revision.into(),generation:0,status:if empty{"empty"}else{"ready"}.into(),message:format!("本地结构和显式引用；只覆盖本轮可解析正文。{unresolved}处未解析／歧义引用未造确定边；不是自然语言事实抽取。"),truncated:false,similarity:SimilarityCoverage::default()})
}

struct Vector<'a> {
    source: &'a SourceChunk,
    key: String,
    preview: String,
    values: Vec<i8>,
    norm: f64,
}
pub(super) struct StoredVectors<'a> {
    vectors: Vec<Vector<'a>>,
    coverage: SimilarityCoverage,
}
/// SQL reads only. No model availability probe, inference, provider or scheduling.
pub(super) fn read_vectors<'a>(
    conn: &Connection,
    library: &str,
    chunks: &'a [SourceChunk],
) -> StoredVectors<'a> {
    let docs: BTreeMap<&str, &SourceChunk> =
        chunks.iter().map(|c| (c.note_id.as_str(), c)).collect();
    let mut result = StoredVectors {
        vectors: vec![],
        coverage: SimilarityCoverage {
            documents: docs.len(),
            truncated: docs.len() > VECTOR_DOCS,
            ..Default::default()
        },
    };
    for source in docs.values().take(VECTOR_DOCS) {
        if !source.legacy_hash.starts_with("fnv1a64:") {
            continue;
        }
        let Ok(mut stmt)=conn.prepare("SELECT chunkKey,preview,vector FROM kb_embed WHERE libraryId=?1 AND noteId=?2 AND sourcePath=?3 AND revision=?4 AND modelId=?5 AND modelVersion=?6 AND dim=512 AND length(vector)=512 ORDER BY chunkKey LIMIT 5") else {continue;};
        let Ok(rows) = stmt.query_map(
            params![
                library,
                source.note_id,
                source.relative_uri,
                source.legacy_hash,
                super::super::semantic::MODEL_ID,
                super::super::semantic::MODEL_VERSION
            ],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Vec<u8>>(2)?,
                ))
            },
        ) else {
            continue;
        };
        let rows = match rows.collect::<Result<Vec<_>, _>>() {
            Ok(v) => v,
            Err(_) => continue,
        };
        if rows.len() > VECTOR_BLOCKS {
            result.coverage.truncated = true;
        }
        let before = result.vectors.len();
        for (key, preview, blob) in rows.into_iter().take(VECTOR_BLOCKS) {
            let values: Vec<_> = blob.into_iter().map(|v| v as i8).collect();
            let norm = values
                .iter()
                .map(|&v| f64::from(v).powi(2))
                .sum::<f64>()
                .sqrt();
            if norm == 0.0 {
                continue;
            }
            result.vectors.push(Vector {
                source: *source,
                key,
                preview,
                values,
                norm,
            });
        }
        if result.vectors.len() > before {
            result.coverage.vector_documents += 1;
        }
    }
    result.coverage.vector_chunks = result.vectors.len();
    result.coverage.message=format!("已有新鲜BGE向量：{} / {}篇、{}块；最多128篇×前4块、Top3、128边、余弦阈值0.82。{}无匹配向量不重算；相近不是事实／概率，不参与有向路径。",result.coverage.vector_documents,docs.len(),result.vectors.len(),if result.coverage.truncated{"相近覆盖受预算截断。"}else{""});
    result
}
pub(super) fn similarity(
    graph: &mut EntityGraph,
    library: &str,
    stored: StoredVectors<'_>,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let mut pairs: BTreeMap<(String, String), (f64, usize, usize)> = BTreeMap::new();
    for (i, a) in stored.vectors.iter().enumerate() {
        cancelled(cancel)?;
        for (j, b) in stored.vectors.iter().enumerate().skip(i + 1) {
            if a.source.note_id == b.source.note_id {
                continue;
            }
            let score = a
                .values
                .iter()
                .zip(&b.values)
                .map(|(&x, &y)| f64::from(x) * f64::from(y))
                .sum::<f64>()
                / (a.norm * b.norm);
            if score < SIM_THRESHOLD {
                continue;
            }
            let key = (a.source.note_id.clone(), b.source.note_id.clone());
            let old = pairs.entry(key).or_insert((score, i, j));
            if score > old.0 {
                *old = (score, i, j);
            }
        }
    }
    let mut ranked: Vec<_> = pairs.into_iter().collect();
    ranked.sort_by(|a, b| b.1 .0.total_cmp(&a.1 .0).then(a.0.cmp(&b.0)));
    let mut degree = BTreeMap::<String, usize>::new();
    let mut count = 0;
    for ((a, b), (score, i, j)) in ranked {
        if count >= SIM_EDGES {
            break;
        }
        if degree.get(&a).copied().unwrap_or(0) >= SIM_TOP
            || degree.get(&b).copied().unwrap_or(0) >= SIM_TOP
        {
            continue;
        }
        let source = document_id(library, &a);
        let target = document_id(library, &b);
        let mut evs = vec![];
        for v in [&stored.vectors[i], &stored.vectors[j]] {
            let mut ev = evidence(
                &v.source,
                &graph.source_revision,
                "vector",
                v.preview.clone(),
                0,
                "stored-bge-neighbors-v1",
            );
            ev.chunk_id = format!("vector:{}", v.key);
            ev.quote_start_byte = 0;
            ev.quote_end_byte = 0;
            ev.model_id = super::super::semantic::MODEL_ID.into();
            ev.status = "non-factual".into();
            evs.push(ev);
        }
        graph.edges.push(EntityEdge {
            id: edge_id(&source, "语义相近", &target),
            source,
            target,
            predicate: "语义相近".into(),
            origin: "similarity".into(),
            directed: false,
            score: Some(score as f32),
            evidence: evs,
        });
        *degree.entry(a).or_default() += 1;
        *degree.entry(b).or_default() += 1;
        count += 1;
    }
    graph.similarity = stored.coverage;
    Ok(())
}

#[cfg(test)]
#[path = "kb_entity_local_tests.rs"]
mod tests;

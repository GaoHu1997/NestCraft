//! CR-171：全局统一命令与跨模块秒搜（`Ctrl+K` / `Ctrl+P`）。
//!
//! 在 `db::with_read_conn` 只读连接池与锁外有界文件树遍历中并行聚合：
//! 1) 项目空间 (`project`)
//! 2) 研发需求 (`requirement`: EPIC / FEAT / STORY / BUG)
//! 3) 已启用知识库文档标题与 FTS 全文片段 (`knowledge`，严格过滤 `.` 开头隐藏目录如 `.ai-md/`)
//! 4) 当前活跃项目代码文件名 (`file`)
//! 5) 服务器主机 (`server`)
//! 6) AI 会话历史 (`session`)

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::Instant;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalSearchHit {
    pub id: String,
    pub category: String,
    pub title: String,
    pub subtitle: String,
    pub badge: Option<String>,
    pub project_id: Option<String>,
    pub library_id: Option<String>,
    pub host_id: Option<String>,
    pub session_id: Option<String>,
    pub entity_id: Option<String>,
    pub path: Option<String>,
    pub score: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalSearchResponse {
    pub query: String,
    pub hits: Vec<GlobalSearchHit>,
    pub elapsed_ms: u64,
}

fn score_match(haystack: &str, needle_lower: &str) -> Option<i64> {
    if needle_lower.is_empty() {
        return Some(10);
    }
    let lower = haystack.to_lowercase();
    if lower == needle_lower {
        Some(120)
    } else if lower.starts_with(needle_lower) {
        Some(95)
    } else if let Some(pos) = lower.find(needle_lower) {
        Some((75_i64).saturating_sub((pos.min(40)) as i64))
    } else {
        None
    }
}

fn table_exists(conn: &Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type IN ('table','view') AND name=?1)",
        [name],
        |r| r.get::<_, bool>(0),
    )
    .unwrap_or(false)
}

fn is_hidden_rel_path(rel: &str) -> bool {
    rel.replace('\\', "/")
        .split('/')
        .any(|seg| seg.starts_with('.'))
}

pub fn execute_global_search(
    conn: &Connection,
    query: &str,
    active_project_id: Option<&str>,
    limit: usize,
) -> Result<GlobalSearchResponse, String> {
    let started = Instant::now();
    let trimmed = query.trim();
    let needle = trimmed.to_lowercase();
    let cap = limit.clamp(5, 80);
    let mut hits: Vec<GlobalSearchHit> = Vec::new();
    let mut active_root_uri: Option<(String, String)> = None;

    // 1. 项目
    if table_exists(conn, "project") {
        let mut stmt = conn
            .prepare("SELECT id, name, type, rootUri, updatedAt FROM project ORDER BY updatedAt DESC LIMIT 100")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;

        let mut count = 0usize;
        for row in rows.flatten() {
            let (id, name, kind, root_uri) = row;
            if active_project_id == Some(id.as_str()) && kind == "code" {
                active_root_uri = Some((id.clone(), root_uri.clone()));
            }
            let score = if needle.is_empty() {
                if count >= 6 {
                    continue;
                }
                90 - (count as i64 * 2)
            } else {
                match score_match(&name, &needle)
                    .or_else(|| score_match(&root_uri, &needle).map(|s| s - 15))
                {
                    Some(s) => {
                        s + if active_project_id == Some(id.as_str()) {
                            15
                        } else {
                            0
                        }
                    }
                    None => continue,
                }
            };
            count += 1;
            hits.push(GlobalSearchHit {
                id: id.clone(),
                category: "project".into(),
                title: name,
                subtitle: root_uri,
                badge: Some(if kind == "code" {
                    "研发项目".into()
                } else {
                    "办公项目".into()
                }),
                project_id: Some(id),
                library_id: None,
                host_id: None,
                session_id: None,
                entity_id: None,
                path: None,
                score,
            });
            if !needle.is_empty() && count >= 10 {
                break;
            }
        }
    }

    // 2. 需求 (EPIC / FEAT / STORY)
    if table_exists(conn, "requirement_index") && table_exists(conn, "project") {
        if needle.is_empty() {
            if let Some(pid) = active_project_id {
                let mut stmt = conn
                    .prepare(
                        "SELECT r.projectId, p.name, r.entityId, r.type, r.title, r.status, r.sourceUri
                         FROM requirement_index r JOIN project p ON p.id = r.projectId
                         WHERE r.projectId = ?1
                         ORDER BY r.indexedAt DESC LIMIT 6",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map([pid], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, String>(4)?,
                            r.get::<_, Option<String>>(5)?,
                            r.get::<_, String>(6)?,
                        ))
                    })
                    .map_err(|e| e.to_string())?;
                for (idx, row) in rows.flatten().enumerate() {
                    let (pid, pname, eid, rtype, title, status, source_uri) = row;
                    hits.push(GlobalSearchHit {
                        id: format!("{pid}:{eid}"),
                        category: "requirement".into(),
                        title: format!("{eid} · {title}"),
                        subtitle: match status.as_deref().filter(|s| !s.is_empty()) {
                            Some(st) => format!("{pname} · {st}"),
                            None => pname,
                        },
                        badge: Some(rtype.to_uppercase()),
                        project_id: Some(pid),
                        library_id: None,
                        host_id: None,
                        session_id: None,
                        entity_id: Some(eid),
                        path: Some(source_uri),
                        score: 80 - idx as i64,
                    });
                }
            }
        } else {
            let pattern = format!("%{}%", trimmed.replace('%', "").replace('_', ""));
            let mut stmt = conn
                .prepare(
                    "SELECT r.projectId, p.name, r.entityId, r.type, r.title, r.status, r.sourceUri
                     FROM requirement_index r JOIN project p ON p.id = r.projectId
                     WHERE LOWER(r.entityId) LIKE LOWER(?1) OR LOWER(r.title) LIKE LOWER(?1)
                     LIMIT 40",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([&pattern], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, Option<String>>(5)?,
                        r.get::<_, String>(6)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            let mut req_hits = Vec::new();
            for row in rows.flatten() {
                let (pid, pname, eid, rtype, title, status, source_uri) = row;
                let base = score_match(&eid, &needle)
                    .map(|s| s + 20)
                    .or_else(|| score_match(&title, &needle))
                    .unwrap_or(50);
                let boost = if active_project_id == Some(pid.as_str()) {
                    18
                } else {
                    0
                };
                req_hits.push(GlobalSearchHit {
                    id: format!("{pid}:{eid}"),
                    category: "requirement".into(),
                    title: format!("{eid} · {title}"),
                    subtitle: match status.as_deref().filter(|s| !s.is_empty()) {
                        Some(st) => format!("{pname} · {st}"),
                        None => pname,
                    },
                    badge: Some(rtype.to_uppercase()),
                    project_id: Some(pid),
                    library_id: None,
                    host_id: None,
                    session_id: None,
                    entity_id: Some(eid),
                    path: Some(source_uri),
                    score: base + boost,
                });
            }
            req_hits.sort_by(|a, b| b.score.cmp(&a.score));
            req_hits.truncate(12);
            hits.extend(req_hits);
        }
    }

    // 3. 已启用知识库文档（严格过滤 .ai-md 等隐藏路径）
    if table_exists(conn, "knowledge_library") && table_exists(conn, "knowledge_note_index") {
        if needle.is_empty() {
            let mut stmt = conn
                .prepare("SELECT id, name FROM knowledge_library WHERE enabled = 1 ORDER BY createdAt DESC LIMIT 4")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| e.to_string())?;
            for (idx, row) in rows.flatten().enumerate() {
                let (lib_id, lib_name) = row;
                hits.push(GlobalSearchHit {
                    id: format!("kb:{lib_id}"),
                    category: "knowledge".into(),
                    title: lib_name,
                    subtitle: "知识库空间".into(),
                    badge: Some("知识库".into()),
                    project_id: None,
                    library_id: Some(lib_id),
                    host_id: None,
                    session_id: None,
                    entity_id: None,
                    path: None,
                    score: 70 - idx as i64,
                });
            }
        } else {
            let pattern = format!("%{}%", trimmed.replace('%', "").replace('_', ""));
            let mut stmt = conn
                .prepare(
                    "SELECT n.libraryId, l.name, n.noteId, n.title, n.relativeUri
                     FROM knowledge_note_index n
                     JOIN knowledge_library l ON l.id = n.libraryId
                     WHERE l.enabled = 1
                       AND (LOWER(n.title) LIKE LOWER(?1) OR LOWER(n.relativeUri) LIKE LOWER(?1))
                     ORDER BY n.updatedAt DESC LIMIT 24",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([&pattern], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            let mut seen_notes = std::collections::HashSet::new();
            let mut kb_count = 0usize;
            for row in rows.flatten() {
                let (lib_id, lib_name, note_id, title, rel_uri) = row;
                if is_hidden_rel_path(&rel_uri) || is_hidden_rel_path(&note_id) {
                    continue;
                }
                seen_notes.insert(format!("{lib_id}:{note_id}"));
                let sc = score_match(&title, &needle)
                    .or_else(|| score_match(&rel_uri, &needle))
                    .unwrap_or(55);
                hits.push(GlobalSearchHit {
                    id: format!("{lib_id}:{note_id}"),
                    category: "knowledge".into(),
                    title,
                    subtitle: format!("{lib_name} · {rel_uri}"),
                    badge: Some("文档".into()),
                    project_id: None,
                    library_id: Some(lib_id),
                    host_id: None,
                    session_id: None,
                    entity_id: Some(note_id),
                    path: Some(rel_uri),
                    score: sc,
                });
                kb_count += 1;
                if kb_count >= 10 {
                    break;
                }
            }

            // FTS5 全文补充命中
            if kb_count < 10 && table_exists(conn, "kb_fts") {
                let safe_phrase = format!("\"{}\"", trimmed.replace('"', " "));
                if let Ok(mut fts_stmt) = conn.prepare(
                    "SELECT f.libraryId, l.name, f.noteId, COALESCE(n.title, f.noteId), COALESCE(n.relativeUri, f.noteId)
                     FROM kb_fts f
                     JOIN knowledge_library l ON l.id = f.libraryId AND l.enabled = 1
                     LEFT JOIN knowledge_note_index n ON n.libraryId = f.libraryId AND n.noteId = f.noteId
                     WHERE kb_fts MATCH ?1 LIMIT 12",
                ) {
                    if let Ok(fts_rows) = fts_stmt.query_map([&safe_phrase], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, String>(4)?,
                        ))
                    }) {
                        for row in fts_rows.flatten() {
                            let (lib_id, lib_name, note_id, title, rel_uri) = row;
                            if is_hidden_rel_path(&rel_uri) || is_hidden_rel_path(&note_id) {
                                continue;
                            }
                            let key = format!("{lib_id}:{note_id}");
                            if !seen_notes.insert(key.clone()) {
                                continue;
                            }
                            hits.push(GlobalSearchHit {
                                id: key,
                                category: "knowledge".into(),
                                title,
                                subtitle: format!("{lib_name} · 正文命中 ({rel_uri})"),
                                badge: Some("全文".into()),
                                project_id: None,
                                library_id: Some(lib_id),
                                host_id: None,
                                session_id: None,
                                entity_id: Some(note_id),
                                path: Some(rel_uri),
                                score: 52,
                            });
                            kb_count += 1;
                            if kb_count >= 10 {
                                break;
                            }
                        }
                    }
                }
            }
        }
    }

    // 4. 服务器主机
    if table_exists(conn, "server_host") {
        let mut stmt = conn
            .prepare("SELECT id, name, host, port, username FROM server_host ORDER BY createdAt DESC LIMIT 30")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, String>(4)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut srv_count = 0usize;
        for row in rows.flatten() {
            let (id, name, host, port, username) = row;
            let endpoint = format!("{username}@{host}:{port}");
            let sc = if needle.is_empty() {
                if srv_count >= 3 {
                    continue;
                }
                62 - srv_count as i64
            } else {
                match score_match(&name, &needle).or_else(|| score_match(&endpoint, &needle)) {
                    Some(s) => s,
                    None => continue,
                }
            };
            srv_count += 1;
            hits.push(GlobalSearchHit {
                id: id.clone(),
                category: "server".into(),
                title: name,
                subtitle: endpoint,
                badge: Some("SSH".into()),
                project_id: None,
                library_id: None,
                host_id: Some(id),
                session_id: None,
                entity_id: None,
                path: None,
                score: sc,
            });
            if srv_count >= 6 {
                break;
            }
        }
    }

    // 5. AI 会话历史
    if table_exists(conn, "session") {
        if needle.is_empty() {
            let mut stmt = conn
                .prepare(
                    "SELECT id, title, projectId, serverId, runner, cliId
                     FROM session
                     WHERE title <> '新会话'
                     ORDER BY updatedAt DESC LIMIT 4",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, Option<String>>(5)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for (idx, row) in rows.flatten().enumerate() {
                let (sid, title, pid, srv_id, runner, cli_id) = row;
                hits.push(GlobalSearchHit {
                    id: sid.clone(),
                    category: "session".into(),
                    title,
                    subtitle: format!("最近 AI 会话 · {}", cli_id.as_deref().unwrap_or(&runner)),
                    badge: Some("会话".into()),
                    project_id: pid,
                    library_id: None,
                    host_id: srv_id,
                    session_id: Some(sid),
                    entity_id: None,
                    path: None,
                    score: 58 - idx as i64,
                });
            }
        } else {
            let pattern = format!("%{}%", trimmed.replace('%', "").replace('_', ""));
            let mut stmt = conn
                .prepare(
                    "SELECT id, title, projectId, serverId, runner, cliId
                     FROM session
                     WHERE LOWER(title) LIKE LOWER(?1)
                     ORDER BY updatedAt DESC LIMIT 8",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![pattern], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, Option<String>>(5)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for row in rows.flatten() {
                let (sid, title, pid, srv_id, runner, cli_id) = row;
                let sc = score_match(&title, &needle).unwrap_or(48);
                hits.push(GlobalSearchHit {
                    id: sid.clone(),
                    category: "session".into(),
                    title,
                    subtitle: format!("AI 会话 · {}", cli_id.as_deref().unwrap_or(&runner)),
                    badge: Some("会话".into()),
                    project_id: pid,
                    library_id: None,
                    host_id: srv_id,
                    session_id: Some(sid),
                    entity_id: None,
                    path: None,
                    score: sc,
                });
            }
        }
    }

    // 6. 当前活跃研发项目代码文件名快速检索（对标 Ctrl+P）
    if !needle.is_empty() {
        if let Some((pid, root_str)) = active_root_uri {
            let root_path = Path::new(&root_str);
            if root_path.is_dir() {
                let mut file_hits = Vec::new();
                let mut scanned = 0usize;
                let walker = ignore::WalkBuilder::new(root_path)
                    .max_depth(Some(7))
                    .hidden(true)
                    .git_ignore(true)
                    .build();
                for entry in walker.flatten() {
                    if !entry.file_type().is_some_and(|ft| ft.is_file()) {
                        continue;
                    }
                    scanned += 1;
                    if scanned > 3500 {
                        break;
                    }
                    let Ok(rel) = entry.path().strip_prefix(root_path) else {
                        continue;
                    };
                    let rel_str = rel.to_string_lossy().replace('\\', "/");
                    let file_name = entry.file_name().to_string_lossy();
                    let Some(sc) = score_match(&file_name, &needle)
                        .map(|s| s + 12)
                        .or_else(|| score_match(&rel_str, &needle))
                    else {
                        continue;
                    };
                    file_hits.push(GlobalSearchHit {
                        id: format!("file:{pid}:{rel_str}"),
                        category: "file".into(),
                        title: file_name.to_string(),
                        subtitle: rel_str.clone(),
                        badge: Some("文件".into()),
                        project_id: Some(pid.clone()),
                        library_id: None,
                        host_id: None,
                        session_id: None,
                        entity_id: None,
                        path: Some(rel_str),
                        score: sc,
                    });
                }
                file_hits.sort_by(|a, b| {
                    b.score
                        .cmp(&a.score)
                        .then_with(|| a.subtitle.len().cmp(&b.subtitle.len()))
                });
                file_hits.truncate(12);
                hits.extend(file_hits);
            }
        }
    }

    hits.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.title.cmp(&b.title)));
    hits.truncate(cap);

    Ok(GlobalSearchResponse {
        query: trimmed.to_string(),
        hits,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

#[tauri::command]
pub async fn global_search(
    query: String,
    active_project_id: Option<String>,
    limit: Option<usize>,
) -> Result<GlobalSearchResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::db::with_read_conn(|conn| {
            execute_global_search(
                conn,
                &query,
                active_project_id.as_deref(),
                limit.unwrap_or(36),
            )
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn global_search_aggregates_across_categories_and_hides_dot_ai_md() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE project (id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, rootUri TEXT NOT NULL, updatedAt INTEGER NOT NULL);
             CREATE TABLE requirement_index (projectId TEXT NOT NULL, entityId TEXT NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL, status TEXT, sourceUri TEXT NOT NULL, indexedAt INTEGER NOT NULL);
             CREATE TABLE knowledge_library (id TEXT PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL, createdAt INTEGER NOT NULL);
             CREATE TABLE knowledge_note_index (libraryId TEXT NOT NULL, noteId TEXT NOT NULL, title TEXT NOT NULL, relativeUri TEXT NOT NULL, updatedAt INTEGER NOT NULL);
             CREATE TABLE server_host (id TEXT PRIMARY KEY, name TEXT NOT NULL, host TEXT NOT NULL, port INTEGER NOT NULL, username TEXT NOT NULL, createdAt INTEGER NOT NULL);
             INSERT INTO project VALUES ('p1', 'NestCraft Core', 'code', 'D:/repo', 100);
             INSERT INTO requirement_index VALUES ('p1', 'STORY-170', 'story', '统一正逆向编排', '开发中', 'docs/Plan/Story/STORY-170.md', 200);
             INSERT INTO knowledge_library VALUES ('kb1', '架构手册', 1, 100);
             INSERT INTO knowledge_note_index VALUES ('kb1', 'n1', '编排设计指南', 'guides/orchestration.md', 300);
             INSERT INTO knowledge_note_index VALUES ('kb1', '.ai-md/n2.ai.md', '编排隐藏中转', '.ai-md/n2.ai.md', 301);
             INSERT INTO server_host VALUES ('h1', '编排构建机', '10.0.0.8', 22, 'ubuntu', 150);",
        )
        .unwrap();

        let empty_res = execute_global_search(&conn, "", Some("p1"), 30).unwrap();
        assert!(!empty_res.hits.is_empty());

        let res = execute_global_search(&conn, "编排", Some("p1"), 30).unwrap();
        assert!(res
            .hits
            .iter()
            .any(|h| h.category == "requirement" && h.entity_id.as_deref() == Some("STORY-170")));
        assert!(res
            .hits
            .iter()
            .any(|h| h.category == "knowledge" && h.entity_id.as_deref() == Some("n1")));
        assert!(res
            .hits
            .iter()
            .any(|h| h.category == "server" && h.host_id.as_deref() == Some("h1")));
        // 隐藏 .ai-md 中转文件绝不泄漏
        assert!(!res
            .hits
            .iter()
            .any(|h| h.path.as_deref().unwrap_or("").contains(".ai-md")));
    }
}

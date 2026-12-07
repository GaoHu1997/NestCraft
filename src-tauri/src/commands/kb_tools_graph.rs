//! Bounded derived-index graph. No original body or snippet is materialized.
use super::{check_access, opt_str, opt_usize, GRAPH_MAX_DEPTH, GRAPH_MAX_EDGES, GRAPH_MAX_NODES};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

const RESPONSE_BYTES: usize = 8192;
const CANDIDATE_ROWS: usize = 256;
const CANDIDATE_BYTES: usize = 32 * 1024;
const FIELD_BYTES: usize = 512;
const LABEL_BYTES: usize = 256;

#[derive(Debug, PartialEq)]
struct Fence {
    library_revision: i64,
    root: String,
    grant: Option<i64>,
    index: Option<i64>,
    snapshot: Option<(Option<i64>, i64, i64)>,
}
fn fence(conn: &Connection, library: &str, project: Option<&str>) -> Result<Fence, String> {
    check_access(conn, library, project)?;
    let (library_revision,root):(_,Option<String>)=conn.query_row("SELECT revision,CASE WHEN length(CAST(sourceRef AS BLOB))<=32768 THEN sourceRef END FROM knowledge_library WHERE id=?1 AND enabled=1",[library],|r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|"KB_ACCESS_DENIED: 图谱知识库已停用")?;
    let root = root.ok_or("BUDGET_EXCEEDED: 图谱库来源身份过长")?;
    let grant=project.map(|p|conn.query_row("SELECT revision FROM project_library_grant WHERE projectId=?1 AND libraryId=?2 AND readAllowed=1",params![p,library],|r|r.get::<_,i64>(0)).map_err(|_|"KB_ACCESS_DENIED: 图谱授权已撤销")).transpose()?;
    let index = conn
        .query_row(
            "SELECT indexEpoch FROM kb_library_state WHERE libraryId=?1",
            [library],
            |r| r.get(0),
        )
        .optional()
        .map_err(|_| "INDEX_PENDING: 图谱索引状态不可用")?;
    let snapshot = conn
        .query_row(
            "SELECT activeGeneration,epoch,sourceFence FROM kb_snap_control WHERE libraryId=?1",
            [library],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|_| "INDEX_PENDING: 图谱快照状态不可用")?;
    Ok(Fence {
        library_revision,
        root,
        grant,
        index,
        snapshot,
    })
}
#[derive(Default)]
struct Budget {
    rows: usize,
    bytes: usize,
    incomplete: bool,
}
impl Budget {
    fn row(&mut self, bytes: usize) -> bool {
        self.rows += 1;
        #[cfg(test)]
        GRAPH_ROWS.with(|n| n.set(n.get() + 1));
        if self.rows >= CANDIDATE_ROWS {
            self.incomplete = true;
        }
        if self.bytes.saturating_add(bytes) > CANDIDATE_BYTES {
            self.bytes = CANDIDATE_BYTES;
            self.incomplete = true;
            false
        } else {
            self.bytes += bytes;
            true
        }
    }
    fn remaining(&self) -> usize {
        if self.bytes >= CANDIDATE_BYTES {
            0
        } else {
            CANDIDATE_ROWS.saturating_sub(self.rows)
        }
    }
}
#[derive(Clone)]
struct Edge {
    from: String,
    to: Option<String>,
    state: String,
    name: String,
}
fn candidates(
    conn: &Connection,
    library: &str,
    note: Option<&str>,
    incoming: bool,
    unresolved: bool,
    budget: &mut Budget,
) -> Result<Vec<Edge>, String> {
    let limit = budget.remaining();
    if limit == 0 {
        budget.incomplete = true;
        return Ok(vec![]);
    }
    // CASE bounds each materialized field before rusqlite allocates its String.
    // Direction-specific predicates retain the existing source/target indexes.
    let predicate = if note.is_none() {
        ""
    } else if incoming {
        " AND targetNoteId=?3"
    } else {
        " AND sourceNoteId=?3"
    };
    let sql = format!(
        "SELECT CASE WHEN length(CAST(sourceNoteId AS BLOB))<=512 THEN sourceNoteId END,
        CASE WHEN length(CAST(targetNoteId AS BLOB))<=512 THEN targetNoteId END,
        CASE WHEN length(CAST(name AS BLOB))<=512 THEN name END,
        targetNoteId IS NULL FROM kb_link WHERE libraryId=?1 AND state=?2{predicate} LIMIT ?4"
    );
    let state = if unresolved { "unresolved" } else { "resolved" };
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|_| "INDEX_PENDING: 图谱派生索引不可用")?;
    let mut rows = stmt
        .query(params![library, state, note, limit as i64])
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let from: Option<String> = row.get(0).map_err(|e| e.to_string())?;
        let to: Option<String> = row.get(1).map_err(|e| e.to_string())?;
        let name: Option<String> = row.get(2).map_err(|e| e.to_string())?;
        let null_target: bool = row.get(3).map_err(|e| e.to_string())?;
        let bytes = from.as_ref().map_or(0, String::len)
            + to.as_ref().map_or(0, String::len)
            + name.as_ref().map_or(0, String::len)
            + state.len();
        if !budget.row(bytes) {
            break;
        }
        let (Some(from), Some(name)) = (from, name) else {
            budget.incomplete = true;
            continue;
        };
        if from.is_empty() || (!null_target && to.is_none()) || (!unresolved && to.is_none()) {
            budget.incomplete = true;
            continue;
        }
        out.push(Edge {
            from,
            to,
            state: state.into(),
            name,
        });
    }
    Ok(out)
}
#[derive(Clone)]
struct Node {
    label: String,
    path: String,
    virtual_node: bool,
}
fn node(conn: &Connection, library: &str, id: &str, budget: &mut Budget) -> Result<Node, String> {
    if id.len() > FIELD_BYTES {
        return Err("BUDGET_EXCEEDED: 图谱身份过长".into());
    }
    let value: Option<(Vec<u8>, Option<String>, bool)> = conn
        .query_row(
            "SELECT substr(CAST(title AS BLOB),1,256),
        CASE WHEN length(CAST(relativeUri AS BLOB))<=512 THEN relativeUri END,
        length(CAST(title AS BLOB))>256 FROM knowledge_note_index WHERE libraryId=?1 AND noteId=?2",
            params![library, id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|_| "INDEX_CHANGED: 图谱节点元数据不可读")?;
    let Some((label, path, clipped)) = value else {
        budget.incomplete = true;
        return Ok(Node {
            label: id.into(),
            path: String::new(),
            virtual_node: false,
        });
    };
    // SQLite byte prefix can end within UTF-8; validate and keep only its valid prefix.
    let valid = match std::str::from_utf8(&label) {
        Ok(s) => s,
        Err(e) => std::str::from_utf8(&label[..e.valid_up_to()])
            .map_err(|_| "INDEX_CHANGED: 图谱标题编码无效")?,
    };
    let label = clip_utf8(valid, LABEL_BYTES);
    if clipped || path.is_none() {
        budget.incomplete = true;
    }
    Ok(Node {
        label,
        path: path.unwrap_or_default(),
        virtual_node: false,
    })
}
fn clip_utf8(text: &str, max: usize) -> String {
    let mut end = text.len().min(max);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_string()
}
fn output(
    library: &str,
    center: &Option<String>,
    depth: usize,
    unresolved: bool,
    nodes: &BTreeMap<String, Node>,
    edges: &[Edge],
    incomplete: bool,
) -> Value {
    let mut degree = BTreeMap::<&str, usize>::new();
    for e in edges {
        *degree.entry(&e.from).or_default() += 1;
        *degree.entry(e.to.as_deref().unwrap()).or_default() += 1;
    }
    let nodes=nodes.iter().map(|(id,n)|json!({"id":id,"label":n.label,"path":n.path,"kind":if n.virtual_node{"missing"}else{"note"},"degree":degree.get(id.as_str()).copied().unwrap_or(0)})).collect::<Vec<_>>();
    let edges = edges
        .iter()
        .map(|e| json!({"from":e.from,"to":e.to,"state":e.state,"rawTarget":e.name}))
        .collect::<Vec<_>>();
    json!({"libraryId":library,"center":center,"depth":depth,"onlyUnresolved":unresolved,"nodeCount":nodes.len(),"edgeCount":edges.len(),
        "nodes":nodes,"edges":edges,"truncated":incomplete,"incomplete":incomplete,"source":"derived-index","sourceVerified":false,"resolutionVerified":false})
}
fn size(value: &Value) -> Result<usize, String> {
    serde_json::to_vec(value)
        .map(|v| v.len())
        .map_err(|e| e.to_string())
}
fn add_edge(
    conn: &Connection,
    library: &str,
    edge: Edge,
    center: &Option<String>,
    depth: usize,
    unresolved: bool,
    nodes: &mut BTreeMap<String, Node>,
    edges: &mut Vec<Edge>,
    seen: &mut BTreeSet<(String, String, String)>,
    budget: &mut Budget,
) -> Result<bool, String> {
    let virtual_node = edge.to.is_none();
    let target = edge
        .to
        .clone()
        .unwrap_or_else(|| format!("missing:{}", edge.name));
    let key = (edge.from.clone(), target.clone(), edge.state.clone());
    if seen.contains(&key) {
        return Ok(true);
    }
    let mut proposed = nodes.clone();
    for id in [&edge.from, &target] {
        if !proposed.contains_key(id) {
            if proposed.len() >= GRAPH_MAX_NODES {
                budget.incomplete = true;
                return Ok(false);
            }
            let value = if virtual_node && id == &target {
                Node {
                    label: edge.name.clone(),
                    path: String::new(),
                    virtual_node: true,
                }
            } else {
                node(conn, library, id, budget)?
            };
            proposed.insert(id.clone(), value);
        }
    }
    if edges.len() >= GRAPH_MAX_EDGES {
        budget.incomplete = true;
        return Ok(false);
    }
    let mut edge = edge;
    edge.to = Some(target);
    edges.push(edge);
    if size(&output(
        library, center, depth, unresolved, &proposed, edges, true,
    ))? > RESPONSE_BYTES
    {
        edges.pop();
        budget.incomplete = true;
        return Ok(false);
    }
    *nodes = proposed;
    seen.insert(key);
    Ok(true)
}

#[cfg(test)]
thread_local! {static BEFORE_GRAPH_HANDOFF:std::cell::RefCell<Option<Box<dyn FnOnce()>>>=std::cell::RefCell::new(None);static GRAPH_ROWS:std::cell::Cell<usize>=const{std::cell::Cell::new(0)};}

pub(super) fn graph(conn: &Connection, args: &Value) -> Result<Value, String> {
    let project = opt_str(args, "projectId");
    let center = opt_str(args, "noteId");
    let hint = opt_str(args, "libraryId");
    if project.as_ref().is_some_and(|v| v.len() > FIELD_BYTES)
        || center.as_ref().is_some_and(|v| v.len() > FIELD_BYTES)
        || hint.as_ref().is_some_and(|v| v.len() > FIELD_BYTES)
    {
        return Err("BUDGET_EXCEEDED: 图谱请求身份过长".into());
    }
    let depth = opt_usize(args, "depth")
        .unwrap_or(1)
        .clamp(1, GRAPH_MAX_DEPTH);
    let unresolved = args
        .get("onlyUnresolved")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let library = if let Some(hint) = hint {
        hint
    } else {
        let mut stmt=tx.prepare("SELECT CASE WHEN length(CAST(l.id AS BLOB))<=512 THEN l.id END FROM knowledge_library l WHERE l.enabled=1 AND (?1 IS NULL OR EXISTS(SELECT 1 FROM project_library_grant g WHERE g.libraryId=l.id AND g.projectId=?1 AND g.readAllowed=1)) AND (?2 IS NULL OR EXISTS(SELECT 1 FROM knowledge_note_index n WHERE n.libraryId=l.id AND n.noteId=?2)) ORDER BY l.id LIMIT 2").map_err(|e|e.to_string())?;
        let libs = stmt
            .query_map(params![project, center], |r| r.get::<_, Option<String>>(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        let libs = libs
            .into_iter()
            .map(|v| v.ok_or("BUDGET_EXCEEDED: 图谱知识库身份过长"))
            .collect::<Result<Vec<_>, _>>()?;
        if center.is_some() && libs.len() > 1 {
            return Err("KB_NOTE_AMBIGUOUS: 图谱笔记跨库不唯一".into());
        }
        libs.into_iter()
            .next()
            .ok_or("KB_ACCESS_DENIED: 没有可见的图谱知识库")?
    };
    if library.len() > FIELD_BYTES {
        return Err("BUDGET_EXCEEDED: 图谱知识库身份过长".into());
    }
    let original = fence(&tx, &library, project.as_deref())?;
    let mut budget = Budget::default();
    let mut nodes = BTreeMap::new();
    let mut edges = Vec::new();
    let mut seen = BTreeSet::new();
    if let Some(id) = &center {
        let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM knowledge_note_index WHERE libraryId=?1 AND noteId=?2)",params![library,id],|r|r.get(0)).map_err(|e|e.to_string())?;
        if !exists {
            return Err("KB_NOTE_NOT_FOUND: 图谱中心不属于所选库".into());
        }
        nodes.insert(id.clone(), node(&tx, &library, id, &mut budget)?);
        let mut queue = VecDeque::from([(id.clone(), 0usize)]);
        let mut visited = BTreeSet::from([id.clone()]);
        'walk: while let Some((current, level)) = queue.pop_front() {
            if level >= depth {
                continue;
            }
            for incoming in [false, true] {
                for edge in candidates(
                    &tx,
                    &library,
                    Some(&current),
                    incoming,
                    unresolved,
                    &mut budget,
                )? {
                    let neighbor = if incoming {
                        Some(edge.from.clone())
                    } else {
                        edge.to.clone()
                    };
                    if !add_edge(
                        &tx,
                        &library,
                        edge,
                        &center,
                        depth,
                        unresolved,
                        &mut nodes,
                        &mut edges,
                        &mut seen,
                        &mut budget,
                    )? {
                        break 'walk;
                    }
                    if let Some(n) = neighbor {
                        if visited.insert(n.clone()) {
                            queue.push_back((n, level + 1));
                        }
                    }
                }
            }
            if budget.remaining() == 0 {
                break;
            }
        }
    } else {
        for edge in candidates(&tx, &library, None, false, unresolved, &mut budget)? {
            if !add_edge(
                &tx,
                &library,
                edge,
                &center,
                depth,
                unresolved,
                &mut nodes,
                &mut edges,
                &mut seen,
                &mut budget,
            )? {
                break;
            }
        }
    }
    let out = output(
        &library,
        &center,
        depth,
        unresolved,
        &nodes,
        &edges,
        budget.incomplete,
    );
    if size(&out)? > RESPONSE_BYTES {
        return Err("BUDGET_EXCEEDED: 图谱完整响应超出8KiB".into());
    }
    tx.commit().map_err(|e| e.to_string())?;
    #[cfg(test)]
    {
        let hook = BEFORE_GRAPH_HANDOFF.with(|h| h.borrow_mut().take());
        if let Some(hook) = hook {
            hook();
        }
    }
    let final_tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    if fence(&final_tx, &library, project.as_deref())? != original {
        return Err("INDEX_CHANGED: 图谱授权或索引在返回前变化".into());
    }
    final_tx.commit().map_err(|e| e.to_string())?;
    Ok(out)
}

#[cfg(test)]
#[path = "kb_tools_graph_tests.rs"]
mod tests;

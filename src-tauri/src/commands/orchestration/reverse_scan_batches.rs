//! FEAT-031/STORY-170: deterministic domain calls, immutable receipts and fenced
//! run-scoped checkpoints. A sealed domain is not a semantic quality verdict.
use super::{files, reverse_coverage, run_memory, store, types::Usage};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};

pub(super) const MAX_DOMAINS: usize = 12;
pub(super) const MAX_CALLS: u64 = MAX_DOMAINS as u64 * 3 + 2;
const PAGE_LIMIT: u64 = 8 * 1024 * 1024;
const META_LIMIT: u64 = 2 * 1024 * 1024;
const MAX_EVENTS: u64 = 256;
const TARGET: u64 = 2 * 1024 * 1024;
const ENTRY_MAP_TARGET: u64 = 1280 * 1024;
pub(super) const ENTRY_MAP_DELTA_STRATEGY: &str = "entry-map-delta-v1";
const ENTRY_MAP_INSTRUCTION: &str = "entry-map-delta-v1：scan只做入口地图，不重复capability/AC阶段的业务规则深取证；每域首轮源码读取规划目标128–256KiB（不是硬上限），优先按冻结导航候选定位并回原源码确认，所有完整源码始终可读，不限制surface数量。导航仅定位线索，不是业务证据；无命中不能排除path。每页以pathUpdates数组替代checkedPaths，两者不得混用；只交实际有依据的路径处置，允许pathUpdates=[]。宿主将全部未提交路径展开为unresolved、明确未核reason和空evidenceRefs，不会补checked或新增surface。入口引用不等于整文件已检查；未读完不能标checked。每页仍须交surfaces/evidenceRefs/unknowns/omissions，issueReceipts沿原合同；空入口须明确unknowns/omissions。保留原完整分页、共享元数据、证据和ID约束，缺页或坏尾页不接纳任何前缀。";
fn check_strategy(strategy: Option<&str>) -> Result<(), String> {
    if strategy.is_some_and(|s| s != ENTRY_MAP_DELTA_STRATEGY) {
        return Err(err("unknown_inventory_strategy"));
    }
    Ok(())
}
static WRITER: Mutex<()> = Mutex::new(());
pub(super) const TOOL_POLICY: &str =
    "scan-batch-v1:claude:Read,Glob,Grep,Write,Edit:no-shell:no-scripts:no-mcp";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Batch {
    pub id: String,
    pub paths: Vec<String>,
    pub source_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_batch_index: Option<usize>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Plan {
    pub schema_version: u32,
    pub project_id: String,
    pub run_id: String,
    pub node_id: String,
    pub node_attempt: i64,
    pub snapshot_id: String,
    pub manifest_hash: String,
    pub source_hash: String,
    pub prompt_hash: String,
    pub tool_policy_hash: String,
    pub batch_plan_hash: String,
    pub batches: Vec<Batch>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inventory_strategy: Option<String>,
}
fn err(reason: &str) -> String {
    format!("scan_batch_blocked：{reason}")
}
fn ledger(s: &Value) -> Result<&serde_json::Map<String, Value>, String> {
    s["__sourceScope"]["evidenceFiles"]
        .as_object()
        .or_else(|| s["__reverseSources"].as_object())
        .filter(|m| !m.is_empty())
        .ok_or_else(|| err("no_frozen_source"))
}
fn domain(path: &str) -> String {
    let parts: Vec<_> = path.split('/').collect();
    if parts.len() == 1 {
        return "root".into();
    }
    if parts[0] == "src-tauri" && parts.get(1) == Some(&"src") {
        return format!("backend/{}", parts.get(2).unwrap_or(&"root"));
    }
    if parts[0] == "src" {
        return format!("frontend/{}", parts.get(1).unwrap_or(&"root"));
    }
    format!("other/{}", parts[0])
}
fn entry_map_domain(path: &str) -> String {
    let parts: Vec<_> = path.split('/').collect();
    if parts.len() == 1 {
        return "root".into();
    }
    if parts[0] == "src-tauri" && parts.get(1) == Some(&"src") {
        if parts.get(2) == Some(&"commands") && parts.len() > 4 {
            return format!("backend/commands/{}", parts[3]);
        }
        return format!("backend/{}", parts.get(2).unwrap_or(&"root"));
    }
    if parts[0] == "src" {
        if parts.get(1) == Some(&"modules") && parts.len() > 3 {
            return format!("frontend/modules/{}", parts[2]);
        }
        return format!("frontend/{}", parts.get(1).unwrap_or(&"root"));
    }
    format!("other/{}", parts[0])
}

fn domain_priority(domain: &str) -> u8 {
    if domain.starts_with("backend/commands")
        || matches!(
            domain,
            "backend/lib.rs" | "backend/main.rs" | "backend/db.rs" | "backend/models.rs"
        )
    {
        0
    } else if domain.starts_with("backend/") {
        1
    } else if domain.starts_with("frontend/modules") || domain == "frontend/App.tsx" {
        2
    } else if domain.starts_with("frontend/") {
        3
    } else if matches!(
        domain,
        "other/app"
            | "other/packages"
            | "other/server"
            | "other/pkg"
            | "other/cmd"
            | "other/internal"
            | "other/crates"
            | "other/lib"
    ) {
        4
    } else if domain == "root" {
        5
    } else if domain == "other/scripts" || domain == "other/examples" || domain == "other/tools" {
        7
    } else {
        6
    }
}

fn source_file_weight(path: &str) -> u8 {
    let lower = path.to_ascii_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(lower.as_str());
    let ext = name.rsplit_once('.').map_or("", |(_, ext)| ext);
    if matches!(
        name,
        "lib.rs"
            | "main.rs"
            | "mod.rs"
            | "db.rs"
            | "app.tsx"
            | "app.jsx"
            | "app.vue"
            | "index.tsx"
            | "index.ts"
    ) || name.contains("router")
        || name.contains("route")
        || name.contains("schema")
    {
        return 0;
    }
    if lower.starts_with("scripts/")
        || matches!(
            ext,
            "css"
                | "scss"
                | "sass"
                | "html"
                | "htm"
                | "xml"
                | "json"
                | "jsonc"
                | "toml"
                | "yaml"
                | "yml"
                | "gradle"
                | "sh"
                | "ps1"
                | "bat"
                | "cmd"
        )
    {
        return 3;
    }
    if (lower.contains("/commands/")
        || lower.contains("/modules/")
        || lower.contains("/services/")
        || lower.contains("/controllers/")
        || lower.contains("/handlers/")
        || lower.contains("/pages/")
        || lower.contains("/views/"))
        && matches!(
            ext,
            "rs" | "ts" | "tsx" | "go" | "py" | "java" | "kt" | "cs" | "vue" | "svelte"
        )
    {
        return 1;
    }
    2
}

const REVERSE_REPOMAP_MAX_FILES: usize = 1600;

fn is_repomap_code_path(path: &str) -> bool {
    matches!(
        std::path::Path::new(path)
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "rs" | "ts"
            | "tsx"
            | "js"
            | "jsx"
            | "mjs"
            | "cjs"
            | "vue"
            | "svelte"
            | "py"
            | "java"
            | "kt"
            | "kts"
            | "cs"
            | "go"
            | "sql"
    )
}

pub(super) fn build_frozen_repomap(
    snapshots: &Value,
    source: &serde_json::Map<String, Value>,
) -> Option<super::repomap::RepoMap> {
    if source.len() <= 2 {
        return None;
    }
    let snapshot_id = snapshots["__sourceScope"]["snapshotId"].as_str()?;
    let is_uuid = uuid::Uuid::parse_str(snapshot_id)
        .map(|u| u.to_string() == snapshot_id)
        .unwrap_or(false);
    // 按业务域优先级与源码权重预排序，避免 >800 文件大仓按字母序截断核心 src/ 与 src-tauri/ 模块
    let mut candidates: Vec<(&String, &Value)> = source
        .iter()
        .filter(|(p, _)| is_repomap_code_path(p))
        .collect();
    if candidates.len() <= 2 {
        candidates = source.iter().collect();
    }
    candidates.sort_by(|(lp, _), (rp, _)| {
        domain_priority(&domain(lp))
            .cmp(&domain_priority(&domain(rp)))
            .then_with(|| source_file_weight(lp).cmp(&source_file_weight(rp)))
            .then_with(|| lp.cmp(rp))
    });
    let mut entries = Vec::new();
    for (path, proof) in candidates.into_iter().take(REVERSE_REPOMAP_MAX_FILES) {
        if let Some(inline) = proof["content"].as_str() {
            entries.push((path.clone(), inline.to_owned()));
            continue;
        }
        if !is_uuid {
            continue;
        }
        let Some(size) = proof["size"].as_u64() else {
            continue;
        };
        if size == 0 || size > super::repomap::DEFAULT_MAX_FILE_BYTES {
            continue;
        }
        if let Ok(bytes) = super::scope::read_frozen_source(snapshot_id, path, proof) {
            if let Ok(text) = String::from_utf8(bytes) {
                entries.push((path.clone(), text));
            }
        }
    }
    if entries.len() <= 2 {
        return None;
    }
    let map = super::repomap::build_from_entries(&entries);
    (!map.edges.is_empty()).then_some(map)
}
/// Every frozen path appears exactly once. Window bytes do not set the number
/// of CLI calls; an oversized file stays whole in its domain and is read in windows.
pub(super) fn plan(
    project: &str,
    run: &str,
    node: &str,
    attempt: i64,
    s: &Value,
    prompt: &str,
) -> Result<Plan, String> {
    plan_with_strategy(project, run, node, attempt, s, prompt, None)
}
pub(super) fn plan_with_strategy(
    project: &str,
    run: &str,
    node: &str,
    attempt: i64,
    s: &Value,
    prompt: &str,
    strategy: Option<&str>,
) -> Result<Plan, String> {
    check_strategy(strategy)?;
    let target = if strategy.is_some() {
        ENTRY_MAP_TARGET
    } else {
        TARGET
    };
    let source = ledger(s)?;
    let mut groups = BTreeMap::<String, Vec<(String, u64)>>::new();
    for (path, proof) in source {
        if path.contains('\\')
            || path.starts_with('/')
            || path
                .split('/')
                .any(|p| p.is_empty() || p == ".." || p == ".")
        {
            return Err(err("unsafe_source_path"));
        }
        if proof["hash"].as_str().is_none() {
            return Err(err("source_hash_missing"));
        }
        groups
            .entry(if strategy.is_some() {
                entry_map_domain(path)
            } else {
                domain(path)
            })
            .or_default()
            .push((
                path.clone(),
                proof["size"]
                    .as_u64()
                    .ok_or_else(|| err("source_size_missing"))?,
            ));
    }
    let mut ordered_groups = groups.into_iter().collect::<Vec<_>>();
    ordered_groups.sort_by(|left, right| {
        domain_priority(&left.0)
            .cmp(&domain_priority(&right.0))
            .then_with(|| left.0.cmp(&right.0))
    });
    let frozen_repomap = build_frozen_repomap(s, source);
    let mut pieces = vec![];
    for (_, mut rows) in ordered_groups {
        rows.sort_by(|left, right| {
            source_file_weight(&left.0)
                .cmp(&source_file_weight(&right.0))
                .then_with(|| left.0.cmp(&right.0))
        });
        if let Some(repo_map) = &frozen_repomap {
            rows = super::repomap::order_paths_by_cohesion(rows, repo_map, source_file_weight);
        }
        let mut paths = vec![];
        let mut size = 0;
        for (path, bytes) in rows {
            if size > 0 && size + bytes > target {
                pieces.push((std::mem::take(&mut paths), size));
                size = 0;
            }
            paths.push(path);
            size += bytes;
        }
        if !paths.is_empty() {
            pieces.push((paths, size));
        }
    }
    // Coalesce the smallest adjacent directory pieces, deterministically, until
    // the bounded call budget is met. Never drop a path to meet a target size.
    while pieces.len() > MAX_DOMAINS {
        let i = (0..pieces.len() - 1)
            .min_by_key(|&i| (pieces[i].1 + pieces[i + 1].1, i))
            .unwrap();
        let next = pieces.remove(i + 1);
        pieces[i].0.extend(next.0);
        pieces[i].1 += next.1;
    }
    // Pack small neighbouring directories without making the 128KiB read window
    // a per-call cap. Large production repositories normally yield 6-12 calls.
    let mut packed: Vec<(Vec<String>, u64)> = vec![];
    for (paths, size) in pieces {
        if packed.last().is_some_and(|p| p.1 + size <= target) {
            let p = packed.last_mut().unwrap();
            p.0.extend(paths);
            p.1 += size;
        } else {
            packed.push((paths, size));
        }
    }
    if let Some(repo_map) = &frozen_repomap {
        for (paths, _) in &mut packed {
            if paths.len() > 2 {
                let rows: Vec<(String, u64)> = paths
                    .iter()
                    .map(|p| {
                        let sz = source.get(p).and_then(|v| v["size"].as_u64()).unwrap_or(0);
                        (p.clone(), sz)
                    })
                    .collect();
                *paths =
                    super::repomap::order_paths_by_cohesion(rows, repo_map, source_file_weight)
                        .into_iter()
                        .map(|(p, _)| p)
                        .collect();
            }
        }
    }
    let batches = packed
        .into_iter()
        .enumerate()
        .map(|(i, (paths, source_bytes))| Batch {
            id: format!("b{:02}", i + 1),
            paths,
            source_bytes,
            source_batch_index: None,
        })
        .collect();
    let mut p = Plan {
        schema_version: 1,
        project_id: project.into(),
        run_id: run.into(),
        node_id: node.into(),
        node_attempt: attempt,
        snapshot_id: s["__sourceScope"]["snapshotId"]
            .as_str()
            .ok_or_else(|| err("snapshot_missing"))?
            .into(),
        manifest_hash: s["__sourceScope"]["manifestHash"]
            .as_str()
            .ok_or_else(|| err("manifest_missing"))?
            .into(),
        source_hash: store::hash(&json!(source).to_string()),
        prompt_hash: if strategy.is_some() {
            store::hash(&json!({"base":prompt,"inventoryStrategy":strategy,"hostInstruction":ENTRY_MAP_INSTRUCTION}).to_string())
        } else {
            store::hash(prompt)
        },
        tool_policy_hash: store::hash(TOOL_POLICY),
        batch_plan_hash: String::new(),
        batches,
        inventory_strategy: strategy.map(str::to_owned),
    };
    p.batch_plan_hash = store::hash(&serde_json::to_string(&p).map_err(|e| e.to_string())?);
    Ok(p)
}
pub(super) fn prompt(base: &str, b: &Batch, source_index: Option<&str>) -> String {
    let paths = b
        .paths
        .iter()
        .map(|path| format!("- {path}"))
        .collect::<Vec<_>>()
        .join("\n");
    let domain_id = stable_domain_id(&b.id);
    if domain_id == b.id {
        return format!("{base}\n\nscan-batch-v1宿主域封套：batchId={}。本调用仅负责以下完整冻结路径，不能读取或声称核查其他路径：\n{paths}\n本域ID硬约束：surface/evidence ID必须以{}-开头（例如{}-S001、{}-V001），禁止使用scan-S001或跨域旧ID；domainId只能使用{}这类ASCII token，不含斜杠。batchId仅为宿主封套，不写入最终共享元数据。源码窗口规则：单次Read窗口最多128KiB且建议不超过400行；窗口必须保持UTF-8边界，当前宿主未提供超长单行字节切片强门；无法完整读取时明确unresolved，不能猜偏移或宣称已完成窗口。每路径须在checkedPaths中恰一次；未实际读完只能写unresolved/unsupported/excluded_with_reason并给reason，禁止伪造checked。完整JSON页写入.nestcraft-output/page-001.json等，缺页或坏JSON会被宿主拒绝。冻结索引只读：{}。",b.id,b.id,b.id,b.id,b.id,source_index.unwrap_or("宿主未提供派生索引"));
    }
    format!("{base}\n\nscan-batch-v1宿主域封套：batchId={}。本调用仅负责以下冻结路径，不能读取或声称核查其他路径：\n{paths}\n本域ID硬约束：本轮新建的surface/evidence ID必须以{}-开头（例如{}-S001、{}-V001），禁止使用scan-S001或其他域ID；domainId只能使用稳定域标识{}，不含斜杠。batchId仅为宿主封套，不写入最终共享元数据。源码窗口规则：单次Read窗口最多128KiB且建议不超过400行；窗口必须保持UTF-8边界，当前宿主未提供超长单行字节切片强门；无法完整读取时明确unresolved，不能猜偏移或宣称已完成窗口。每路径须在checkedPaths中恰一次；未实际读完只能写unresolved/unsupported/excluded_with_reason并给reason，禁止伪造checked。完整JSON页写入.nestcraft-output/page-001.json等，缺页或坏JSON会被宿主拒绝。冻结索引只读：{}。",b.id,b.id,b.id,b.id,domain_id,source_index.unwrap_or("宿主未提供派生索引"))
}

pub(super) fn stable_domain_id(batch_id: &str) -> &str {
    batch_id
        .split_once("-round-")
        .map_or(batch_id, |(domain_id, _)| domain_id)
}

pub(super) fn unresolved_paths(inventory: &Value, batch: &Batch) -> Vec<String> {
    let unresolved = inventory["checkedPaths"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|row| row["status"] == "unresolved")
        .filter_map(|row| row["path"].as_str())
        .collect::<BTreeSet<_>>();
    batch
        .paths
        .iter()
        .filter(|path| unresolved.contains(path.as_str()))
        .cloned()
        .collect()
}

fn merge_path_row(
    previous: &Value,
    next: &Value,
    batch: &Batch,
    snapshots: &Value,
) -> Result<Value, String> {
    let mut merged = next.clone();
    if let Some(receipt) = previous.get("windowProgress") {
        if next.get("windowProgress").is_none() {
            if previous["status"] != "unresolved" || next["status"] != "unresolved" {
                return Err(err("round_window_progress_missing"));
            }
            merged["windowProgress"] = receipt.clone();
        }
    }
    if let Some(receipt) = merged.get("windowProgress") {
        let path = next["path"]
            .as_str()
            .ok_or_else(|| err("round_inventory_invalid"))?;
        let source = ledger(snapshots)?
            .get(path)
            .ok_or_else(|| err("batch_path_drift"))?;
        let size = source["size"]
            .as_u64()
            .ok_or_else(|| err("source_size_missing"))?;
        let offset = receipt["byteOffset"]
            .as_u64()
            .ok_or_else(|| err("round_window_progress_invalid"))?;
        if offset
            < previous["windowProgress"]["byteOffset"]
                .as_u64()
                .unwrap_or(0)
        {
            return Err(err("round_window_progress_regressed"));
        }
        let mut body = receipt.clone();
        let digest = body
            .as_object_mut()
            .and_then(|fields| fields.remove("receiptId"));
        if digest != Some(json!(store::hash(body.to_string())))
            || body["path"] != path
            || body["domainId"] != stable_domain_id(&batch.id)
            || body["snapshotId"] != snapshots["__sourceScope"]["snapshotId"]
            || body["manifestHash"] != snapshots["__sourceScope"]["manifestHash"]
            || body["sourceHash"] != source["hash"]
            || offset > size
            || next["status"]
                != (if offset == size {
                    "checked"
                } else {
                    "unresolved"
                })
        {
            return Err(err("round_window_progress_invalid"));
        }
    }
    let mut references = previous["evidenceRefs"]
        .as_array()
        .cloned()
        .ok_or_else(|| err("round_inventory_invalid"))?;
    for reference in next["evidenceRefs"]
        .as_array()
        .ok_or_else(|| err("round_inventory_invalid"))?
    {
        if !references.contains(reference) {
            references.push(reference.clone());
        }
    }
    merged["evidenceRefs"] = Value::Array(references);
    Ok(merged)
}

pub(super) fn merge_rounds(
    previous: &Value,
    next: &Value,
    full_batch: &Batch,
    snapshots: &Value,
) -> Result<Value, String> {
    const ROW_FIELDS: &[(&str, &str)] = &[
        ("surfaces", "id"),
        ("evidenceRefs", "id"),
        ("issueReceipts", "issueId"),
    ];
    let mut merged = previous.clone();
    if merged["kind"] != "surface_inventory"
        || next["kind"] != "surface_inventory"
        || merged["snapshotId"] != next["snapshotId"]
        || merged["manifestHash"] != next["manifestHash"]
    {
        return Err(err("round_binding_changed"));
    }
    for (field, key) in ROW_FIELDS {
        let mut rows = merged[*field]
            .as_array()
            .cloned()
            .ok_or_else(|| err("round_inventory_invalid"))?;
        let mut indexes = BTreeMap::new();
        for (index, row) in rows.iter().enumerate() {
            let id = row[*key]
                .as_str()
                .ok_or_else(|| err("round_inventory_invalid"))?;
            if indexes.insert(id.to_owned(), index).is_some() {
                return Err(err("round_duplicate_existing_id"));
            }
        }
        for row in next[*field]
            .as_array()
            .ok_or_else(|| err("round_inventory_invalid"))?
        {
            let id = row[*key]
                .as_str()
                .ok_or_else(|| err("round_inventory_invalid"))?;
            if let Some(index) = indexes.get(id).copied() {
                if rows[index] != *row {
                    return Err(err("round_fact_rewrite"));
                }
            } else {
                indexes.insert(id.to_owned(), rows.len());
                rows.push(row.clone());
            }
        }
        merged[*field] = json!(rows);
    }
    let mut path_rows = merged["checkedPaths"]
        .as_array()
        .cloned()
        .ok_or_else(|| err("round_inventory_invalid"))?;
    let mut path_indexes = BTreeMap::new();
    for (index, row) in path_rows.iter().enumerate() {
        let path = row["path"]
            .as_str()
            .ok_or_else(|| err("round_inventory_invalid"))?;
        if path_indexes.insert(path.to_owned(), index).is_some() {
            return Err(err("round_duplicate_path"));
        }
    }
    for row in next["checkedPaths"]
        .as_array()
        .ok_or_else(|| err("round_inventory_invalid"))?
    {
        let path = row["path"]
            .as_str()
            .ok_or_else(|| err("round_inventory_invalid"))?;
        if !full_batch.paths.iter().any(|candidate| candidate == path) {
            return Err(err("round_path_outside_domain"));
        }
        if let Some(index) = path_indexes.get(path).copied() {
            path_rows[index] = merge_path_row(&path_rows[index], row, full_batch, snapshots)?;
        } else {
            path_indexes.insert(path.to_owned(), path_rows.len());
            path_rows.push(row.clone());
        }
    }
    merged["checkedPaths"] = json!(path_rows);
    for field in ["unknowns", "omissions"] {
        let mut rows = merged[field]
            .as_array()
            .cloned()
            .ok_or_else(|| err("round_inventory_invalid"))?;
        for row in next[field]
            .as_array()
            .ok_or_else(|| err("round_inventory_invalid"))?
        {
            if !rows.contains(row) {
                rows.push(row.clone());
            }
        }
        merged[field] = json!(rows);
    }
    for (key, value) in next
        .as_object()
        .ok_or_else(|| err("round_inventory_invalid"))?
    {
        if matches!(
            key.as_str(),
            "surfaces"
                | "checkedPaths"
                | "evidenceRefs"
                | "issueReceipts"
                | "unknowns"
                | "omissions"
                | "validation"
                | "pagination"
                | "pathUpdates"
        ) {
            continue;
        }
        if merged.get(key).is_some_and(|previous| previous != value) {
            return Err(err("round_metadata_changed"));
        }
        merged[key] = value.clone();
    }
    let scoped = subset(snapshots, full_batch)?;
    super::reverse_coverage::collect_inventory(
        &[("result.json".into(), merged.to_string())],
        &scoped,
    )
}
pub(super) fn prompt_with_strategy(
    base: &str,
    b: &Batch,
    source_index: Option<&str>,
    strategy: Option<&str>,
) -> Result<String, String> {
    check_strategy(strategy)?;
    let text = prompt(base, b, source_index);
    if strategy.is_none() {
        return Ok(text);
    }
    Ok(text.replace("每路径须在checkedPaths中恰一次；未实际读完只能写unresolved/unsupported/excluded_with_reason并给reason，禁止伪造checked。",ENTRY_MAP_INSTRUCTION))
}
pub(super) fn subset(s: &Value, b: &Batch) -> Result<Value, String> {
    let source = ledger(s)?;
    let mut projected = s.clone();
    let mut rows = serde_json::Map::new();
    for path in &b.paths {
        rows.insert(
            path.clone(),
            source
                .get(path)
                .ok_or_else(|| err("batch_path_drift"))?
                .clone(),
        );
    }
    let bytes = rows.values().try_fold(0u64, |total, row| {
        total
            .checked_add(
                row["size"]
                    .as_u64()
                    .ok_or_else(|| err("source_size_missing"))?,
            )
            .ok_or_else(|| err("source_size_overflow"))
    })?;
    projected["__sourceScope"]["fullCount"] = s["__sourceScope"]
        .get("fullCount")
        .cloned()
        .unwrap_or_else(|| json!(source.len()));
    projected["__sourceScope"]["fullTotalBytes"] = s["__sourceScope"]
        .get("fullTotalBytes")
        .cloned()
        .unwrap_or_else(|| {
            json!(source
                .values()
                .filter_map(|p| p["size"].as_u64())
                .sum::<u64>())
        });
    projected["__sourceScope"]["projection"] = json!("scan-domain-v1");
    projected["__sourceScope"]["fileCount"] = json!(rows.len());
    projected["__sourceScope"]["totalBytes"] = json!(bytes);
    projected["__sourceScope"]["paths"] = json!(b.paths);
    projected["__sourceScope"]["evidenceFiles"] = json!(rows);
    projected["__reverseSources"] = json!(rows);
    Ok(projected)
}
pub(super) fn validate_batch(
    pages: &[(String, String)],
    b: &Batch,
    s: &Value,
) -> Result<Value, String> {
    validate_batch_with_strategy(pages, b, s, None)
}
/// Expand only a complete, valid transport set. Raw pages remain untouched for
/// checkpoint receipts; the existing collector remains the semantic authority.
pub(super) fn validate_batch_with_strategy(
    pages: &[(String, String)],
    b: &Batch,
    s: &Value,
    strategy: Option<&str>,
) -> Result<Value, String> {
    check_strategy(strategy)?;
    if pages.len() > 100 || pages.iter().map(|p| p.1.len() as u64).sum::<u64>() > PAGE_LIMIT {
        return Err(err("batch_output_limit"));
    }
    if pages.is_empty() {
        return Err(err("missing_pages"));
    }
    let mut sorted = pages.iter().collect::<Vec<_>>();
    sorted.sort_by(|a, b| a.0.cmp(&b.0));
    let single = sorted.len() == 1 && sorted[0].0 == "result.json";
    let mut parsed = Vec::with_capacity(pages.len());
    for (i, (name, body)) in sorted.into_iter().enumerate() {
        let page: Value = serde_json::from_str(body).map_err(|_| err("invalid_json"))?;
        if page["kind"] != "surface_inventory" || page["schemaVersion"].as_u64() != Some(1) {
            return Err(err("invalid_inventory_envelope"));
        }
        if single {
            if page.get("pagination").is_some() {
                return Err(err("unexpected_pagination"));
            }
        } else if name != &format!("page-{:03}.json", i + 1)
            || page["pagination"]["pageNumber"].as_u64() != Some((i + 1) as u64)
            || page["pagination"]["totalPages"].as_u64() != Some(pages.len() as u64)
        {
            return Err(err("incomplete_pagination"));
        }
        parsed.push((name.clone(), page));
    }
    let delta = parsed.iter().any(|(_, p)| p.get("pathUpdates").is_some());
    if delta && strategy != Some(ENTRY_MAP_DELTA_STRATEGY) {
        return Err(err("path_updates_strategy_required"));
    }
    if strategy == Some(ENTRY_MAP_DELTA_STRATEGY) && !delta {
        return Err(err("path_updates_required"));
    }
    if delta {
        let allowed = b.paths.iter().map(String::as_str).collect::<BTreeSet<_>>();
        let mut seen = BTreeSet::new();
        for (_, page) in &parsed {
            if page.get("checkedPaths").is_some() {
                return Err(err("mixed_path_dispositions"));
            }
            for row in page["pathUpdates"]
                .as_array()
                .ok_or_else(|| err("path_updates_array_required"))?
            {
                let path = row["path"]
                    .as_str()
                    .ok_or_else(|| err("path_update_path_required"))?;
                if !allowed.contains(path) {
                    return Err(err("path_update_outside_batch"));
                }
                if !seen.insert(path.to_owned()) {
                    return Err(err("duplicate_path_update"));
                }
            }
        }
        let defaults=b.paths.iter().filter(|p|!seen.contains(*p)).map(|p|json!({
            "path":p,"status":"unresolved","reason":"entry-map-delta-v1：本次入口地图未核查此路径；仍保留完整冻结分母，需回原源码核实。","evidenceRefs":[]
        })).collect::<Vec<_>>();
        for (i, (_, page)) in parsed.iter_mut().enumerate() {
            let mut updates = page
                .as_object_mut()
                .unwrap()
                .remove("pathUpdates")
                .unwrap()
                .as_array()
                .unwrap()
                .clone();
            if i == 0 {
                updates.extend(defaults.iter().cloned());
            }
            page["checkedPaths"] = json!(updates);
        }
    }
    let expanded = parsed
        .into_iter()
        .map(|(name, page)| (name, page.to_string()))
        .collect::<Vec<_>>();
    let v = reverse_coverage::collect_inventory(&expanded, &subset(s, b)?)?;
    for field in ["surfaces", "evidenceRefs"] {
        for row in v[field].as_array().into_iter().flatten() {
            if !row["id"]
                .as_str()
                .is_some_and(|id| id.starts_with(&format!("{}-", b.id)))
            {
                return Err(err("batch_id_prefix_mismatch"));
            }
        }
    }
    if v.to_string().len() as u64 > PAGE_LIMIT {
        return Err(err("batch_normalized_limit"));
    }
    Ok(v)
}
/// No batch envelope is passed into shared inventory metadata. Only the first
/// domain may declare a global profile; conflicting later profiles are rejected.
pub(super) fn merge(values: &[Value], s: &Value) -> Result<Value, String> {
    if values.is_empty() {
        return Err(err("missing_domains"));
    }
    let mut pages = vec![];
    for (i, v) in values.iter().enumerate() {
        let mut v = v.clone();
        if i > 0 && v.get("profile").is_some() {
            return Err(err("profile_only_first_domain"));
        }
        v.as_object_mut()
            .ok_or_else(|| err("inventory_not_object"))?
            .remove("validation");
        v["pagination"] = json!({"pageNumber":i+1,"totalPages":values.len()});
        pages.push((format!("page-{:03}.json", i + 1), v.to_string()));
    }
    if pages.len() > 100 || pages.iter().map(|p| p.1.len() as u64).sum::<u64>() > PAGE_LIMIT {
        return Err(err("final_page_limit"));
    }
    let value = reverse_coverage::collect_inventory(&pages, s)?;
    if value.to_string().len() as u64 > PAGE_LIMIT {
        return Err(err("final_normalized_limit"));
    }
    Ok(value)
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct State {
    pub plan: Plan,
    pub original_started_at: i64,
    pub node_deadline_at: i64,
    pub run_deadline_at: i64,
    pub request_count: u64,
    pub repairs_used: u64,
    pub usage: Value,
    pub success_bytes: u64,
    pub failed_bytes: u64,
    pub writer_fence: String,
    pub lease: String,
    pub sealed: BTreeMap<String, Value>,
    pub failures: Vec<Value>,
    pub sequence: u64,
}
pub(super) struct Checkpoint {
    directory: PathBuf,
    fence: String,
    acquired: bool,
    pub state: State,
}
fn immutable(path: &Path, body: &str) -> Result<(), String> {
    match std::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(path)
    {
        Ok(mut file) => {
            file.write_all(body.as_bytes())
                .and_then(|_| file.sync_all())
                .map_err(|e| e.to_string())?;
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            if std::fs::symlink_metadata(path)
                .map_err(|e| e.to_string())?
                .file_type()
                .is_symlink()
                || std::fs::read_to_string(path).map_err(|e| e.to_string())? != body
            {
                return Err(err("immutable_artifact_changed"));
            }
            Ok(())
        }
        Err(e) => Err(e.to_string()),
    }
}
struct Journal {
    state: Option<State>,
    head: String,
    bytes: u64,
}

impl State {
    fn initial(plan: Plan, started: i64, node_deadline: i64, run_deadline: i64) -> Self {
        Self {
            plan,
            original_started_at: started,
            node_deadline_at: node_deadline,
            run_deadline_at: run_deadline,
            request_count: 0,
            repairs_used: 0,
            usage: Value::Null,
            success_bytes: 0,
            failed_bytes: 0,
            writer_fence: String::new(),
            lease: "released".into(),
            sealed: BTreeMap::new(),
            failures: vec![],
            sequence: 0,
        }
    }

    fn advance(&mut self, event: &Value) -> Result<(), String> {
        let kind = event["event"]
            .as_str()
            .ok_or_else(|| err("journal_event_invalid"))?;
        let writer = event["writerFence"]
            .as_str()
            .filter(|writer| !writer.is_empty())
            .ok_or_else(|| err("journal_fence_invalid"))?;
        if event["planHash"] != self.plan.batch_plan_hash
            || event["originalStartedAt"] != self.original_started_at
            || event["nodeDeadlineAt"] != self.node_deadline_at
            || event["runDeadlineAt"] != self.run_deadline_at
        {
            return Err(err("checkpoint_binding_changed"));
        }
        if kind != "begin" && (self.lease != "active" || writer != self.writer_fence) {
            return Err(err("late_writer_rejected"));
        }
        match kind {
            "begin" if self.lease == "released" => {
                self.writer_fence = writer.to_owned();
                self.lease = "active".into();
            }
            "release" => self.lease = "released".into(),
            "call" | "repair" => {
                if self.request_count >= MAX_CALLS || (kind == "repair" && self.repairs_used >= 2) {
                    return Err(err("call_or_repair_budget_exhausted"));
                }
                self.request_count += 1;
                self.repairs_used += u64::from(kind == "repair");
            }
            "seal" | "fail" => self.apply_receipt(event["receipt"].clone(), kind == "seal")?,
            _ => return Err(err("journal_event_invalid")),
        }
        self.sequence += 1;
        Ok(())
    }

    fn apply_receipt(&mut self, mut receipt: Value, valid: bool) -> Result<(), String> {
        let id = receipt["batchId"]
            .as_str()
            .ok_or_else(|| err("receipt_id_missing"))?
            .to_owned();
        if self.sealed.contains_key(&id) {
            return Err(err("domain_already_sealed"));
        }
        if receipt["writerFence"] != self.writer_fence
            || receipt["status"] != if valid { "sealed" } else { "failed" }
            || (self.sealed.len() + self.failures.len()) as u64 >= self.request_count
        {
            return Err(err("receipt_binding_invalid"));
        }
        let batch = self
            .plan
            .batches
            .iter()
            .find(|batch| batch.id == stable_domain_id(&id))
            .ok_or_else(|| err("batch_path_drift"))?;
        let indices = receipt
            .as_object_mut()
            .and_then(|row| row.remove("pathIndices"))
            .ok_or_else(|| err("receipt_paths_missing"))?;
        let mut seen = BTreeSet::new();
        let paths = indices
            .as_array()
            .ok_or_else(|| err("receipt_paths_missing"))?
            .iter()
            .map(|index| {
                index
                    .as_u64()
                    .and_then(|index| usize::try_from(index).ok())
                    .filter(|index| seen.insert(*index))
                    .and_then(|index| batch.paths.get(index))
                    .ok_or_else(|| err("batch_path_drift"))
            })
            .collect::<Result<Vec<_>, _>>()?;
        receipt["paths"] = json!(paths);
        let bytes = receipt["pages"]
            .as_array()
            .ok_or_else(|| err("receipt_pages_missing"))?
            .iter()
            .try_fold(0u64, |total, page| {
                page["bytes"]
                    .as_u64()
                    .and_then(|size| total.checked_add(size))
                    .ok_or_else(|| err("receipt_object_size_invalid"))
            })?;
        let consumed = if valid {
            &mut self.success_bytes
        } else {
            &mut self.failed_bytes
        };
        *consumed = consumed
            .checked_add(bytes)
            .filter(|total| *total <= PAGE_LIMIT)
            .ok_or_else(|| err("working_page_budget_exhausted"))?;
        if self.usage.is_null() {
            self.usage = json!([]);
        }
        self.usage
            .as_array_mut()
            .ok_or_else(|| err("checkpoint_usage_invalid"))?
            .push(receipt["usage"].clone());
        if valid {
            self.sealed.insert(id, receipt);
        } else {
            self.failures.push(receipt);
        }
        Ok(())
    }
}

fn metadata_text(directory: &Path, relative: &str) -> Result<String, String> {
    let path = files::checked_path(directory, relative)?;
    let metadata = std::fs::symlink_metadata(&path).map_err(|error| error.to_string())?;
    if !metadata.is_file() || metadata.len() > META_LIMIT {
        return Err(err("checkpoint_file_invalid"));
    }
    std::fs::read_to_string(path).map_err(|error| error.to_string())
}

fn latest(directory: &Path) -> Result<Journal, String> {
    let plan_body = metadata_text(directory, "plan.json")?;
    let plan: Plan =
        serde_json::from_str(&plan_body).map_err(|_| err("checkpoint_plan_invalid"))?;
    let folder = files::checked_path(directory, "journal")?;
    let mut events = std::fs::read_dir(folder)
        .map_err(|error| error.to_string())?
        .map(|item| {
            item.map(|item| item.file_name())
                .map_err(|error| error.to_string())
        })
        .collect::<Result<Vec<_>, _>>()?;
    events.sort();
    if events.len() as u64 > MAX_EVENTS {
        return Err(err("journal_event_limit"));
    }
    let mut journal = Journal {
        state: None,
        head: String::new(),
        bytes: plan_body.len() as u64,
    };
    let mut compact = false;
    for (index, name) in events.iter().enumerate() {
        let name = name.to_str().ok_or_else(|| err("journal_chain_invalid"))?;
        let body = metadata_text(directory, &format!("journal/{name}"))?;
        journal.bytes += body.len() as u64;
        if journal.bytes > META_LIMIT {
            return Err(err("metadata_budget_exhausted"));
        }
        let hash = store::hash(&body);
        let event: Value = serde_json::from_str(&body).map_err(|_| err("journal_event_invalid"))?;
        let sequence = index as u64 + 1;
        if name != format!("{sequence:04}-{}.json", hash.trim_start_matches("sha256:"))
            || event["previousHash"] != journal.head
            || event["sequence"] != sequence
        {
            return Err(err("journal_chain_invalid"));
        }
        match event.get("journalVersion") {
            None if !compact => {
                let state: State = serde_json::from_value(event["state"].clone())
                    .map_err(|_| err("journal_event_invalid"))?;
                if state.sequence != sequence || state.plan != plan {
                    return Err(err("checkpoint_binding_changed"));
                }
                journal.state = Some(state);
            }
            Some(version) if version == 2 => {
                compact = true;
                if journal.state.is_none() {
                    let time = |key: &str| {
                        event[key]
                            .as_i64()
                            .ok_or_else(|| err("journal_event_invalid"))
                    };
                    journal.state = Some(State::initial(
                        plan.clone(),
                        time("originalStartedAt")?,
                        time("nodeDeadlineAt")?,
                        time("runDeadlineAt")?,
                    ));
                }
                journal
                    .state
                    .as_mut()
                    .ok_or_else(|| err("journal_event_invalid"))?
                    .advance(&event)?;
            }
            _ => return Err(err("journal_version_invalid")),
        }
        journal.head = hash;
    }
    Ok(journal)
}
impl Checkpoint {
    pub fn open(
        root: &Path,
        p: Plan,
        started: i64,
        node_deadline: i64,
        run_deadline: i64,
        now: i64,
    ) -> Result<Self, String> {
        let _lock = WRITER.lock().map_err(|_| err("writer_lock_poisoned"))?;
        if node_deadline <= now || run_deadline <= now {
            return Err(err("deadline_exhausted"));
        }
        run_memory::ensure(root, &p.run_id)?;
        let relative = PathBuf::from(format!(
            ".nestcraft/orchestration-runs/{}/memory/00-scan/batches/{}-{}",
            p.run_id, p.node_id, p.node_attempt
        ));
        let directory = files::ensure_directory(root, &relative)?;
        files::ensure_directory(root, &relative.join("journal"))?;
        files::ensure_directory(root, &relative.join("objects"))?;
        let fence = uuid::Uuid::new_v4().to_string();
        // Never break an existing lock using a clock or PID guess. A crash needs
        // external old-writer termination proof; this host deliberately blocks.
        let lock_path = directory.join("writer.lock");
        let mut lease = std::fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&lock_path)
            .map_err(|_| err("old_writer_not_proven_stopped"))?;
        lease
            .write_all(fence.as_bytes())
            .and_then(|_| lease.sync_all())
            .map_err(|e| e.to_string())?;
        let result = (|| {
            immutable(
                &directory.join("plan.json"),
                &serde_json::to_string(&p).map_err(|e| e.to_string())?,
            )?;
            let state = if let Some(old) = latest(&directory)?.state {
                if old.plan != p
                    || old.node_deadline_at != node_deadline
                    || old.run_deadline_at != run_deadline
                    || old.original_started_at != started
                {
                    return Err(err("checkpoint_binding_changed"));
                }
                if old.lease != "released" {
                    return Err(err("unreleased_writer_checkpoint"));
                }
                old
            } else {
                State::initial(p, started, node_deadline, run_deadline)
            };
            if directory
                .join("checkpoint.json")
                .try_exists()
                .map_err(|error| error.to_string())?
            {
                let saved: State =
                    serde_json::from_str(&metadata_text(&directory, "checkpoint.json")?)
                        .map_err(|_| err("checkpoint_file_invalid"))?;
                if saved.sequence > state.sequence
                    || (saved.sequence == state.sequence && saved != state)
                {
                    return Err(err("checkpoint_journal_mismatch"));
                }
            }
            let mut checkpoint = Self {
                directory: directory.clone(),
                fence: fence.clone(),
                acquired: false,
                state,
            };
            checkpoint.verify_objects()?;
            checkpoint.commit_locked("begin", now, None)?;
            checkpoint.acquired = true;
            Ok(checkpoint)
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(lock_path);
        }
        result
    }
    fn verify_objects(&self) -> Result<(), String> {
        for receipt in self.state.sealed.values().chain(self.state.failures.iter()) {
            for object in receipt["pages"].as_array().into_iter().flatten() {
                let hash = object["hash"]
                    .as_str()
                    .ok_or_else(|| err("receipt_hash_missing"))?;
                let path = files::checked_path(
                    &self.directory,
                    &format!("objects/{}.json", hash.trim_start_matches("sha256:")),
                )?;
                let metadata = std::fs::metadata(&path).map_err(|e| e.to_string())?;
                if metadata.len() > PAGE_LIMIT || object["bytes"].as_u64() != Some(metadata.len()) {
                    return Err(err("receipt_object_size_invalid"));
                }
                let body = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
                if store::hash(&body) != hash {
                    return Err(err("receipt_object_drift"));
                }
            }
        }
        Ok(())
    }
    fn fence_identity(&self) -> Result<(), String> {
        let lock = files::checked_path(&self.directory, "writer.lock")?;
        if std::fs::read_to_string(lock).map_err(|_| err("writer_fence_missing"))? != self.fence
            || (self.acquired
                && (self.state.writer_fence != self.fence || self.state.lease != "active"))
        {
            return Err(err("late_writer_rejected"));
        }
        Ok(())
    }
    fn fence(&self, now: i64) -> Result<(), String> {
        self.fence_identity()?;
        if now >= self.state.node_deadline_at || now >= self.state.run_deadline_at {
            return Err(err("deadline_exhausted"));
        }
        Ok(())
    }
    fn commit_locked(
        &mut self,
        kind: &str,
        now: i64,
        receipt: Option<Value>,
    ) -> Result<(), String> {
        // Failure archives remain admissible after a deadline; never a seal or
        // new reservation. Writer/attempt identity is not waived.
        if kind == "fail" {
            self.fence_identity()?;
        } else {
            self.fence(now)?;
        }
        let previous = latest(&self.directory)?;
        if previous
            .state
            .as_ref()
            .map_or(self.state.sequence != 0, |state| state != &self.state)
        {
            return Err(err("late_writer_rejected"));
        }
        if self.state.sequence >= MAX_EVENTS {
            return Err(err("journal_event_limit"));
        }
        let event = json!({
            "journalVersion":2, "planHash":self.state.plan.batch_plan_hash,
            "sequence":self.state.sequence + 1, "previousHash":previous.head,
            "originalStartedAt":self.state.original_started_at,
            "nodeDeadlineAt":self.state.node_deadline_at, "runDeadlineAt":self.state.run_deadline_at,
            "event":kind, "at":now, "writerFence":self.fence, "receipt":receipt,
        });
        let mut state = self.state.clone();
        state.advance(&event)?;
        let body = event.to_string();
        let snapshot = serde_json::to_string(&state).map_err(|error| error.to_string())?;
        let metadata_bytes = previous.bytes + body.len() as u64 + snapshot.len() as u64;
        if metadata_bytes > META_LIMIT {
            return Err(err("metadata_budget_exhausted"));
        }
        let name = format!(
            "{:04}-{}.json",
            state.sequence,
            store::hash(&body).trim_start_matches("sha256:")
        );
        immutable(&self.directory.join("journal").join(name), &body)?;
        // The immutable journal is authoritative if atomic replacement fails.
        self.state = state;
        run_memory::write_atomic(&self.directory.join("checkpoint.json"), &snapshot)
    }
    pub fn reserve_call(&mut self, repair: bool, now: i64) -> Result<(), String> {
        let _lock = WRITER.lock().map_err(|_| err("writer_lock_poisoned"))?;
        self.fence(now)?;
        self.commit_locked(if repair { "repair" } else { "call" }, now, None)
    }
    pub fn record(
        &mut self,
        b: &Batch,
        pages: &[(String, String)],
        valid: bool,
        usage: &Usage,
        call: &str,
        reason: Option<&str>,
        now: i64,
    ) -> Result<(), String> {
        let _lock = WRITER.lock().map_err(|_| err("writer_lock_poisoned"))?;
        if valid {
            self.fence(now)?;
        } else {
            self.fence_identity()?;
        }
        if self.state.sealed.contains_key(&b.id) {
            return Err(err("domain_already_sealed"));
        }
        let bytes = pages.iter().map(|p| p.1.len() as u64).sum::<u64>();
        let consumed = if valid {
            self.state.success_bytes
        } else {
            self.state.failed_bytes
        };
        if consumed + bytes > PAGE_LIMIT {
            return Err(err("working_page_budget_exhausted"));
        }
        let original = self
            .state
            .plan
            .batches
            .iter()
            .find(|batch| batch.id == stable_domain_id(&b.id))
            .ok_or_else(|| err("batch_path_drift"))?;
        let indices = original
            .paths
            .iter()
            .enumerate()
            .map(|(index, path)| (path, index))
            .collect::<BTreeMap<_, _>>();
        let paths = b
            .paths
            .iter()
            .map(|path| {
                indices
                    .get(path)
                    .copied()
                    .ok_or_else(|| err("batch_path_drift"))
            })
            .collect::<Result<Vec<_>, _>>()?;
        let object_dir = files::checked_path(&self.directory, "objects")?;
        let mut objects = vec![];
        for (name, body) in pages {
            let hash = store::hash(body);
            immutable(
                &object_dir.join(format!("{}.json", hash.trim_start_matches("sha256:"))),
                body,
            )?;
            objects.push(json!({"name":name,"hash":hash,"bytes":body.len()}));
        }
        let receipt = json!({"batchId":b.id,"sourceBatchIndex":b.source_batch_index,"pathIndices":paths,"sourceBytes":b.source_bytes,"pages":objects,"callKey":call,"writerFence":self.fence,"reason":reason,"usage":usage,"status":if valid{"sealed"}else{"failed"}});
        self.commit_locked(if valid { "seal" } else { "fail" }, now, Some(receipt))
    }
    pub fn sealed_pages(&self, batch: &Batch) -> Result<Option<Vec<(String, String)>>, String> {
        let Some(receipt) = self.state.sealed.get(&batch.id) else {
            return Ok(None);
        };
        let mut pages = vec![];
        for object in receipt["pages"]
            .as_array()
            .ok_or_else(|| err("receipt_pages_missing"))?
        {
            let hash = object["hash"]
                .as_str()
                .ok_or_else(|| err("receipt_hash_missing"))?;
            let path = files::checked_path(
                &self.directory,
                &format!("objects/{}.json", hash.trim_start_matches("sha256:")),
            )?;
            let metadata = std::fs::metadata(&path).map_err(|e| e.to_string())?;
            if metadata.len() > PAGE_LIMIT || object["bytes"].as_u64() != Some(metadata.len()) {
                return Err(err("receipt_object_size_invalid"));
            }
            let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
            if store::hash(&text) != hash {
                return Err(err("receipt_object_drift"));
            }
            pages.push((
                object["name"]
                    .as_str()
                    .ok_or_else(|| err("receipt_name_missing"))?
                    .into(),
                text,
            ));
        }
        Ok(Some(pages))
    }
    pub fn projection(&self) -> Value {
        json!({"schemaVersion":1,"kind":"scan_batch_checkpoint","planHash":self.state.plan.batch_plan_hash,"totalBatches":self.state.plan.batches.len(),"sealed":self.state.sealed.keys().collect::<Vec<_>>(),"requestCount":self.state.request_count,"repairsUsed":self.state.repairs_used,"nodeDeadlineAt":self.state.node_deadline_at,"runDeadlineAt":self.state.run_deadline_at,"successBytes":self.state.success_bytes,"failedBytes":self.state.failed_bytes,"usage":self.state.usage,"recovery":"same_process_only_old_writer_proof_required"})
    }
}
impl Drop for Checkpoint {
    fn drop(&mut self) {
        if !self.acquired {
            return;
        }
        if let Ok(_lock) = WRITER.lock() {
            if std::fs::read_to_string(self.directory.join("writer.lock"))
                .ok()
                .as_deref()
                == Some(&self.fence)
            {
                // A deadline failure is preserved as a blocked checkpoint, never renewed.
                if self.state.lease == "active"
                    && self.state.node_deadline_at > crate::models::now_ms()
                    && self.state.run_deadline_at > crate::models::now_ms()
                {
                    let now = crate::models::now_ms();
                    let _ = self.commit_locked("release", now, None);
                }
                let _ = std::fs::remove_file(self.directory.join("writer.lock"));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn delta_page(updates: Value) -> Value {
        json!({"kind":"surface_inventory","schemaVersion":1,"surfaces":[],"evidenceRefs":[],"pathUpdates":updates,"unknowns":["入口地图未核其余路径"],"omissions":[]})
    }
    fn delta_validate(page: Value, b: &Batch, s: &Value) -> Result<Value, String> {
        validate_batch_with_strategy(
            &[("result.json".into(), page.to_string())],
            b,
            s,
            Some(ENTRY_MAP_DELTA_STRATEGY),
        )
    }
    fn round_page(
        batch: &Batch,
        checked_path: &str,
        id_prefix: &str,
        title: &str,
    ) -> Vec<(String, String)> {
        let evidence_id = format!("{id_prefix}-V1");
        let page = json!({
            "kind":"surface_inventory","schemaVersion":1,
            "surfaces":[{"id":format!("{id_prefix}-S1"),"title":title,"description":"由冻结源码核实的项目能力入口","facet":"service","domainId":stable_domain_id(&batch.id),"evidenceRefs":[evidence_id]}],
            "evidenceRefs":[{"id":evidence_id,"path":checked_path,"startLine":1,"endLine":1}],
            "checkedPaths":batch.paths.iter().map(|path|if path==checked_path {
                json!({"path":path,"status":"checked","evidenceRefs":[evidence_id]})
            } else { json!({"path":path,"status":"unresolved","reason":"仍需继续核实","evidenceRefs":[]}) }).collect::<Vec<_>>(),
            "unknowns":[],"omissions":[]
        });
        vec![("result.json".into(), page.to_string())]
    }
    #[test]
    fn entry_map_empty_updates_keep_all_paths_unresolved_and_candidate_gate() {
        let s = snapshot(4, 1);
        let p = plan_with_strategy("p", "r", "scan", 1, &s, "p", Some(ENTRY_MAP_DELTA_STRATEGY))
            .unwrap();
        let b = &p.batches[0];
        let raw = vec![("result.json".into(), delta_page(json!([])).to_string())];
        let before = raw.clone();
        let v = validate_batch_with_strategy(&raw, b, &s, Some(ENTRY_MAP_DELTA_STRATEGY)).unwrap();
        assert_eq!(raw, before);
        assert_eq!(v["checkedPaths"].as_array().unwrap().len(), 4);
        assert_eq!(v["surfaces"], json!([]));
        assert!(v.get("pathUpdates").is_none());
        for row in v["checkedPaths"].as_array().unwrap() {
            assert_eq!(row["status"], "unresolved");
            assert!(!row["reason"].as_str().unwrap().is_empty());
            assert_eq!(row["evidenceRefs"], json!([]));
        }
        assert!(validate_batch(&raw, b, &s)
            .unwrap_err()
            .contains("strategy_required"));
        let mut legacy: Value = serde_json::from_str(&pages(b)[0].1).unwrap();
        legacy["checkedPaths"] = json!([]);
        assert!(delta_validate(legacy, b, &s).is_err()); // no silent relaxation of legacy envelopes
    }
    #[test]
    fn entry_map_sparse_updates_preserve_only_explicit_checked() {
        let s = snapshot(3, 1);
        let p = plan("p", "r", "scan", 1, &s, "p").unwrap();
        let b = &p.batches[0];
        let path = &b.paths[0];
        let mut page =
            delta_page(json!([{"path":path,"status":"checked","evidenceRefs":["b01-V1"]}]));
        page["evidenceRefs"] = json!([{"id":"b01-V1","path":path,"startLine":1,"endLine":1}]);
        page["surfaces"] = json!([{"id":"b01-S1","title":"入口","description":"源码入口候选","facet":"service","domainId":"b01","evidenceRefs":["b01-V1"]}]);
        let v = delta_validate(page.clone(), b, &s).unwrap();
        assert_eq!(
            v["checkedPaths"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|r| r["status"] == "checked")
                .count(),
            1
        );
        let candidate = json!({"kind":"requirements_candidate","schemaVersion":1,
            "epics":[{"id":"E1","title":"入口成果","actor":"用户","outcome":"找到入口","evidenceRefs":["b01-V1"]}],
            "features":[{"id":"F1","parentId":"E1","title":"入口能力","value":"定位","capabilityIds":["CAP1"],"evidenceRefs":["b01-V1"]}],
            "stories":[{"id":"T1","parentId":"F1","title":"入口候选","actor":"用户","goal":"定位","value":"核实","behavior":"读取入口","rules":[],"unknowns":["待核"],"confidence":"low","claimType":"observed","surfaceIds":["b01-S1"],"acceptanceCriteriaIds":["A1"],"evidenceRefs":["b01-V1"]}],
            "acceptanceCriteria":[{"id":"A1","storyId":"T1","given":"源码存在","when":"读取入口","then":"找到候选","validationStatus":"unverified","evidenceRefs":["b01-V1"]}],
            "coverage":[{"surfaceId":"b01-S1","status":"unresolved","reason":"能力尚未取证","entityIds":[],"evidenceRefs":[]}],
            "evidenceRefs":page["evidenceRefs"],"unknowns":[],"conflicts":[],"omissions":[]});
        let shard = json!({"kind":"capability_shard","schemaVersion":1,"nodeId":"facts-service","facet":"service","surfaceIds":["b01-S1"],
            "capabilities":[{"id":"CAP1","actor":"用户","goal":"定位入口","trigger":"读取","behavior":"找到入口","rules":[],"states":[],"errors":[],"recovery":[],"sideEffects":[],"surfaceIds":["b01-S1"],"evidenceRefs":["b01-V1"],"claimType":"observed","unknowns":[]}],
            "dispositions":[{"surfaceId":"b01-S1","status":"covered","capabilityIds":["CAP1"]}],"evidenceRefs":page["evidenceRefs"],"unknowns":[],"conflicts":[],"omissions":[]});
        let partial =
            reverse_coverage::validate_requirements(&candidate, &v, &[shard], &s).unwrap();
        assert_eq!(partial["validation"]["status"], "partial");
        assert!(partial["validation"]["gaps"]
            .to_string()
            .contains("path_not_checked"));
        page["surfaces"][0]["id"] = json!("other-S1");
        assert!(delta_validate(page, b, &s)
            .unwrap_err()
            .contains("batch_id_prefix_mismatch"));
    }
    #[test]
    fn entry_map_rejects_unknown_duplicate_mixed_illegal_and_bad_refs() {
        let s = snapshot(2, 1);
        let p = plan("p", "r", "scan", 1, &s, "p").unwrap();
        let b = &p.batches[0];
        let row =
            json!({"path":b.paths[0],"status":"unresolved","reason":"未核","evidenceRefs":[]});
        for update in [
            json!({"path":"outside.rs","status":"checked","evidenceRefs":[]}),
            json!({"path":b.paths[0],"status":"unknown","reason":"未核","evidenceRefs":[]}),
            json!({"path":b.paths[0],"status":"unresolved","reason":"未核","evidenceRefs":["b01-missing"]}),
            json!({"path":b.paths[0],"status":"unresolved","evidenceRefs":[]}),
        ] {
            assert!(delta_validate(delta_page(json!([update])), b, &s).is_err());
        }
        assert!(delta_validate(delta_page(json!([row.clone(), row])), b, &s)
            .unwrap_err()
            .contains("duplicate_path_update"));
        let mut mixed = delta_page(json!([]));
        mixed["checkedPaths"] = json!([]);
        assert!(delta_validate(mixed, b, &s)
            .unwrap_err()
            .contains("mixed_path_dispositions"));
        assert!(delta_validate(delta_page(json!(null)), b, &s).is_err());
        assert!(validate_batch_with_strategy(&pages(b), b, &s, Some("unknown")).is_err());
    }
    #[test]
    fn entry_map_all_pages_parse_before_expansion_and_metadata_remains_strict() {
        let s = snapshot(2, 1);
        let p = plan("p", "r", "scan", 1, &s, "p").unwrap();
        let b = &p.batches[0];
        let mut first = delta_page(json!([]));
        first["pagination"] = json!({"pageNumber":1,"totalPages":2});
        first["profile"] = json!({"x":1});
        let mut last = delta_page(json!([]));
        last["pagination"] = json!({"pageNumber":2,"totalPages":2});
        last["profile"] = json!({"x":1});
        let files = vec![
            ("page-002.json".into(), last.to_string()),
            ("page-001.json".into(), first.to_string()),
        ];
        assert_eq!(
            validate_batch_with_strategy(&files, b, &s, Some(ENTRY_MAP_DELTA_STRATEGY)).unwrap()
                ["checkedPaths"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        let mut bad = files.clone();
        bad[0].1 = "{".into();
        assert!(
            validate_batch_with_strategy(&bad, b, &s, Some(ENTRY_MAP_DELTA_STRATEGY))
                .unwrap_err()
                .contains("invalid_json")
        );
        assert!(
            validate_batch_with_strategy(&files[1..], b, &s, Some(ENTRY_MAP_DELTA_STRATEGY))
                .unwrap_err()
                .contains("incomplete_pagination")
        );
        bad = files.clone();
        last["profile"] = json!({"x":2});
        bad[0].1 = last.to_string();
        assert!(
            validate_batch_with_strategy(&bad, b, &s, Some(ENTRY_MAP_DELTA_STRATEGY))
                .unwrap_err()
                .contains("page_metadata_conflict")
        );
        bad = files.clone();
        last.as_object_mut().unwrap().remove("pathUpdates");
        last["checkedPaths"] = json!([]);
        bad[0].1 = last.to_string();
        assert!(validate_batch_with_strategy(&bad, b, &s, Some(ENTRY_MAP_DELTA_STRATEGY)).is_err());
        bad = files.clone();
        bad[0].0 = "page-003.json".into();
        assert!(validate_batch_with_strategy(&bad, b, &s, Some(ENTRY_MAP_DELTA_STRATEGY)).is_err());
        bad = files.clone();
        bad[0].0 = "page-001.json".into();
        assert!(validate_batch_with_strategy(&bad, b, &s, Some(ENTRY_MAP_DELTA_STRATEGY)).is_err());
        let many = (1..=101)
            .map(|i| (format!("page-{i:03}.json"), first.to_string()))
            .collect::<Vec<_>>();
        assert!(
            validate_batch_with_strategy(&many, b, &s, Some(ENTRY_MAP_DELTA_STRATEGY))
                .unwrap_err()
                .contains("batch_output_limit")
        );
        let huge = vec![("result.json".into(), " ".repeat(PAGE_LIMIT as usize + 1))];
        assert!(
            validate_batch_with_strategy(&huge, b, &s, Some(ENTRY_MAP_DELTA_STRATEGY))
                .unwrap_err()
                .contains("batch_output_limit")
        );
    }
    #[test]
    fn strategy_and_host_instruction_bind_plan_and_prompt() {
        let s = snapshot(3, 1);
        let old = plan("p", "r", "scan", 1, &s, "p").unwrap();
        let new = plan_with_strategy("p", "r", "scan", 1, &s, "p", Some(ENTRY_MAP_DELTA_STRATEGY))
            .unwrap();
        assert_ne!(old.prompt_hash, new.prompt_hash);
        assert_ne!(old.batch_plan_hash, new.batch_plan_hash);
        assert_eq!(
            new.inventory_strategy.as_deref(),
            Some(ENTRY_MAP_DELTA_STRATEGY)
        );
        assert_eq!(old.prompt_hash, store::hash("p"));
        let b = &new.batches[0];
        let text = prompt_with_strategy("base", b, None, Some(ENTRY_MAP_DELTA_STRATEGY)).unwrap();
        assert!(text.contains(ENTRY_MAP_INSTRUCTION));
        assert!(!text.contains("每路径须在checkedPaths中恰一次"));
        assert_eq!(
            prompt_with_strategy("base", b, None, None).unwrap(),
            prompt("base", b, None)
        );
        assert!(plan_with_strategy("p", "r", "scan", 1, &s, "p", Some("typo")).is_err());
        assert_eq!(
            entry_map_domain("src/modules/one/view.tsx"),
            "frontend/modules/one"
        );
        assert_eq!(
            entry_map_domain("src-tauri/src/commands/tasks/entry.rs"),
            "backend/commands/tasks"
        );
        assert_eq!(domain("src/modules/one/view.tsx"), "frontend/modules");
        assert_eq!(
            domain("src-tauri/src/commands/tasks/entry.rs"),
            "backend/commands"
        );
        let s = snapshot(3, 700 * 1024);
        let legacy = plan("p", "r", "scan", 1, &s, "p").unwrap();
        let mapped =
            plan_with_strategy("p", "r", "scan", 1, &s, "p", Some(ENTRY_MAP_DELTA_STRATEGY))
                .unwrap();
        assert_eq!(
            legacy
                .batches
                .iter()
                .map(|b| b.paths.len())
                .collect::<Vec<_>>(),
            vec![2, 1]
        );
        assert_eq!(mapped.batches.len(), 3);
        assert!(serde_json::to_value(&legacy)
            .unwrap()
            .get("inventoryStrategy")
            .is_none());
        let mut unhashed = legacy.clone();
        unhashed.batch_plan_hash.clear();
        assert_eq!(
            legacy.batch_plan_hash,
            store::hash(&serde_json::to_string(&unhashed).unwrap())
        );
    }
    #[test]
    fn continuation_uses_only_unresolved_paths_and_keeps_stable_domain_identity() {
        let snapshots = snapshot(3, 1);
        let full = Batch {
            id: "b01".into(),
            paths: snapshots["__sourceScope"]["paths"]
                .as_array()
                .unwrap()
                .iter()
                .map(|p| p.as_str().unwrap().to_owned())
                .collect(),
            source_bytes: 3,
            source_batch_index: None,
        };
        let checked_path = full.paths[0].clone();
        let partial = validate_batch(
            &round_page(&full, &checked_path, "b01", "入口能力"),
            &full,
            &snapshots,
        )
        .unwrap();
        assert_eq!(unresolved_paths(&partial, &full), full.paths[1..].to_vec());

        let continuation = Batch {
            id: "b01-round-2".into(),
            paths: unresolved_paths(&partial, &full),
            source_bytes: 2,
            source_batch_index: Some(0),
        };
        assert_eq!(stable_domain_id(&continuation.id), "b01");
        let second = validate_batch(
            &round_page(
                &continuation,
                &continuation.paths[0],
                "b01-round-2",
                "续扫确认入口",
            ),
            &continuation,
            &snapshots,
        )
        .unwrap();
        assert_eq!(second["checkedPaths"].as_array().unwrap().len(), 2);
        assert!(second["checkedPaths"]
            .as_array()
            .unwrap()
            .iter()
            .all(|row| continuation
                .paths
                .contains(&row["path"].as_str().unwrap().to_owned())));

        let mut unresolved = partial.clone();
        unresolved["checkedPaths"][0]["status"] = json!("unresolved");
        unresolved["checkedPaths"][0]["reason"] = json!("文件过长，本轮未读完");
        unresolved["checkedPaths"][0]["evidenceRefs"] = json!([]);
        assert_eq!(unresolved_paths(&unresolved, &full), full.paths.clone());
        let mut unknown_only = partial;
        for row in unknown_only["checkedPaths"].as_array_mut().unwrap() {
            row["status"] = json!("checked");
        }
        unknown_only["unknowns"] = json!(["仍有未归属的业务行为"]);
        unknown_only["omissions"] = json!(["待后续facet取证的业务规则"]);
        assert!(unresolved_paths(&unknown_only, &full).is_empty());
    }

    #[test]
    fn continuation_merges_new_facts_without_rewriting_sealed_facts() {
        let snapshots = snapshot(2, 1);
        let paths = snapshots["__sourceScope"]["paths"].as_array().unwrap();
        let full = Batch {
            id: "b01".into(),
            paths: paths
                .iter()
                .map(|p| p.as_str().unwrap().to_owned())
                .collect(),
            source_bytes: 2,
            source_batch_index: None,
        };
        let first_batch = Batch {
            id: "b01".into(),
            paths: vec![full.paths[0].clone(), full.paths[1].clone()],
            source_bytes: 2,
            source_batch_index: None,
        };
        let first_raw = round_page(&first_batch, &first_batch.paths[0], "b01", "首轮发现");
        let first = validate_batch(&first_raw, &first_batch, &snapshots).unwrap();
        let original_first_fact = first["surfaces"][0].clone();

        let second_batch = Batch {
            id: "b01-round-2".into(),
            paths: vec![full.paths[1].clone()],
            source_bytes: 1,
            source_batch_index: Some(0),
        };
        let second_raw = round_page(
            &second_batch,
            &second_batch.paths[0],
            "b01-round-2",
            "续扫新增",
        );
        let second = validate_batch(&second_raw, &second_batch, &snapshots).unwrap();
        let before = first.clone();
        let merged = merge_rounds(&first, &second, &full, &snapshots).unwrap();

        assert_eq!(first, before);
        assert_eq!(merged["surfaces"].as_array().unwrap().len(), 2);
        assert_eq!(merged["evidenceRefs"].as_array().unwrap().len(), 2);
        assert_eq!(
            merged["checkedPaths"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|row| row["status"] == "checked")
                .count(),
            2
        );
        assert!(merged["surfaces"]
            .as_array()
            .unwrap()
            .contains(&original_first_fact));
        assert!(unresolved_paths(&merged, &full).is_empty());

        let mut rewritten = second.clone();
        rewritten["surfaces"][0]["title"] = json!("试图改写首轮事实");
        rewritten["surfaces"][0]["id"] = original_first_fact["id"].clone();
        let error = merge_rounds(&first, &rewritten, &full, &snapshots).unwrap_err();
        assert!(error.contains("round_fact_rewrite"), "{error}");
    }

    fn window_receipt(snapshots: &Value, path: &str, offset: u64) -> Value {
        let mut receipt = json!({
            "path":path, "snapshotId":snapshots["__sourceScope"]["snapshotId"],
            "manifestHash":snapshots["__sourceScope"]["manifestHash"], "domainId":"b01",
            "sourceHash":snapshots["__reverseSources"][path]["hash"], "byteOffset":offset,
        });
        receipt["receiptId"] = json!(store::hash(receipt.to_string()));
        receipt
    }

    #[test]
    fn continuation_keeps_path_evidence_when_a_later_window_has_no_new_facts() {
        let snapshots = snapshot(1, 12);
        let plan = plan("p", "r", "scan", 1, &snapshots, "p").unwrap();
        let batch = &plan.batches[0];
        let path = &batch.paths[0];
        let raw = round_page(batch, path, "b01", "首段入口");
        let mut first = validate_batch(&raw, batch, &snapshots).unwrap();
        first["checkedPaths"][0]["status"] = json!("unresolved");
        first["checkedPaths"][0]["reason"] = json!("待续扫尾段");
        first["checkedPaths"][0]["windowProgress"] = window_receipt(&snapshots, path, 4);

        let omitted = delta_validate(delta_page(json!([])), batch, &snapshots).unwrap();
        let pending = merge_rounds(&first, &omitted, batch, &snapshots).unwrap();
        assert_eq!(
            pending["checkedPaths"][0]["windowProgress"],
            first["checkedPaths"][0]["windowProgress"]
        );
        assert_eq!(
            pending["checkedPaths"][0]["evidenceRefs"],
            json!(["b01-V1"])
        );
        assert_eq!(unresolved_paths(&pending, batch), batch.paths);

        let completed = delta_page(json!([{"path":path,"status":"checked","evidenceRefs":[],
            "windowProgress":window_receipt(&snapshots, path, 12)}]));
        let last = delta_validate(completed, batch, &snapshots).unwrap();
        let merged = merge_rounds(&pending, &last, batch, &snapshots).unwrap();
        assert_eq!(merged["checkedPaths"][0]["evidenceRefs"], json!(["b01-V1"]));
        assert_eq!(
            merged["checkedPaths"][0]["windowProgress"]["byteOffset"],
            12
        );
        assert!(unresolved_paths(&merged, batch).is_empty());
    }

    #[test]
    fn continuation_rejects_regressed_windows_and_retries_from_sealed_evidence() {
        let snapshots = snapshot(1, 12);
        let plan = plan("p", "r", "scan", 1, &snapshots, "p").unwrap();
        let batch = &plan.batches[0];
        let path = &batch.paths[0];
        let partial = |id: &str, offset: u64| {
            let mut round = batch.clone();
            round.id = id.to_string();
            let mut page: Value =
                serde_json::from_str(&round_page(&round, path, id, "窗口入口")[0].1).unwrap();
            page["checkedPaths"][0]["status"] = json!("unresolved");
            page["checkedPaths"][0]["reason"] = json!("尚有未确认窗口");
            page["checkedPaths"][0]["windowProgress"] = window_receipt(&snapshots, path, offset);
            validate_batch(
                &[("result.json".into(), page.to_string())],
                &round,
                &snapshots,
            )
            .unwrap()
        };
        let first = partial("b01", 4);
        let regressed = partial("b01-round-2", 2);
        let error = merge_rounds(&first, &regressed, batch, &snapshots).unwrap_err();
        assert!(error.contains("round_window_progress_regressed"), "{error}");
        let mut invalid = partial("b01-round-2", 8);
        invalid["checkedPaths"][0]["status"] = json!("checked");
        assert!(merge_rounds(&first, &invalid, batch, &snapshots).is_err());
        invalid["checkedPaths"][0]
            .as_object_mut()
            .unwrap()
            .remove("windowProgress");
        assert!(merge_rounds(&first, &invalid, batch, &snapshots).is_err());
        let retry = partial("b01-round-3", 8);
        let merged = merge_rounds(&first, &retry, batch, &snapshots).unwrap();
        let replayed = merge_rounds(&merged, &retry, batch, &snapshots).unwrap();
        assert_eq!(replayed, merged);
        assert_eq!(merged["checkedPaths"][0]["windowProgress"]["byteOffset"], 8);
        assert_eq!(
            merged["checkedPaths"][0]["evidenceRefs"],
            json!(["b01-V1", "b01-round-3-V1"])
        );
        assert_eq!(merged["evidenceRefs"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn subset_projects_real_frozen_sources_with_exact_counts_and_isolation() {
        let root = std::env::temp_dir().join(format!("scan-projection-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/a.rs"), "fn a() {}\n").unwrap();
        std::fs::write(root.join("src/b.rs"), "fn b() {}\n").unwrap();
        let inventory =
            super::super::scope::inventory(root.to_str().unwrap(), "reverse", true).unwrap();
        let frozen = super::super::scope::freeze(root.to_str().unwrap(), &inventory).unwrap();
        let mut scope = serde_json::to_value(&inventory).unwrap();
        scope["snapshotId"] = json!(frozen.id);
        scope["evidenceFiles"] = frozen.evidence_files.clone();
        let snapshots = json!({"__sourceScope":scope,"__reverseSources":frozen.evidence_files});
        for (i, path) in ["src/a.rs", "src/b.rs"].iter().enumerate() {
            let batch = Batch {
                id: format!("b{:02}", i + 1),
                paths: vec![path.to_string()],
                source_bytes: 10,
                source_batch_index: None,
            };
            let subset = subset(&snapshots, &batch).unwrap();
            assert_eq!(subset["__sourceScope"]["fileCount"], 1);
            assert_eq!(subset["__sourceScope"]["fullCount"], 2);
            assert_eq!(
                subset["__sourceScope"]["manifestHash"],
                snapshots["__sourceScope"]["manifestHash"]
            );
            let destination = root.join(format!("domain-{i}"));
            std::fs::create_dir_all(&destination).unwrap();
            let destination = std::fs::canonicalize(destination).unwrap();
            super::super::scope::project_snapshot(
                &subset["__sourceScope"],
                &subset["__reverseSources"],
                &destination,
            )
            .unwrap();
            files::verify_projected_sources(&destination, &subset["__reverseSources"]).unwrap();
            assert_eq!(
                std::fs::read_to_string(destination.join(path)).unwrap(),
                std::fs::read_to_string(root.join(path)).unwrap()
            );
            assert!(!destination
                .join(if i == 0 { "src/b.rs" } else { "src/a.rs" })
                .exists());
        }
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn released_checkpoint_reopens_without_reset_and_refuses_new_deadline() {
        let root = std::env::temp_dir().join(format!("scan-reopen-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let s = snapshot(2, 2097152);
        let p = plan("p", "reopen", "scan", 1, &s, "p").unwrap();
        let now = crate::models::now_ms();
        {
            let mut c =
                Checkpoint::open(&root, p.clone(), now - 500, now + 60000, now + 120000, now)
                    .unwrap();
            c.reserve_call(false, now).unwrap();
            c.record(
                &p.batches[0],
                &pages(&p.batches[0]),
                true,
                &Usage::default(),
                "initial",
                None,
                now,
            )
            .unwrap();
        }
        let c =
            Checkpoint::open(&root, p.clone(), now - 500, now + 60000, now + 120000, now).unwrap();
        assert_eq!(c.state.request_count, 1);
        assert_eq!(c.state.sealed.len(), 1);
        assert_eq!(c.state.original_started_at, now - 500);
        drop(c);
        assert!(
            Checkpoint::open(&root, p.clone(), now - 500, now + 70000, now + 120000, now)
                .err()
                .unwrap()
                .contains("checkpoint_binding_changed")
        );
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn full_repository_metadata_budget_is_bounded_and_failure_keeps_originals() {
        let root = std::env::temp_dir().join(format!("scan-metadata-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let s = snapshot(595, 24576);
        let p = plan("p", "metadata", "scan", 1, &s, "prompt").unwrap();
        let now = crate::models::now_ms();
        let mut c =
            Checkpoint::open(&root, p.clone(), now, now + 60000, now + 120000, now).unwrap();
        for b in &p.batches {
            c.reserve_call(false, now).unwrap();
            c.record(b, &pages(b), true, &Usage::default(), &b.id, None, now)
                .unwrap();
        }
        assert_eq!(c.state.sealed.len(), p.batches.len());
        assert!(c.state.sequence <= 256);
        let used = std::fs::read_dir(c.directory.join("journal"))
            .unwrap()
            .map(|p| p.unwrap().metadata().unwrap().len())
            .sum::<u64>();
        assert!(used < 2 * 1024 * 1024);
        drop(c);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn three_rounds_of_long_paths_replay_every_receipt_within_metadata_budget() {
        let root = std::env::temp_dir().join(format!("scan-three-rounds-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let mut rows = serde_json::Map::new();
        for index in 0..1133 {
            let path = format!("src/modules/project-{}/requirements/registration/领域入口与依赖证据/children/{}/frozen_source-{index:04}.ts", index % MAX_DOMAINS, "nested-component-".repeat(4));
            rows.insert(
                path,
                json!({"hash":store::hash(index.to_string()),"size":24576,"totalLines":1}),
            );
        }
        let snapshots = json!({"__sourceScope":{"snapshotId":"frozen","manifestHash":"manifest","evidenceFiles":rows}});
        let plan = plan_with_strategy(
            "project",
            "three-rounds",
            "scan",
            1,
            &snapshots,
            "prompt",
            Some(ENTRY_MAP_DELTA_STRATEGY),
        )
        .unwrap();
        assert_eq!(plan.batches.len(), MAX_DOMAINS);
        let now = crate::models::now_ms();
        let open = || Checkpoint::open(&root, plan.clone(), now, now + 180_000, now + 240_000, now);
        let mut checkpoint = open().unwrap();
        let directory = checkpoint.directory.clone();
        let mut expected = BTreeMap::new();
        for round in 1..=3 {
            for (index, original) in plan.batches.iter().enumerate() {
                let mut batch = original.clone();
                if round > 1 {
                    batch.id = format!("{}-round-{round}", original.id);
                    batch.source_batch_index = Some(index);
                    batch.paths = original
                        .paths
                        .iter()
                        .skip(round - 1)
                        .rev()
                        .cloned()
                        .collect();
                    batch.source_bytes = batch.paths.len() as u64 * 24576;
                }
                let raw = pages(&batch);
                checkpoint.reserve_call(false, now).unwrap();
                if round == 1 && index < 2 {
                    checkpoint
                        .record(
                            &batch,
                            &raw,
                            false,
                            &Usage::default(),
                            "initial",
                            Some("missing_page"),
                            now,
                        )
                        .unwrap();
                    checkpoint.reserve_call(true, now).unwrap();
                }
                checkpoint
                    .record(&batch, &raw, true, &Usage::default(), &batch.id, None, now)
                    .unwrap();
                expected.insert(batch.id.clone(), batch);
            }
        }
        assert!(checkpoint
            .reserve_call(false, now)
            .unwrap_err()
            .contains("call_or_repair_budget_exhausted"));
        let original = checkpoint.state.clone();
        drop(checkpoint);
        let journal = latest(&directory).unwrap();
        let total = journal.bytes
            + std::fs::metadata(directory.join("checkpoint.json"))
                .unwrap()
                .len();
        assert!(total <= META_LIMIT, "metadata bytes: {total}");
        println!(
            "1133 paths, 12 domains x 3 rounds, 2 repairs, metadata {total}/{META_LIMIT} bytes"
        );
        std::fs::remove_file(directory.join("checkpoint.json")).unwrap();
        let mut reopened = open().unwrap();
        assert_eq!(reopened.state.request_count, MAX_CALLS);
        assert_eq!(reopened.state.repairs_used, 2);
        assert_eq!(reopened.state.failures, original.failures);
        assert_eq!(reopened.state.sealed, original.sealed);
        assert_eq!(reopened.state.usage, original.usage);
        assert_eq!(reopened.state.success_bytes, original.success_bytes);
        assert_eq!(reopened.state.failed_bytes, original.failed_bytes);
        assert_eq!(reopened.state.node_deadline_at, original.node_deadline_at);
        assert!(reopened.reserve_call(true, now).is_err());
        for batch in expected.values() {
            assert_eq!(
                reopened.state.sealed[&batch.id]["paths"],
                json!(batch.paths)
            );
            assert_eq!(reopened.sealed_pages(batch).unwrap().unwrap(), pages(batch));
        }
        drop(reopened);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn legacy_events_are_preserved_and_damaged_history_is_not_replayed() {
        let root = std::env::temp_dir().join(format!("scan-legacy-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let plan = plan("project", "legacy", "scan", 1, &snapshot(1, 8), "prompt").unwrap();
        let now = crate::models::now_ms();
        let open = || Checkpoint::open(&root, plan.clone(), now, now + 60_000, now + 120_000, now);
        let mut checkpoint = open().unwrap();
        let directory = checkpoint.directory.clone();
        let batch = &plan.batches[0];
        checkpoint.reserve_call(false, now).unwrap();
        let raw = pages(batch);
        checkpoint
            .record(batch, &raw, true, &Usage::default(), "initial", None, now)
            .unwrap();
        drop(checkpoint);
        let journal = directory.join("journal");
        let mut files = std::fs::read_dir(&journal)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .collect::<Vec<_>>();
        files.sort();
        let mut state = State::initial(plan.clone(), now, now + 60_000, now + 120_000);
        let mut previous = String::new();
        for file in &files {
            let event: Value =
                serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
            state.advance(&event).unwrap();
            let legacy = json!({"event":event["event"], "sequence":state.sequence, "previousHash":previous, "at":now, "state":state}).to_string();
            previous = store::hash(&legacy);
            let name = format!(
                "{:04}-{}.json",
                state.sequence,
                previous.trim_start_matches("sha256:")
            );
            std::fs::remove_file(file).unwrap();
            immutable(&journal.join(name), &legacy).unwrap();
        }
        let checkpoint = open().unwrap();
        assert_eq!(checkpoint.state.request_count, 1);
        assert_eq!(checkpoint.sealed_pages(batch).unwrap().unwrap(), raw);
        drop(checkpoint);
        let object = directory.join("objects").join(format!(
            "{}.json",
            store::hash(&raw[0].1).trim_start_matches("sha256:")
        ));
        std::fs::write(&object, "x".repeat(raw[0].1.len())).unwrap();
        assert!(open().err().unwrap().contains("receipt_object_drift"));
        assert!(!directory.join("writer.lock").exists());
        std::fs::write(object, &raw[0].1).unwrap();
        let tail = std::fs::read_dir(&journal)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .max()
            .unwrap();
        let body = std::fs::read_to_string(&tail).unwrap();
        std::fs::write(&tail, format!("{body} ")).unwrap();
        assert!(open().err().unwrap().contains("journal_chain_invalid"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn oversized_receipt_does_not_mutate_live_state_or_destroy_evidence() {
        let root = std::env::temp_dir().join(format!("scan-overflow-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let plan = plan("p", "oversized", "scan", 1, &snapshot(1, 8), "prompt").unwrap();
        let now = crate::models::now_ms();
        let mut checkpoint =
            Checkpoint::open(&root, plan.clone(), now, now + 60_000, now + 120_000, now).unwrap();
        let batch = &plan.batches[0];
        checkpoint.reserve_call(false, now).unwrap();
        let reserved = checkpoint.state.clone();
        let oversized = "a".repeat(META_LIMIT as usize);
        let error = checkpoint
            .record(
                batch,
                &[],
                false,
                &Usage::default(),
                "initial",
                Some(&oversized),
                now,
            )
            .unwrap_err();
        assert!(error.contains("metadata_budget_exhausted"), "{error}");
        assert_eq!(checkpoint.state, reserved);
        assert_eq!(
            latest(&checkpoint.directory).unwrap().state.unwrap(),
            reserved
        );
        checkpoint
            .record(
                batch,
                &[],
                false,
                &Usage::default(),
                "initial",
                Some("invalid_page"),
                now,
            )
            .unwrap();
        assert_eq!(checkpoint.state.failures.len(), 1);
        drop(checkpoint);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn linked_journal_entry_is_refused_even_when_contents_match() {
        let root = std::env::temp_dir().join(format!("scan-link-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let plan = plan("p", "linked", "scan", 1, &snapshot(1, 8), "prompt").unwrap();
        let now = crate::models::now_ms();
        let open = || Checkpoint::open(&root, plan.clone(), now, now + 60_000, now + 120_000, now);
        let checkpoint = open().unwrap();
        let directory = checkpoint.directory.clone();
        drop(checkpoint);
        let path = std::fs::read_dir(directory.join("journal"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let target = root.join("original.json");
        std::fs::rename(&path, &target).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&target, &path).unwrap();
        #[cfg(windows)]
        std::os::windows::fs::symlink_file(&target, &path).unwrap();
        let error = open().err().unwrap();
        assert!(error.contains("permission_denied"), "{error}");
        assert!(target.is_file());
        std::fs::remove_dir_all(root).unwrap();
    }
    fn snapshot(n: usize, bytes: u64) -> Value {
        let mut rows = serde_json::Map::new();
        for i in 0..n {
            rows.insert(
                format!("src/modules/m{:02}/file.rs", i),
                json!({"hash":store::hash(&i.to_string()),"size":bytes,"totalLines":1}),
            );
        }
        json!({"__sourceScope":{"snapshotId":"s","manifestHash":"m","paths":rows.keys().collect::<Vec<_>>(),"evidenceFiles":rows},"__reverseSources":rows})
    }
    #[test]
    fn domain_plan_preserves_every_path_and_bounds_calls() {
        let s = snapshot(595, 24 * 1024);
        let p = plan("p", "r", "scan", 1, &s, "prompt").unwrap();
        assert!(p.batches.len() <= 12);
        assert!(p.batches.len() >= 6);
        let paths = p
            .batches
            .iter()
            .flat_map(|b| b.paths.iter())
            .collect::<BTreeSet<_>>();
        assert_eq!(paths.len(), 595);
        assert_eq!(
            p.batch_plan_hash,
            plan("p", "r", "scan", 1, &s, "prompt")
                .unwrap()
                .batch_plan_hash
        );
        assert_ne!(
            p.batch_plan_hash,
            plan("p", "r", "scan", 1, &s, "other")
                .unwrap()
                .batch_plan_hash
        );
    }
    #[test]
    fn giant_file_is_not_103_cli_calls() {
        let s = snapshot(1, 13 * 1024 * 1024);
        let p = plan("p", "r", "scan", 1, &s, "p").unwrap();
        assert_eq!(p.batches.len(), 1);
        assert_eq!(p.batches[0].paths.len(), 1);
    }
    fn pages(b: &Batch) -> Vec<(String, String)> {
        vec![("result.json".into(),json!({"kind":"surface_inventory","schemaVersion":1,"surfaces":[],"evidenceRefs":[],"checkedPaths":b.paths.iter().map(|p|json!({"path":p,"status":"unresolved","reason":"not verified","evidenceRefs":[]})).collect::<Vec<_>>(),"unknowns":["not verified"],"omissions":[]}).to_string())]
    }
    #[test]
    fn batch_scope_and_complete_global_validator_stay_strict() {
        let s = snapshot(4, 2 * 1024 * 1024);
        let p = plan("p", "r", "scan", 1, &s, "p").unwrap();
        let values = p
            .batches
            .iter()
            .map(|b| validate_batch(&pages(b), b, &s).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            merge(&values, &s).unwrap()["checkedPaths"]
                .as_array()
                .unwrap()
                .len(),
            4
        );
        assert!(merge(&values[..1], &s).is_err());
        let mut bad = pages(&p.batches[0]);
        let mut v: Value = serde_json::from_str(&bad[0].1).unwrap();
        v["checkedPaths"][0]["path"] = json!("not-frozen.rs");
        bad[0].1 = v.to_string();
        assert!(validate_batch(&bad, &p.batches[0], &s).is_err());
    }
    #[test]
    fn profile_conflict_cannot_be_selected_away() {
        let s = snapshot(2, 2 * 1024 * 1024);
        let p = plan("p", "r", "scan", 1, &s, "p").unwrap();
        let mut values = p
            .batches
            .iter()
            .map(|b| validate_batch(&pages(b), b, &s).unwrap())
            .collect::<Vec<_>>();
        values[0]["profile"] = json!({"type":"a"});
        values[1]["profile"] = json!({"type":"b"});
        assert!(merge(&values, &s).unwrap_err().contains("profile_only"));
    }
    #[test]
    fn checkpoint_is_fenced_and_journal_survives_late_writer() {
        let root = std::env::temp_dir().join(format!("scan-batch-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let s = snapshot(1, 1);
        let p = plan("p", "r", "scan", 1, &s, "p").unwrap();
        let now = crate::models::now_ms();
        let mut c =
            Checkpoint::open(&root, p.clone(), now, now + 60000, now + 120000, now).unwrap();
        c.reserve_call(false, now).unwrap();
        c.record(
            &p.batches[0],
            &pages(&p.batches[0]),
            true,
            &Usage::default(),
            "b01",
            None,
            now,
        )
        .unwrap();
        assert_eq!(
            latest(&c.directory).unwrap().state.unwrap().request_count,
            1
        );
        assert!(Checkpoint::open(&root, p.clone(), now, now + 60000, now + 120000, now).is_err());
        std::fs::write(c.directory.join("writer.lock"), "new-writer").unwrap();
        assert!(c
            .reserve_call(false, now)
            .unwrap_err()
            .contains("late_writer"));
        drop(c);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn repomap_cohesion_places_ipc_linked_frontend_and_backend_adjacent_without_dropping_paths() {
        let root = std::env::temp_dir().join(format!("scan-repomap-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("src-tauri/src/commands")).unwrap();
        std::fs::create_dir_all(root.join("src/api")).unwrap();
        std::fs::write(
            root.join("src-tauri/src/commands/alpha.rs"),
            "#[tauri::command]\npub fn alpha_cmd() {}\n",
        )
        .unwrap();
        std::fs::write(
            root.join("src-tauri/src/commands/middle.rs"),
            "pub fn unrelated_helper() {}\n",
        )
        .unwrap();
        std::fs::write(
            root.join("src/api/zeta.ts"),
            "export const callAlpha = () => invoke('alpha_cmd');\n",
        )
        .unwrap();
        let inventory =
            super::super::scope::inventory(root.to_str().unwrap(), "reverse", true).unwrap();
        let frozen = super::super::scope::freeze(root.to_str().unwrap(), &inventory).unwrap();
        let mut scope = serde_json::to_value(&inventory).unwrap();
        scope["snapshotId"] = json!(frozen.id);
        scope["evidenceFiles"] = frozen.evidence_files.clone();
        let snapshots = json!({"__sourceScope":scope,"__reverseSources":frozen.evidence_files});
        let planned = plan("p", "r", "scan", 1, &snapshots, "prompt").unwrap();
        assert_eq!(planned.batches.len(), 1);
        let paths = &planned.batches[0].paths;
        assert_eq!(paths.len(), 3);
        let pos_alpha = paths
            .iter()
            .position(|p| p == "src-tauri/src/commands/alpha.rs")
            .unwrap();
        let pos_zeta = paths.iter().position(|p| p == "src/api/zeta.ts").unwrap();
        assert_eq!(pos_alpha.abs_diff(pos_zeta), 1, "paths: {paths:?}");
        std::fs::remove_dir_all(root).unwrap();
    }
}

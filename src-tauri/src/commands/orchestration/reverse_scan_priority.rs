use super::{
    files, reverse_coverage,
    reverse_scan_batches::{Plan, ENTRY_MAP_DELTA_STRATEGY},
    store,
    types::{start_config, RunDetail},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{collections::BTreeMap, io::Read, path::Path};

pub(super) fn branch_binding(root: &Path) -> Option<String> {
    let root = std::fs::canonicalize(root).ok()?;
    let path = files::checked_path(&root, ".git/HEAD").ok()?;
    if !std::fs::metadata(&path).ok()?.is_file() {
        return None;
    }
    let file = std::fs::File::open(path).ok()?;
    let mut head = String::new();
    file.take(4097).read_to_string(&mut head).ok()?;
    let reference = head.trim_end_matches(['\r', '\n']).strip_prefix("ref: ")?;
    let branch = reference.strip_prefix("refs/heads/")?;
    if head.len() > 4096
        || branch.ends_with('.')
        || branch.contains("..")
        || branch.contains("@{")
        || branch.contains([' ', '~', '^', ':', '?', '*', '[', '\\'])
        || branch.chars().any(char::is_control)
        || branch
            .split('/')
            .any(|part| part.is_empty() || part.starts_with('.') || part.ends_with(".lock"))
    {
        return None;
    }
    Some(store::hash(json!([root.to_str()?, reference]).to_string()))
}

struct PreviousScan {
    run_id: String,
    handoff: String,
    output: String,
    scope: String,
    sources: String,
}

fn previous_scan(
    conn: &Connection,
    detail: &RunDetail,
    root: &Path,
    binding: &str,
) -> Result<Option<PreviousScan>, String> {
    let current = &detail.summary;
    let sql = "SELECT previous.id, json_extract(node.artifactJson, '$.handoff'), node.outputText,
                      json_extract(previous.inputSnapshotsJson, '$.__sourceScope'),
                      json_extract(previous.inputSnapshotsJson, '$.__reverseSources')
               FROM orchestration_run previous
               JOIN orchestration_flow_version old ON old.id=previous.versionId
                    AND old.projectId=previous.projectId AND old.flowId=previous.flowId
               JOIN orchestration_flow_version active ON active.id=?3
                    AND active.projectId=old.projectId AND active.flowId=old.flowId
                    AND active.definitionHash=old.definitionHash AND active.definitionJson=old.definitionJson
               JOIN orchestration_node_run node ON node.projectId=previous.projectId
                    AND node.runId=previous.id AND node.nodeId='scan' AND node.status='succeeded'
               LEFT JOIN orchestration_authorization auth ON auth.projectId=previous.projectId
               LEFT JOIN orchestration_version_access access ON access.projectId=old.projectId AND access.versionId=old.id
               WHERE previous.projectId=?1 AND previous.flowId=?2 AND previous.id<>?4
                 AND previous.createdAt<?5 AND node.endedAt<=?5
                 AND json_extract(previous.inputSnapshotsJson, '$.__reverseMode')='augment-existing'
                 AND json_extract(previous.inputSnapshotsJson, '$.__sourceScope.branchBinding')=?6
                 AND json_type(previous.inputSnapshotsJson, '$.__reverseSources')='object'
                 AND json_extract(node.artifactJson, '$.port')='surface_inventory:v1'
                 AND json_type(node.artifactJson, '$.handoff')='object'
                 AND json_array_length(node.artifactJson, '$.scanBatch.sealed')>0
                 AND node.outputText IS NOT NULL
                 AND (access.rootUri IS NULL OR access.rootUri=?7)
                 AND ((auth.enabled=1 AND auth.updatedAt<=previous.createdAt)
                      OR (auth.projectId IS NULL AND access.rootUri=?7))
                 AND NOT EXISTS (SELECT 1 FROM orchestration_node_run later WHERE later.runId=node.runId
                     AND later.nodeId=node.nodeId AND later.attempt>node.attempt)
               ORDER BY previous.createdAt DESC, previous.id DESC LIMIT 1";
    conn.query_row(
        sql,
        params![
            current.project_id,
            current.flow_id,
            current.version_id,
            current.id,
            current.created_at,
            binding,
            root.to_string_lossy()
        ],
        |row| {
            Ok(PreviousScan {
                run_id: row.get(0)?,
                handoff: row.get(1)?,
                output: row.get(2)?,
                scope: row.get(3)?,
                sources: row.get(4)?,
            })
        },
    )
    .optional()
    .map_err(|error| error.to_string())
}

fn priorities(
    root: &Path,
    scan: PreviousScan,
    snapshots: &Value,
) -> Option<BTreeMap<String, (u8, usize)>> {
    let handoff = serde_json::from_str(&scan.handoff).ok()?;
    files::verify_handoff(root, &scan.run_id, &handoff, &scan.output).ok()?;
    let scope: Value = serde_json::from_str(&scan.scope).ok()?;
    let sources: Value = serde_json::from_str(&scan.sources).ok()?;
    let inventory: Value = serde_json::from_str(&scan.output).ok()?;
    if inventory["snapshotId"] != scope["snapshotId"]
        || inventory["manifestHash"] != scope["manifestHash"]
        || scope["branchBinding"] != snapshots["__sourceScope"]["branchBinding"]
    {
        return None;
    }
    let previous = json!({"__sourceScope":scope,"__reverseSources":sources});
    let validated = reverse_coverage::normalize_inventory(&inventory, &previous).ok()?;
    let mut priorities = BTreeMap::new();
    for (index, row) in validated["checkedPaths"].as_array()?.iter().enumerate() {
        let path = row["path"].as_str()?;
        let proof = &previous["__reverseSources"][path];
        if proof["hash"] != snapshots["__reverseSources"][path]["hash"] {
            continue;
        }
        let rank = if let Some(receipt) = row.get("windowProgress") {
            let mut body = receipt.clone();
            let digest = body.as_object_mut()?.remove("receiptId")?;
            let offset = body["byteOffset"].as_u64()?;
            let size = proof["size"].as_u64()?;
            if digest != store::hash(body.to_string())
                || body["snapshotId"] != inventory["snapshotId"]
                || body["manifestHash"] != inventory["manifestHash"]
                || body["sourceHash"] != proof["hash"]
                || body["path"] != path
                || offset > size
            {
                return None;
            }
            match row["status"].as_str()? {
                "checked" if offset == size => 3,
                "unresolved" if offset > 0 && offset < size => 2,
                _ => return None,
            }
        } else if row["status"] == "unresolved" {
            1
        } else {
            return None;
        };
        priorities.insert(path.to_owned(), (rank, index));
    }
    Some(priorities)
}

pub(super) fn prioritize(
    conn: &Connection,
    detail: &RunDetail,
    snapshots: &Value,
    plan: &mut Plan,
) -> Result<(), String> {
    let start = start_config(&detail.definition);
    if !detail.definition.is_reverse()
        || start["templateRef"] != "reverse"
        || !matches!(start["templateVersion"].as_u64(), Some(5..=99))
        || start["reverseTransport"] != "frozen-facts-v1"
        || start["reverseMode"] != "augment-existing"
        || snapshots["__reverseMode"] != "augment-existing"
        || start["reverseAugmentationVersion"] != 1
        || start["scanBatchVersion"] != 1
        || start["scanInventoryStrategy"] != ENTRY_MAP_DELTA_STRATEGY
        || plan.inventory_strategy.as_deref() != Some(ENTRY_MAP_DELTA_STRATEGY)
        || plan.node_id != "scan"
        || plan.project_id != detail.summary.project_id
        || plan.run_id != detail.summary.id
        || snapshots["__sourceScope"]["snapshotId"] != plan.snapshot_id
        || snapshots["__sourceScope"]["manifestHash"] != plan.manifest_hash
    {
        return Ok(());
    }
    let Some(binding) = snapshots["__sourceScope"]["branchBinding"].as_str() else {
        return Ok(());
    };
    store::run_access(conn, &plan.project_id, &plan.run_id)?;
    store::authorized(conn, &plan.project_id)?;
    let root = files::root(&store::project(conn, &plan.project_id, None)?)?;
    if branch_binding(&root).as_deref() != Some(binding) {
        return Ok(());
    }
    let Some(scan) = previous_scan(conn, detail, &root, binding)? else {
        return Ok(());
    };
    let Some(ranks) = priorities(&root, scan, snapshots) else {
        return Ok(());
    };
    for batch in &mut plan.batches {
        batch
            .paths
            .sort_by_key(|path| ranks.get(path).copied().unwrap_or_default());
    }
    plan.batch_plan_hash.clear();
    plan.batch_plan_hash =
        store::hash(serde_json::to_vec(&*plan).map_err(|error| error.to_string())?);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::orchestration::reverse_scan_batches::plan_with_strategy;
    use std::path::PathBuf;

    struct Project(PathBuf);

    impl Project {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("scan-order-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir(&root).unwrap();
            std::fs::create_dir(root.join(".git")).unwrap();
            let project = Self(root.canonicalize().unwrap());
            project.head("ref: refs/heads/main\n");
            project
        }

        fn head(&self, reference: &str) {
            std::fs::write(self.0.join(".git/HEAD"), reference).unwrap();
        }
    }

    impl Drop for Project {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn detail(mode: &str) -> RunDetail {
        serde_json::from_value(json!({
            "id":"current", "projectId":"project", "flowId":"flow", "name":"reverse",
            "versionId":"current-version", "versionNo":2, "trigger":"manual", "status":"running",
            "createdAt":200, "completed":1, "total":3, "completionLevel":"complete",
            "nodes":[], "history":[], "events":[], "edges":{},
            "definition":{"direction":"reverse","edges":[],"nodes":[{
                "id":"start","type":"start","x":0,"y":0,"title":"开始",
                "config":{"templateRef":"reverse","templateVersion":5,"reverseMode":mode,
                    "reverseTransport":"frozen-facts-v1","reverseAugmentationVersion":1,
                    "scanBatchVersion":1,"scanInventoryStrategy":ENTRY_MAP_DELTA_STRATEGY}
            }]}
        }))
        .unwrap()
    }

    fn snapshots(root: &Path, generation: &str) -> Value {
        let mut paths = vec!["a.rs", "b.rs", "c.rs", "d.rs", "e.rs"];
        if generation == "new" {
            paths.push("f.rs");
        }
        let mut sources = json!({});
        for path in &paths {
            let content = if *path == "d.rs" { generation } else { *path };
            sources[*path] = json!({"hash":store::hash(content),"size":4,"totalLines":1});
        }
        json!({"__reverseMode":"augment-existing","__sourceScope":{"branchBinding":branch_binding(root),"snapshotId":generation,
            "manifestHash":store::hash(generation),"paths":paths},"__reverseSources":sources})
    }

    fn plan(snapshots: &Value) -> Plan {
        plan_with_strategy(
            "project",
            "current",
            "scan",
            1,
            snapshots,
            "scan",
            Some(ENTRY_MAP_DELTA_STRATEGY),
        )
        .unwrap()
    }

    #[test]
    fn branch_identity_requires_a_local_head_and_canonical_root() {
        let project = Project::new();
        let main = branch_binding(&project.0).unwrap();
        assert_ne!(branch_binding(&Project::new().0).unwrap(), main);
        project.head("ref: refs/heads/release/one\r\n");
        assert_ne!(branch_binding(&project.0).unwrap(), main);
        for head in [
            "deadbeef",
            "ref: refs/tags/v1",
            "ref: refs/heads/../main",
            "ref: refs/heads/",
        ] {
            project.head(head);
            assert!(branch_binding(&project.0).is_none());
        }
    }

    #[test]
    fn source_only_uses_no_history_or_project_queries() {
        let project = Project::new();
        let mut current = snapshots(&project.0, "new");
        let mut ordered = plan(&current);
        let empty = Connection::open_in_memory().unwrap();
        prioritize(&empty, &detail("source-only"), &current, &mut ordered).unwrap();
        current["__reverseMode"] = json!("source-only");
        prioritize(&empty, &detail("augment-existing"), &current, &mut ordered).unwrap();
        assert_eq!(ordered, plan(&current));
    }

    #[test]
    fn increments_use_verified_order_only_and_keep_all_current_paths() {
        let project = Project::new();
        let root = &project.0;
        let previous = snapshots(root, "old");
        let current = snapshots(root, "new");
        let detail = detail("augment-existing");
        let mut rows = Vec::new();
        for (path, offset) in [
            ("a.rs", 4),
            ("b.rs", 2),
            ("e.rs", 0),
            ("c.rs", 0),
            ("d.rs", 4),
        ] {
            let mut row =
                json!({"path":path,"status":"unresolved","reason":"待查","evidenceRefs":[]});
            if offset != 0 {
                let mut receipt = json!({"path":path,"sourceHash":previous["__reverseSources"][path]["hash"],
                    "snapshotId":"old","manifestHash":store::hash("old"),"domainId":"b01","byteOffset":offset});
                receipt["receiptId"] = json!(store::hash(receipt.to_string()));
                row["windowProgress"] = receipt;
                if offset == 4 {
                    row["status"] = json!("checked");
                }
            }
            rows.push(row);
        }
        let output = json!({"kind":"surface_inventory","schemaVersion":1,"snapshotId":"old",
            "manifestHash":store::hash("old"),"checkedPaths":rows,"surfaces":[],
            "evidenceRefs":[],"unknowns":["待查"],"omissions":[]})
        .to_string();
        let receipt = files::handoff(root, "previous", &output).unwrap();
        let artifact =
            json!({"port":"surface_inventory:v1","handoff":receipt,"scanBatch":{"sealed":["b01"]}});
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("
            CREATE TABLE project(id TEXT, type TEXT, rootUri TEXT);
            CREATE TABLE orchestration_authorization(projectId TEXT, rootUri TEXT, updatedAt INTEGER, enabled INTEGER);
            CREATE TABLE orchestration_version_access(projectId TEXT, versionId TEXT, rootUri TEXT);
            CREATE TABLE orchestration_flow_version(id TEXT, projectId TEXT, flowId TEXT, definitionHash TEXT, definitionJson TEXT);
            CREATE TABLE orchestration_run(id TEXT, projectId TEXT, flowId TEXT, versionId TEXT, createdAt INTEGER, inputSnapshotsJson TEXT);
            CREATE TABLE orchestration_node_run(projectId TEXT, runId TEXT, nodeId TEXT, status TEXT, attempt INTEGER, endedAt INTEGER, outputText TEXT, artifactJson TEXT);
            INSERT INTO orchestration_flow_version VALUES('old-version','project','flow','same','{}'), ('current-version','project','flow','same','{}');
            INSERT INTO orchestration_run VALUES('current','project','flow','current-version',200,'{}');
        ").unwrap();
        conn.execute(
            "INSERT INTO project VALUES('project','code',?1)",
            [root.to_str().unwrap()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO orchestration_authorization VALUES('project',?1,1,1)",
            [root.to_str().unwrap()],
        )
        .unwrap();
        conn.execute("INSERT INTO orchestration_run VALUES('previous','project','flow','old-version',100,?1)", [previous.to_string()]).unwrap();
        conn.execute("INSERT INTO orchestration_node_run VALUES('project','previous','scan','succeeded',1,120,?1,?2)", params![output,artifact.to_string()]).unwrap();
        let ordered = || {
            let mut ordered = plan(&current);
            prioritize(&conn, &detail, &current, &mut ordered).unwrap();
            ordered
        };
        let initial = plan(&current);
        let changed = ordered();
        assert_eq!(
            changed.batches[0].paths,
            ["d.rs", "f.rs", "e.rs", "c.rs", "b.rs", "a.rs"]
        );
        assert_eq!(
            changed.batches[0].source_bytes,
            initial.batches[0].source_bytes
        );
        assert_ne!(changed.batch_plan_hash, initial.batch_plan_hash);
        assert_eq!(ordered(), changed);
        project.head("ref: refs/heads/other");
        assert_eq!(ordered(), initial);
        project.head("ref: refs/heads/main");
        conn.execute("UPDATE orchestration_authorization SET updatedAt=150", [])
            .unwrap();
        assert_eq!(ordered(), initial);
        conn.execute("UPDATE orchestration_authorization SET updatedAt=1", [])
            .unwrap();
        conn.execute("UPDATE orchestration_flow_version SET definitionHash='different' WHERE id='old-version'", []).unwrap();
        assert_eq!(ordered(), initial);
        conn.execute(
            "UPDATE orchestration_flow_version SET definitionHash='same' WHERE id='old-version'",
            [],
        )
        .unwrap();
        std::fs::write(root.join(&receipt.path), "modified").unwrap();
        assert_eq!(ordered(), initial);
    }

    #[test]
    fn reverse_v6_inherits_cross_run_unresolved_priority() {
        let project = Project::new();
        let root = &project.0;
        let previous = snapshots(root, "old");
        let current = snapshots(root, "new");
        let mut v6_detail = detail("augment-existing");
        v6_detail.definition.nodes[0].config["templateVersion"] = json!(6);
        let mut rows = Vec::new();
        for (path, offset) in [
            ("a.rs", 4),
            ("b.rs", 2),
            ("e.rs", 0),
            ("c.rs", 0),
            ("d.rs", 4),
        ] {
            let mut row =
                json!({"path":path,"status":"unresolved","reason":"待查","evidenceRefs":[]});
            if offset != 0 {
                let mut receipt = json!({"path":path,"sourceHash":previous["__reverseSources"][path]["hash"],
                    "snapshotId":"old","manifestHash":store::hash("old"),"domainId":"b01","byteOffset":offset});
                receipt["receiptId"] = json!(store::hash(receipt.to_string()));
                row["windowProgress"] = receipt;
                if offset == 4 {
                    row["status"] = json!("checked");
                }
            }
            rows.push(row);
        }
        let output = json!({"kind":"surface_inventory","schemaVersion":1,"snapshotId":"old",
            "manifestHash":store::hash("old"),"checkedPaths":rows,"surfaces":[],
            "evidenceRefs":[],"unknowns":["待查"],"omissions":[]})
        .to_string();
        let receipt = files::handoff(root, "previous-v6", &output).unwrap();
        let artifact =
            json!({"port":"surface_inventory:v1","handoff":receipt,"scanBatch":{"sealed":["b01"]}});
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("
            CREATE TABLE project(id TEXT, type TEXT, rootUri TEXT);
            CREATE TABLE orchestration_authorization(projectId TEXT, rootUri TEXT, updatedAt INTEGER, enabled INTEGER);
            CREATE TABLE orchestration_version_access(projectId TEXT, versionId TEXT, rootUri TEXT);
            CREATE TABLE orchestration_flow_version(id TEXT, projectId TEXT, flowId TEXT, definitionHash TEXT, definitionJson TEXT);
            CREATE TABLE orchestration_run(id TEXT, projectId TEXT, flowId TEXT, versionId TEXT, createdAt INTEGER, inputSnapshotsJson TEXT);
            CREATE TABLE orchestration_node_run(projectId TEXT, runId TEXT, nodeId TEXT, status TEXT, attempt INTEGER, endedAt INTEGER, outputText TEXT, artifactJson TEXT);
            INSERT INTO orchestration_flow_version VALUES('old-version','project','flow','same','{}'), ('current-version','project','flow','same','{}');
            INSERT INTO orchestration_run VALUES('current','project','flow','current-version',200,'{}');
        ").unwrap();
        conn.execute(
            "INSERT INTO project VALUES('project','code',?1)",
            [root.to_str().unwrap()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO orchestration_authorization VALUES('project',?1,1,1)",
            [root.to_str().unwrap()],
        )
        .unwrap();
        conn.execute("INSERT INTO orchestration_run VALUES('previous-v6','project','flow','old-version',100,?1)", [previous.to_string()]).unwrap();
        conn.execute("INSERT INTO orchestration_node_run VALUES('project','previous-v6','scan','succeeded',1,120,?1,?2)", params![output,artifact.to_string()]).unwrap();
        let mut ordered = plan(&current);
        prioritize(&conn, &v6_detail, &current, &mut ordered).unwrap();
        assert_eq!(
            ordered.batches[0].paths,
            ["d.rs", "f.rs", "e.rs", "c.rs", "b.rs", "a.rs"]
        );
    }
}

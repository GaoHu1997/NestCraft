use super::*;
use crate::commands::orchestration::{
    flow, run, scope, store,
    types::{FlowDefinition, FlowEdge, FlowNode, SaveFlowInput},
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::path::PathBuf;

const PID: &str = "p";
const SOURCE_PATH: &str = "src/main.rs";
const SOURCE_V1: &str = "pub fn reserve() {\n    validate();\n    save();\n}\n";
const SOURCE_V2: &str = "pub fn reserve() {\n    validate();\n    allow_reschedule();\n}\n";

struct Fixture {
    conn: Connection,
    root: PathBuf,
    flow_id: String,
    snapshot_dirs: Vec<PathBuf>,
    db_path: Option<PathBuf>,
}

impl Fixture {
    fn new() -> Self {
        Self::new_with_version(5)
    }

    fn new_with_version(version: u64) -> Self {
        let root = std::env::temp_dir().join(format!(
            "cr151-reconcile-lifecycle-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join(SOURCE_PATH), SOURCE_V1).unwrap();

        Self::build(root, store::test_db(), None, version)
    }

    fn new_persistent() -> Self {
        let root = std::env::temp_dir().join(format!(
            "cr151-reconcile-persistent-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join(SOURCE_PATH), SOURCE_V1).unwrap();
        let db_path = root.join("cr151.sqlite3");
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "PRAGMA foreign_keys=ON;
             CREATE TABLE project(id TEXT PRIMARY KEY,type TEXT NOT NULL,rootUri TEXT NOT NULL);
             INSERT INTO project VALUES('p','code','.');
             INSERT INTO project VALUES('q','code','.');",
        )
        .unwrap();
        crate::commands::execution::ensure_schema(&conn).unwrap();
        store::ensure_schema(&conn).unwrap();
        Self::build(root, conn, Some(db_path), 5)
    }

    fn build(root: PathBuf, conn: Connection, db_path: Option<PathBuf>, version: u64) -> Self {
        let root_text = root.to_string_lossy().into_owned();
        conn.execute(
            "UPDATE project SET rootUri=?1 WHERE id=?2",
            params![root_text, PID],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO orchestration_authorization(projectId,enabled,actor,reason,rootUri,createdAt,updatedAt) VALUES(?1,1,'local-user','CR-151隔离生命周期测试',?2,0,0)",
            params![PID, root_text],
        )
        .unwrap();

        let definition = FlowDefinition {
            schema_version: 1,
            direction: "reverse".into(),
            origin: "manual".into(),
            nodes: vec![
                FlowNode {
                    id: "start".into(),
                    kind: "start".into(),
                    title: "开始".into(),
                    x: 0.0,
                    y: 0.0,
                    config: json!({"trigger":"manual","templateRef":"reverse","templateVersion":version,"reverseMode":"source-only"}),
                },
                FlowNode {
                    id: "extract".into(),
                    kind: "exec".into(),
                    title: "候选".into(),
                    x: 0.0,
                    y: 100.0,
                    config: json!({"cli":"claude","providerId":"test-provider","model":"test-model","prompt":"test","permission":"plan"}),
                },
                FlowNode {
                    id: "end".into(),
                    kind: "end".into(),
                    title: "结束".into(),
                    x: 0.0,
                    y: 200.0,
                    config: json!({}),
                },
            ],
            edges: vec![
                FlowEdge {
                    id: "start-extract".into(),
                    from: "start".into(),
                    to: "extract".into(),
                    condition: None,
                    kind: None,
                },
                FlowEdge {
                    id: "extract-end".into(),
                    from: "extract".into(),
                    to: "end".into(),
                    condition: None,
                    kind: None,
                },
            ],
        };
        let saved = flow::save(
            &conn,
            &SaveFlowInput {
                project_id: PID.into(),
                scope: "code".into(),
                id: None,
                name: "CR-151隔离生命周期".into(),
                description: String::new(),
                revision: 0,
                definition,
            },
        )
        .unwrap();
        flow::publish(&conn, PID, &saved.summary.id, saved.summary.revision).unwrap();

        Self {
            conn,
            root,
            flow_id: saved.summary.id,
            snapshot_dirs: Vec::new(),
            db_path,
        }
    }

    fn reopen(&mut self) {
        let db_path = self
            .db_path
            .as_ref()
            .expect("reopen requires persistent fixture")
            .clone();
        let old = std::mem::replace(&mut self.conn, Connection::open_in_memory().unwrap());
        old.close().unwrap();
        self.conn = Connection::open(db_path).unwrap();
    }

    fn run_candidate(&mut self, candidate: &Value) -> String {
        let source_scope = scope::inventory(&self.root.to_string_lossy(), "reverse", true).unwrap();
        assert!(!source_scope.truncated);
        assert_eq!(source_scope.paths, [SOURCE_PATH]);

        let snapshot_id = uuid::Uuid::new_v4().to_string();
        let storage_root = crate::storage_layout::root().unwrap();
        let snapshot_dir = storage_root.join("reverse-run-sources").join(&snapshot_id);
        std::fs::create_dir_all(snapshot_dir.join("src")).unwrap();
        let source = std::fs::read(self.root.join(SOURCE_PATH)).unwrap();
        std::fs::write(snapshot_dir.join(SOURCE_PATH), &source).unwrap();
        self.snapshot_dirs.push(snapshot_dir);

        let text = String::from_utf8(source.clone()).unwrap();
        let proof = json!({
            "hash":store::hash(&source),
            "size":source.len(),
            "totalLines":text.lines().count()
        });
        let snapshots = json!({
            "__sourceScope":{
                "manifestHash":source_scope.manifest_hash,
                "snapshotId":snapshot_id,
                "fileCount":source_scope.file_count,
                "paths":source_scope.paths
            },
            "__reverseSources":{SOURCE_PATH:proof}
        });
        let run_id =
            run::create(&self.conn, PID, &self.flow_id, "manual", None, snapshots).unwrap();

        let candidate_hash = store::hash(candidate.to_string());
        let artifact = json!({
            "kind":"requirements_candidate",
            "port":"requirements_candidate:v1",
            "candidate":candidate,
            "candidateHandoff":{"hash":candidate_hash}
        });
        self.conn
            .execute(
                "UPDATE orchestration_node_run SET artifactJson=?1 WHERE projectId=?2 AND runId=?3 AND nodeId='extract' AND attempt=1",
                params![artifact.to_string(), PID, run_id],
            )
            .unwrap();
        let detail = run::get(&self.conn, PID, &run_id).unwrap();
        let node_id = detail
            .nodes
            .iter()
            .find(|node| node.node_id == "extract")
            .unwrap()
            .id
            .clone();
        run::update_node(
            &self.conn,
            PID,
            &run_id,
            &node_id,
            "succeeded",
            None,
            None,
            Some(&candidate.to_string()),
        )
        .unwrap();
        self.conn
            .execute(
                "UPDATE orchestration_run SET status='succeeded',endedAt=?1 WHERE projectId=?2 AND id=?3",
                params![crate::models::now_ms(), PID, run_id],
            )
            .unwrap();
        run_id
    }

    fn accept_unmatched(review: &Value) -> Vec<ReviewDecisionInput> {
        review["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| ReviewDecisionInput {
                identity_id: item["identityId"].as_str().unwrap().into(),
                path: "$candidate".into(),
                difference_hash: item["candidateDifferenceHash"].as_str().unwrap().into(),
                choice: "accept_code".into(),
                selected_value: None,
            })
            .collect()
    }

    fn automatic_candidate(&mut self, candidate: &Value) -> String {
        self.run_candidate(candidate)
    }

    fn plan(&self, plan_id: &str) -> ReviewPlan {
        let text: String = self
            .conn
            .query_row(
                "SELECT planJson FROM reverse_reconcile_plan WHERE projectId=?1 AND planId=?2",
                params![PID, plan_id],
                |row| row.get(0),
            )
            .unwrap();
        serde_json::from_str(&text).unwrap()
    }

    fn document_snapshot(&self, paths: &[String]) -> Value {
        let rows: Vec<_> = paths
            .iter()
            .map(|path| {
                let content = std::fs::read_to_string(self.root.join(path)).unwrap();
                json!({"path":path,"hash":store::hash(content)})
            })
            .collect();
        json!(rows)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let connection = std::mem::replace(&mut self.conn, Connection::open_in_memory().unwrap());
        let _ = connection.close();
        let _ = std::fs::remove_dir_all(&self.root);
        for directory in &self.snapshot_dirs {
            let _ = std::fs::remove_dir_all(directory);
        }
    }
}

fn candidate(story_behavior: &str) -> Value {
    json!({
        "kind":"requirements_candidate",
        "schemaVersion":1,
        "epics":[{
            "id":"E1","title":"活动预约","actor":"参与者","outcome":"完成预约","scope":"活动报名","evidenceRefs":["V1"]
        }],
        "features":[{
            "id":"F1","parentId":"E1","title":"报名与改期","value":"用户可管理活动报名","capabilityIds":["C1"],"evidenceRefs":["V1"]
        }],
        "stories":[{
            "id":"T1","parentId":"F1","title":"提交活动预约","actor":"参与者","goal":"报名活动","value":"确认席位","behavior":story_behavior,"rules":[],"unknowns":[],"surfaceIds":["S1"],"acceptanceCriteriaIds":["A1"],"evidenceRefs":["V1"]
        }],
        "acceptanceCriteria":[{
            "id":"A1","storyId":"T1","given":"活动开放报名","when":"提交预约","then":"系统保存报名并显示确认","validationStatus":"unverified","evidenceRefs":["V1"]
        }],
        "evidenceRefs":[{"id":"V1","path":SOURCE_PATH,"startLine":1,"endLine":4}],
        "unknowns":[],"conflicts":[],"omissions":[]
    })
}

fn standard_interest_candidate() -> Value {
    let mut value = candidate("按单利公式计算并返回利息明细");
    value["standardVersion"] = json!(1);
    value["epics"][0]["title"] = json!("资金收益核算");
    value["epics"][0]["outcome"] = json!("获得可复核的资金收益");
    value["features"][0]["title"] = json!("利息计算");
    value["stories"][0]["title"] = json!("计算定期存款利息");
    value["stories"][0]["actor"] = json!("财务人员");
    value["stories"][0]["goal"] = json!("计算定期存款利息");
    value["stories"][0]["value"] = json!("核对资金收益");
    value["stories"][0]["logicalDesign"] = json!({
        "inputs":["本金P=10000元，年利率r=0.036，计息天数d=30，基数B=365"],
        "outputs":["利息29.59元及计算明细"],
        "calculations":["单利I=P×r×d/B；百分数利率先转小数"],
        "steps":["核对参数和单位","确定计息天数及基数","计算未舍入利息","最终金额舍入并返回明细"],
        "branches":["待核验：日期倒置、缺参数与权限失败处理未在样例代码实现"],
        "precision":["最终金额两位小数；待核验：负值舍入、起止日计入和闰年基数"]
    });
    value["acceptanceCriteria"][0]["given"] = json!("本金10000元、年利率3.6%、计息30天、基数365");
    value["acceptanceCriteria"][0]["when"] = json!("计算单利并最终保留两位小数");
    value["acceptanceCriteria"][0]["then"] = json!("返回利息29.59元");
    value
}

#[test]
fn cr207_actual_auto_documents_keep_logic_omit_evidence_and_preserve_manual_edits() {
    let mut fixture = Fixture::new_with_version(6);
    std::fs::write(fixture.root.join(SOURCE_PATH), "pub fn interest(p: f64, r: f64, d: f64, b: f64) -> f64 {\n    let raw = p * r * d / b;\n    (raw * 100.0).round() / 100.0\n}\n").unwrap();
    let candidate = standard_interest_candidate();
    let run_id = fixture.automatic_candidate(&candidate);
    let receipt = automatic_reconcile(&fixture.conn, PID, &run_id).unwrap();
    assert_eq!(receipt["state"], "succeeded", "{receipt:#}");
    assert!(receipt["targets"]
        .as_array()
        .unwrap()
        .iter()
        .all(|target| target["state"] == "applied"));
    let local = engine::local_requirements(&fixture.root).unwrap();
    assert_eq!(local.len(), 3);
    let projected = engine::candidate_requirements(&candidate).unwrap();
    let mut exported = Vec::new();
    for item in &local {
        let text = std::fs::read_to_string(fixture.root.join(&item.source_uri)).unwrap();
        assert!(text.contains(&format!("# {}：{}", item.entity_id, item.fields.title)));
        assert!(!text.contains("源码证据"));
        assert!(!text.contains(SOURCE_PATH));
        assert!(!text.contains("（V1）"));
        assert_eq!(
            item.fields.content,
            projected
                .iter()
                .find(|row| row.kind == item.kind)
                .unwrap()
                .fields
                .content
        );
        if item.kind != "story" {
            assert!(text.contains("## 子项"));
            assert!(!text.contains("## 验收标准"));
            assert!(text.contains(if item.kind == "epic" {
                "../Feature/FEAT-001-利息计算.md"
            } else {
                "../Story/STORY-001-计算定期存款利息.md"
            }));
        }
        exported.push(json!({"path":item.source_uri,"content":text}));
    }
    let story = local.iter().find(|row| row.kind == "story").unwrap();
    for text in [
        "### 逻辑设计",
        "#### 输入",
        "#### 输出",
        "#### 计算与规则",
        "#### 处理流程",
        "#### 分支与异常",
        "#### 精度与边界",
        "P×r×d/B",
        "29.59",
        "待核验",
    ] {
        assert!(story.fields.content.contains(text), "{text}");
    }
    assert_eq!(candidate["evidenceRefs"][0]["id"], "V1");
    let before = fixture.document_snapshot(
        &local
            .iter()
            .map(|row| row.source_uri.clone())
            .collect::<Vec<_>>(),
    );
    automatic_reconcile(&fixture.conn, PID, &run_id).unwrap();
    assert_eq!(
        before,
        fixture.document_snapshot(
            &local
                .iter()
                .map(|row| row.source_uri.clone())
                .collect::<Vec<_>>()
        )
    );
    let path = fixture.root.join(&story.source_uri);
    let manual = std::fs::read_to_string(&path)
        .unwrap()
        .replace("核对参数和单位", "人工规定：先确认合同利率");
    std::fs::write(&path, &manual).unwrap();
    let repeated_run = fixture.automatic_candidate(&candidate);
    automatic_reconcile(&fixture.conn, PID, &repeated_run).unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), manual);
    if let Ok(directory) = std::env::var("NESTCRAFT_CR207_EXPORT_DIR") {
        let directory = PathBuf::from(directory);
        assert!(directory.is_dir());
        std::fs::write(
            directory.join("cr207-actual-documents.json"),
            serde_json::to_string_pretty(&exported).unwrap(),
        )
        .unwrap();
    }
}

#[test]
fn cr207_incremental_child_links_follow_actual_registration_and_keep_manual_notes() {
    let mut fixture = Fixture::new_with_version(6);
    let mut candidate = standard_interest_candidate();
    let first = fixture.automatic_candidate(&candidate);
    automatic_reconcile(&fixture.conn, PID, &first).unwrap();
    let local = engine::local_requirements(&fixture.root).unwrap();
    let feature = local.iter().find(|item| item.kind == "feature").unwrap();
    let path = fixture.root.join(&feature.source_uri);
    let original = std::fs::read_to_string(&path).unwrap();
    let manual = original.replace("## 子项\n", "## 子项\n\n人工说明：这段必须保留。\n");
    std::fs::write(&path, &manual).unwrap();
    let mut story = candidate["stories"][0].clone();
    story["id"] = json!("T2");
    story["title"] = json!("查询利息计算明细");
    story["goal"] = json!("查询已有计息记录");
    story["behavior"] = json!("按计息记录编号返回已经保存的利息明细，不重新计算");
    story["logicalDesign"]["inputs"] = json!(["已存在的计息记录编号"]);
    story["logicalDesign"]["outputs"] = json!(["已保存的利息明细及计息参数"]);
    story["logicalDesign"]["calculations"] = json!(["按记录编号精确查询，不重新计算金额"]);
    story["logicalDesign"]["steps"] =
        json!(["校验计息记录编号", "查询已经保存的计息记录并返回明细"]);
    story["acceptanceCriteriaIds"] = json!(["A2"]);
    candidate["stories"].as_array_mut().unwrap().push(story);
    let mut criterion = candidate["acceptanceCriteria"][0].clone();
    criterion["id"] = json!("A2");
    criterion["storyId"] = json!("T2");
    criterion["given"] = json!("已存在计息记录");
    criterion["when"] = json!("查询计息明细");
    criterion["then"] = json!("返回该记录已保存的参数与利息金额，不重新计算");
    candidate["acceptanceCriteria"]
        .as_array_mut()
        .unwrap()
        .push(criterion);
    let next = fixture.automatic_candidate(&candidate);
    let result = automatic_reconcile(&fixture.conn, PID, &next).unwrap();
    assert_eq!(result["state"], "succeeded", "{result:#}");
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(text.contains("人工说明：这段必须保留。"));
    assert!(text.contains("STORY-002-查询利息计算明细.md"));
    assert_eq!(
        text.matches("](../Story/STORY-002-查询利息计算明细.md)")
            .count(),
        1
    );
    automatic_reconcile(&fixture.conn, PID, &next).unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
}

#[test]
fn cr207_parent_link_examples_are_not_visible_and_manual_removals_are_preserved() {
    let mut fixture = Fixture::new_with_version(6);
    let candidate = standard_interest_candidate();
    let run_id = fixture.automatic_candidate(&candidate);
    automatic_reconcile(&fixture.conn, PID, &run_id).unwrap();
    let local = engine::local_requirements(&fixture.root).unwrap();
    let feature = local.iter().find(|item| item.kind == "feature").unwrap();
    let story = local.iter().find(|item| item.kind == "story").unwrap();
    let original = std::fs::read_to_string(fixture.root.join(&feature.source_uri)).unwrap();
    let href = child_href(story).unwrap();
    let example = format!("## 子项\n\n```md\n- [示例]({href})\n```\n\n## 验证结果\n");
    let patched = child_links_patch(&example, &[story]).unwrap();
    assert_eq!(patched.matches(&href).count(), 2);
    let (start, end) = section_span(&patched, "子项").unwrap();
    assert_eq!(
        visible_child_links(&patched[start..end]),
        BTreeSet::from([href.clone()])
    );
    let removed = original
        .lines()
        .filter(|line| !line.contains(&format!("]({href})")))
        .collect::<Vec<_>>()
        .join("\n")
        + "\n";
    std::fs::write(fixture.root.join(&feature.source_uri), &removed).unwrap();
    let result = automatic_reconcile(&fixture.conn, PID, &run_id).unwrap();
    assert_eq!(result["state"], "partial");
    assert!(result.to_string().contains("PARENT_LINK_MANUALLY_REMOVED"));
    assert_eq!(
        std::fs::read_to_string(fixture.root.join(&feature.source_uri)).unwrap(),
        removed
    );
}

#[test]
fn cr207_parent_link_partial_plan_reconciles_before_same_run_retry() {
    let mut fixture = Fixture::new_with_version(6);
    let candidate = standard_interest_candidate();
    let run_id = fixture.automatic_candidate(&candidate);
    automatic_reconcile(&fixture.conn, PID, &run_id).unwrap();
    let local = engine::local_requirements(&fixture.root).unwrap();
    let feature = local.iter().find(|item| item.kind == "feature").unwrap();
    let mut next = local
        .iter()
        .find(|item| item.kind == "story")
        .unwrap()
        .clone();
    next.entity_id = "STORY-002".into();
    next.source_uri = "docs/Plan/Story/STORY-002-额外计息记录.md".into();
    next.fields.title = "查询额外计息记录".into();
    let content = create_document(
        &next.entity_id,
        "story",
        next.parent_id.as_deref(),
        &next.fields,
        &[],
    )
    .unwrap();
    std::fs::write(fixture.root.join(&next.source_uri), &content).unwrap();
    next.document_hash = crate::commands::projects::document_hash(&content);
    let story = local.iter().find(|item| item.kind == "story").unwrap();
    let original = std::fs::read_to_string(fixture.root.join(&feature.source_uri)).unwrap();
    let desired = child_links_patch(&original, &[story, &next]).unwrap();
    let plan_hash =
        store::hash(json!([run_id, feature.entity_id, feature.document_hash, desired]).to_string());
    let plan_id = format!("parent-links-{}", plan_hash.trim_start_matches("sha256:"));
    crate::commands::sync::reverse_fields::prepare_reviewed_fields(
        &fixture.conn,
        &crate::commands::sync::reverse_fields::ReviewedFieldPlanInput {
            project_id: PID.into(),
            plan_id: plan_id.clone(),
            plan_hash: plan_hash.clone(),
            targets: vec![crate::commands::sync::reverse_fields::ReviewedFieldTarget {
                target_id: feature.entity_id.clone(),
                relative_path: feature.source_uri.clone(),
                expected_document_hash: feature.document_hash.clone(),
                proposed_content: desired.clone(),
            }],
        },
    )
    .unwrap();
    fixture
        .conn
        .execute(
            "UPDATE reverse_field_write_plan SET state='partial' WHERE projectId=?1 AND planId=?2",
            params![PID, plan_id],
        )
        .unwrap();
    let result = repair_parent_links(
        &fixture.conn,
        PID,
        &run_id,
        &fixture.root,
        &BTreeSet::from([feature.entity_id.clone()]),
    )
    .unwrap();
    assert_eq!(result[0]["state"], "applied", "{result:#?}");
    assert_eq!(
        std::fs::read_to_string(fixture.root.join(&feature.source_uri)).unwrap(),
        desired
    );
}

#[test]
fn cr207_multiline_logic_isolated_from_document_sections_including_crlf() {
    let mut fixture = Fixture::new_with_version(6);
    let mut candidate = standard_interest_candidate();
    candidate["stories"][0]["logicalDesign"]["steps"] = json!([
        "按阶段处理：\r\n## 参数校验\r\n核对本金与利率",
        "```text\n## 示例伪代码\nP * r * d / B\n```"
    ]);
    let run = fixture.automatic_candidate(&candidate);
    let result = automatic_reconcile(&fixture.conn, PID, &run).unwrap();
    assert_eq!(result["state"], "partial", "{result:#}");
    assert!(result
        .to_string()
        .contains("field_change_not_safely_attributable"));
    let story = engine::local_requirements(&fixture.root)
        .unwrap()
        .into_iter()
        .find(|item| item.kind == "story")
        .unwrap();
    let projected = engine::candidate_requirements(&candidate)
        .unwrap()
        .into_iter()
        .find(|item| item.kind == "story")
        .unwrap();
    assert_eq!(story.fields.content, projected.fields.content);
    assert!(story.fields.content.contains("#### 精度与边界"));
    assert!(story.fields.content.contains("    ## 参数校验"));
    let actual = std::fs::read_to_string(fixture.root.join(&story.source_uri)).unwrap();
    let crlf = actual.replace('\n', "\r\n");
    std::fs::write(fixture.root.join(&story.source_uri), &crlf).unwrap();
    let reread = engine::local_requirements(&fixture.root)
        .unwrap()
        .into_iter()
        .find(|item| item.kind == "story")
        .unwrap();
    assert_eq!(reread.fields.content, projected.fields.content);
}

#[test]
fn cr207_standard_logic_rejects_missing_and_nontext_fields() {
    let candidate = standard_interest_candidate();
    for field in ["given", "when", "then"] {
        let mut leak = candidate.clone();
        leak["acceptanceCriteria"][0][field] = json!("返回利息明细（源码证据V1：src/main.rs:1-4）");
        assert!(engine::candidate_requirements(&leak)
            .unwrap_err()
            .contains("source_evidence_in_business_text"));
    }
    let mut leak = candidate.clone();
    leak["stories"][0]["logicalDesign"]["inputs"] = json!(["源码证据V1：src/main.rs:1-4"]);
    assert!(engine::candidate_requirements(&leak)
        .unwrap_err()
        .contains("source_evidence_in_business_text"));
    for field in [
        "inputs",
        "outputs",
        "calculations",
        "steps",
        "branches",
        "precision",
    ] {
        let mut bad = candidate.clone();
        bad["stories"][0]["logicalDesign"]
            .as_object_mut()
            .unwrap()
            .remove(field);
        assert!(engine::candidate_requirements(&bad)
            .unwrap_err()
            .contains("logicalDesign"));
        bad["stories"][0]["logicalDesign"][field] = json!([42]);
        assert!(engine::candidate_requirements(&bad)
            .unwrap_err()
            .contains("logicalDesign"));
    }
}

fn story_item(review: &Value) -> &Value {
    review["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["kind"] == "story")
        .unwrap()
}

fn criterion_decision(review: &Value, candidate_id: &str, choice: &str) -> ReviewDecisionInput {
    let story = story_item(review);
    let path = format!("acceptanceCriteria:{candidate_id}");
    let field = story["fields"]
        .as_array()
        .unwrap()
        .iter()
        .find(|field| field["path"] == path)
        .unwrap();
    ReviewDecisionInput {
        identity_id: story["identityId"].as_str().unwrap().into(),
        path,
        difference_hash: field["differenceHash"].as_str().unwrap().into(),
        choice: choice.into(),
        selected_value: None,
    }
}

fn apply_review(
    fixture: &Fixture,
    run_id: &str,
    review: &Value,
    decisions: Vec<ReviewDecisionInput>,
) -> Value {
    let plan = prepare(
        &fixture.conn,
        PID,
        run_id,
        review["reviewHash"].as_str().unwrap(),
        decisions,
    )
    .unwrap();
    let result = apply(
        &fixture.conn,
        PID,
        plan["planId"].as_str().unwrap(),
        plan["planHash"].as_str().unwrap(),
    )
    .unwrap();
    assert_eq!(result["state"], "applied");
    result
}

fn criterion_field<'a>(review: &'a Value, candidate_id: &str) -> &'a Value {
    let path = format!("acceptanceCriteria:{candidate_id}");
    story_item(review)["fields"]
        .as_array()
        .unwrap()
        .iter()
        .find(|field| field["path"] == path)
        .unwrap()
}

#[test]
fn automatic_reverse_creates_parent_chain_and_replays_without_duplicate_writes() {
    let mut fixture = Fixture::new_with_version(6);
    let source_candidate = candidate("支持活动预约并保存报名");
    let first_run = fixture.automatic_candidate(&source_candidate);
    let receipt = automatic_reconcile(&fixture.conn, PID, &first_run).unwrap();
    assert_eq!(receipt["state"], "succeeded");
    assert_eq!(receipt["automatic"]["created"], 3);
    assert_eq!(receipt["automatic"]["readBack"], true);
    let nodes = engine::local_requirements(&fixture.root).unwrap();
    assert_eq!(nodes.len(), 3);
    let epic = nodes.iter().find(|node| node.kind == "epic").unwrap();
    let feature = nodes.iter().find(|node| node.kind == "feature").unwrap();
    let story = nodes.iter().find(|node| node.kind == "story").unwrap();
    assert_eq!(feature.parent_id.as_deref(), Some(epic.entity_id.as_str()));
    assert_eq!(story.parent_id.as_deref(), Some(feature.entity_id.as_str()));
    assert_eq!(story.fields.acceptance_criteria.len(), 1);
    let paths = nodes
        .iter()
        .map(|node| node.source_uri.clone())
        .collect::<Vec<_>>();
    let before = fixture.document_snapshot(&paths);
    let same_run = automatic_reconcile(&fixture.conn, PID, &first_run).unwrap();
    assert_eq!(same_run["state"], "succeeded");
    assert_eq!(same_run["automatic"]["created"], 0);
    assert_eq!(same_run["automatic"]["updated"], 0);
    let second_run = fixture.automatic_candidate(&source_candidate);
    let repeated = automatic_reconcile(&fixture.conn, PID, &second_run).unwrap();
    assert_eq!(repeated["state"], "succeeded");
    assert_eq!(repeated["automatic"]["created"], 0);
    assert_eq!(repeated["automatic"]["updated"], 0);
    assert_eq!(fixture.document_snapshot(&paths), before);
    assert_eq!(engine::local_requirements(&fixture.root).unwrap().len(), 3);
}

#[test]
fn reverse_v8_automatic_reconcile_inherits_v6_registration() {
    let mut fixture = Fixture::new_with_version(8);
    let source_candidate = candidate("支持活动预约并保存报名");
    let run_id = fixture.automatic_candidate(&source_candidate);
    let receipt = automatic_reconcile(&fixture.conn, PID, &run_id).unwrap();
    assert_eq!(receipt["state"], "succeeded");
    assert_eq!(receipt["automatic"]["created"], 3);
    assert_eq!(receipt["automatic"]["readBack"], true);
    assert_eq!(engine::local_requirements(&fixture.root).unwrap().len(), 3);
}

#[test]
fn automatic_reverse_replaces_stale_mappings_when_entity_ids_are_reused() {
    let mut fixture = Fixture::new_with_version(6);
    let first_run = fixture.automatic_candidate(&candidate("支持活动预约并保存报名"));
    let first = automatic_reconcile(&fixture.conn, PID, &first_run).unwrap();
    assert_eq!(first["state"], "succeeded", "{first:#}");
    assert_eq!(first["automatic"]["created"], 3);

    // 需求树被清空后重新逆向：旧文档已不存在，旧运行的映射仍留在项目台账中。
    std::fs::remove_dir_all(fixture.root.join("docs")).unwrap();

    let mut second = candidate("按复利公式计算到期本息");
    second["epics"][0]["title"] = json!("利率核算");
    second["epics"][0]["actor"] = json!("柜员");
    second["epics"][0]["outcome"] = json!("准确算出利息");
    second["epics"][0]["scope"] = json!("定期存款");
    second["features"][0]["title"] = json!("利息换算");
    second["features"][0]["value"] = json!("按月计算复利");
    second["features"][0]["capabilityIds"] = json!(["C2"]);
    second["stories"][0]["title"] = json!("计算复利金额");
    second["stories"][0]["actor"] = json!("柜员");
    second["stories"][0]["goal"] = json!("算出到期金额");
    second["stories"][0]["value"] = json!("核对利息");
    second["stories"][0]["behavior"] = json!("输入本金与期限，按复利公式求值");
    second["stories"][0]["surfaceIds"] = json!(["S2"]);
    second["stories"][0]["acceptanceCriteriaIds"] = json!(["A2"]);
    second["acceptanceCriteria"][0]["id"] = json!("A2");
    second["acceptanceCriteria"][0]["given"] = json!("本金一万元");
    second["acceptanceCriteria"][0]["when"] = json!("存期十二个月");
    second["acceptanceCriteria"][0]["then"] = json!("显示到期本息");
    let second_run = fixture.automatic_candidate(&second);
    let receipt = automatic_reconcile(&fixture.conn, PID, &second_run).unwrap();
    assert_eq!(receipt["state"], "succeeded", "{receipt:#}");
    assert_eq!(receipt["automatic"]["created"], 3);
    assert!(receipt["targets"].as_array().unwrap().iter().any(|target| {
        target["kind"] == "feature"
            && target["state"] == "applied"
            && matches!(
                target["action"].as_str(),
                Some("create" | "update" | "reconciled")
            )
    }));
    for entity_id in ["EPIC-001", "FEAT-001", "STORY-001"] {
        let count: i64 = fixture
            .conn
            .query_row(
                "SELECT COUNT(*) FROM reverse_reconcile_mapping WHERE projectId=?1 AND entityId=?2",
                params![PID, entity_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1, "{entity_id} 只应保留本轮的新映射");
    }
    let nodes = engine::local_requirements(&fixture.root).unwrap();
    assert_eq!(nodes.len(), 3);
    assert!(nodes.iter().any(|node| node.fields.title == "利率核算"));
}

#[test]
fn automatic_reverse_preserves_local_conflict_and_adds_an_independent_story() {
    let mut fixture = Fixture::new_with_version(6);
    let initial = candidate("支持活动预约并保存报名");
    let first_run = fixture.automatic_candidate(&initial);
    automatic_reconcile(&fixture.conn, PID, &first_run).unwrap();
    let story = engine::local_requirements(&fixture.root)
        .unwrap()
        .into_iter()
        .find(|node| node.kind == "story")
        .unwrap();
    let story_path = fixture.root.join(&story.source_uri);
    let original = std::fs::read_to_string(&story_path).unwrap();
    let local = original.replace("支持活动预约并保存报名", "人工维护的报名限制");
    assert_ne!(original, local);
    std::fs::write(&story_path, &local).unwrap();
    let mut changed = candidate("代码新增了人数限制");
    changed["epics"].as_array_mut().unwrap().push(json!({
        "id":"E2","title":"通知投递与模板配置","actor":"运营管理员","outcome":"维护消息投递","scope":"独立通知配置","evidenceRefs":["V1"]
    }));
    changed["features"].as_array_mut().unwrap().push(json!({
        "id":"F2","parentId":"E2","title":"收件地址验证","value":"确认通知地址有效","capabilityIds":["C2"],"evidenceRefs":["V1"]
    }));
    changed["stories"].as_array_mut().unwrap().push(json!({
        "id":"T2","parentId":"F2","title":"验证消息收件地址","actor":"运营管理员",
        "goal":"验证消息收件地址","value":"避免通知投递失败","behavior":"验证收件地址后保存通知配置",
        "rules":[],"unknowns":[],"surfaceIds":["S2"],"acceptanceCriteriaIds":["A2"],"evidenceRefs":["V1"]
    }));
    changed["acceptanceCriteria"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id":"A2","storyId":"T2","given":"收件地址有效","when":"保存通知配置",
            "then":"系统保存通过验证的地址","validationStatus":"unverified","evidenceRefs":["V1"]
        }));
    let next_run = fixture.automatic_candidate(&changed);
    let result = automatic_reconcile(&fixture.conn, PID, &next_run).unwrap();
    assert_eq!(result["state"], "partial");
    assert_eq!(result["automatic"]["created"], 3, "{result:#}");
    assert_eq!(result["automatic"]["updated"], 0);
    assert!(!result["automatic"]["needsReview"]
        .as_array()
        .unwrap()
        .is_empty());
    assert_eq!(std::fs::read_to_string(story_path).unwrap(), local);
    let nodes = engine::local_requirements(&fixture.root).unwrap();
    assert_eq!(nodes.len(), 6);
    assert!(nodes
        .iter()
        .any(|node| node.fields.title == "验证消息收件地址"));
}

#[test]
fn automatic_reverse_isolates_path_collision_and_dependent_new_children() {
    let mut fixture = Fixture::new_with_version(6);
    let collision = fixture.root.join("docs/Plan/Epic/EPIC-001-活动预约.md");
    std::fs::create_dir_all(&collision).unwrap();
    let mut source_candidate = candidate("支持活动预约并保存报名");
    source_candidate["epics"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id":"E2","title":"参与者信息维护","actor":"参与者","outcome":"保存联系方式",
            "scope":"联系方式管理","evidenceRefs":["V1"]
        }));
    source_candidate["features"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id":"F2","parentId":"E2","title":"联系方式管理","value":"更新通知地址",
            "capabilityIds":["C2"],"evidenceRefs":["V1"]
        }));
    source_candidate["stories"].as_array_mut().unwrap().push(json!({
        "id":"T2","parentId":"F2","title":"更新联系方式","actor":"参与者",
        "goal":"修改电话","value":"接收活动通知","behavior":"校验电话并保存联系方式",
        "rules":[],"unknowns":[],"surfaceIds":["S2"],"acceptanceCriteriaIds":["A2"],"evidenceRefs":["V1"]
    }));
    source_candidate["acceptanceCriteria"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id":"A2","storyId":"T2","given":"电话有效","when":"保存联系方式",
            "then":"系统保存电话","validationStatus":"unverified","evidenceRefs":["V1"]
        }));
    let run_id = fixture.automatic_candidate(&source_candidate);
    let result = automatic_reconcile(&fixture.conn, PID, &run_id).unwrap();
    assert_eq!(result["state"], "partial");
    assert_eq!(result["automatic"]["created"], 3);
    assert!(collision.is_dir());
    let reasons = result["automatic"]["needsReview"].as_array().unwrap();
    assert!(reasons.iter().any(|row| row["reason"]
        .as_str()
        .is_some_and(|reason| reason.contains("TARGET_PATH_COLLISION"))));
    let nodes = engine::local_requirements(&fixture.root).unwrap();
    assert_eq!(nodes.len(), 3);
    assert!(nodes.iter().all(|node| !matches!(
        node.fields.title.as_str(),
        "活动预约" | "报名与改期" | "提交活动预约"
    )));
    let epic = nodes.iter().find(|node| node.kind == "epic").unwrap();
    let feature = nodes.iter().find(|node| node.kind == "feature").unwrap();
    let story = nodes.iter().find(|node| node.kind == "story").unwrap();
    assert_eq!(feature.parent_id.as_deref(), Some(epic.entity_id.as_str()));
    assert_eq!(story.parent_id.as_deref(), Some(feature.entity_id.as_str()));
}

#[test]
fn criterion_mapping_survives_code_changes_local_choices_and_database_reopen() {
    let mut fixture = Fixture::new_persistent();
    let mut initial = candidate("支持活动预约并保存报名");
    initial["stories"][0]["acceptanceCriteriaIds"] = json!(["AC_CODE_01", "AC_CODE_02"]);
    initial["acceptanceCriteria"][0]["id"] = json!("AC_CODE_01");
    initial["acceptanceCriteria"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id":"AC_CODE_02","storyId":"T1","given":"活动已满","when":"提交预约",
            "then":"拒绝预约且不扣减名额","validationStatus":"unverified","evidenceRefs":["V1"]
        }));
    let first_run = fixture.run_candidate(&initial);
    let first_review = compare(&fixture.conn, PID, &first_run).unwrap();
    apply_review(
        &fixture,
        &first_run,
        &first_review,
        Fixture::accept_unmatched(&first_review),
    );
    let story = engine::local_requirements(&fixture.root)
        .unwrap()
        .into_iter()
        .find(|item| item.kind == "story")
        .unwrap();
    let story_path = fixture.root.join(&story.source_uri);
    let original = std::fs::read_to_string(&story_path).unwrap();
    let with_manual = original.replace(
        "\n\n## 源码证据",
        "\n- AC-STORY-001-99：人工保留条件\n\n人工备注  保留空格\n\n## 源码证据",
    );
    std::fs::write(&story_path, &with_manual).unwrap();

    let mut added = initial.clone();
    added["stories"][0]["acceptanceCriteriaIds"]
        .as_array_mut()
        .unwrap()
        .push(json!("AC_CODE_03"));
    added["acceptanceCriteria"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id":"AC_CODE_03","storyId":"T1","given":"已经存在报名","when":"重复提交预约",
            "then":"返回已有报名编号","validationStatus":"unverified","evidenceRefs":["V1"]
        }));
    let add_run = fixture.run_candidate(&added);
    let add_review = compare(&fixture.conn, PID, &add_run).unwrap();
    assert_eq!(
        criterion_field(&add_review, "AC_CODE_03")["state"],
        "code_only"
    );
    apply_review(
        &fixture,
        &add_run,
        &add_review,
        vec![criterion_decision(&add_review, "AC_CODE_03", "accept_code")],
    );
    fixture.reopen();
    let after_add = std::fs::read_to_string(&story_path).unwrap();
    assert!(after_add.contains(
        "AC-STORY-001-100：Given 已经存在报名; When 重复提交预约; Then 返回已有报名编号"
    ));
    let repeat_run = fixture.run_candidate(&added);
    let repeat_review = compare(&fixture.conn, PID, &repeat_run).unwrap();
    assert_eq!(
        criterion_field(&repeat_review, "AC_CODE_03")["state"],
        "same"
    );
    let repeat_plan = prepare(
        &fixture.conn,
        PID,
        &repeat_run,
        repeat_review["reviewHash"].as_str().unwrap(),
        Vec::new(),
    )
    .unwrap();
    assert!(repeat_plan["targets"].as_array().unwrap().is_empty());

    let mut changed = added.clone();
    changed["acceptanceCriteria"][0]["then"] = json!("保存报名并发送确认");
    changed["acceptanceCriteria"][1]["then"] = json!("拒绝预约且保持所有数据");
    changed["acceptanceCriteria"][2]["then"] = json!("返回已有报名编号且不新增记录");
    std::fs::write(fixture.root.join(SOURCE_PATH), SOURCE_V2).unwrap();
    let changed_run = fixture.run_candidate(&changed);
    let changed_review = compare(&fixture.conn, PID, &changed_run).unwrap();
    for candidate_id in ["AC_CODE_01", "AC_CODE_02", "AC_CODE_03"] {
        assert_eq!(
            criterion_field(&changed_review, candidate_id)["state"],
            "code_only"
        );
        assert!(criterion_field(&changed_review, candidate_id)["local"]
            .as_str()
            .unwrap()
            .trim_start_matches(['-', '*', '+'])
            .trim_start()
            .starts_with("AC-STORY-001-"));
    }
    apply_review(
        &fixture,
        &changed_run,
        &changed_review,
        vec![criterion_decision(
            &changed_review,
            "AC_CODE_03",
            "keep_local",
        )],
    );
    assert_eq!(std::fs::read_to_string(&story_path).unwrap(), after_add);
    fixture.reopen();
    let kept_run = fixture.run_candidate(&changed);
    let kept_review = compare(&fixture.conn, PID, &kept_run).unwrap();
    assert_eq!(criterion_field(&kept_review, "AC_CODE_03")["state"], "same");
    assert_eq!(
        criterion_field(&kept_review, "AC_CODE_01")["state"],
        "code_only"
    );
    assert_eq!(
        criterion_field(&kept_review, "AC_CODE_02")["state"],
        "code_only"
    );

    let mut changed_again = changed.clone();
    changed_again["acceptanceCriteria"][2]["then"] = json!("返回已有报名编号且记录重复请求");
    let reopened_run = fixture.run_candidate(&changed_again);
    let reopened_review = compare(&fixture.conn, PID, &reopened_run).unwrap();
    assert_eq!(
        criterion_field(&reopened_review, "AC_CODE_03")["state"],
        "code_only"
    );
    apply_review(
        &fixture,
        &reopened_run,
        &reopened_review,
        vec![criterion_decision(
            &reopened_review,
            "AC_CODE_03",
            "accept_code",
        )],
    );
    let after_update = std::fs::read_to_string(&story_path).unwrap();
    let expected = after_add.replace(
        "Then 返回已有报名编号",
        "Then 返回已有报名编号且记录重复请求",
    );
    assert_eq!(after_update, expected);
    assert_eq!(after_update.matches("AC-STORY-001-100：").count(), 1);
    fixture.reopen();
    let final_run = fixture.run_candidate(&changed_again);
    let final_review = compare(&fixture.conn, PID, &final_run).unwrap();
    assert_eq!(
        criterion_field(&final_review, "AC_CODE_03")["state"],
        "same"
    );
    assert_eq!(
        criterion_field(&final_review, "AC_CODE_01")["state"],
        "code_only"
    );
    assert_eq!(
        criterion_field(&final_review, "AC_CODE_02")["state"],
        "code_only"
    );

    let mut rejected_addition = changed_again.clone();
    rejected_addition["stories"][0]["acceptanceCriteriaIds"]
        .as_array_mut()
        .unwrap()
        .push(json!("AC_CODE_04"));
    rejected_addition["acceptanceCriteria"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id":"AC_CODE_04","storyId":"T1","given":"请求缺少身份","when":"提交预约",
            "then":"拒绝无身份请求","validationStatus":"unverified","evidenceRefs":["V1"]
        }));
    let rejected_run = fixture.run_candidate(&rejected_addition);
    let rejected_review = compare(&fixture.conn, PID, &rejected_run).unwrap();
    apply_review(
        &fixture,
        &rejected_run,
        &rejected_review,
        vec![criterion_decision(
            &rejected_review,
            "AC_CODE_04",
            "keep_local",
        )],
    );
    assert_eq!(std::fs::read_to_string(&story_path).unwrap(), after_update);
    fixture.reopen();
    let rejected_repeat_run = fixture.run_candidate(&rejected_addition);
    let rejected_repeat_review = compare(&fixture.conn, PID, &rejected_repeat_run).unwrap();
    assert_eq!(
        criterion_field(&rejected_repeat_review, "AC_CODE_04")["state"],
        "same"
    );

    let deleted = after_update
        .lines()
        .filter(|line| !line.contains("AC-STORY-001-100："))
        .collect::<Vec<_>>()
        .join("\n");
    std::fs::write(&story_path, &deleted).unwrap();
    let missing_run = fixture.run_candidate(&rejected_addition);
    let missing_review = compare(&fixture.conn, PID, &missing_run).unwrap();
    assert_eq!(
        criterion_field(&missing_review, "AC_CODE_03")["state"],
        "ambiguous"
    );
    let blocked = prepare(
        &fixture.conn,
        PID,
        &missing_run,
        missing_review["reviewHash"].as_str().unwrap(),
        vec![criterion_decision(
            &missing_review,
            "AC_CODE_03",
            "accept_code",
        )],
    );
    assert_eq!(
        blocked.unwrap_err(),
        "REVERSE_RECONCILE_ACCEPTANCE_NOT_SAFELY_MAPPABLE"
    );
    assert_eq!(std::fs::read_to_string(&story_path).unwrap(), deleted);
}

#[test]
fn empty_tree_acceptance_deduplicates_and_recovers_published_file_without_receipt() {
    let mut fixture = Fixture::new();
    let candidate_v1 = candidate("支持活动预约并保存报名");
    let run_id = fixture.run_candidate(&candidate_v1);
    let review = compare(&fixture.conn, PID, &run_id).unwrap();
    assert_eq!(review["readOnly"], false);
    assert_eq!(review["items"].as_array().unwrap().len(), 3);

    let prepared = prepare(
        &fixture.conn,
        PID,
        &run_id,
        review["reviewHash"].as_str().unwrap(),
        Fixture::accept_unmatched(&review),
    )
    .unwrap();
    let plan_id = prepared["planId"].as_str().unwrap();
    let plan_hash = prepared["planHash"].as_str().unwrap();
    let plan = fixture.plan(plan_id);
    assert_eq!(
        plan.targets
            .iter()
            .map(|target| target.kind.as_str())
            .collect::<Vec<_>>(),
        ["epic", "feature", "story"]
    );
    assert!(
        !fixture.root.join("docs/Plan").exists(),
        "prepare must not write requirements documents"
    );

    let first = plan.targets.first().unwrap();
    assert_eq!(first.action, "create");
    ensure_target_directories(&fixture.root, &first.path).unwrap();
    publish_new_document(&fixture.root, &first.path, &plan.plan_id, &first.content).unwrap();
    let applied = apply(&fixture.conn, PID, plan_id, plan_hash).unwrap();
    assert_eq!(applied["state"], "applied");
    assert_eq!(applied["targets"].as_array().unwrap().len(), 3);
    assert!(applied["targets"]
        .as_array()
        .unwrap()
        .iter()
        .all(|target| target["state"] == "applied"));

    let local = engine::local_requirements(&fixture.root).unwrap();
    assert_eq!(local.len(), 3);
    let epic = local.iter().find(|item| item.kind == "epic").unwrap();
    let feature = local.iter().find(|item| item.kind == "feature").unwrap();
    let story = local.iter().find(|item| item.kind == "story").unwrap();
    assert_eq!(feature.parent_id.as_deref(), Some(epic.entity_id.as_str()));
    assert_eq!(story.parent_id.as_deref(), Some(feature.entity_id.as_str()));
    assert_eq!(story.fields.title, "提交活动预约");

    let paths: Vec<_> = plan
        .targets
        .iter()
        .map(|target| target.path.clone())
        .collect();
    let before_repeat = fixture.document_snapshot(&paths);
    let same_version = compare(&fixture.conn, PID, &run_id).unwrap();
    assert!(same_version["items"]
        .as_array()
        .unwrap()
        .iter()
        .all(|item| {
            item["matchState"] == "matched"
                && item["localEntityId"].as_str().is_some()
                && item["fields"].as_array().unwrap().iter().all(|field| {
                    !matches!(
                        field["state"].as_str(),
                        Some("code_only" | "local_only" | "conflict" | "no_baseline_conflict")
                    )
                })
        }));
    let repeated = prepare(
        &fixture.conn,
        PID,
        &run_id,
        same_version["reviewHash"].as_str().unwrap(),
        Vec::new(),
    )
    .unwrap();
    assert_eq!(repeated["targets"].as_array().unwrap().len(), 0);
    let repeated_applied = apply(
        &fixture.conn,
        PID,
        repeated["planId"].as_str().unwrap(),
        repeated["planHash"].as_str().unwrap(),
    )
    .unwrap();
    assert_eq!(repeated_applied["state"], "applied");
    assert_eq!(fixture.document_snapshot(&paths), before_repeat);

    let story_path = story.source_uri.clone();
    let story_file = fixture.root.join(&story_path);
    let original = std::fs::read_to_string(&story_file).unwrap();
    let manual_title = original
        .replace("title: 提交活动预约", "title: 本地手工标题")
        .replace("# 提交活动预约", "# 本地手工标题");
    std::fs::write(&story_file, manual_title).unwrap();
    std::fs::write(fixture.root.join(SOURCE_PATH), SOURCE_V2).unwrap();

    let candidate_v2 = candidate("支持活动预约、改期并保存报名");
    let next_run = fixture.run_candidate(&candidate_v2);
    let next_review = compare(&fixture.conn, PID, &next_run).unwrap();
    let next_story = next_review["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["kind"] == "story")
        .unwrap();
    let fields = next_story["fields"].as_array().unwrap();
    assert_eq!(
        fields
            .iter()
            .find(|field| field["path"] == "title")
            .unwrap()["state"],
        "local_only"
    );
    assert_eq!(
        fields
            .iter()
            .find(|field| field["path"] == "content")
            .unwrap()["state"],
        "code_only"
    );
    let content = fields
        .iter()
        .find(|field| field["path"] == "content")
        .unwrap();
    let decision = ReviewDecisionInput {
        identity_id: next_story["identityId"].as_str().unwrap().into(),
        path: "content".into(),
        difference_hash: content["differenceHash"].as_str().unwrap().into(),
        choice: "accept_code".into(),
        selected_value: None,
    };
    let next_plan = prepare(
        &fixture.conn,
        PID,
        &next_run,
        next_review["reviewHash"].as_str().unwrap(),
        vec![decision],
    )
    .unwrap();
    let targets = next_plan["targets"].as_array().unwrap();
    assert_eq!(targets.len(), 1);
    assert_eq!(targets[0]["entityId"], story.entity_id);
    assert_eq!(targets[0]["action"], "update");
    let updated = apply(
        &fixture.conn,
        PID,
        next_plan["planId"].as_str().unwrap(),
        next_plan["planHash"].as_str().unwrap(),
    )
    .unwrap();
    assert_eq!(updated["state"], "applied");
    let final_story = engine::local_requirements(&fixture.root)
        .unwrap()
        .into_iter()
        .find(|item| item.entity_id == story.entity_id)
        .unwrap();
    assert_eq!(final_story.fields.title, "本地手工标题");
    assert!(final_story.fields.content.contains("改期"));
    assert_eq!(
        final_story.fields.acceptance_criteria,
        story.fields.acceptance_criteria
    );
}

#[test]
fn persistent_reconcile_recovers_published_document_after_database_reopen() {
    let mut fixture = Fixture::new_persistent();
    let candidate_v1 = candidate("支持活动预约并保存报名");
    let run_id = fixture.run_candidate(&candidate_v1);
    let review = compare(&fixture.conn, PID, &run_id).unwrap();
    let prepared = prepare(
        &fixture.conn,
        PID,
        &run_id,
        review["reviewHash"].as_str().unwrap(),
        Fixture::accept_unmatched(&review),
    )
    .unwrap();
    let plan_id = prepared["planId"].as_str().unwrap().to_owned();
    let plan_hash = prepared["planHash"].as_str().unwrap().to_owned();
    let plan = fixture.plan(&plan_id);
    let first = plan.targets.first().unwrap();
    ensure_target_directories(&fixture.root, &first.path).unwrap();
    publish_new_document(&fixture.root, &first.path, &plan.plan_id, &first.content).unwrap();
    let published_bytes = std::fs::read(fixture.root.join(&first.path)).unwrap();

    fixture.reopen();
    let persisted_plan = fixture.plan(&plan_id);
    assert_eq!(persisted_plan.plan_id, plan_id);
    assert_eq!(persisted_plan.run_id, run_id);
    let recovered = reconcile(&fixture.conn, PID, &plan_id, &plan_hash).unwrap();
    assert_eq!(recovered["state"], "applied");
    assert_eq!(recovered["targets"].as_array().unwrap().len(), 3);
    assert!(recovered["targets"]
        .as_array()
        .unwrap()
        .iter()
        .all(|target| target["state"] == "applied"));
    assert_eq!(
        std::fs::read(fixture.root.join(&first.path)).unwrap(),
        published_bytes
    );

    let local = engine::local_requirements(&fixture.root).unwrap();
    assert_eq!(local.len(), 3);
    let epic = local.iter().find(|item| item.kind == "epic").unwrap();
    let feature = local.iter().find(|item| item.kind == "feature").unwrap();
    let story = local.iter().find(|item| item.kind == "story").unwrap();
    assert_eq!(feature.parent_id.as_deref(), Some(epic.entity_id.as_str()));
    assert_eq!(story.parent_id.as_deref(), Some(feature.entity_id.as_str()));

    let next_run = fixture.run_candidate(&candidate_v1);
    let next_review = compare(&fixture.conn, PID, &next_run).unwrap();
    assert!(next_review["items"].as_array().unwrap().iter().all(|item| {
        item["matchState"] == "matched"
            && item["fields"].as_array().unwrap().iter().all(|field| {
                !matches!(
                    field["state"].as_str(),
                    Some("code_only" | "local_only" | "conflict" | "no_baseline_conflict")
                )
            })
    }));
}

#[test]
fn keep_local_is_confirmed_across_runs_and_only_changed_story_content_reopens() {
    let mut fixture = Fixture::new_persistent();
    let candidate_v1 = candidate("支持活动预约并保存报名");
    let first_run = fixture.run_candidate(&candidate_v1);
    let first_review = compare(&fixture.conn, PID, &first_run).unwrap();
    let first_plan = prepare(
        &fixture.conn,
        PID,
        &first_run,
        first_review["reviewHash"].as_str().unwrap(),
        Fixture::accept_unmatched(&first_review),
    )
    .unwrap();
    apply(
        &fixture.conn,
        PID,
        first_plan["planId"].as_str().unwrap(),
        first_plan["planHash"].as_str().unwrap(),
    )
    .unwrap();
    let story = engine::local_requirements(&fixture.root)
        .unwrap()
        .into_iter()
        .find(|item| item.kind == "story")
        .unwrap();
    let story_file = fixture.root.join(&story.source_uri);
    let original = std::fs::read_to_string(&story_file).unwrap();
    let section_start = original.find("## 业务说明\n\n").unwrap() + "## 业务说明\n\n".len();
    let section_end = original[section_start..].find("\n\n## 验收标准").unwrap() + section_start;
    let mut local_content = original.clone();
    local_content.replace_range(section_start..section_end, "本地保留的人工业务说明");
    std::fs::write(&story_file, local_content).unwrap();

    let keep_run = fixture.run_candidate(&candidate_v1);
    let keep_review = compare(&fixture.conn, PID, &keep_run).unwrap();
    let keep_story = keep_review["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["kind"] == "story")
        .unwrap();
    let content_field = keep_story["fields"]
        .as_array()
        .unwrap()
        .iter()
        .find(|field| field["path"] == "content")
        .unwrap();
    assert_eq!(content_field["state"], "local_only");
    let keep_decision = ReviewDecisionInput {
        identity_id: keep_story["identityId"].as_str().unwrap().into(),
        path: "content".into(),
        difference_hash: content_field["differenceHash"].as_str().unwrap().into(),
        choice: "keep_local".into(),
        selected_value: None,
    };
    let keep_plan = prepare(
        &fixture.conn,
        PID,
        &keep_run,
        keep_review["reviewHash"].as_str().unwrap(),
        vec![keep_decision],
    )
    .unwrap();
    assert_eq!(keep_plan["targets"].as_array().unwrap().len(), 1);
    assert_eq!(keep_plan["targets"][0]["action"], "confirm");
    let before_keep = std::fs::read(&story_file).unwrap();
    let kept = apply(
        &fixture.conn,
        PID,
        keep_plan["planId"].as_str().unwrap(),
        keep_plan["planHash"].as_str().unwrap(),
    )
    .unwrap();
    assert_eq!(kept["state"], "applied");
    assert_eq!(std::fs::read(&story_file).unwrap(), before_keep);

    fixture.reopen();
    let same_run = fixture.run_candidate(&candidate_v1);
    let same_review = compare(&fixture.conn, PID, &same_run).unwrap();
    let same_story = same_review["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["kind"] == "story")
        .unwrap();
    assert!(same_story["fields"]
        .as_array()
        .unwrap()
        .iter()
        .all(|field| {
            !matches!(
                field["state"].as_str(),
                Some("code_only" | "local_only" | "conflict" | "no_baseline_conflict")
            )
        }));
    let duplicate = prepare(
        &fixture.conn,
        PID,
        &same_run,
        same_review["reviewHash"].as_str().unwrap(),
        Vec::new(),
    )
    .unwrap();
    assert_eq!(duplicate["targets"].as_array().unwrap().len(), 0);

    std::fs::write(fixture.root.join(SOURCE_PATH), SOURCE_V2).unwrap();
    let candidate_v2 = candidate("支持活动预约、改期并保存报名");
    let changed_run = fixture.run_candidate(&candidate_v2);
    let changed_review = compare(&fixture.conn, PID, &changed_run).unwrap();
    let changed_story = changed_review["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["kind"] == "story")
        .unwrap();
    let fields = changed_story["fields"].as_array().unwrap();
    assert_eq!(
        fields
            .iter()
            .find(|field| field["path"] == "content")
            .unwrap()["state"],
        "code_only"
    );
    assert!(fields
        .iter()
        .filter(|field| field["path"] != "content")
        .all(|field| !matches!(
            field["state"].as_str(),
            Some("code_only" | "local_only" | "conflict" | "no_baseline_conflict")
        )));
    let content = fields
        .iter()
        .find(|field| field["path"] == "content")
        .unwrap();
    let update = prepare(
        &fixture.conn,
        PID,
        &changed_run,
        changed_review["reviewHash"].as_str().unwrap(),
        vec![ReviewDecisionInput {
            identity_id: changed_story["identityId"].as_str().unwrap().into(),
            path: "content".into(),
            difference_hash: content["differenceHash"].as_str().unwrap().into(),
            choice: "accept_code".into(),
            selected_value: None,
        }],
    )
    .unwrap();
    assert_eq!(update["targets"].as_array().unwrap().len(), 1);
    assert_eq!(update["targets"][0]["action"], "update");
    assert_eq!(update["targets"][0]["confirmedPaths"], json!(["content"]));
    apply(
        &fixture.conn,
        PID,
        update["planId"].as_str().unwrap(),
        update["planHash"].as_str().unwrap(),
    )
    .unwrap();
    let final_story = engine::local_requirements(&fixture.root)
        .unwrap()
        .into_iter()
        .find(|item| item.entity_id == story.entity_id)
        .unwrap();
    assert_eq!(final_story.fields.title, story.fields.title);
    assert!(final_story.fields.content.contains("改期"));
    assert_eq!(
        final_story.fields.acceptance_criteria,
        story.fields.acceptance_criteria
    );
}

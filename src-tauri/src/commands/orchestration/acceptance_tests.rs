//! CR-136 / FEAT-031：整轮验收与有限返工的定向测试。
use super::{flow, reverse_default, run, scheduler, store, types::*};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

fn setup_v3() -> Connection {
    let conn = store::test_db();
    conn.execute(
        "INSERT INTO orchestration_authorization(projectId,enabled,actor,reason,rootUri,createdAt,updatedAt) VALUES('p',1,'local-user','隔离测试','.',0,0)",
        [],
    )
    .unwrap();
    conn
}

fn publish_flow(conn: &Connection, definition: FlowDefinition, name: &str) -> FlowDetail {
    let saved = flow::save(
        conn,
        &SaveFlowInput {
            project_id: "p".into(),
            scope: "code".into(),
            id: None,
            name: name.into(),
            description: String::new(),
            revision: 0,
            definition,
        },
    )
    .unwrap();
    flow::publish(conn, "p", &saved.summary.id, saved.summary.revision).unwrap()
}

fn v3_definition() -> FlowDefinition {
    let execution = json!({
        "cli":"claude","providerId":"provider","model":"test-model","permission":"plan",
        "effort":"","timeoutSec":1800,"retries":0
    });
    let review = json!({"members":[
        {"id":"content-review","cli":"claude","providerId":"provider","model":"test-model","role":"内容正确性"},
        {"id":"coverage-review","cli":"claude","providerId":"provider","model":"test-model","role":"证据与覆盖"}
    ],"rounds":1,"rule":"all_pass","timeoutSec":300});
    reverse_default::template(&["src/main.rs".to_string()], &execution, &review)
}

fn v3_snapshots() -> Value {
    json!({
        "__sourceScope":{
            "snapshotId":"snap-v3","manifestHash":store::hash("manifest"),
            "fileCount":1,"paths":["src/main.rs"]
        },
        "__reverseSources":{
            "src/main.rs":{"path":"src/main.rs","hash":store::hash("fn main"),"size":7,"totalLines":1}
        }
    })
}

fn v3_run(conn: &Connection) -> String {
    let flow = publish_flow(conn, v3_definition(), "v3 验收");
    run::create(conn, "p", &flow.summary.id, "manual", None, v3_snapshots()).unwrap()
}

fn node_of(conn: &Connection, run_id: &str, node_id: &str) -> NodeRun {
    run::get(conn, "p", run_id)
        .unwrap()
        .nodes
        .into_iter()
        .find(|node| node.node_id == node_id)
        .unwrap()
}

fn mark_succeeded(
    conn: &Connection,
    run_id: &str,
    node_id: &str,
    output: &str,
    artifact: Option<Value>,
) {
    let node = node_of(conn, run_id, node_id);
    if let Some(artifact) = artifact {
        conn.execute(
            "UPDATE orchestration_node_run SET artifactJson=?1 WHERE id=?2",
            params![artifact.to_string(), node.id],
        )
        .unwrap();
    }
    assert!(run::update_node(
        conn,
        "p",
        run_id,
        &node.id,
        "succeeded",
        None,
        None,
        Some(output)
    )
    .unwrap());
}

fn mark_upstream_succeeded(conn: &Connection, run_id: &str) -> String {
    for id in [
        "start", "r01", "r02", "r03", "r04", "r05", "r06", "r08", "r09", "r10",
    ] {
        mark_succeeded(conn, run_id, id, "{}", None);
    }
    let candidate_hash = store::hash("candidate-v1");
    mark_succeeded(
        conn,
        run_id,
        "r07",
        r#"{"kind":"requirements_candidate","schemaVersion":1}"#,
        Some(json!({
            "kind":"reverse_node_files","artifactStatus":"sealed","originals":[],
            "handoff":{
                "path":format!(".nestcraft/orchestration-runs/{run_id}/candidate.json"),
                "hash":candidate_hash
            }
        })),
    );
    candidate_hash
}

fn start_acceptance(conn: &Connection, run_id: &str) -> String {
    let node = node_of(conn, run_id, "r11_accept");
    if node.status != "running" {
        assert!(run::update_node(
            conn,
            "p",
            run_id,
            &node.id,
            "running",
            Some("开始整轮源码验收"),
            None,
            None
        )
        .unwrap());
    }
    node.id
}

fn issue(id: &str, producer: &str) -> Value {
    json!({
        "issueId":id,"kind":"missing_entry","producerNodeId":producer,
        "expectedChange":"补充入口与验收场景","evidenceRefs":["e1"],"entityIds":[]
    })
}

#[allow(clippy::too_many_arguments)]
fn report_v3(
    round_no: u64,
    status: &str,
    complete: bool,
    issues: Vec<Value>,
    revision: i64,
    candidate_hash: &str,
    checked: &[&str],
    scanned: &[&str],
) -> Value {
    let audit_complete = complete || matches!(status, "rework_ready" | "limit_reached");
    json!({
        "kind":"acceptance_report","schemaVersion":1,
        "roundId":format!("round-{round_no}"),
        "roundNo":round_no,
        "maxAcceptanceRounds":3,
        "snapshotId":"snap-v3",
        "candidateRevision":revision.to_string(),
        "candidateHash":candidate_hash,
        "complete":complete,
        "status":status,
        "bidirectional":{
            "requirementToSource":{"complete":audit_complete,"checkedEntityIds":[]},
            "sourceToRequirement":{"complete":audit_complete,"scannedPaths":scanned}
        },
        "checkedPaths":checked.iter().map(|path| json!({"path":path,"status":"checked","reason":"","evidenceRefs":["e1"]})).collect::<Vec<_>>(),
        "issues":issues,
        "previousIssueDispositions":[],
        "unverifiedRanges":[],
        "crossPartitionFindings":[],
        "evidenceRefs":[{"id":"e1","path":"src/main.rs","startLine":1,"endLine":1}],
        "unknowns":[],
        "omissions":[]
    })
}

fn artifact(run_id: &str, round_no: u64, report: &Value) -> Value {
    json!({
        "kind":"acceptance_report","artifactStatus":"sealed","originals":[],
        "handoff":{
            "path":format!(".nestcraft/orchestration-runs/{run_id}/acceptance-{round_no:03}.json"),
            "hash":store::hash(report.to_string())
        },
        "report":report
    })
}

fn apply_report(conn: &Connection, run_id: &str, report: &Value) -> run::AcceptanceRecord {
    let acceptance_id = start_acceptance(conn, run_id);
    let node = node_of(conn, run_id, "r11_accept");
    let launch = run::ensure_acceptance_launch(conn, "p", run_id, &node).unwrap();
    let mut report = report.clone();
    report["roundId"] = json!(launch.round_id);
    run::record_acceptance(
        conn,
        "p",
        run_id,
        &acceptance_id,
        &report,
        artifact(run_id, report["roundNo"].as_u64().unwrap_or(0), &report),
        &Usage::default(),
    )
    .unwrap()
}

#[test]
fn acceptance_passed_releases_review_and_human_gate() {
    let conn = setup_v3();
    let run_id = v3_run(&conn);
    let candidate_hash = mark_upstream_succeeded(&conn, &run_id);
    let report = report_v3(
        1,
        "passed",
        true,
        vec![],
        1,
        &candidate_hash,
        &["src/main.rs"],
        &["src/main.rs"],
    );
    let record = apply_report(&conn, &run_id, &report);
    assert_eq!(record.status, "passed");
    assert!(record.complete);
    assert_eq!(node_of(&conn, &run_id, "r11_accept").status, "succeeded");
    let state = run::acceptance_report(&conn, "p", &run_id).unwrap();
    assert_eq!(state["latest"]["status"], "passed");
    assert_eq!(state["rounds"].as_array().unwrap().len(), 1);

    let advanced = run::advance(&conn, "p", &run_id).unwrap();
    assert_eq!(
        advanced
            .nodes
            .iter()
            .find(|node| node.node_id == "r11")
            .unwrap()
            .status,
        "ready"
    );
    assert_eq!(
        advanced
            .nodes
            .iter()
            .find(|node| node.node_id == "r12")
            .unwrap()
            .status,
        "pending"
    );
    mark_succeeded(&conn, &run_id, "r11", r#"{"verdict":"pass"}"#, None);
    let advanced = run::advance(&conn, "p", &run_id).unwrap();
    assert_eq!(
        advanced
            .nodes
            .iter()
            .find(|node| node.node_id == "r12")
            .unwrap()
            .status,
        "waiting_human"
    );
    assert_eq!(advanced.summary.status, "waiting_human");
}

#[test]
fn complete_issue_aggregation_creates_one_idempotent_rework_plan() {
    let conn = setup_v3();
    let run_id = v3_run(&conn);
    let candidate_hash = mark_upstream_succeeded(&conn, &run_id);
    let report = report_v3(
        1,
        "rework_ready",
        false,
        vec![
            issue("i-missing-entry", "r03"),
            issue("i-evidence", "r04"),
            issue("i-behavior", "r07"),
        ],
        1,
        &candidate_hash,
        &["src/main.rs"],
        &["src/main.rs"],
    );
    let record = apply_report(&conn, &run_id, &report);
    assert_eq!(record.status, "rework_ready");
    assert!(record.rework_plan_id.is_some());

    let detail = run::get(&conn, "p", &run_id).unwrap();
    for (node_id, attempt) in [
        ("r03", 2),
        ("r04", 2),
        ("r07", 2),
        ("r11_accept", 2),
        ("r11", 2),
        ("r12", 2),
    ] {
        let node = detail
            .nodes
            .iter()
            .find(|node| node.node_id == node_id)
            .unwrap();
        assert_eq!(node.attempt, attempt, "{node_id} 应创建新尝试");
        assert_eq!(node.status, "pending", "{node_id} 新尝试应等待重跑");
    }
    let plans: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM orchestration_rework_plan WHERE projectId='p' AND runId=?1",
            [&run_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(plans, 1);
    let plan_json: String = conn
        .query_row(
            "SELECT planJson FROM orchestration_rework_plan WHERE projectId='p' AND runId=?1 AND roundNo=1",
            [&run_id],
            |row| row.get(0),
        )
        .unwrap();
    let plan: Value = serde_json::from_str(&plan_json).unwrap();
    assert_eq!(plan["issues"].as_array().unwrap().len(), 3);
    assert_eq!(plan["batches"].as_array().unwrap().len(), 3);
    assert!(plan["resetNodeIds"]
        .as_array()
        .unwrap()
        .iter()
        .any(|id| id == "r11_accept"));
    let events: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM orchestration_event WHERE projectId='p' AND runId=?1 AND eventType='acceptance_rework_planned'",
            [&run_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(events, 1);

    let mut duplicate_report = report.clone();
    duplicate_report["roundId"] =
        run::acceptance_report(&conn, "p", &run_id).unwrap()["latest"]["roundId"].clone();
    let duplicate = run::record_acceptance(
        &conn,
        "p",
        &run_id,
        &start_acceptance(&conn, &run_id),
        &duplicate_report,
        artifact(&run_id, 1, &duplicate_report),
        &Usage::default(),
    )
    .unwrap();
    assert!(duplicate.duplicate);
    assert_eq!(duplicate.rework_plan_id, record.rework_plan_id);
    let plans: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM orchestration_rework_plan WHERE projectId='p' AND runId=?1",
            [&run_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(plans, 1);
    let r07_attempts: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM orchestration_node_run WHERE projectId='p' AND runId=?1 AND nodeId='r07'",
            [&run_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(r07_attempts, 2);
}

#[test]
fn third_round_reaches_limit_and_keeps_reports_without_fake_pass() {
    let conn = setup_v3();
    let run_id = v3_run(&conn);
    let candidate_hash = mark_upstream_succeeded(&conn, &run_id);
    for round in 1..=2 {
        let report = report_v3(
            round,
            "rework_ready",
            false,
            vec![issue(&format!("i-{round}"), "r07")],
            1,
            &candidate_hash,
            &["src/main.rs"],
            &["src/main.rs"],
        );
        let record = apply_report(&conn, &run_id, &report);
        assert_eq!(record.status, "rework_ready");
    }
    let third = report_v3(
        3,
        "limit_reached",
        false,
        vec![issue("i-final", "r07")],
        1,
        &candidate_hash,
        &["src/main.rs"],
        &["src/main.rs"],
    );
    let record = apply_report(&conn, &run_id, &third);
    assert_eq!(record.status, "limit_reached");
    assert!(!record.complete);
    assert_eq!(record.node_status, "failed");
    assert!(record.rework_plan_id.is_none());

    let state = run::acceptance_report(&conn, "p", &run_id).unwrap();
    assert_eq!(state["rounds"].as_array().unwrap().len(), 3);
    assert_eq!(state["latest"]["status"], "limit_reached");
    assert_eq!(
        state["latest"]["report"]["issues"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let plans: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM orchestration_rework_plan WHERE projectId='p' AND runId=?1",
            [&run_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(plans, 2);
    let advanced = run::advance(&conn, "p", &run_id).unwrap();
    assert_ne!(advanced.summary.status, "succeeded");
    assert_eq!(
        advanced
            .nodes
            .iter()
            .find(|node| node.node_id == "r11_accept")
            .unwrap()
            .status,
        "failed"
    );
}

#[test]
fn cancel_and_restart_keep_round_number_and_history() {
    let conn = setup_v3();
    let run_id = v3_run(&conn);
    let candidate_hash = mark_upstream_succeeded(&conn, &run_id);
    let report = report_v3(
        1,
        "rework_ready",
        false,
        vec![issue("i-cancel", "r07")],
        1,
        &candidate_hash,
        &["src/main.rs"],
        &["src/main.rs"],
    );
    apply_report(&conn, &run_id, &report);
    assert_eq!(run::next_round_no(&conn, "p", &run_id).unwrap(), 2);
    run::cancel(&conn, "p", &run_id).unwrap();
    assert_eq!(
        run::acceptance_report(&conn, "p", &run_id).unwrap()["rounds"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(run::next_round_no(&conn, "p", &run_id).unwrap(), 2);

    let conn = setup_v3();
    let run_id = v3_run(&conn);
    let candidate_hash = mark_upstream_succeeded(&conn, &run_id);
    let report = report_v3(
        1,
        "rework_ready",
        false,
        vec![issue("i-restart", "r07")],
        1,
        &candidate_hash,
        &["src/main.rs"],
        &["src/main.rs"],
    );
    apply_report(&conn, &run_id, &report);
    start_acceptance(&conn, &run_id);
    scheduler::recover(&conn).unwrap();
    assert_eq!(
        run::acceptance_report(&conn, "p", &run_id).unwrap()["rounds"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(run::next_round_no(&conn, "p", &run_id).unwrap(), 2);
    assert_eq!(node_of(&conn, &run_id, "r11_accept").status, "failed");
    assert_ne!(
        run::get(&conn, "p", &run_id).unwrap().summary.status,
        "succeeded"
    );
}

#[test]
fn legacy_v2_template_without_acceptance_node_keeps_release_behavior() {
    let conn = setup_v3();
    let mut definition = v3_definition();
    definition.nodes.retain(|node| node.id != "r11_accept");
    for node in &mut definition.nodes {
        if node.id == "start" {
            node.config["templateId"] = json!("reverse-default@2");
        }
    }
    definition
        .edges
        .retain(|edge| edge.from != "r11_accept" && edge.to != "r11_accept");
    definition.edges.push(FlowEdge {
        id: "v2-r10-r11".into(),
        from: "r10".into(),
        to: "r11".into(),
        condition: None,
        kind: None,
    });
    assert!(definition.acceptance_node().is_none());
    let flow = publish_flow(&conn, definition, "v2 兼容");
    let run_id = run::create(&conn, "p", &flow.summary.id, "manual", None, v3_snapshots()).unwrap();
    mark_succeeded(&conn, &run_id, "r10", "{}", None);
    let advanced = run::advance(&conn, "p", &run_id).unwrap();
    assert_eq!(
        advanced
            .nodes
            .iter()
            .find(|node| node.node_id == "r11")
            .unwrap()
            .status,
        "ready"
    );
    let state = run::acceptance_report(&conn, "p", &run_id).unwrap();
    assert!(state["rounds"].as_array().unwrap().is_empty());
    assert!(run::get(&conn, "p", &run_id).unwrap().acceptance.is_none());
}

#[test]
fn candidate_history_is_not_truncated_and_includes_acceptance_report() {
    let conn = setup_v3();
    let run_id = v3_run(&conn);
    let candidate_hash = mark_upstream_succeeded(&conn, &run_id);
    let report = report_v3(
        1,
        "passed",
        true,
        vec![],
        1,
        &candidate_hash,
        &["src/main.rs"],
        &["src/main.rs"],
    );
    apply_report(&conn, &run_id, &report);
    for attempt in 2..=22 {
        let hash = store::hash(format!("candidate-{attempt}"));
        let artifact = json!({
            "kind":"reverse_node_files","artifactStatus":"sealed","originals":[],
            "handoff":{
                "path":format!(".nestcraft/orchestration-runs/{run_id}/candidate-{attempt}.json"),
                "hash":hash
            },
            "candidate":{"kind":"requirements_candidate","schemaVersion":1}
        });
        conn.execute(
            "INSERT INTO orchestration_node_run(id,projectId,runId,nodeId,type,status,attempt,createdAt,updatedAt,artifactJson) VALUES(?1,'p',?2,'r07','exec','succeeded',?3,0,0,?4)",
            params![format!("fake-r07-{attempt}"), run_id, attempt, artifact.to_string()],
        )
        .unwrap();
    }
    let all = run::reverse_candidates(&conn, "p", Some(&run_id)).unwrap();
    assert!(all.len() >= 21, "候选历史不能被 LIMIT 20 截断");
    assert_eq!(
        all.iter()
            .filter(|candidate| candidate.get("acceptanceReport").is_some())
            .count(),
        1
    );
    let page = run::reverse_candidates_page(&conn, "p", Some(&run_id), 0, Some(5)).unwrap();
    assert_eq!(page["items"].as_array().unwrap().len(), 5);
    assert!(page["total"].as_i64().unwrap() >= 21);
    assert_eq!(page["hasMore"], true);
}

#[test]
fn incomplete_audit_does_not_dispatch_rework() {
    let conn = setup_v3();
    let run_id = v3_run(&conn);
    let candidate_hash = mark_upstream_succeeded(&conn, &run_id);
    let report = report_v3(
        1,
        "incomplete",
        false,
        vec![issue("i-incomplete", "r07")],
        1,
        &candidate_hash,
        &["src/main.rs"],
        &["src/main.rs"],
    );
    let record = apply_report(&conn, &run_id, &report);
    assert_eq!(record.status, "incomplete");
    assert!(!record.audit_complete);
    assert_eq!(record.node_status, "failed");
    let plans: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM orchestration_rework_plan WHERE projectId='p' AND runId=?1",
            [&run_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(plans, 0);
    let detail = run::get(&conn, "p", &run_id).unwrap();
    let r07 = detail
        .nodes
        .iter()
        .find(|node| node.node_id == "r07")
        .unwrap();
    assert_eq!(r07.attempt, 1, "不完整验收不能提前创建返工尝试");
    assert!(
        detail
            .nodes
            .iter()
            .find(|node| node.node_id == "r11_accept")
            .unwrap()
            .artifact
            .as_ref()
            .unwrap()["acceptance"]["fullAuditComplete"]
            .as_bool()
            == Some(false)
    );
}

#[test]
fn acceptance_launch_binds_round_and_allows_only_one_technical_retry() {
    let conn = setup_v3();
    let run_id = v3_run(&conn);
    mark_upstream_succeeded(&conn, &run_id);
    let acceptance_id = start_acceptance(&conn, &run_id);
    let node = node_of(&conn, &run_id, "r11_accept");
    let first = run::ensure_acceptance_launch(&conn, "p", &run_id, &node).unwrap();
    assert_eq!(first.round_no, 1);
    assert_eq!(first.attempt_count, 1);
    assert!(run::update_node(
        &conn,
        "p",
        &run_id,
        &acceptance_id,
        "failed",
        Some("模拟技术失败"),
        Some("exec_failed"),
        None
    )
    .unwrap());

    let detail = run::get(&conn, "p", &run_id).unwrap();
    let spec = detail
        .definition
        .nodes
        .iter()
        .find(|node| node.id == "r11_accept")
        .unwrap()
        .clone();
    run::insert_node(&conn, "p", &run_id, &spec, 2).unwrap();
    start_acceptance(&conn, &run_id);
    let node = node_of(&conn, &run_id, "r11_accept");
    let second = run::ensure_acceptance_launch(&conn, "p", &run_id, &node).unwrap();
    assert_eq!(second.round_no, 1, "技术重试必须复用当前轮");
    assert_eq!(second.round_id, first.round_id);
    assert_eq!(second.attempt_count, 2);
    assert!(run::update_node(
        &conn,
        "p",
        &run_id,
        &second.node_run_id,
        "failed",
        Some("模拟第二次技术失败"),
        Some("exec_failed"),
        None
    )
    .unwrap());

    run::insert_node(&conn, "p", &run_id, &spec, 3).unwrap();
    start_acceptance(&conn, &run_id);
    let node = node_of(&conn, &run_id, "r11_accept");
    let error = run::ensure_acceptance_launch(&conn, "p", &run_id, &node).unwrap_err();
    assert!(error.starts_with("acceptance_retry_exhausted"));
    let state = run::acceptance_report(&conn, "p", &run_id).unwrap();
    assert_eq!(state["latest"]["status"], "incomplete");
    assert_eq!(state["rounds"].as_array().unwrap().len(), 1);
    assert_eq!(state["launches"].as_array().unwrap().len(), 1);
    assert_eq!(state["launches"][0]["attemptCount"], 2);
}

#[test]
fn rework_and_next_round_inputs_carry_all_issues_and_receipts() {
    let conn = setup_v3();
    let run_id = v3_run(&conn);
    let candidate_hash = mark_upstream_succeeded(&conn, &run_id);
    let report = report_v3(
        1,
        "rework_ready",
        false,
        vec![
            issue("i-missing-entry", "r03"),
            issue("i-evidence", "r04"),
            issue("i-behavior", "r07"),
        ],
        1,
        &candidate_hash,
        &["src/main.rs"],
        &["src/main.rs"],
    );
    apply_report(&conn, &run_id, &report);

    let detail = run::get(&conn, "p", &run_id).unwrap();
    let r03 = detail
        .nodes
        .iter()
        .find(|node| node.node_id == "r03")
        .unwrap()
        .clone();
    let text = run::node_sources(&conn, &detail, &r03)
        .unwrap()
        .into_iter()
        .map(|input| input.text)
        .collect::<Vec<_>>()
        .join("\n");
    assert!(text.contains("acceptance_rework_assignment"));
    for issue_id in ["i-missing-entry", "i-evidence", "i-behavior"] {
        assert!(text.contains(issue_id), "返工输入缺少 {issue_id}");
    }
    assert!(text.contains("expectedChange"));

    mark_succeeded(
        &conn,
        &run_id,
        "r03",
        r#"{"issueReceipts":[{"issueId":"i-missing-entry","status":"resolved","receipt":"r03:2:ok"}]}"#,
        None,
    );
    let detail = run::get(&conn, "p", &run_id).unwrap();
    let acceptance = detail
        .nodes
        .iter()
        .find(|node| node.node_id == "r11_accept")
        .unwrap()
        .clone();
    let text = run::node_sources(&conn, &detail, &acceptance)
        .unwrap()
        .into_iter()
        .map(|input| input.text)
        .collect::<Vec<_>>()
        .join("\n");
    let report_hash = run::acceptance_report(&conn, "p", &run_id).unwrap()["latest"]["reportHash"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(text.contains(&report_hash), "下轮输入缺少上一轮报告哈希");
    for issue_id in ["i-missing-entry", "i-evidence", "i-behavior"] {
        assert!(text.contains(issue_id), "下轮输入缺少旧问题 {issue_id}");
    }
    assert!(text.contains("previousIssueDispositions"));
    assert!(text.contains("r03:2:ok"), "下轮输入缺少生产回执");
}

fn mark_review_ready(conn: &Connection, run_id: &str, bundle: &Value) {
    for id in ["start", "r01", "r02", "r03", "r04", "r05", "r06", "r08"] {
        mark_succeeded(conn, run_id, id, "{}", None);
    }
    let candidate_hash = store::hash("review-candidate");
    mark_succeeded(
        conn,
        run_id,
        "r07",
        r#"{"kind":"requirements_candidate","schemaVersion":1}"#,
        Some(json!({
            "kind":"reverse_node_files","artifactStatus":"sealed","originals":[],
            "handoff":{
                "path":format!(".nestcraft/orchestration-runs/{run_id}/candidate.json"),
                "hash":candidate_hash
            }
        })),
    );
    mark_succeeded(conn, run_id, "r09", "{}", None);
    mark_succeeded(conn, run_id, "r10", &bundle.to_string(), None);
}

fn coverage_row(surface: &str, entity: &str) -> Value {
    json!({
        "surfaceId":surface,"status":"covered","entityIds":[entity],
        "reason":"","evidenceRefs":[]
    })
}

fn sample_bundle(design_content: &str, story_behavior: &str) -> Value {
    json!({
        "kind":"candidate_bundle","schemaVersion":1,
        "manifestHash":store::hash("manifest"),"snapshotId":"snap-v3",
        "status":"ready_for_review",
        "requirements":{
            "kind":"requirements_candidate","schemaVersion":1,
            "snapshotId":"snap-v3","manifestHash":store::hash("manifest"),
            "epics":[
                {"id":"E1","title":"阅读","actor":"读者","outcome":"持续阅读","scope":"F1/F2","inference":"observed","evidenceRefs":[]}
            ],
            "features":[
                {"id":"F1","parentId":"E1","title":"收藏能力","value":"保存内容","scope":"F1","capabilityIds":[],"evidenceRefs":[]},
                {"id":"F2","parentId":"E1","title":"分享能力","value":"分享内容","scope":"F2","capabilityIds":[],"evidenceRefs":[]}
            ],
            "stories":[
                {"id":"S1","parentId":"F1","title":"收藏故事","actor":"读者","goal":"保存","value":"回看","behavior":story_behavior,"rules":["同一条目只能收藏一次"],"acceptanceCriteriaIds":["A1"],"surfaceIds":["SURF1"],"evidenceRefs":[],"unknowns":[],"confidence":"high","claimType":"observed"},
                {"id":"S2","parentId":"F2","title":"分享故事","actor":"读者","goal":"分享","value":"传播","behavior":"生成分享链接","rules":["分享链接必须可撤销"],"acceptanceCriteriaIds":["A2"],"surfaceIds":["SURF2"],"evidenceRefs":[],"unknowns":[],"confidence":"high","claimType":"observed"}
            ],
            "acceptanceCriteria":[
                {"id":"A1","storyId":"S1","given":"已登录","when":"点击收藏","then":"条目出现在收藏列表","validationStatus":"unverified","evidenceRefs":[]},
                {"id":"A2","storyId":"S2","given":"已收藏","when":"选择分享","then":"复制可撤销链接","validationStatus":"unverified","evidenceRefs":[]}
            ],
            "coverage":[coverage_row("SURF1","S1"),coverage_row("SURF2","S2")],
            "evidenceRefs":[],"conflicts":[],"unknowns":[],"omissions":[]
        },
        "designs":{
            "kind":"design_candidate","schemaVersion":1,"snapshotId":"snap-v3","evidenceRefs":[],
            "categories":{
                "PRD":{"status":"observed_draft","reason":"","documents":[
                    {"id":"D1","title":"收藏与分享","storyIds":["S1","S2"],"acIds":["A1","A2"],"content":design_content,"evidenceRefs":[],"unknowns":[],"provenance":"code_observed_draft"}
                ]},
                "LLD":{"status":"not_applicable","reason":"无服务端","documents":[]},
                "UI":{"status":"unknown","reason":"未确认","documents":[]},
                "DB":{"status":"not_applicable","reason":"不适用","documents":[]}
            },
            "unknowns":[],"omissions":[]
        },
        "metrics":{},"gaps":[],"parentArtifacts":[]
    })
}

#[test]
fn review_partitions_cover_all_features_stories_acs_and_designs() {
    let conn = setup_v3();
    let run_id = v3_run(&conn);
    let bundle = sample_bundle("收藏与分享的完整设计正文", "收藏条目并写入列表");
    mark_review_ready(&conn, &run_id, &bundle);
    let detail = run::get(&conn, "p", &run_id).unwrap();
    let snapshots = v3_snapshots();
    let partitions = run::build_review_partitions(&detail, &snapshots).unwrap();
    assert!(!partitions.is_empty());
    let mut features = std::collections::BTreeSet::new();
    let mut stories = std::collections::BTreeSet::new();
    let mut acs = std::collections::BTreeSet::new();
    let mut designs = std::collections::BTreeSet::new();
    for partition in &partitions {
        assert!(partition.text.len() <= 512 * 1024);
        assert_eq!(partition.input_hash, store::hash(&partition.text));
        for id in partition.meta["featureIds"].as_array().unwrap() {
            features.insert(id.as_str().unwrap().to_string());
        }
        for id in partition.meta["storyIds"].as_array().unwrap() {
            stories.insert(id.as_str().unwrap().to_string());
        }
        for id in partition.meta["acceptanceCriteriaIds"].as_array().unwrap() {
            acs.insert(id.as_str().unwrap().to_string());
        }
        for id in partition.meta["designDocumentIds"].as_array().unwrap() {
            designs.insert(id.as_str().unwrap().to_string());
        }
    }
    assert_eq!(
        features,
        ["F1", "F2"].into_iter().map(str::to_string).collect()
    );
    assert_eq!(
        stories,
        ["S1", "S2"].into_iter().map(str::to_string).collect()
    );
    assert_eq!(acs, ["A1", "A2"].into_iter().map(str::to_string).collect());
    assert_eq!(designs, ["D1"].into_iter().map(str::to_string).collect());
    let text = partitions
        .iter()
        .map(|partition| partition.text.clone())
        .collect::<Vec<_>>()
        .join("\n");
    for needle in [
        "收藏条目并写入列表",
        "生成分享链接",
        "同一条目只能收藏一次",
        "分享链接必须可撤销",
        "条目出现在收藏列表",
        "复制可撤销链接",
        "收藏与分享的完整设计正文",
    ] {
        assert!(text.contains(needle), "分区输入缺少完整正文：{needle}");
    }
}

#[test]
fn review_global_cross_check_contains_cross_partition_rules() {
    let conn = setup_v3();
    let run_id = v3_run(&conn);
    let bundle = sample_bundle("收藏与分享的完整设计正文", "收藏条目并写入列表");
    mark_review_ready(&conn, &run_id, &bundle);
    let detail = run::get(&conn, "p", &run_id).unwrap();
    let snapshots = v3_snapshots();
    let partitions = run::build_review_partitions(&detail, &snapshots).unwrap();
    let results: Vec<Value> = partitions
        .iter()
        .map(|partition| {
            json!({
                "partitionId":partition.partition_id,"kind":partition.kind,
                "status":"passed","verdict":"pass","issues":[],
                "inputHash":partition.input_hash,"meta":partition.meta
            })
        })
        .collect();
    let global = run::build_global_cross_check(&detail, &snapshots, &results).unwrap();
    assert!(global.text.len() <= 512 * 1024);
    for needle in [
        "收藏条目并写入列表",
        "同一条目只能收藏一次",
        "分享链接必须可撤销",
        "A1",
        "A2",
        "D1",
        "crossChecks",
    ] {
        assert!(global.text.contains(needle), "全局交叉检查缺少：{needle}");
    }
    let global_result = json!({"status":"passed","verdict":"pass"});
    assert_eq!(
        run::partitioned_review_verdict(&results, Some(&global_result)).0,
        "pass"
    );
}

#[test]
fn partition_review_only_passes_when_every_partition_and_global_pass() {
    let passed = json!({"status":"passed","verdict":"pass"});
    let failed = json!({"status":"failed","verdict":"fail"});
    let incomplete = json!({"status":"incomplete","verdict":null});
    assert_eq!(
        run::partitioned_review_verdict(&[passed.clone()], Some(&passed)).0,
        "pass"
    );
    assert_eq!(
        run::partitioned_review_verdict(&[passed.clone(), failed.clone()], Some(&passed)).0,
        "fail"
    );
    assert_eq!(
        run::partitioned_review_verdict(&[passed.clone(), incomplete.clone()], Some(&passed)).0,
        "incomplete"
    );
    assert_eq!(
        run::partitioned_review_verdict(&[passed.clone()], Some(&failed)).0,
        "fail"
    );
    assert_eq!(
        run::partitioned_review_verdict(&[passed], None).0,
        "incomplete"
    );
}

#[test]
fn oversized_indivisible_partition_is_rejected_instead_of_bypassed() {
    let conn = setup_v3();
    let run_id = v3_run(&conn);
    let huge_behavior = "x".repeat(600 * 1024);
    let bundle = sample_bundle("短设计", &huge_behavior);
    mark_review_ready(&conn, &run_id, &bundle);
    let detail = run::get(&conn, "p", &run_id).unwrap();
    let error = run::build_review_partitions(&detail, &v3_snapshots()).unwrap_err();
    assert!(error.contains("review_partition_oversize"), "{error}");
}

#[test]
fn oversized_design_document_is_split_into_complete_review_chunks() {
    let conn = setup_v3();
    let run_id = v3_run(&conn);
    let huge_design = "设计正文".repeat(180 * 1024);
    let bundle = sample_bundle(&huge_design, "收藏条目并写入列表");
    mark_review_ready(&conn, &run_id, &bundle);
    let detail = run::get(&conn, "p", &run_id).unwrap();
    let partitions = run::build_review_partitions(&detail, &v3_snapshots()).unwrap();
    assert!(partitions.len() > 1, "大设计文档必须分块评审");
    assert!(partitions
        .iter()
        .all(|partition| partition.text.len() <= 512 * 1024));
    let design_partitions = partitions
        .iter()
        .filter(|partition| {
            partition.meta["designDocumentIds"]
                .as_array()
                .is_some_and(|ids| ids.iter().any(|id| id == "D1"))
        })
        .count();
    assert!(design_partitions > 1);
}

#[test]
fn explicit_rework_reruns_successful_target_and_all_successors() {
    let conn = setup_v3();
    let run_id = v3_run(&conn);
    mark_upstream_succeeded(&conn, &run_id);
    let before = run::get(&conn, "p", &run_id).unwrap();
    let version_id = before.summary.version_id.clone();
    let old_r07 = before
        .nodes
        .iter()
        .find(|node| node.node_id == "r07")
        .unwrap()
        .clone();
    let old_r04 = before
        .nodes
        .iter()
        .find(|node| node.node_id == "r04")
        .unwrap()
        .clone();
    run::set_status(&conn, "p", &run_id, "failed", Some("等待显式 rework")).unwrap();
    run::retry(&conn, "p", &run_id, "r04", "rework").unwrap();

    let after = run::get(&conn, "p", &run_id).unwrap();
    for (node_id, attempt) in [
        ("r04", 2),
        ("r07", 2),
        ("r08", 2),
        ("r09", 2),
        ("r10", 2),
        ("r11_accept", 2),
        ("r11", 2),
        ("r12", 2),
        ("end", 2),
    ] {
        let node = after
            .nodes
            .iter()
            .find(|node| node.node_id == node_id)
            .unwrap();
        assert_eq!(node.attempt, attempt, "{node_id} 应创建新尝试");
        assert_eq!(node.status, "pending", "{node_id} 新尝试应失效待跑");
    }
    assert_eq!(
        after
            .nodes
            .iter()
            .find(|node| node.node_id == "r05")
            .unwrap()
            .attempt,
        1,
        "非后继分片不能被误重置"
    );
    assert_eq!(after.summary.version_id, version_id, "必须沿用原 Run 版本");
    let old_rows: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM orchestration_node_run WHERE projectId='p' AND runId=?1 AND nodeId='r04' AND attempt=1 AND status='succeeded'",
            [&run_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(old_rows, 1, "旧成功 attempt 必须保留");
    let event_mode: String = conn
        .query_row(
            "SELECT json_extract(payloadJson,'$.mode') FROM orchestration_event WHERE projectId='p' AND runId=?1 AND eventType='run_retried' ORDER BY seq DESC LIMIT 1",
            [&run_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(event_mode, "rework");
    let candidates = run::reverse_candidates(&conn, "p", Some(&run_id)).unwrap();
    assert!(candidates.iter().any(|candidate| {
        candidate["nodeRunId"].as_str() == Some(old_r07.id.as_str())
            && candidate["attempt"].as_i64() == Some(old_r07.attempt)
    }));
    assert_eq!(
        conn.query_row(
            "SELECT COUNT(*) FROM orchestration_node_run WHERE projectId='p' AND runId=?1 AND nodeId='r04'",
            [&run_id],
            |row| row.get::<_, i64>(0),
        )
        .unwrap(),
        2
    );
    assert_eq!(old_r04.status, "succeeded");
}

#[test]
fn explicit_rework_rejects_active_run() {
    let conn = setup_v3();
    let run_id = v3_run(&conn);
    mark_upstream_succeeded(&conn, &run_id);
    let before: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM orchestration_node_run WHERE projectId='p' AND runId=?1 AND nodeId='r04'",
            [&run_id],
            |row| row.get(0),
        )
        .unwrap();
    let error = run::retry(&conn, "p", &run_id, "r04", "rework").unwrap_err();
    assert!(error.contains("请等运行停止"), "{error}");
    let after: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM orchestration_node_run WHERE projectId='p' AND runId=?1 AND nodeId='r04'",
            [&run_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(before, after);
}

#[test]
fn explicit_rework_rejects_run_that_already_started_acceptance() {
    let conn = setup_v3();
    let run_id = v3_run(&conn);
    mark_upstream_succeeded(&conn, &run_id);
    start_acceptance(&conn, &run_id);
    let node = node_of(&conn, &run_id, "r11_accept");
    run::ensure_acceptance_launch(&conn, "p", &run_id, &node).unwrap();
    run::set_status(&conn, "p", &run_id, "failed", Some("验收已开始")).unwrap();
    let before = run::acceptance_report(&conn, "p", &run_id).unwrap();
    let error = run::retry(&conn, "p", &run_id, "r04", "rework").unwrap_err();
    assert!(error.starts_with("ACCEPTANCE_CYCLE_ACTIVE"), "{error}");
    assert!(error.contains("新建运行周期"), "{error}");
    let after = run::acceptance_report(&conn, "p", &run_id).unwrap();
    assert_eq!(after["launches"].as_array().unwrap().len(), 1);
    assert_eq!(after["rounds"].as_array().unwrap().len(), 0);
    assert_eq!(
        after["launches"][0]["attemptCount"],
        before["launches"][0]["attemptCount"]
    );
    let r04_attempts: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM orchestration_node_run WHERE projectId='p' AND runId=?1 AND nodeId='r04'",
            [&run_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(r04_attempts, 1, "拒绝时不能创建新 attempt");
}

#[test]
fn second_same_round_technical_failure_settles_incomplete_without_running_launch() {
    let conn = setup_v3();
    let run_id = v3_run(&conn);
    mark_upstream_succeeded(&conn, &run_id);
    let acceptance_id = start_acceptance(&conn, &run_id);
    let node = node_of(&conn, &run_id, "r11_accept");
    let first = run::ensure_acceptance_launch(&conn, "p", &run_id, &node).unwrap();
    assert_eq!(first.attempt_count, 1);
    run::settle_acceptance_failure(
        &conn,
        "p",
        &run_id,
        &acceptance_id,
        "第一次技术失败",
        false,
        false,
    )
    .unwrap();
    let state = run::acceptance_report(&conn, "p", &run_id).unwrap();
    assert_eq!(state["launches"][0]["status"], "failed");
    assert_ne!(state["currentLaunch"]["status"], "running");
    assert_eq!(state["rounds"].as_array().unwrap().len(), 0);

    let detail = run::get(&conn, "p", &run_id).unwrap();
    let spec = detail
        .definition
        .nodes
        .iter()
        .find(|node| node.id == "r11_accept")
        .unwrap()
        .clone();
    run::insert_node(&conn, "p", &run_id, &spec, 2).unwrap();
    start_acceptance(&conn, &run_id);
    let node = node_of(&conn, &run_id, "r11_accept");
    let second = run::ensure_acceptance_launch(&conn, "p", &run_id, &node).unwrap();
    assert_eq!(second.attempt_count, 2, "第二次节点尝试复用同一轮");
    run::settle_acceptance_failure(
        &conn,
        "p",
        &run_id,
        &second.node_run_id,
        "第二次技术失败应立即结算",
        false,
        false,
    )
    .unwrap();
    let state = run::acceptance_report(&conn, "p", &run_id).unwrap();
    assert_eq!(state["latest"]["status"], "incomplete");
    assert_eq!(state["launches"][0]["status"], "exhausted");
    assert_ne!(state["currentLaunch"]["status"], "running");
    assert_eq!(state["rounds"].as_array().unwrap().len(), 1);
    assert_eq!(state["launches"][0]["attemptCount"], 2);
}

#[test]
fn repair_exhaustion_settles_current_round_immediately() {
    let conn = setup_v3();
    let run_id = v3_run(&conn);
    mark_upstream_succeeded(&conn, &run_id);
    let acceptance_id = start_acceptance(&conn, &run_id);
    let node = node_of(&conn, &run_id, "r11_accept");
    let launch = run::ensure_acceptance_launch(&conn, "p", &run_id, &node).unwrap();
    assert_eq!(launch.attempt_count, 1);
    run::settle_acceptance_failure(
        &conn,
        "p",
        &run_id,
        &acceptance_id,
        "产物修正两次后仍不合法",
        true,
        false,
    )
    .unwrap();
    let state = run::acceptance_report(&conn, "p", &run_id).unwrap();
    assert_eq!(state["latest"]["status"], "incomplete");
    assert_eq!(state["launches"][0]["status"], "exhausted");
    assert_ne!(state["currentLaunch"]["status"], "running");
    assert_eq!(state["rounds"].as_array().unwrap().len(), 1);
    assert!(state["latest"]["report"]["issues"]
        .as_array()
        .unwrap()
        .is_empty());
    assert!(state["latest"]["report"]["technicalFailure"]
        .as_str()
        .unwrap()
        .contains("产物修正"));
}

#[test]
fn acceptance_rework_dispatches_all_issues_then_second_round_passes_with_new_candidate() {
    let conn = setup_v3();
    let run_id = v3_run(&conn);
    let candidate_v1 = mark_upstream_succeeded(&conn, &run_id);
    let first = report_v3(
        1,
        "rework_ready",
        false,
        vec![
            issue("i-missing-entry", "r03"),
            issue("i-evidence", "r04"),
            issue("i-behavior", "r07"),
        ],
        1,
        &candidate_v1,
        &["src/main.rs"],
        &["src/main.rs"],
    );
    let record = apply_report(&conn, &run_id, &first);
    assert_eq!(record.status, "rework_ready");
    assert!(record.rework_plan_id.is_some());

    mark_succeeded(
        &conn,
        &run_id,
        "r03",
        r#"{"issueReceipts":[{"issueId":"i-missing-entry","status":"resolved","receipt":"r03:2:added"}]}"#,
        None,
    );
    mark_succeeded(
        &conn,
        &run_id,
        "r04",
        r#"{"issueReceipts":[{"issueId":"i-evidence","status":"resolved","receipt":"r04:2:evidence"}]}"#,
        None,
    );
    let candidate_v2 = store::hash("candidate-v2");
    mark_succeeded(
        &conn,
        &run_id,
        "r07",
        r#"{"kind":"requirements_candidate","schemaVersion":1}"#,
        Some(json!({
            "kind":"reverse_node_files","artifactStatus":"sealed","originals":[],
            "handoff":{
                "path":format!(".nestcraft/orchestration-runs/{run_id}/candidate-v2.json"),
                "hash":candidate_v2
            }
        })),
    );

    let mut second = report_v3(
        2,
        "passed",
        true,
        vec![],
        2,
        &candidate_v2,
        &["src/main.rs"],
        &["src/main.rs"],
    );
    second["previousIssueDispositions"] = json!([
        {"issueId":"i-missing-entry","status":"resolved","receipt":"r03:2:added"},
        {"issueId":"i-evidence","status":"resolved","receipt":"r04:2:evidence"},
        {"issueId":"i-behavior","status":"resolved","receipt":"r07:2:behavior"}
    ]);
    let record = apply_report(&conn, &run_id, &second);
    assert_eq!(record.status, "passed");
    assert!(record.complete);
    assert_eq!(record.round_no, 2);
    let state = run::acceptance_report(&conn, "p", &run_id).unwrap();
    assert_eq!(state["rounds"].as_array().unwrap().len(), 2);
    assert_eq!(state["latest"]["status"], "passed");
    assert_eq!(state["latest"]["candidateHash"], candidate_v2);
    assert_eq!(state["latest"]["candidateRevision"], 2);
    let plans: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM orchestration_rework_plan WHERE projectId='p' AND runId=?1",
            [&run_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(plans, 1, "一轮只创建一份返工计划");
    let candidates = run::reverse_candidates(&conn, "p", Some(&run_id)).unwrap();
    assert_eq!(candidates.len(), 2, "新候选与旧候选都必须保留");
    assert!(candidates
        .iter()
        .any(|candidate| { candidate["requirements"]["kind"] == "requirements_candidate" }));
}

#[test]
fn repair_budget_uses_original_run_window_and_retry_event_reset_only() {
    let conn = setup_v3();
    let run_id = v3_run(&conn);
    let detail = run::get(&conn, "p", &run_id).unwrap();
    assert!(!run::run_budget_exhausted(&conn, &detail).unwrap());
    conn.execute(
        "UPDATE orchestration_run SET startedAt=?1 WHERE projectId='p' AND id=?2",
        params![crate::models::now_ms() - 121 * 60_000, &run_id],
    )
    .unwrap();
    let detail = run::get(&conn, "p", &run_id).unwrap();
    assert!(
        run::run_budget_exhausted(&conn, &detail).unwrap(),
        "超过原运行总预算后不得继续修正"
    );
    conn.execute(
        "INSERT INTO orchestration_event(eventId,projectId,flowId,runId,nodeRunId,eventType,payloadJson,createdAt) VALUES('retry-event','p',NULL,?1,NULL,'run_retried','{}',?2)",
        params![&run_id, crate::models::now_ms()],
    )
    .unwrap();
    let detail = run::get(&conn, "p", &run_id).unwrap();
    assert!(
        !run::run_budget_exhausted(&conn, &detail).unwrap(),
        "显式 run_retried 才重新计时，修补调用本身不清零"
    );
}

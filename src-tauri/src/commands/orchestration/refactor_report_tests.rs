use super::*;

fn spec(id: &str, kind: &str, config: Value) -> FlowNode {
    FlowNode {
        id: id.into(),
        kind: kind.into(),
        title: id.into(),
        x: 0.,
        y: 0.,
        config,
    }
}

fn definition() -> FlowDefinition {
    let mut nodes = vec![spec(
        "start",
        "start",
        json!({"templateRef":"refactor-assessment","templateId":"refactor-assessment@2","templateVersion":2,"trigger":"manual"}),
    )];
    nodes.extend(["baseline","design","defects","merge","report","score"].map(|id|spec(id,"exec",json!({"assessmentStage":id,"cli":"claude","providerId":"p","model":"fixture","permission":"plan","prompt":"仅业务流程分析","readOnlyAnalysis":true,"sourceScope":"project-source","outputDraft":false,"nonBlocking":true,"required":false,"scoreContract":SCORE_CONTRACT}))));
    nodes.push(spec("decision","branch",json!({"source":"score","expression":"continue == true","maxReturns":2,"onReturnLimit":"continue"})));
    nodes.push(spec("end", "end", json!({"status":"succeeded"})));
    let mut edges: Vec<_> = [
        ("start", "baseline"),
        ("baseline", "design"),
        ("baseline", "defects"),
        ("design", "merge"),
        ("defects", "merge"),
        ("merge", "report"),
        ("report", "score"),
        ("score", "decision"),
        ("decision", "end"),
    ]
    .into_iter()
    .map(|(from, to)| FlowEdge {
        id: format!("{from}-{to}"),
        from: from.into(),
        to: to.into(),
        condition: if from == "decision" {
            Some("true".into())
        } else {
            None
        },
        kind: None,
    })
    .collect();
    edges.push(FlowEdge {
        id: "return".into(),
        from: "decision".into(),
        to: "merge".into(),
        condition: Some("false".into()),
        kind: Some("return".into()),
    });
    FlowDefinition {
        schema_version: 1,
        direction: "forward".into(),
        origin: "manual".into(),
        nodes,
        edges,
    }
}

fn setup() -> (Connection, RunDetail) {
    let conn = store::test_db();
    conn.execute("INSERT INTO orchestration_authorization(projectId,enabled,actor,reason,rootUri,createdAt,updatedAt) VALUES('p',1,'local-user','隔离夹具','.',0,0)",[]).unwrap();
    let flow = super::super::flow::save(
        &conn,
        &SaveFlowInput {
            project_id: "p".into(),
            scope: "code".into(),
            id: None,
            name: "报告隔离夹具".into(),
            description: String::new(),
            revision: 0,
            definition: definition(),
        },
    )
    .unwrap();
    let flow =
        super::super::flow::publish(&conn, "p", &flow.summary.id, flow.summary.revision).unwrap();
    let rid = run::create(
        &conn,
        "p",
        &flow.summary.id,
        "manual",
        None,
        json!({"__sourceScope":{"snapshotId":"frozen-fixture","paths":["src/register.rs"]}}),
    )
    .unwrap();
    let detail = run::get(&conn, "p", &rid).unwrap();
    (conn, detail)
}

fn merge_output() -> String {
    json!({"coverage":"complete","sections":HEADINGS.map(|heading|format!("{heading}：合成业务情景；份额登记确认与更正交接边界待核，非真实发现。")),"supplementRequests":[]}).to_string()
}

fn score_text(report: &Value, total: u64) -> String {
    json!({"runId":report["runId"],"reportVersion":report["reportVersion"],"contentHash":report["contentHash"],"dimensions":{"business":total,"impact":0,"evidence":0,"actionability":0,"structure":0},"summary":"仅合成报告评分，不判断项目是否通过","suggestions":["补核确认规则"]}).to_string()
}

#[test]
fn cr230_v2_graph_accepts_host_supplement_not_generic_score_return() {
    let mut def = definition();
    assert!(
        super::super::flow::validate(&def).is_empty(),
        "{:?}",
        super::super::flow::validate(&def)
    );
    def.nodes[0].config["templateVersion"] = json!(1);
    assert!(super::super::flow::validate(&def)
        .iter()
        .any(|issue| issue.code == "RETURN_REVIEW"));
    def.nodes[0].config["templateVersion"] = json!(2);
    def.nodes
        .iter_mut()
        .find(|node| node.id == "decision")
        .unwrap()
        .config["expression"] = json!("score >= 60");
    assert!(super::super::flow::validate(&def)
        .iter()
        .any(|issue| issue.code == "RETURN_REVIEW"));
}

#[test]
fn cr230_content_contract_requires_nine_nonempty_sections() {
    assert!(parse_content(&merge_output()).is_ok());
    for invalid in [
        "{}",
        "[]",
        "not JSON",
        r#"{"coverage":"complete","sections":[""]}"#,
    ] {
        assert!(parse_content(invalid).is_err());
    }
    let mut value: Value = serde_json::from_str(&merge_output()).unwrap();
    value["sections"][4] = json!(" ");
    assert!(parse_content(&value.to_string()).is_err());
    value["sections"][4] = json!("正文");
    value["unexpected"] = json!(true);
    assert!(parse_content(&value.to_string()).is_err());
}

#[test]
fn cr230_assemble_is_complete_stable_and_failure_honest() {
    let (_conn, mut detail) = setup();
    let report = detail
        .nodes
        .iter()
        .find(|node| stage(node, "report"))
        .unwrap()
        .clone();
    let (body, receipt) = assemble(&detail, &report, "frozen-fixture");
    assert_eq!(body.matches("\n## ").count(), 9);
    assert_eq!(receipt["coverage"], "unavailable");
    assert_eq!(assemble(&detail, &report, "frozen-fixture").0, body);
    for candidate in &mut detail.nodes {
        candidate.status = "succeeded".into();
    }
    detail
        .nodes
        .iter_mut()
        .find(|node| stage(node, "merge"))
        .unwrap()
        .output = Some(merge_output());
    let (body, receipt) = assemble(&detail, &report, "frozen-fixture");
    assert_eq!(receipt["coverage"], "complete");
    assert_eq!(receipt["contentHash"], store::hash(&body));
    let failed = detail
        .nodes
        .iter_mut()
        .find(|node| stage(node, "design"))
        .unwrap();
    failed.status = "succeeded".into();
    failed.output = Some(json!({"kind":"assessment_failure","reason":"供应商失败"}).to_string());
    assert_eq!(
        assemble(&detail, &report, "frozen-fixture").1["coverage"],
        "partial"
    );
}

#[test]
fn cr230_invalid_merge_preserves_evidence_and_interruption() {
    let (_conn, mut detail) = setup();
    let report = detail
        .nodes
        .iter()
        .find(|node| stage(node, "report"))
        .unwrap()
        .clone();
    let design = detail
        .nodes
        .iter_mut()
        .find(|node| stage(node, "design"))
        .unwrap();
    design.output = Some("已得业务流程材料".into());
    design.status = "cancelled".into();
    detail
        .nodes
        .iter_mut()
        .find(|node| stage(node, "merge"))
        .unwrap()
        .output = Some("汇总格式损坏".into());
    let (body, receipt) = assemble(&detail, &report, "frozen-fixture");
    assert!(body.contains("已得业务流程材料") && body.contains("汇总格式损坏"));
    assert_eq!(receipt["coverage"], "unavailable");
}

#[test]
fn cr230_file_roundtrip_idempotence_and_no_overwrite() {
    let root = std::env::temp_dir().join(format!("cr230-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let first = write_report(&root, "run-safe", 1, "完整正文").unwrap();
    assert_eq!(
        std::fs::read_to_string(root.join(&first)).unwrap(),
        "完整正文"
    );
    assert_eq!(
        write_report(&root, "run-safe", 1, "完整正文").unwrap(),
        first
    );
    assert!(write_report(&root, "run-safe", 1, "不得覆盖").is_err());
    let second = write_report(&root, "run-safe", 2, "第二版").unwrap();
    assert_ne!(first, second);
    for run_id in ["../escape", "bad/path", "C:escape", "", "unsafe\\run"] {
        assert!(write_report(&root, run_id, 1, "正文").is_err());
    }
    assert!(write_report(&root, "run-safe", 0, "正文").is_err());
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn cr230_file_failure_preserves_assembled_body() {
    let (_conn, detail) = setup();
    let report = detail
        .nodes
        .iter()
        .find(|node| stage(node, "report"))
        .unwrap();
    let (body, receipt) = assemble(&detail, report, "frozen-fixture");
    let root = std::env::temp_dir().join(format!("cr230-blocked-{}", uuid::Uuid::new_v4()));
    std::fs::write(&root, "占位文件模拟磁盘拒绝").unwrap();
    assert!(write_report(&root, "run-safe", 1, &body).is_err());
    assert_eq!(body.matches("\n## ").count(), 9);
    assert_eq!(receipt["status"], "body_only");
    std::fs::remove_file(root).unwrap();
}

#[test]
fn cr230_score_version_binding_without_pass_threshold() {
    let report = json!({"runId":"run","reportVersion":1,"contentHash":"hash"});
    for total in [0, 1, 30] {
        let score = parse_score(&score_text(&report, total), &report).unwrap();
        assert_eq!(score["total"], total);
        assert!(score.get("verdict").is_none());
    }
    assert!(parse_score(&score_text(&report, 31), &report).is_err());
    let mut text: Value = serde_json::from_str(&score_text(&report, 0)).unwrap();
    text["reportVersion"] = json!(2);
    assert!(parse_score(&text.to_string(), &report).is_err());
    text["reportVersion"] = json!(1);
    text["contentHash"] = json!("other");
    assert!(parse_score(&text.to_string(), &report).is_err());
    assert!(parse_score("供应商不可用", &report).is_err());
}

#[test]
fn cr230_supplement_requires_allowed_paths_progress_and_limit() {
    let mut report = json!({"coverage":"partial","analysisHash":"a","supplementKey":"k","supplementRequests":[{"question":"确认更正规则","paths":["src/register.rs"]}]});
    let snapshots = json!({"__sourceScope":{"paths":["src/register.rs"]}});
    let score = json!({"status":"scored","total":0});
    assert!(can_supplement(&report, 1, &score, &[], &snapshots));
    assert!(can_supplement(&report, 2, &score, &[], &snapshots));
    assert!(!can_supplement(&report, 3, &score, &[], &snapshots));
    assert!(!can_supplement(
        &report,
        1,
        &json!({"status":"not_scored"}),
        &[],
        &snapshots
    ));
    assert!(!can_supplement(&report, 1, &score, &[], &json!({})));
    let (_conn, detail) = setup();
    let mut previous = detail.nodes[0].clone();
    previous.artifact = Some(json!({"report":{"supplementKey":"k","analysisHash":"old"}}));
    assert!(!can_supplement(
        &report,
        2,
        &score,
        &[previous.clone()],
        &snapshots
    ));
    previous.artifact = Some(json!({"report":{"supplementKey":"other","analysisHash":"a"}}));
    assert!(!can_supplement(&report, 2, &score, &[previous], &snapshots));
    report["supplementRequests"][0]["paths"] = json!(["../outside"]);
    assert!(!can_supplement(&report, 1, &score, &[], &snapshots));
    report["supplementRequests"] = json!([]);
    assert!(!can_supplement(&report, 1, &score, &[], &snapshots));
}

#[test]
fn cr230_score_failure_continues_and_stale_score_is_rejected() {
    let (conn, detail) = setup();
    let pid = &detail.summary.project_id;
    let rid = &detail.summary.id;
    let report_node = detail
        .nodes
        .iter()
        .find(|node| stage(node, "report"))
        .unwrap();
    let score_node = detail
        .nodes
        .iter()
        .find(|node| stage(node, "score"))
        .unwrap();
    let (body, receipt) = assemble(&detail, report_node, "frozen-fixture");
    conn.execute("UPDATE orchestration_node_run SET outputText=?1,artifactJson=?2,status='succeeded' WHERE id=?3",params![body,json!({"kind":"assessment_report","report":receipt}).to_string(),report_node.id]).unwrap();
    let current = run::get(&conn, pid, rid).unwrap();
    record_score(
        &conn,
        &current,
        score_node,
        Err("供应商超时".into()),
        &Usage::default(),
    )
    .unwrap();
    let scored = run::node_get(&conn, pid, rid, &score_node.id).unwrap();
    let output: Value = serde_json::from_str(scored.output.as_ref().unwrap()).unwrap();
    assert_eq!(scored.status, "succeeded");
    assert_eq!(output["continue"], true);
    assert_eq!(output["score"]["status"], "not_scored");
    assert_eq!(
        run::node_get(&conn, pid, rid, &report_node.id)
            .unwrap()
            .output,
        Some(body)
    );
    let mut stale = current.clone();
    stale
        .nodes
        .iter_mut()
        .find(|node| stage(node, "report"))
        .unwrap()
        .id = "old-attempt".into();
    assert!(record_score(
        &conn,
        &stale,
        score_node,
        Err("晚到失败".into()),
        &Usage::default()
    )
    .is_err());
}

#[test]
fn cr230_empty_material_capture_keeps_run_input_error_instead_of_blocking() {
    let root = std::env::temp_dir().join(format!("cr230-empty-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let (snapshots, scope, frozen) =
        super::super::actions::capture_inputs(root.to_str().unwrap(), &definition()).unwrap();
    assert!(snapshots["__assessmentInputFailure"].as_str().is_some());
    assert!(scope.is_none() && frozen.is_none());
    let mut legacy = definition();
    legacy.nodes[0].config["templateVersion"] = json!(1);
    assert!(super::super::actions::capture_inputs(root.to_str().unwrap(), &legacy).is_err());
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn cr230_report_exception_never_replaces_archived_body_with_failure_json() {
    let (conn, detail) = setup();
    let node = detail
        .nodes
        .iter()
        .find(|node| stage(node, "report"))
        .unwrap();
    record_report_failure(&conn, &detail, node, "合成发布故障").unwrap();
    let saved = run::node_get(&conn, "p", &detail.summary.id, &node.id).unwrap();
    assert_eq!(saved.status, "succeeded");
    assert_eq!(saved.output.as_ref().unwrap().matches("\n## ").count(), 9);
    assert_eq!(
        saved.artifact.as_ref().unwrap()["report"]["status"],
        "body_only"
    );
    assert!(saved
        .output
        .as_ref()
        .unwrap()
        .starts_with("# 业务流程重大问题评估报告"));
}

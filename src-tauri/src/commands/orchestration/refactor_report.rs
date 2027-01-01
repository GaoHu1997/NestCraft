use super::{files, run, store, types::*, with_conn};
use crate::models::now_ms;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{io::Write, path::Path};
use tauri::Emitter;

static APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

pub(super) fn initialize(app: tauri::AppHandle) {
    let _ = APP.set(app);
}

fn emit_changed(pid: &str, rid: &str) {
    if let Some(app) = APP.get() {
        let _ = app.emit(
            "orchestration-changed",
            json!({"projectId":pid,"runId":rid,"assessmentReportChanged":true}),
        );
    }
}

const HEADINGS: [&str; 9] = [
    "执行摘要",
    "范围、依据与方法",
    "核心业务流程地图",
    "重大业务流程与规则问题",
    "优化方向、备选与风险",
    "推进顺序与业务验收",
    "未核范围、待核实与争议",
    "证据索引与技术附录",
    "版本、补充记录与报告评分",
];
const NUMERALS: [&str; 9] = ["一", "二", "三", "四", "五", "六", "七", "八", "九"];
#[cfg(test)]
#[path = "refactor_report_tests.rs"]
mod tests;
pub(super) const SCORE_CONTRACT: &str = "assessment-report-score-v1";

pub(super) fn applies(definition: &FlowDefinition) -> bool {
    let start = start_config(definition);
    start["templateRef"] == "refactor-assessment"
        && start["templateId"] == "refactor-assessment@2"
        && start["templateVersion"] == 2
}

pub(super) fn stage(node: &NodeRun, name: &str) -> bool {
    node.config["assessmentStage"] == name
}

pub(super) fn supplement_branch(
    def: &FlowDefinition,
    branch: &FlowNode,
    source: &FlowNode,
    edge: &FlowEdge,
) -> bool {
    applies(def)
        && branch.id == "decision"
        && source.id == "score"
        && source.kind == "exec"
        && source.config["assessmentStage"] == "score"
        && source.config["scoreContract"] == SCORE_CONTRACT
        && source.config["nonBlocking"] == true
        && branch.config["expression"] == "continue == true"
        && branch.config["maxReturns"]
            .as_u64()
            .is_some_and(|count| count <= 2)
        && branch.config["onReturnLimit"] == "continue"
        && edge.to == "merge"
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Supplement {
    question: String,
    paths: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Content {
    coverage: String,
    sections: Vec<String>,
    #[serde(default)]
    supplement_requests: Vec<Supplement>,
}

fn safe_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 160
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn parse_content(text: &str) -> Result<Content, String> {
    if text.len() > 4 * 1024 * 1024 {
        return Err("报告内容超过4MiB，原节点输出保留".into());
    }
    let value: Content =
        serde_json::from_str(text).map_err(|_| "汇总不是完整报告内容合同，已保留原输出")?;
    if value.sections.len() != 9
        || value.sections.iter().any(|part| part.trim().is_empty())
        || !matches!(
            value.coverage.as_str(),
            "complete" | "partial" | "unavailable"
        )
        || value.supplement_requests.len() > 20
    {
        return Err("报告章节、覆盖状态或补充清单无效".into());
    }
    Ok(value)
}

fn failed_observation(node: &NodeRun) -> bool {
    matches!(
        node.status.as_str(),
        "failed" | "blocked" | "cancelled" | "skipped"
    ) || node
        .output
        .as_deref()
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
        .is_some_and(|value| {
            value["kind"] == "assessment_failure" || value["kind"] == "non_blocking_observation"
        })
}

pub(super) fn assemble(detail: &RunDetail, node: &NodeRun, baseline: &str) -> (String, Value) {
    let merge = detail
        .nodes
        .iter()
        .find(|candidate| stage(candidate, "merge"));
    let parsed = merge
        .filter(|candidate| candidate.status == "succeeded" && !failed_observation(candidate))
        .and_then(|candidate| candidate.output.as_deref())
        .ok_or_else(|| "尚无有效业务汇总".to_string())
        .and_then(parse_content);
    let failures: Vec<_> = detail
        .nodes
        .iter()
        .filter(|candidate| {
            matches!(
                cfg_str(&candidate.config, "assessmentStage", ""),
                "baseline" | "design" | "defects" | "merge"
            ) && (failed_observation(candidate) || candidate.status != "succeeded")
        })
        .map(|candidate| {
            format!(
                "{}：{}",
                candidate.title,
                candidate.reason.as_deref().unwrap_or("未完成有效核查")
            )
        })
        .collect();
    let valid = parsed.is_ok();
    let mut content = parsed.unwrap_or_else(|reason| Content {
        coverage: if detail.nodes.iter().any(|candidate|matches!(cfg_str(&candidate.config,"assessmentStage",""),"design"|"defects") && candidate.status=="succeeded" && !failed_observation(candidate) && candidate.output.as_deref().is_some_and(|text|!text.trim().is_empty())) {"partial"}else{"unavailable"}.into(),
        sections: vec![
            format!("本次未形成有效综合业务结论：{reason}。已得材料与失败原因保留在本报告，不以空问题清单表示全范围无问题。报告不受评分服务或AI验收限制。"),
            format!("授权运行：{}；材料基线：{baseline}。仅根据本次已归档材料整理，未完成的业务规则和源码核查不得宣称已覆盖。",detail.summary.id),
            "当前不足以确认完整的业务流程地图。待补：业务目标、参与角色、各阶段输入输出、完成定义、职责交接、确认／更正／对账与异常恢复路径。不得用技术调用图冒充已确认业务流程。".into(),
            "当前未形成可证实的重大业务问题清单；这不等于没有问题。已得原始分析见附录，需按业务场景、预期依据、实际表现、影响、流程根因和反证逐项复核。同根因合并，局部代码问题只作为业务问题证据。".into(),
            "优先补齐已授权的业务规则与可读材料，再确认流程级优化方向。备选为保留当前流程并补证或经业务确认后定向改造；证据不足时贸然重写有规则误判与职责迁移风险。本报告不授权修改项目。".into(),
            "推进顺序：补齐范围与规则 → 核实流程及例外 → 检查反证 → 业务责任人确认优先级 → 制定可观察的业务验收。验收应覆盖正常完成、更正、重试、部分成功与中断恢复，不用报告分数代替业务验收。".into(),
            "未核范围为所有尚无充分依据的流程、规则与外部交接；没有将未知规则当作正确实现。节点异常与未完成项见本节限制，争议需责任人确认。".into(),
            "以下摘录是本运行已归档的原节点材料，不代表已证实发现。完整原文可在对应节点尝试查看；技术细节仅为流程问题的候选支撑，不独立充当重大业务问题。".into(),
            "本版本保存当前可得结果；后续补充必须另存完整版本，旧版不覆盖。评分独立绑定本版正文指纹，无有效评分时明确未评分，不补0分，也不因未通过扣留本报告。".into(),
        ],
        supplement_requests: vec![],
    });
    if !failures.is_empty() && content.coverage == "complete" {
        content.coverage = "partial".into();
    }
    content.sections[6].push_str(&format!(
        "\n\n节点限制：{}",
        if failures.is_empty() {
            "未记录节点失败；不代表材料或结论已验收。".into()
        } else {
            failures.join("\n")
        }
    ));
    if !valid {
        for source in detail.nodes.iter().filter(|candidate| {
            matches!(
                cfg_str(&candidate.config, "assessmentStage", ""),
                "baseline" | "design" | "defects" | "merge"
            )
        }) {
            if let Some(output) = source
                .output
                .as_deref()
                .filter(|text| !text.trim().is_empty())
            {
                let excerpt: String = output.chars().take(120_000).collect();
                content.sections[7].push_str(&format!("\n\n### 原节点材料：{}（仅原始材料，不视为已证实结论）\n\n{}\n\n完整原文位于节点尝试 {}；本报告附录最多摘录120000字符。", source.title, excerpt, source.id));
            }
        }
    }
    let supplement_key =
        store::hash(serde_json::to_vec(&content.supplement_requests).unwrap_or_default());
    let version = node.attempt.max(1);
    let generated_at = node.started_at.unwrap_or(detail.summary.created_at);
    let analysis_hash = store::hash(serde_json::to_vec(&content.sections).unwrap_or_default());
    let mut body = format!("# 业务流程重大问题评估报告\n\n项目：{}\n\n运行：{} · 报告版本：v{} · 生成时间（Unix毫秒）：{}\n\n材料基线：{}\n\n覆盖状态：{}。报告结构完整不等于分析全范围完成；评分独立绑定版本，不控制报告可见。\n", detail.summary.name, detail.summary.id, version, generated_at, baseline, content.coverage);
    for (index, section) in content.sections.iter().enumerate() {
        body.push_str(&format!(
            "\n## {}、{}\n\n{}\n",
            NUMERALS[index], HEADINGS[index], section
        ));
    }
    let receipt = json!({"runId":detail.summary.id,"nodeRunId":node.id,"attempt":node.attempt,"reportVersion":version,"sourceBaselineId":baseline,"contentHash":store::hash(&body),"analysisHash":analysis_hash,"coverage":content.coverage,"supplementRequests":content.supplement_requests,"supplementKey":supplement_key,"generatedAt":generated_at,"status":"body_only","scoreStatus":"pending"});
    (body, receipt)
}

pub(super) fn write_report(
    root: &Path,
    run_id: &str,
    version: i64,
    body: &str,
) -> Result<String, String> {
    if !safe_id(run_id) || version < 1 {
        return Err("报告身份无效".into());
    }
    let relative = format!("reports/refactor-assessment/{run_id}/v{version}");
    let directory = files::ensure_directory(root, Path::new(&relative))?;
    let name = "业务流程重大问题评估报告.md";
    let location = format!("{relative}/{name}");
    let target = directory.join(name);
    if target.exists() {
        let checked = files::checked_path(
            &std::fs::canonicalize(root).map_err(|_| "受管根不可读")?,
            &location,
        )?;
        let existing = std::fs::read(&checked).map_err(|_| "已有报告无法回读")?;
        if existing != body.as_bytes() {
            return Err("同版本报告已存在且内容不同，禁止覆盖原件".into());
        }
        return Ok(location);
    }
    let temporary = directory.join(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut writer = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .map_err(|_| "报告临时文件创建失败")?;
        writer
            .write_all(body.as_bytes())
            .and_then(|_| writer.sync_all())
            .map_err(|_| "报告写入未完成")?;
        drop(writer);
        match std::fs::hard_link(&temporary, &target) {
            Ok(()) => {}
            Err(_) if target.exists() => {}
            Err(_) => return Err("报告原子发布失败，正文仍保留".into()),
        }
        let checked = files::checked_path(
            &std::fs::canonicalize(root).map_err(|_| "受管根不可读")?,
            &location,
        )?;
        if std::fs::read(checked).map_err(|_| "报告回读失败")? != body.as_bytes() {
            return Err("报告回读不一致，禁止标记已生成".into());
        }
        Ok(location)
    })();
    let _ = std::fs::remove_file(&temporary);
    result
}

pub(super) fn publish(
    pid: &str,
    rid: &str,
    requested: Option<&str>,
    retry: bool,
) -> Result<NodeRun, String> {
    let node = with_conn(|conn| {
        store::run_access(conn, pid, rid)?;
        let detail = run::get(conn, pid, rid)?;
        if !applies(&detail.definition) {
            return Err("本运行不是业务流程报告新版".into());
        }
        if requested.is_none()
            && (!matches!(
                detail.summary.status.as_str(),
                "succeeded" | "partial" | "failed" | "cancelled"
            ) || detail
                .nodes
                .iter()
                .any(|node| super::runtime::active(&node.id)))
        {
            return Err("运行状态已变化，延后报告结算".into());
        }
        let node = detail
            .nodes
            .iter()
            .chain(&detail.history)
            .find(|candidate| {
                stage(candidate, "report") && requested.is_none_or(|id| candidate.id == id)
            })
            .cloned()
            .ok_or("报告节点尝试不存在")?;
        let baseline: Option<String> = conn.query_row("SELECT json_extract(inputSnapshotsJson,'$.__sourceScope.snapshotId') FROM orchestration_run WHERE projectId=?1 AND id=?2",params![pid,rid],|row|row.get(0)).map_err(|error|error.to_string())?;
        if node.artifact.as_ref().is_some_and(|artifact| {
            artifact.get("report").is_some()
                && (!super::designer_host_io::is_host_output(&node)
                    || artifact["io"]["projectionHash"].as_str().is_some())
        }) {
            return Ok(node);
        }
        if retry {
            return Err("没有可重试保存的报告正文".into());
        }
        if requested.is_some() && !detail.nodes.iter().any(|candidate| candidate.id == node.id) {
            return Err("历史报告不得重新组装".into());
        }
        let (body, receipt) = assemble(
            &detail,
            &node,
            &baseline.unwrap_or_else(|| "未提供有效冻结基线".into()),
        );
        let mut artifact = node.artifact.clone().unwrap_or_else(|| json!({}));
        artifact["kind"] = json!("assessment_report");
        artifact["report"] = receipt;
        conn.execute("UPDATE orchestration_node_run SET outputText=?1,artifactJson=?2,updatedAt=?3 WHERE projectId=?4 AND runId=?5 AND id=?6 AND attempt=?7",params![body,artifact.to_string(),now_ms(),pid,rid,node.id,node.attempt]).map_err(|error|error.to_string())?;
        run::node_get(conn, pid, rid, &node.id)
    })?;
    let existing = node
        .artifact
        .as_ref()
        .and_then(|artifact| artifact.get("report"));
    let body = node.output.clone().ok_or("没有可保存的报告正文")?;
    let mut receipt = existing.cloned().ok_or("没有匹配的报告回执")?;
    if receipt["runId"] != rid
        || receipt["nodeRunId"] != node.id
        || receipt["attempt"] != node.attempt
        || receipt["reportVersion"] != node.attempt
        || receipt["contentHash"] != store::hash(&body)
    {
        return Err("报告身份或正文指纹不匹配".into());
    }
    let saved = crate::db::data_dir()
        .and_then(|base| files::ensure_directory(&base, Path::new("orchestration-results")))
        .and_then(|root| write_report(&root, rid, node.attempt, &body));
    match saved {
        Ok(location) => {
            receipt["status"] = json!("generated");
            receipt["relativePath"] = json!(location);
            receipt["readBack"] = json!(true);
            receipt["error"] = Value::Null;
        }
        Err(error) => {
            receipt["status"] = json!("body_only");
            receipt["relativePath"] = Value::Null;
            receipt["readBack"] = json!(false);
            receipt["error"] = json!(error);
        }
    }
    let saved = with_conn(|conn| {
        store::run_access(conn, pid, rid)?;
        let current = run::node_get(conn, pid, rid, &node.id)?;
        if current.attempt != node.attempt || current.output != node.output {
            return Err("报告尝试已变化，请重新读取".into());
        }
        if current
            .artifact
            .as_ref()
            .and_then(|artifact| artifact.get("report"))
            .is_some_and(|report| report["status"] == "generated")
            && receipt["status"] != "generated"
        {
            return Ok(current);
        }
        let mut artifact = current.artifact.clone().unwrap_or_else(|| json!({}));
        artifact["kind"] = json!("assessment_report");
        artifact["report"] = receipt.clone();
        if super::designer_host_io::is_host_output(&current) {
            let project_root = super::files::root(&store::project(conn, pid, None)?)?;
            let host = super::designer_host_io::source_projection(&project_root, &artifact);
            artifact["io"] = super::designer_host_io::publish_envelope(
                &project_root,
                rid,
                &current,
                &body,
                json!({"kind":"assessment_report","report":receipt,"host":host}),
            )?;
        }
        conn.execute("UPDATE orchestration_node_run SET outputText=?1,artifactJson=?2,updatedAt=?3 WHERE projectId=?4 AND runId=?5 AND id=?6 AND attempt=?7",params![body,artifact.to_string(),now_ms(),pid,rid,node.id,node.attempt]).map_err(|error|error.to_string())?;
        let latest = run::get(conn, pid, rid)?;
        if latest.nodes.iter().any(|candidate| candidate.id == node.id)
            && !terminal(&current.status)
        {
            run::update_node(
                conn,
                pid,
                rid,
                &node.id,
                "succeeded",
                Some(if receipt["status"] == "generated" {
                    "完整报告已保存；评分不影响交付"
                } else {
                    "文件未生成，完整正文已保留，可重试保存"
                }),
                None,
                None,
            )?;
        }
        store::event(
            conn,
            pid,
            None,
            Some(rid),
            Some(&node.id),
            "assessment_report_published",
            receipt,
        )?;
        run::node_get(conn, pid, rid, &node.id)
    });
    emit_changed(pid, rid);
    saved
}

pub(super) fn schedule_settlement(pid: &str, rid: &str) {
    let pid = pid.to_owned();
    let rid = rid.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let eligible = with_conn(|conn| {
            let detail = run::get(conn, &pid, &rid)?;
            Ok(applies(&detail.definition)
                && matches!(
                    detail.summary.status.as_str(),
                    "succeeded" | "partial" | "failed" | "cancelled"
                )
                && detail
                    .nodes
                    .iter()
                    .all(|node| !super::runtime::active(&node.id)))
        })
        .unwrap_or(false);
        if eligible {
            let result = publish(&pid, &rid, None, false);
            let _ = with_conn(|conn| match result {
                Ok(report_node) => {
                    let current = run::get(conn, &pid, &rid)?;
                    if !current
                        .nodes
                        .iter()
                        .any(|node| stage(node, "report") && node.id == report_node.id)
                        || !matches!(
                            current.summary.status.as_str(),
                            "succeeded" | "partial" | "failed" | "cancelled"
                        )
                    {
                        return Ok(());
                    }
                    if let Some(score_node) = current.nodes.iter().find(|node| {
                        stage(node, "score")
                            && terminal(&node.status)
                            && node.artifact.as_ref().is_none_or(|artifact| {
                                artifact["kind"] != "assessment_report_score"
                                    || (super::designer_host_io::is_host_output(node)
                                        && artifact["io"]["projectionHash"].as_str().is_none())
                            })
                    }) {
                        let report = report_node
                            .artifact
                            .as_ref()
                            .and_then(|artifact| artifact.get("report"))
                            .ok_or("缺少报告回执")?;
                        let existing_score = score_node
                            .artifact
                            .as_ref()
                            .filter(|artifact| {
                                artifact["kind"] == "assessment_report_score"
                                    && artifact.get("score").is_some()
                            })
                            .cloned();
                        let (output, mut artifact) = if let Some(artifact) = existing_score {
                            let output = score_node
                                .output
                                .as_deref()
                                .and_then(|text| serde_json::from_str::<Value>(text).ok())
                                .filter(|value| value.get("continue").is_some())
                                .unwrap_or_else(|| {
                                    json!({
                                        "kind":"assessment_report_score",
                                        "score":artifact["score"],
                                        "continue":true,
                                        "supplementRequests":[]
                                    })
                                });
                            (output, artifact)
                        } else {
                            let score = json!({"status":"not_scored","reason":"运行已结束／中断，未取得有效评分；报告保留","runId":rid,"reportVersion":report["reportVersion"],"contentHash":report["contentHash"]});
                            let output = json!({"kind":"assessment_report_score","score":score,"continue":true,"supplementRequests":[]});
                            let artifact = json!({"kind":"assessment_report_score","reportNodeRunId":report_node.id,"score":score});
                            (output, artifact)
                        };
                        attach_score_projection(
                            conn,
                            &pid,
                            &rid,
                            score_node,
                            &output,
                            &mut artifact,
                        )?;
                        conn.execute("UPDATE orchestration_node_run SET artifactJson=?1,updatedAt=?2 WHERE projectId=?3 AND runId=?4 AND id=?5",params![artifact.to_string(),now_ms(),pid,rid,score_node.id]).map_err(|error|error.to_string())?;
                    }
                    Ok(())
                }
                Err(reason) => store::event(
                    conn,
                    &pid,
                    None,
                    Some(&rid),
                    None,
                    "assessment_report_settlement_failed",
                    json!({"reason":reason}),
                ),
            });
            emit_changed(&pid, &rid);
        }
    });
}

pub(super) fn record_report_failure(
    conn: &Connection,
    detail: &RunDetail,
    node: &NodeRun,
    error: &str,
) -> Result<(), String> {
    let current = run::get(conn, &detail.summary.project_id, &detail.summary.id)?;
    let Some(node) = current
        .nodes
        .iter()
        .find(|candidate| candidate.id == node.id)
    else {
        return Ok(());
    };
    if terminal(&node.status) {
        return Ok(());
    }
    let (body, mut receipt) = if let Some(report) = node
        .artifact
        .as_ref()
        .and_then(|artifact| artifact.get("report"))
        .filter(|report| report["contentHash"] == store::hash(node.output.as_deref().unwrap_or("")))
    {
        (node.output.clone().unwrap_or_default(), report.clone())
    } else {
        let snapshots = run::input_snapshots(conn, &current)?;
        assemble(
            &current,
            node,
            snapshots["__sourceScope"]["snapshotId"]
                .as_str()
                .unwrap_or("未提供有效冻结基线"),
        )
    };
    receipt["error"] = json!(error);
    let artifact = json!({"kind":"assessment_report","report":receipt});
    conn.execute("UPDATE orchestration_node_run SET outputText=?1,artifactJson=?2,updatedAt=?3 WHERE id=?4 AND projectId=?5 AND runId=?6",params![body,artifact.to_string(),now_ms(),node.id,current.summary.project_id,current.summary.id]).map_err(|error|error.to_string())?;
    run::update_node(
        conn,
        &current.summary.project_id,
        &current.summary.id,
        &node.id,
        "succeeded",
        Some("报告发布异常，完整正文保留，可重试保存"),
        None,
        None,
    )
    .map(|_| ())
}

pub(super) fn load(pid: &str, rid: &str, node_id: &str) -> Result<NodeRun, String> {
    let node = with_conn(|conn| {
        store::run_access(conn, pid, rid)?;
        if !applies(&run::get(conn, pid, rid)?.definition) {
            return Err("本运行不是业务流程报告新版".into());
        }
        run::node_get(conn, pid, rid, node_id)
    })?;
    let report = node
        .artifact
        .as_ref()
        .and_then(|artifact| artifact.get("report"))
        .ok_or("报告回执不存在")?;
    let body = node.output.as_deref().ok_or("报告正文不存在")?;
    if !stage(&node, "report")
        || report["runId"] != rid
        || report["nodeRunId"] != node.id
        || report["attempt"] != node.attempt
        || report["contentHash"] != store::hash(body)
    {
        return Err("报告绑定不一致".into());
    }
    if report["status"] == "generated" {
        let root =
            files::ensure_directory(&crate::db::data_dir()?, Path::new("orchestration-results"))?;
        let expected = format!(
            "reports/refactor-assessment/{rid}/v{}/业务流程重大问题评估报告.md",
            node.attempt
        );
        if !safe_id(rid) || report["relativePath"] != expected {
            return Err("报告实际位置不匹配".into());
        }
        let checked = files::checked_path(
            &std::fs::canonicalize(root).map_err(|_| "受管根不可读")?,
            &expected,
        )?;
        if std::fs::read(checked).map_err(|_| "报告文件读取失败，归档正文仍保留")?
            != body.as_bytes()
        {
            return Err("报告文件已变化，归档正文仍保留".into());
        }
    }
    Ok(node)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Dimensions {
    business: u64,
    impact: u64,
    evidence: u64,
    actionability: u64,
    structure: u64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Score {
    run_id: String,
    report_version: i64,
    content_hash: String,
    dimensions: Dimensions,
    summary: String,
    suggestions: Vec<String>,
}

pub(super) fn parse_score(text: &str, report: &Value) -> Result<Value, String> {
    let score: Score = serde_json::from_str(text).map_err(|_| "评分格式无效，报告保留")?;
    let values = [
        score.dimensions.business,
        score.dimensions.impact,
        score.dimensions.evidence,
        score.dimensions.actionability,
        score.dimensions.structure,
    ];
    if score.run_id != report["runId"].as_str().unwrap_or("")
        || Some(score.report_version) != report["reportVersion"].as_i64()
        || score.content_hash != report["contentHash"].as_str().unwrap_or("")
        || values
            .iter()
            .zip([30, 25, 20, 15, 10])
            .any(|(value, maximum)| *value > maximum)
        || score.summary.trim().is_empty()
        || score.summary.chars().count() > 2000
        || score.suggestions.len() > 20
        || score
            .suggestions
            .iter()
            .any(|text| text.trim().is_empty() || text.chars().count() > 2000)
    {
        return Err("评分身份、分项或说明无效，报告保留".into());
    }
    Ok(
        json!({"status":"scored","runId":score.run_id,"reportVersion":score.report_version,"contentHash":score.content_hash,"total":values.iter().sum::<u64>(),"dimensions":{"business":values[0],"impact":values[1],"evidence":values[2],"actionability":values[3],"structure":values[4]},"summary":score.summary,"suggestions":score.suggestions}),
    )
}

pub(super) fn record_score(
    conn: &Connection,
    detail: &RunDetail,
    node: &NodeRun,
    result: Result<Value, String>,
    usage: &Usage,
) -> Result<(), String> {
    let current = run::get(conn, &detail.summary.project_id, &detail.summary.id)?;
    let report_node = current
        .nodes
        .iter()
        .find(|candidate| stage(candidate, "report"))
        .ok_or("报告节点不存在")?;
    if !current
        .nodes
        .iter()
        .any(|candidate| candidate.id == node.id)
        || !detail
            .nodes
            .iter()
            .any(|candidate| stage(candidate, "report") && candidate.id == report_node.id)
    {
        return Err("评分尝试已被新版本替代".into());
    }
    let report = report_node
        .artifact
        .as_ref()
        .and_then(|artifact| artifact.get("report"))
        .ok_or("报告尚未交付")?;
    let score=result.unwrap_or_else(|reason|json!({"status":"not_scored","reason":reason,"runId":current.summary.id,"reportVersion":report["reportVersion"],"contentHash":report["contentHash"]}));
    if score["runId"] != current.summary.id
        || score["reportVersion"] != report["reportVersion"]
        || score["contentHash"] != report["contentHash"]
    {
        return Err("评分报告已变化".into());
    }
    let requests = report["supplementRequests"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let snapshots = run::input_snapshots(conn, &current)?;
    let can_supplement = can_supplement(
        report,
        report_node.attempt,
        &score,
        &current.history,
        &snapshots,
    );
    let output = json!({"kind":"assessment_report_score","score":score,"continue":!can_supplement,"supplementRequests":requests});
    let mut artifact = json!({
        "kind":"assessment_report_score",
        "reportNodeRunId":report_node.id,
        "score":score,
        "continue":output["continue"],
        "supplementRequests":output["supplementRequests"],
        "model":node.config["model"],
        "providerId":node.config["providerId"]
    });
    attach_score_projection(
        conn,
        &current.summary.project_id,
        &current.summary.id,
        node,
        &output,
        &mut artifact,
    )?;
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    // 终态节点不可再修改。评分正文和 usage 必须先写入非终态尝试，再把同一尝试
    // 原子切换为 succeeded；反序会让刚写入的终态拒绝随后的 artifact 更新。
    let artifact_changed = tx
        .execute(
            "UPDATE orchestration_node_run SET artifactJson=?1,usageJson=?2
             WHERE id=?3 AND projectId=?4 AND runId=?5
               AND status NOT IN ('succeeded','failed','cancelled','skipped','blocked')",
            params![
                artifact.to_string(),
                serde_json::to_string(usage).map_err(|error| error.to_string())?,
                node.id,
                current.summary.project_id,
                current.summary.id
            ],
        )
        .map_err(|error| error.to_string())?;
    if artifact_changed != 1 {
        return Err("评分尝试已结束或被新版本替代".into());
    }
    if !run::update_node(
        &tx,
        &current.summary.project_id,
        &current.summary.id,
        &node.id,
        "succeeded",
        Some(if score["status"] == "scored" {
            "报告评分已记录，不影响交付"
        } else {
            "报告未评分，完整报告保留"
        }),
        None,
        Some(&output.to_string()),
    )? {
        return Err("评分尝试已结束或被新版本替代".into());
    }
    tx.commit().map_err(|error| error.to_string())
}

fn attach_score_projection(
    conn: &Connection,
    pid: &str,
    rid: &str,
    node: &NodeRun,
    output: &Value,
    artifact: &mut Value,
) -> Result<(), String> {
    if !super::designer_host_io::is_host_output(node) {
        return Ok(());
    }
    let root = files::root(&store::project(conn, pid, None)?)?;
    let host = super::designer_host_io::source_projection(&root, artifact);
    artifact["io"] = super::designer_host_io::publish(
        &root,
        rid,
        node,
        &output.to_string(),
        json!({
            "kind":"assessment_report_score",
            "score":artifact["score"],
            "continue":output["continue"],
            "host":host
        }),
    )?;
    Ok(())
}

fn can_supplement(
    report: &Value,
    attempt: i64,
    score: &Value,
    history: &[NodeRun],
    snapshots: &Value,
) -> bool {
    let Some(requests) = report["supplementRequests"]
        .as_array()
        .filter(|requests| !requests.is_empty())
    else {
        return false;
    };
    let Some(paths) = snapshots["__sourceScope"]["paths"].as_array() else {
        return false;
    };
    let previous = history
        .iter()
        .filter_map(|node| node.artifact.as_ref()?.get("report"))
        .any(|previous| {
            previous["supplementKey"] == report["supplementKey"]
                || previous["analysisHash"] == report["analysisHash"]
        });
    score["status"] == "scored"
        && attempt < 3
        && !previous
        && report["coverage"] != "unavailable"
        && report["analysisHash"]
            .as_str()
            .is_some_and(|text| !text.is_empty())
        && requests.iter().all(|request| {
            request["question"]
                .as_str()
                .is_some_and(|text| !text.trim().is_empty() && text.chars().count() <= 2000)
                && request["paths"].as_array().is_some_and(|requested| {
                    !requested.is_empty()
                        && requested.len() <= 20
                        && requested.iter().all(|path| {
                            path.as_str().is_some_and(|path| {
                                !path.is_empty()
                                    && !path.contains(':')
                                    && Path::new(path)
                                        .components()
                                        .all(|part| matches!(part, std::path::Component::Normal(_)))
                            }) && paths.contains(path)
                        })
                })
        })
}

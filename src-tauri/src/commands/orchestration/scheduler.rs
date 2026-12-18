//! M1 应用存活期间每秒检查；时间游标与创建/丢弃记录同事务。
use super::{cron, flow, run, runtime, scope, store, types::*, with_conn};
use crate::models::now_ms;
use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    OnceLock,
};
use tauri::Emitter;
static STARTED: OnceLock<AtomicBool> = OnceLock::new();
static WAKE: OnceLock<tokio::sync::Notify> = OnceLock::new();

pub fn notify() {
    WAKE.get_or_init(tokio::sync::Notify::new).notify_one();
}

pub fn set_enabled(
    conn: &Connection,
    pid: &str,
    id: &str,
    enabled: bool,
) -> Result<FlowDetail, String> {
    let transaction = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let detail = set_enabled_inner(&transaction, pid, id, enabled)?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(detail)
}

pub(crate) fn set_enabled_inner(
    conn: &Connection,
    pid: &str,
    id: &str,
    enabled: bool,
) -> Result<FlowDetail, String> {
    let flow = flow::get(conn, pid, id)?;
    let next = if enabled {
        let def = flow.published_definition.as_ref().ok_or("请先发布流程")?;
        if flow.published_plan_hash.as_ref() != Some(&flow.draft_plan_hash) {
            return Err("REVISION_CONFLICT：草稿已修改，请启用当前草稿的定时计划".into());
        }
        let version = flow
            .summary
            .published_version_id
            .as_deref()
            .ok_or("发布版本缺失")?;
        store::version_access(conn, pid, version)?;
        require_source_binding(conn, pid, version, def)?;
        runtime::preflight_current(conn, pid, def)?;
        let config = start_config(def);
        if cfg_str(&config, "trigger", "manual") != "cron" {
            return Err("config_missing：手动流程没有定时计划".into());
        }
        Some(cron::next_required_for_config(&config, now_ms())?)
    } else {
        None
    };
    conn.execute("UPDATE orchestration_flow SET enabled=?1,nextPlannedAt=CASE WHEN ?1=1 THEN ?2 ELSE nextPlannedAt END,updatedAt=?3 WHERE id=?4 AND projectId=?5",params![enabled,next,now_ms(),id,pid]).map_err(|e|e.to_string())?;
    store::event(
        conn,
        pid,
        Some(id),
        None,
        None,
        if enabled {
            "schedule_resumed"
        } else {
            "schedule_paused"
        },
        json!({"nextPlannedAt":next,"mode":"application-only","versionId":flow.summary.published_version_id,"timezone":start_config(flow.published_definition.as_ref().unwrap_or(&flow.definition))["timezone"]}),
    )?;
    flow::get(conn, pid, id)
}

fn require_source_binding(
    conn: &Connection,
    project_id: &str,
    version_id: &str,
    definition: &FlowDefinition,
) -> Result<(), String> {
    if !definition.uses_project_source() {
        return Ok(());
    }
    let bound: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM orchestration_version_access
             WHERE projectId=?1 AND versionId=?2 AND sourcePathsHash IS NOT NULL)",
            params![project_id, version_id],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if !bound {
        return Err("SOURCE_SCOPE_REQUIRED：请从当前任务重新启用定时，保存本次源码范围".into());
    }
    Ok(())
}

pub fn start(app: tauri::AppHandle) {
    if STARTED
        .get_or_init(|| AtomicBool::new(false))
        .swap(true, Ordering::SeqCst)
    {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let _ = with_conn(recover);
        let wake = WAKE.get_or_init(tokio::sync::Notify::new);
        let mut first = true;
        loop {
            let _ = tick(&app, first);
            first = false;
            tokio::select! {
                _ = tokio::time::sleep(std::time::Duration::from_secs(1)) => {},
                _ = wake.notified() => {},
            }
        }
    });
}
pub fn recover(conn: &Connection) -> Result<(), String> {
    pause_unplanned_schedules(conn)?;
    let mut q = conn
        .prepare(
            "SELECT id,projectId FROM orchestration_run WHERE status IN ('running','waiting_human','stopping')",
        )
        .map_err(|e| e.to_string())?;
    let rows = q
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    drop(q);
    for (id, pid) in rows {
        let detail = run::get(conn, &pid, &id)?;
        for node in &detail.nodes {
            // 评审可在取得首个并发槽前保持ready，但已冻结pendingCalls；重启后
            // 不能让该协议永久等待不存在的回报，也不能静默重发冻结调用。
            let review_waiting_for_slot = node.kind == "review"
                && node.status == "ready"
                && super::review::get(conn, &pid, &node.id)?
                    .is_some_and(|session| !session.pending_calls.is_empty());
            if node.status == "running" || review_waiting_for_slot {
                if node.kind == "review" {
                    review_cancel(conn, &pid, &node.id)?;
                }
                // 只终止本编排节点拥有的账本调用；原attempt与事件继续保留。
                let mut tasks=conn.prepare("SELECT id,revision,fencingToken,status FROM execution_task WHERE projectId=?1 AND storyId LIKE ?2").map_err(|e|e.to_string())?;
                let prefix = format!("flow:{}:{}:%", id, node.id);
                let active = tasks
                    .query_map(params![pid, prefix], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, i64>(1)?,
                            r.get::<_, i64>(2)?,
                            r.get::<_, String>(3)?,
                        ))
                    })
                    .map_err(|e| e.to_string())?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| e.to_string())?;
                drop(tasks);
                for (task, revision, fence, status) in active {
                    if !crate::commands::execution::is_terminal(&status) {
                        let _ = crate::commands::execution::transition_task(
                            conn,
                            &pid,
                            &task,
                            revision,
                            fence,
                            "failed",
                            Some("应用中断，未自动重复外部调用"),
                        );
                    }
                }
                if node.node_id == "r11_accept"
                    && cfg_str(&node.config, "reverseOutput", "") == run::ACCEPTANCE_PORT
                {
                    let _ = run::mark_acceptance_attempt_failed(
                        conn,
                        &pid,
                        &id,
                        &node.id,
                        "应用中断，验收轮次保留并可按当前轮重试一次",
                    );
                }
                if node.kind == "review" {
                    let _ = run::interrupt_review_partitions(conn, &pid, &id, &node.id);
                }
                run::update_node(
                    conn,
                    &pid,
                    &id,
                    &node.id,
                    "failed",
                    Some("应用中断，已保留原尝试；请检查产物后显式重跑"),
                    Some("exec_failed"),
                    None,
                )?;
            }
        }
        if detail.summary.status == "stopping" {
            run::settle_stopping(conn, &pid, &id)?;
        } else {
            run::advance(conn, &pid, &id)?;
        }
    }
    Ok(())
}

/// 旧版可能把不存在下一次日期的规则保存成 enabled=1、nextPlannedAt=NULL。
/// 这类记录不会进入到期查询，恢复时明确暂停，不能伪装已启用或自动补跑。
fn pause_unplanned_schedules(conn: &Connection) -> Result<(), String> {
    let transaction = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let rows = {
        let mut query = transaction
            .prepare("SELECT projectId,id FROM orchestration_flow WHERE enabled=1 AND nextPlannedAt IS NULL")
            .map_err(|error| error.to_string())?;
        let rows = query
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?;
        rows
    };
    for (project_id, flow_id) in rows {
        transaction
            .execute(
                "UPDATE orchestration_flow SET enabled=0,updatedAt=?1
             WHERE projectId=?2 AND id=?3 AND enabled=1 AND nextPlannedAt IS NULL",
                params![now_ms(), project_id, flow_id],
            )
            .map_err(|error| error.to_string())?;
        store::event(
            &transaction,
            &project_id,
            Some(&flow_id),
            None,
            None,
            "schedule_error",
            json!({"reason":"SCHEDULE_NO_OCCURRENCE：定时缺少下一次有效计划，已暂停；请调整规则后重新启用", "nextStep":"检查定时规则后重新启用", "recovered":true}),
        )?;
    }
    transaction.commit().map_err(|error| error.to_string())
}

fn review_cancel(conn: &Connection, pid: &str, node_id: &str) -> Result<(), String> {
    super::review::cancel(conn, pid, node_id, now_ms())
}
pub fn scheduled(
    conn: &Connection,
    pid: &str,
    id: &str,
    version: &str,
    planned: i64,
    now: i64,
    restarting: bool,
    snapshots: Result<Value, String>,
) -> Result<Option<String>, String> {
    scheduled_inner(
        conn, pid, id, version, planned, now, restarting, snapshots, None,
    )
    .map(|(run_id, _)| run_id)
}

fn scheduled_inner(
    conn: &Connection,
    pid: &str,
    id: &str,
    version: &str,
    planned: i64,
    now: i64,
    restarting: bool,
    snapshots: Result<Value, String>,
    frozen_snapshot_id: Option<&str>,
) -> Result<(Option<String>, bool), String> {
    let flow = flow::get(conn, pid, id)?;
    if !flow.summary.enabled || flow.summary.published_version_id.as_deref() != Some(version) {
        return Ok((None, false));
    }
    let cursor: Option<i64> = conn
        .query_row(
            "SELECT nextPlannedAt FROM orchestration_flow WHERE id=?1 AND projectId=?2",
            params![id, pid],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if cursor != Some(planned) || planned > now {
        return Ok((None, false));
    }
    store::version_access(conn, pid, version)?;
    let def = flow.published_definition.as_ref().ok_or("发布版本缺失")?;
    require_source_binding(conn, pid, version, def)?;
    let config = start_config(def);
    if cfg_str(&config, "trigger", "manual") != "cron" {
        return Err("config_missing：当前冻结版本没有定时计划".into());
    }
    let next = cron::next_required_for_config(&config, now)?;
    let missed = restarting || now - planned >= 60_000;
    let catch_up = missed && cfg_str(&config, "catchUp", "skip") == "once";
    let mut tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let changed=tx.execute("UPDATE orchestration_flow SET lastPlannedAt=?1,nextPlannedAt=?2,updatedAt=?3 WHERE id=?4 AND projectId=?5 AND nextPlannedAt=?1 AND enabled=1 AND publishedVersionId=?6",params![planned,next,now,id,pid,version]).map_err(|e|e.to_string())?;
    if changed != 1 {
        return Ok((None, false));
    }
    let result = if missed && !catch_up {
        store::event(
            &tx,
            pid,
            Some(id),
            None,
            None,
            "schedule_missed",
            json!({"plannedAt":planned,"actualAt":now,"policy":"skip","reason":"错过的计划已跳过"}),
        )?;
        None
    } else {
        let checked = snapshots.and_then(|snap| {
            crate::commands::requirement_orchestration::verify_definition_scope(&tx, pid, id, def)?;
            runtime::preflight_current(&tx, pid, def).map(|_| snap)
        });
        let created = match checked {
            Ok(snapshot) => {
                let savepoint = tx.savepoint().map_err(|error| error.to_string())?;
                let result = run::create_inner(
                    &savepoint,
                    pid,
                    id,
                    if catch_up { "catchup" } else { "cron" },
                    Some(planned),
                    snapshot,
                );
                match &result {
                    Ok(_) => savepoint.commit().map_err(|error| error.to_string())?,
                    Err(error) if error.starts_with("RUN_DROPPED") => {
                        savepoint.commit().map_err(|error| error.to_string())?;
                    }
                    Err(_) => savepoint.finish().map_err(|error| error.to_string())?,
                }
                result
            }
            Err(error) => Err(error),
        };
        match created {
            Ok(id) => Some(id),
            Err(error) => {
                store::event(
                    &tx,
                    pid,
                    Some(id),
                    None,
                    None,
                    "schedule_rejected",
                    json!({"plannedAt":planned,"actualAt":now,"reason":error}),
                )?;
                None
            }
        }
    };
    let references_frozen = if let (Some(run_id), Some(snapshot_id)) = (&result, frozen_snapshot_id)
    {
        let saved: Option<String> = tx
            .query_row(
                "SELECT json_extract(inputSnapshotsJson,'$.__sourceScope.snapshotId')
                 FROM orchestration_run WHERE projectId=?1 AND id=?2",
                params![pid, run_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        saved.as_deref() == Some(snapshot_id)
    } else {
        false
    };
    tx.commit().map_err(|e| e.to_string())?;
    Ok((result, references_frozen))
}
fn tick(app: &tauri::AppHandle, restarting: bool) -> Result<(), String> {
    let now = now_ms();
    let due = with_conn(|conn| {
        let mut q=conn.prepare("SELECT projectId,id,publishedVersionId,nextPlannedAt FROM orchestration_flow WHERE enabled=1 AND nextPlannedAt<=?1 ORDER BY nextPlannedAt LIMIT 100").map_err(|e|e.to_string())?;
        let rows = q
            .query_map([now], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    })?;
    for (pid, id, version, planned) in due {
        let captured = with_conn(|conn| {
            let current = flow::get(conn, &pid, &id)?;
            if current.summary.published_version_id.as_deref() != Some(version.as_str())
                || !current.summary.enabled
            {
                return Ok(None);
            }
            store::version_access(conn, &pid, &version)?;
            let definition = current.published_definition.ok_or("已发布版本不存在")?;
            require_source_binding(conn, &pid, &version, &definition)?;
            Ok(Some((store::project(conn, &pid, None)?, definition)))
        })
        .and_then(|inputs| {
            inputs
                .map(|(root, definition)| {
                    super::capture_inputs(&root, &definition).map(
                        |(snapshots, source_scope, frozen)| (root, snapshots, source_scope, frozen),
                    )
                })
                .transpose()
        });
        let outcome = match captured {
            Ok(None) => continue,
            Ok(Some((root, snapshots, source_scope, frozen))) => {
                let snapshots_for_files = snapshots.clone();
                let result = with_conn(|conn| {
                    let current = flow::get(conn, &pid, &id)?;
                    if !current.summary.enabled
                        || current.summary.published_version_id.as_deref() != Some(version.as_str())
                    {
                        return Ok(None);
                    }
                    if store::project(conn, &pid, None)? != root {
                        return Err(
                            "REVISION_CONFLICT：捕获定时资料期间项目目录已变化，定时已暂停".into(),
                        );
                    }
                    store::version_access(conn, &pid, &version)?;
                    store::verify_source_paths(conn, &pid, &version, source_scope.as_ref())?;
                    let checked = source_scope
                        .as_ref()
                        .map(|source| scope::confirm_reverse(&root, &source.manifest_hash))
                        .transpose()
                        .map(|_| snapshots)
                        .map_err(|error| {
                            if error.starts_with("SOURCE_SCOPE_CHANGED") {
                                "SOURCE_SCOPE_CHANGED：捕获定时资料期间源码范围已变化，本次未运行"
                                    .to_string()
                            } else {
                                error
                            }
                        });
                    let (_, references_frozen) = scheduled_inner(
                        conn,
                        &pid,
                        &id,
                        &version,
                        planned,
                        now,
                        restarting,
                        checked,
                        frozen.as_ref().map(|value| value.id.as_str()),
                    )?;
                    let created_run_id = scheduled_run_id_for_planned(conn, &pid, &id, planned);
                    Ok(Some((references_frozen, created_run_id)))
                });
                if let Ok(Some((retained, ref created_run_id))) = result {
                    if retained {
                        if let Some(frozen) = frozen {
                            frozen.retain();
                        }
                    }
                    if let Some(run_id) = created_run_id {
                        let _ = super::actions::materialize_requirement_context_file(
                            &root,
                            run_id,
                            &snapshots_for_files,
                        );
                    }
                }
                result.map(|_| ())
            }
            Err(error) => with_conn(|conn| {
                scheduled(
                    conn,
                    &pid,
                    &id,
                    &version,
                    planned,
                    now,
                    restarting,
                    Err(error),
                )
                .map(|_| ())
            }),
        };
        if let Err(error) = outcome {
            let _ = with_conn(|conn| {
                let changed = conn.execute(
                    "UPDATE orchestration_flow SET enabled=0,updatedAt=?1
                     WHERE id=?2 AND projectId=?3 AND enabled=1 AND publishedVersionId=?4 AND nextPlannedAt=?5",
                    params![now, id, pid, version, planned],
                ).map_err(|error| error.to_string())?;
                if changed == 0 {
                    return Ok(());
                }
                store::event(
                    conn,
                    &pid,
                    Some(&id),
                    None,
                    None,
                    "schedule_error",
                    json!({"reason":error,"plannedAt":planned,"nextStep":"修复配置后恢复调度"}),
                )
            });
        }
    }
    let runs = with_conn(|conn| {
        let mut q=conn.prepare("SELECT projectId,id FROM orchestration_run WHERE status IN ('running','waiting_human','queued','stopping') ORDER BY createdAt LIMIT 200").map_err(|e|e.to_string())?;
        let rows = q
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        Ok(rows)
    })?;
    for (pid, id) in runs {
        let detail = with_conn(|conn| {
            let mut detail = run::get(conn, &pid, &id)?;
            if store::run_access(conn, &pid, &id).is_err() {
                runtime::stop(&pid, Some(&id));
                detail = run::cancel(conn, &pid, &id)?;
            }
            if detail.summary.status == "queued" {
                let active:i64=conn.query_row("SELECT COUNT(*) FROM orchestration_run WHERE projectId=?1 AND flowId=?2 AND status IN ('running','waiting_human','stopping')",params![pid,detail.summary.flow_id],|r|r.get(0)).map_err(|e|e.to_string())?;
                if active == 0 {
                    run::set_status(conn, &pid, &id, "running", Some("队列等待结束"))?;
                } else {
                    return Ok(detail);
                }
            }
            let max_ms =
                cfg_u64(&start_config(&detail.definition), "maxRunMinutes", 120) as i64 * 60_000;
            let default_reverse = super::reverse_default::is_default(&detail.definition);
            let window_start = if default_reverse {
                let retried: Option<i64> = conn.query_row(
                    "SELECT MAX(createdAt) FROM orchestration_event WHERE projectId=?1 AND runId=?2 AND eventType='run_retried'",
                    params![pid, id], |row| row.get(0),
                ).map_err(|error| error.to_string())?;
                retried.or(detail.summary.started_at)
            } else {
                detail.summary.started_at
            };
            if window_start.is_some_and(|at| now - at > max_ms)
                && (detail.summary.status == "running"
                    || (detail.summary.status == "waiting_human" && !default_reverse))
            {
                runtime::stop(&pid, Some(&id));
                let cancelled = run::cancel(conn, &pid, &id)?;
                if cancelled.summary.status == "cancelled" {
                    run::set_status(conn, &pid, &id, "failed", Some("timeout：运行总时长超限"))?;
                } else {
                    conn.execute("UPDATE orchestration_run SET reason='timeout：运行总时长超限' WHERE projectId=?1 AND id=?2",params![pid,id]).map_err(|e|e.to_string())?;
                }
                detail = run::get(conn, &pid, &id)?;
            }
            if detail.summary.status == "stopping" {
                return run::settle_stopping(conn, &pid, &id);
            }
            run::advance(conn, &pid, &id)
        });
        let detail = match detail {
            Ok(detail) => detail,
            Err(error) => {
                runtime::stop(&pid, Some(&id));
                let _ = with_conn(|conn| {
                    let _ = run::cancel(conn, &pid, &id);
                    store::event(
                        conn,
                        &pid,
                        None,
                        Some(&id),
                        None,
                        "run_tick_error",
                        json!({"reason":error}),
                    )
                });
                continue;
            }
        };
        if matches!(detail.summary.status.as_str(), "running" | "waiting_human") {
            for node in detail.nodes.iter().filter(|n| n.status == "ready") {
                runtime::launch(app, &detail, node);
            }
        }
        if matches!(
            detail.summary.status.as_str(),
            "succeeded" | "partial" | "failed" | "cancelled" | "waiting_human"
        ) {
            let should_notify = with_conn(|conn| {
                run::notification_available(conn, &pid, &id, &detail.summary.status)
            })?;
            if should_notify {
                let _=app.emit("orchestration-notification",json!({"projectId":pid,"runId":id,"name":detail.summary.name,"status":detail.summary.status}));
            }
        }
    }
    Ok(())
}

fn scheduled_run_id_for_planned(
    conn: &Connection,
    pid: &str,
    flow_id: &str,
    planned: i64,
) -> Option<String> {
    use rusqlite::OptionalExtension;
    conn.query_row(
        "SELECT id FROM orchestration_run WHERE projectId=?1 AND flowId=?2 AND plannedAt=?3 ORDER BY createdAt DESC LIMIT 1",
        params![pid, flow_id, planned],
        |row| row.get(0),
    )
    .optional()
    .ok()
    .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{DateTime, TimeZone, Timelike};

    fn flow(conn: &Connection, name: &str, template: &str) -> FlowDetail {
        flow_with_cron(conn, name, template, "0 9 * * *")
    }

    fn flow_with_cron(conn: &Connection, name: &str, template: &str, cron: &str) -> FlowDetail {
        let direction = if template == "reverse" {
            "reverse"
        } else {
            "forward"
        };
        let definition: FlowDefinition = serde_json::from_value(json!({
            "schemaVersion":1,
            "direction":direction,
            "origin":"manual",
            "nodes":[
                {"id":"start","type":"start","title":"开始","x":0,"y":0,
                 "config":{"templateRef":template,"trigger":"cron","cron":cron,"timezone":"Asia/Shanghai","catchUp":"once"}},
                {"id":"end","type":"end","title":"结束","x":0,"y":100,
                 "config":{"status":"succeeded"}}
            ],
            "edges":[{"id":"finish","from":"start","to":"end"}]
        }))
        .unwrap();
        let draft = flow::save(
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
        flow::publish(conn, "p", &draft.summary.id, draft.summary.revision).unwrap()
    }

    fn due(conn: &Connection, detail: &FlowDetail, planned: i64) {
        conn.execute(
            "UPDATE orchestration_flow SET nextPlannedAt=?1 WHERE projectId='p' AND id=?2",
            params![planned, detail.summary.id],
        )
        .unwrap();
    }

    fn timestamp(value: &str) -> i64 {
        DateTime::parse_from_rfc3339(value)
            .unwrap()
            .timestamp_millis()
    }

    #[test]
    fn every_template_can_enable_and_schedule_in_selected_timezone() {
        let conn = store::test_db();
        let planned = timestamp("2027-01-10T01:00:00Z");
        for template in ["forward", "reverse", "blank"] {
            let draft = flow(&conn, template, template);
            let enabled = set_enabled(&conn, "p", &draft.summary.id, true).unwrap();
            assert!(enabled.summary.enabled);
            let cursor: i64 = conn
                .query_row(
                    "SELECT nextPlannedAt FROM orchestration_flow WHERE id=?1",
                    [&draft.summary.id],
                    |row| row.get(0),
                )
                .unwrap();
            let local = chrono_tz::Asia::Shanghai
                .timestamp_millis_opt(cursor)
                .single()
                .unwrap();
            assert_eq!(local.hour(), 9);
            assert_eq!(local.minute(), 0);
            due(&conn, &draft, planned);
            let run_id = scheduled(
                &conn,
                "p",
                &draft.summary.id,
                draft.summary.published_version_id.as_ref().unwrap(),
                planned,
                planned + 1,
                false,
                Ok(json!({})),
            )
            .unwrap()
            .unwrap();
            assert_eq!(
                run::get(&conn, "p", &run_id).unwrap().summary.trigger,
                "cron"
            );
            let next: i64 = conn
                .query_row(
                    "SELECT nextPlannedAt FROM orchestration_flow WHERE id=?1",
                    [&draft.summary.id],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(next, timestamp("2027-01-11T01:00:00Z"));
        }
    }

    #[test]
    fn inner_enable_joins_outer_transaction_and_event_failure_rolls_back() {
        let conn = store::test_db();
        let detail = flow(&conn, "原子启用", "forward");
        {
            let transaction = conn.unchecked_transaction().unwrap();
            assert!(
                set_enabled_inner(&transaction, "p", &detail.summary.id, true)
                    .unwrap()
                    .summary
                    .enabled
            );
        }
        assert!(
            !flow::get(&conn, "p", &detail.summary.id)
                .unwrap()
                .summary
                .enabled
        );
        conn.execute_batch(
            "CREATE TRIGGER reject_schedule_resume BEFORE INSERT ON orchestration_event
             WHEN NEW.eventType='schedule_resumed'
             BEGIN SELECT RAISE(ABORT,'synthetic schedule event failure'); END;",
        )
        .unwrap();
        assert!(set_enabled(&conn, "p", &detail.summary.id, true).is_err());
        assert!(
            !flow::get(&conn, "p", &detail.summary.id)
                .unwrap()
                .summary
                .enabled
        );
    }

    #[test]
    fn changed_draft_cannot_resume_old_published_schedule() {
        let conn = store::test_db();
        let detail = flow(&conn, "不启用过期版本", "forward");
        let mut definition = detail.definition;
        definition.nodes[0].config["timezone"] = json!("UTC");
        let saved = flow::save(
            &conn,
            &SaveFlowInput {
                project_id: "p".into(),
                scope: "code".into(),
                id: Some(detail.summary.id.clone()),
                name: detail.summary.name,
                description: String::new(),
                revision: detail.summary.revision,
                definition,
            },
        )
        .unwrap();
        assert!(!saved.summary.enabled);
        assert!(set_enabled(&conn, "p", &saved.summary.id, true)
            .unwrap_err()
            .starts_with("REVISION_CONFLICT"));
    }

    #[test]
    fn project_source_schedule_requires_scope_bound_to_current_version() {
        let conn = store::test_db();
        let detail = flow(&conn, "源码范围授权", "reverse");
        let mut definition = detail.definition;
        definition.nodes[0].config["sourceScope"] = json!("project-source");
        let saved = flow::save(
            &conn,
            &SaveFlowInput {
                project_id: "p".into(),
                scope: "code".into(),
                id: Some(detail.summary.id.clone()),
                name: detail.summary.name,
                description: String::new(),
                revision: detail.summary.revision,
                definition,
            },
        )
        .unwrap();
        let published =
            flow::publish(&conn, "p", &saved.summary.id, saved.summary.revision).unwrap();
        assert!(set_enabled(&conn, "p", &published.summary.id, true)
            .unwrap_err()
            .starts_with("SOURCE_SCOPE_REQUIRED"));
        let root = crate::commands::orchestration::files::root(".").unwrap();
        conn.execute(
            "INSERT INTO orchestration_version_access(versionId,projectId,rootUri,sourcePathsHash,createdAt)
             VALUES(?1,'p',?2,'sha256:synthetic-source-paths',0)",
            params![published.summary.published_version_id, root.to_string_lossy()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO orchestration_authorization(projectId,enabled,actor,reason,rootUri,createdAt,updatedAt)
             VALUES('p',0,'fixture','legacy revoked','.',0,0)",
            [],
        )
        .unwrap();
        assert!(
            set_enabled(&conn, "p", &published.summary.id, true)
                .unwrap()
                .summary
                .enabled
        );
        conn.execute("UPDATE project SET rootUri='' WHERE id='p'", [])
            .unwrap();
        assert!(set_enabled(&conn, "p", &published.summary.id, true).is_err());
    }

    #[test]
    fn capture_failure_and_duplicate_trigger_never_keep_unreferenced_snapshot() {
        let conn = store::test_db();
        let detail = flow(&conn, "快照生存期", "reverse");
        set_enabled(&conn, "p", &detail.summary.id, true).unwrap();
        let planned = timestamp("2027-01-10T01:00:00Z");
        let version = detail.summary.published_version_id.as_ref().unwrap();
        due(&conn, &detail, planned);
        let rejected = scheduled_inner(
            &conn,
            "p",
            &detail.summary.id,
            version,
            planned,
            planned + 1,
            false,
            Err("SOURCE_SCOPE_CHANGED：合成范围变化".into()),
            Some("unused"),
        )
        .unwrap();
        assert_eq!(rejected, (None, false));
        assert!(run::list(&conn, "p", Some(&detail.summary.id), None, 10)
            .unwrap()
            .is_empty());
        due(&conn, &detail, planned);
        let (run_id, retained) = scheduled_inner(
            &conn,
            "p",
            &detail.summary.id,
            version,
            planned,
            planned + 1,
            false,
            Ok(json!({"__sourceScope":{"snapshotId":"first"}})),
            Some("first"),
        )
        .unwrap();
        assert!(retained);
        due(&conn, &detail, planned);
        let duplicate = scheduled_inner(
            &conn,
            "p",
            &detail.summary.id,
            version,
            planned,
            planned + 1,
            false,
            Ok(json!({"__sourceScope":{"snapshotId":"duplicate"}})),
            Some("duplicate"),
        )
        .unwrap();
        assert_eq!(duplicate, (run_id, false));
    }

    #[test]
    fn node_insert_failure_does_not_commit_partial_run() {
        let conn = store::test_db();
        let detail = flow(&conn, "失败不留半个运行", "forward");
        set_enabled(&conn, "p", &detail.summary.id, true).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER reject_end_node BEFORE INSERT ON orchestration_node_run
             WHEN NEW.type='end'
             BEGIN SELECT RAISE(ABORT,'synthetic end node failure'); END;",
        )
        .unwrap();
        let planned = timestamp("2027-01-10T01:00:00Z");
        due(&conn, &detail, planned);
        assert!(scheduled(
            &conn,
            "p",
            &detail.summary.id,
            detail.summary.published_version_id.as_ref().unwrap(),
            planned,
            planned + 1,
            false,
            Ok(json!({})),
        )
        .unwrap()
        .is_none());
        let (runs, nodes, rejections): (i64, i64, i64) = conn
            .query_row(
                "SELECT (SELECT COUNT(*) FROM orchestration_run),
                        (SELECT COUNT(*) FROM orchestration_node_run),
                        (SELECT COUNT(*) FROM orchestration_event WHERE eventType='schedule_rejected')",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!((runs, nodes, rejections), (0, 0, 1));
    }

    #[test]
    fn impossible_schedule_is_not_enabled_or_given_a_null_cursor() {
        let conn = store::test_db();
        let detail = flow_with_cron(&conn, "不存在的日期", "blank", "0 9 31 2 *");
        assert!(set_enabled(&conn, "p", &detail.summary.id, true)
            .unwrap_err()
            .starts_with("SCHEDULE_NO_OCCURRENCE"));
        let (enabled, next, events): (bool, Option<i64>, i64) = conn
            .query_row(
                "SELECT enabled,nextPlannedAt,
                        (SELECT COUNT(*) FROM orchestration_event WHERE eventType='schedule_resumed')
                 FROM orchestration_flow WHERE id=?1",
                [&detail.summary.id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!((enabled, next, events), (false, None, 0));
    }

    #[test]
    fn legacy_impossible_schedule_does_not_advance_or_create_a_run() {
        let conn = store::test_db();
        let detail = flow_with_cron(&conn, "旧版无效定时", "forward", "0 9 31 2 *");
        let planned = timestamp("2027-02-01T01:00:00Z");
        conn.execute(
            "UPDATE orchestration_flow SET enabled=1,nextPlannedAt=?1 WHERE id=?2",
            params![planned, detail.summary.id],
        )
        .unwrap();
        assert!(scheduled(
            &conn,
            "p",
            &detail.summary.id,
            detail.summary.published_version_id.as_ref().unwrap(),
            planned,
            planned + 1,
            false,
            Ok(json!({})),
        )
        .unwrap_err()
        .starts_with("SCHEDULE_NO_OCCURRENCE"));
        let (cursor, runs): (Option<i64>, i64) = conn
            .query_row(
                "SELECT nextPlannedAt,(SELECT COUNT(*) FROM orchestration_run)
                 FROM orchestration_flow WHERE id=?1",
                [&detail.summary.id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!((cursor, runs), (Some(planned), 0));
    }

    #[test]
    fn recovering_legacy_enabled_schedule_without_cursor_pauses_once() {
        let conn = store::test_db();
        let detail = flow_with_cron(&conn, "旧版空游标", "blank", "0 9 31 2 *");
        conn.execute(
            "UPDATE orchestration_flow SET enabled=1,nextPlannedAt=NULL WHERE id=?1",
            [&detail.summary.id],
        )
        .unwrap();
        recover(&conn).unwrap();
        recover(&conn).unwrap();
        let (enabled, cursor, runs, events): (bool, Option<i64>, i64, i64) = conn
            .query_row(
                "SELECT enabled,nextPlannedAt,(SELECT COUNT(*) FROM orchestration_run),
                        (SELECT COUNT(*) FROM orchestration_event WHERE eventType='schedule_error'
                         AND json_extract(payloadJson,'$.recovered')=1)
                 FROM orchestration_flow WHERE id=?1",
                [&detail.summary.id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        assert_eq!((enabled, cursor, runs, events), (false, None, 0, 1));
    }

    #[test]
    fn actual_schedule_rechecks_requirement_receipt_before_creating_run() {
        let conn = store::test_db();
        let detail = flow(&conn, "需求来源缺失", "forward");
        let mut definition = detail.definition;
        definition.nodes[0].config["requirementSource"] = json!({"schemaVersion":1});
        let saved = flow::save(
            &conn,
            &SaveFlowInput {
                project_id: "p".into(),
                scope: "code".into(),
                id: Some(detail.summary.id),
                name: detail.summary.name,
                description: String::new(),
                revision: detail.summary.revision,
                definition,
            },
        )
        .unwrap();
        let published =
            flow::publish(&conn, "p", &saved.summary.id, saved.summary.revision).unwrap();
        let planned = timestamp("2027-01-10T01:00:00Z");
        // 模拟旧调用已启用的记录，实际触发仍必须复核来源，不能只依赖生成时检查。
        conn.execute(
            "UPDATE orchestration_flow SET enabled=1,nextPlannedAt=?1 WHERE id=?2",
            params![planned, published.summary.id],
        )
        .unwrap();
        assert!(scheduled(
            &conn,
            "p",
            &published.summary.id,
            published.summary.published_version_id.as_ref().unwrap(),
            planned,
            planned + 1,
            false,
            Ok(json!({})),
        )
        .unwrap()
        .is_none());
        let (runs, rejected): (i64, String) = conn
            .query_row(
                "SELECT (SELECT COUNT(*) FROM orchestration_run),
                        json_extract(payloadJson,'$.reason') FROM orchestration_event
                 WHERE eventType='schedule_rejected' ORDER BY seq DESC LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(runs, 0);
        assert!(
            rejected.starts_with("REQUIREMENT_RECEIPT_MISSING"),
            "{rejected}"
        );
    }
}

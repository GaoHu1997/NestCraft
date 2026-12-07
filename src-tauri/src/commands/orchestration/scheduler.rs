//! M1 应用存活期间每秒检查；时间游标与创建/丢弃记录同事务。
use super::{cron::Cron, files, flow, run, runtime, store, types::*, with_conn};
use crate::models::now_ms;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    OnceLock,
};
use tauri::Emitter;
static STARTED: OnceLock<AtomicBool> = OnceLock::new();
pub fn set_enabled(
    conn: &Connection,
    pid: &str,
    id: &str,
    enabled: bool,
) -> Result<FlowDetail, String> {
    let flow = flow::get(conn, pid, id)?;
    let next = if enabled {
        let def = flow.published_definition.as_ref().ok_or("请先发布流程")?;
        if def.is_reverse() {
            return Err("REVERSE_MANUAL_ONLY：逆向编排需要逐次确认源码发送，不能启用定时调度".into());
        }
        runtime::preflight(conn, pid, def)?;
        let config = start_config(def);
        if cfg_str(&config, "trigger", "manual") != "cron" {
            return Err("config_missing：手动流程没有定时计划".into());
        }
        Cron::parse(cfg_str(&config, "cron", ""))?
            .next(now_ms(), 1)?
            .first()
            .copied()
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
        json!({"nextPlannedAt":next,"mode":"application-only"}),
    )?;
    flow::get(conn, pid, id)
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
        let mut first = true;
        loop {
            let _ = tick(&app, first);
            first = false;
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
    });
}
pub fn recover(conn: &Connection) -> Result<(), String> {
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
            run::set_status(conn, &pid, &id, "cancelled", Some("应用中断后已停止"))?;
        } else {
            run::advance(conn, &pid, &id)?;
        }
    }
    Ok(())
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
    let flow = flow::get(conn, pid, id)?;
    if !flow.summary.enabled || flow.summary.published_version_id.as_deref() != Some(version) {
        return Ok(None);
    }
    let cursor: Option<i64> = conn
        .query_row(
            "SELECT nextPlannedAt FROM orchestration_flow WHERE id=?1 AND projectId=?2",
            params![id, pid],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if cursor != Some(planned) || planned > now {
        return Ok(None);
    }
    let def = flow.published_definition.as_ref().ok_or("发布版本缺失")?;
    if def.is_reverse() {
        store::event(
            conn,
            pid,
            Some(id),
            None,
            None,
            "schedule_rejected",
            json!({"plannedAt":planned,"actualAt":now,"reason":"逆向编排禁止定时触发"}),
        )?;
        return Ok(None);
    }
    let config = start_config(def);
    let next = Cron::parse(cfg_str(&config, "cron", ""))?
        .next(now, 1)?
        .first()
        .copied();
    let missed = restarting || now - planned >= 60_000;
    let catch_up = missed && cfg_str(&config, "catchUp", "skip") == "once";
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let changed=tx.execute("UPDATE orchestration_flow SET lastPlannedAt=?1,nextPlannedAt=?2,updatedAt=?3 WHERE id=?4 AND projectId=?5 AND nextPlannedAt=?1 AND enabled=1 AND publishedVersionId=?6",params![planned,next,now,id,pid,version]).map_err(|e|e.to_string())?;
    if changed != 1 {
        return Ok(None);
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
        let checked = snapshots.and_then(|snap| runtime::preflight(&tx, pid, def).map(|_| snap));
        match checked.and_then(|snap| {
            run::create_inner(
                &tx,
                pid,
                id,
                if catch_up { "catchup" } else { "cron" },
                Some(planned),
                snap,
            )
        }) {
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
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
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
        let snapshots = with_conn(|conn| {
            Ok((
                store::project(conn, &pid, None)?,
                flow::get(conn, &pid, &id)?
                    .published_definition
                    .ok_or("已发布版本不存在")?,
            ))
        })
        .and_then(|inputs| files::snapshots(&inputs.0, &inputs.1));
        if let Err(error) = with_conn(|conn| {
            scheduled(
                conn, &pid, &id, &version, planned, now, restarting, snapshots,
            )
        }) {
            let _ = with_conn(|conn| {
                conn.execute(
                    "UPDATE orchestration_flow SET enabled=0 WHERE id=?1 AND projectId=?2",
                    params![id, pid],
                )
                .map_err(|e| e.to_string())?;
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
            if store::authorized(conn, &pid).is_err() {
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
                && (detail.summary.status == "running" || (detail.summary.status == "waiting_human"
                    && !default_reverse))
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
                if !detail.nodes.iter().any(|n| runtime::active(&n.id)) {
                    let timeout = detail
                        .summary
                        .reason
                        .as_deref()
                        .is_some_and(|s| s.starts_with("timeout"));
                    for n in &detail.nodes {
                        if !terminal(&n.status) {
                            run::update_node(
                                conn,
                                &pid,
                                &id,
                                &n.id,
                                if timeout { "failed" } else { "cancelled" },
                                Some(if timeout {
                                    "运行总时长超限"
                                } else {
                                    "已停止"
                                }),
                                if timeout { Some("timeout") } else { None },
                                None,
                            )?;
                        }
                    }
                    run::set_status(
                        conn,
                        &pid,
                        &id,
                        if timeout { "failed" } else { "cancelled" },
                        detail.summary.reason.as_deref(),
                    )?;
                }
                return run::get(conn, &pid, &id);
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
        for node in detail.nodes.iter().filter(|n| n.status == "ready") {
            runtime::launch(app, &detail, node);
        }
        if matches!(
            detail.summary.status.as_str(),
            "succeeded" | "failed" | "cancelled" | "waiting_human"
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

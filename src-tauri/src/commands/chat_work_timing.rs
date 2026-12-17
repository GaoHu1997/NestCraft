//! BUG-040：整轮运行计时独立于消息排序。历史只投影可证明的原生终态，不写部署数据。
use crate::models::ChatMessage;
use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{
    fs::File,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
};

pub(super) fn persist_duration(
    conn: &Connection,
    session: &str,
    user: &str,
    turn: &str,
    duration: u64,
) -> rusqlite::Result<()> {
    let original: Option<Option<String>> = conn
        .query_row(
            "SELECT metaJson FROM message WHERE id=?1 AND sessionId=?2 AND role='user'",
            rusqlite::params![user, session],
            |row| row.get(0),
        )
        .optional()?;
    // Existing test adapters may have no persisted user; never update some other row.
    let Some(original) = original else {
        return Ok(());
    };
    let mut meta = original
        .as_deref()
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}));
    meta["turnId"] = json!(turn);
    meta["workDurationMs"] = json!(duration);
    meta["workDurationSource"] = json!("host_monotonic");
    conn.execute(
        "UPDATE message SET metaJson=?3 WHERE id=?1 AND sessionId=?2 AND role='user'",
        rusqlite::params![user, session, meta.to_string()],
    )?;
    Ok(())
}

fn normalized(path: &str) -> String {
    crate::util::normalize_comparable_path(path)
}

fn event_at(value: &Value) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(value["timestamp"].as_str()?)
        .ok()
        .map(|time| time.timestamp_millis())
}

fn matches_prompt(actual: &str, user: &str) -> bool {
    if actual.trim() == user.trim() {
        return true;
    }
    // The previous release prefixed exactly this host guide and a JSON sources line.
    let Some((guide, body)) = actual.split_once("\n\n") else {
        return false;
    };
    guide.starts_with("在 NestCraft 中回答“有哪些工具可以使用”时，请先核对本轮工具定义")
        && guide.contains("NestCraft 本轮配置的 MCP 来源名（仅供核对）：")
        && body.trim() == user.trim()
}

struct LegacyTurn {
    index: usize,
    turn_id: String,
    user_at: i64,
    settled_at: i64,
}

impl LegacyTurn {
    fn matches_start(&self, start: i64) -> bool {
        start >= self.user_at.saturating_sub(5_000)
            && start <= self.user_at.saturating_add(20_000)
            && start <= self.settled_at
    }

    fn matches_end(&self, end: i64) -> bool {
        end <= self.settled_at.saturating_add(2_000)
            && end >= self.settled_at.saturating_sub(60_000)
    }
}

pub(super) struct LegacyTimingInput {
    reference: String,
    cwd: String,
    turns: Vec<LegacyTurn>,
}

struct NativeTurn {
    id: String,
    started_at: i64,
    candidates: Vec<usize>,
}

fn native_durations(
    path: &Path,
    input: &LegacyTimingInput,
    messages: &[ChatMessage],
) -> Option<Vec<Option<u64>>> {
    const MAX_BYTES: u64 = 64 * 1024 * 1024;
    let file = File::open(path).ok()?;
    if file.metadata().ok()?.len() > MAX_BYTES {
        return None;
    }
    let mut meta_valid = false;
    let mut current: Option<NativeTurn> = None;
    let mut matches = vec![Vec::new(); input.turns.len()];
    let mut bytes = 0u64;
    for (index, line) in BufReader::new(file).lines().enumerate() {
        if index > 200_000 {
            return None;
        }
        let line = line.ok()?;
        bytes += line.len() as u64 + 1;
        if bytes > MAX_BYTES {
            return None;
        }
        let object: Value = serde_json::from_str(&line).ok()?;
        let payload = &object["payload"];
        match object["type"].as_str() {
            Some("session_meta") => {
                if meta_valid {
                    return None;
                }
                let version = payload["cli_version"].as_str()?;
                if payload["id"].as_str()? != input.reference || payload["source"] != "exec"
                    || normalized(payload["cwd"].as_str()?) != normalized(&input.cwd)
                    // This adapter was checked against this recorded protocol version.
                    || version != "0.172.0"
                {
                    return None;
                }
                meta_valid = true;
            }
            Some("event_msg") if payload["type"] == "task_started" => {
                current = Some(NativeTurn {
                    id: payload["turn_id"].as_str()?.to_string(),
                    started_at: event_at(&object)?,
                    candidates: Vec::new(),
                });
            }
            Some("response_item") if payload["type"] == "message" && payload["role"] == "user" => {
                let text = payload["content"]
                    .as_array()?
                    .iter()
                    .filter_map(|part| part["text"].as_str())
                    .collect::<String>();
                if let Some(turn) = current.as_mut() {
                    turn.candidates
                        .extend(
                            input
                                .turns
                                .iter()
                                .enumerate()
                                .filter_map(|(index, candidate)| {
                                    (candidate.matches_start(turn.started_at)
                                        && matches_prompt(
                                            &text,
                                            &messages[candidate.index].content,
                                        ))
                                    .then_some(index)
                                }),
                        );
                }
            }
            Some("event_msg") if payload["type"] == "task_complete" => {
                let Some(turn) = current.take() else { continue };
                let Some(duration) = payload["duration_ms"].as_u64() else {
                    continue;
                };
                let Some(end) = event_at(&object) else {
                    continue;
                };
                if payload["turn_id"].as_str() != Some(turn.id.as_str())
                    || end < turn.started_at
                    || (end - turn.started_at).abs_diff(duration.min(i64::MAX as u64) as i64)
                        > 2_000
                {
                    continue;
                }
                let mut candidates = turn
                    .candidates
                    .into_iter()
                    .filter(|&index| input.turns[index].matches_end(end));
                if let (Some(index), None) = (candidates.next(), candidates.next()) {
                    matches[index].push(duration);
                }
            }
            Some("event_msg") if payload["type"] == "turn_aborted" => current = None,
            _ => {}
        }
    }
    meta_valid.then(|| {
        matches
            .into_iter()
            .map(|durations| match durations.as_slice() {
                [unique] => Some(*unique),
                _ => None,
            })
            .collect()
    })
}

pub(super) fn legacy_timing_input(
    conn: &Connection,
    session: &str,
    messages: &[ChatMessage],
) -> Option<LegacyTimingInput> {
    if !session.starts_with("sess-")
        || !session
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return None;
    }
    let mut turns = Vec::new();
    let mut settled = conn.prepare("SELECT settledAt FROM execution_session_turn WHERE id=?1 AND sessionId=?2 AND outcome='confirmed'").ok()?;
    for (index, message) in messages.iter().enumerate() {
        if message.role != "user" || parse_meta(message)["workDurationMs"].as_u64().is_some() {
            continue;
        }
        let turn_ids: std::collections::BTreeSet<String> = messages[index + 1..]
            .iter()
            .take_while(|row| row.role != "user")
            .filter_map(|row| parse_meta(row)["turnId"].as_str().map(str::to_owned))
            .collect();
        if turn_ids.len() != 1 {
            continue;
        }
        let turn_id = turn_ids.into_iter().next()?;
        let settled_at = settled
            .query_row(rusqlite::params![turn_id, session], |row| row.get(0))
            .optional()
            .ok()
            .flatten();
        if let Some(settled_at) = settled_at {
            turns.push(LegacyTurn {
                index,
                turn_id,
                user_at: message.created_at,
                settled_at,
            });
        }
    }
    if turns.is_empty() {
        return None;
    }
    let (reference, cwd): (String, String) = conn
        .query_row(
            "SELECT s.nativeThreadRef,p.rootUri FROM session s JOIN project p ON p.id=s.projectId
         WHERE s.id=?1 AND s.cliId='codex' AND s.runner='cli' AND s.nativeThreadRef IS NOT NULL",
            [session],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .ok()??;
    if uuid::Uuid::parse_str(&reference).is_err() {
        return None;
    }
    Some(LegacyTimingInput {
        reference,
        cwd,
        turns,
    })
}

fn parse_meta(message: &ChatMessage) -> Value {
    message
        .meta_json
        .as_deref()
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}))
}

pub(super) fn restore_legacy_duration(
    input: LegacyTimingInput,
    session: &str,
    data_root: &Path,
    messages: &mut [ChatMessage],
) {
    let _ = try_restore(input, session, data_root, messages);
}

fn try_restore(
    input: LegacyTimingInput,
    session: &str,
    data_root: &Path,
    messages: &mut [ChatMessage],
) -> Option<()> {
    let profiles = data_root.join("chat/codex-profiles").canonicalize().ok()?;
    let profile = profiles.join(session).canonicalize().ok()?;
    if profile.parent() != Some(profiles.as_path()) {
        return None;
    }
    let state = profile.join("state_5.sqlite").canonicalize().ok()?;
    if !state.starts_with(&profile) {
        return None;
    }
    let native =
        Connection::open_with_flags(&state, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    native
        .busy_timeout(std::time::Duration::from_millis(100))
        .ok()?;
    let path: String = native
        .query_row(
            "SELECT rollout_path FROM threads WHERE id=?1",
            [&input.reference],
            |row| row.get(0),
        )
        .ok()?;
    let path = PathBuf::from(path).canonicalize().ok()?;
    let sessions = profile.join("sessions").canonicalize().ok()?;
    if !sessions.starts_with(&profile) || !path.starts_with(&sessions) {
        return None;
    }
    let durations = native_durations(&path, &input, messages)?;
    for (turn, duration) in input.turns.into_iter().zip(durations) {
        let Some(duration) = duration else { continue };
        let mut meta = parse_meta(&messages[turn.index]);
        meta["turnId"] = json!(turn.turn_id);
        meta["workDurationMs"] = json!(duration);
        meta["workDurationSource"] = json!("codex_native_terminal");
        messages[turn.index].meta_json = Some(meta.to_string());
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bug040_timing_preserves_user_metadata_and_order() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE message(id TEXT,sessionId TEXT,role TEXT,metaJson TEXT,createdAt INTEGER); INSERT INTO message VALUES('u','s','user','{\"attachments\":[1]}',123)").unwrap();
        persist_duration(&c, "s", "u", "t", 114703).unwrap();
        let (meta, at): (String, i64) = c
            .query_row("SELECT metaJson,createdAt FROM message", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        let meta: Value = serde_json::from_str(&meta).unwrap();
        assert_eq!(meta["attachments"], json!([1]));
        assert_eq!(meta["workDurationMs"], 114703);
        assert_eq!(meta["turnId"], "t");
        assert_eq!(at, 123);
        persist_duration(&c, "other", "u", "bad", 8).unwrap();
        assert_eq!(
            c.query_row::<String, _, _>("SELECT metaJson FROM message", [], |r| r.get(0))
                .unwrap(),
            meta.to_string()
        );
    }
    #[test]
    fn bug040_native_duration_requires_full_unique_matching_lifecycle() {
        let path = std::env::temp_dir().join(format!("bug040-{}.jsonl", uuid::Uuid::new_v4()));
        let frames = [
            json!({"type":"session_meta","payload":{"id":"thread","cwd":"D:/project","cli_version":"0.172.0","source":"exec"}}),
            json!({"type":"event_msg","timestamp":"2026-12-02T08:46:27.424Z","payload":{"type":"task_started","turn_id":"turn"}}),
            json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"text":"choose a number"}]}}),
            json!({"type":"event_msg","timestamp":"2026-12-02T08:48:22.121Z","payload":{"type":"task_complete","turn_id":"turn","duration_ms":114703}}),
        ];
        let content = frames
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n");
        let message = ChatMessage {
            id: "user".into(),
            session_id: "session".into(),
            role: "user".into(),
            content: "choose a number".into(),
            meta_json: None,
            refs_json: None,
            git_context_json: None,
            created_at: 1796201181419,
        };
        let mut input = LegacyTimingInput {
            reference: "thread".into(),
            cwd: r"\\?\D:\project".into(),
            turns: vec![LegacyTurn {
                index: 0,
                turn_id: "app-turn".into(),
                user_at: 1796201181419,
                settled_at: 1796201312203,
            }],
        };
        let messages = [message];
        std::fs::write(&path, &content).unwrap();
        assert_eq!(
            native_durations(&path, &input, &messages),
            Some(vec![Some(114703)])
        );
        input.reference = "other".into();
        assert_eq!(native_durations(&path, &input, &messages), None);
        input.reference = "thread".into();
        input.cwd = "D:/other".into();
        assert_eq!(native_durations(&path, &input, &messages), None);
        input.cwd = "D:/project".into();
        std::fs::write(&path, content.replace("choose a number", "different")).unwrap();
        assert_eq!(native_durations(&path, &input, &messages), Some(vec![None]));
        std::fs::write(&path, content.replace("task_complete", "turn_aborted")).unwrap();
        assert_eq!(native_durations(&path, &input, &messages), Some(vec![None]));
        let duplicate_user = content.replace(
            &frames[2].to_string(),
            &format!("{}\n{}", frames[2], frames[2]),
        );
        std::fs::write(&path, duplicate_user).unwrap();
        assert_eq!(native_durations(&path, &input, &messages), Some(vec![None]));
        let _ = std::fs::remove_file(path);
    }
}

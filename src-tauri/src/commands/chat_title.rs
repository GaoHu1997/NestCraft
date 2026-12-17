//! 普通会话标题：本地回退、来源与异步任务条件写回。
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use sha2::{Digest, Sha256};

const KEY: &str = "chat.autoTitle.v1";
const BACKUP_KEY: &str = "chat.autoTitle.backfill.v2";
const SIDECAR_KEY: &str = "chat.autoTitle.sidecar.v1";
const SOURCE_KEY: &str = "chat.title.source.v1";
pub(super) const PENDING_TITLE: &str = "待生成任务标题";
const INITIAL_TITLE: &str = "新会话";

fn scope(id: &str) -> String {
    format!("session:{id}")
}

/// 和创建会话处于同一事务；分叉和执行会话不调用。
pub(super) fn initialize(conn: &Connection, id: &str, now: i64) -> Result<(), String> {
    conn.execute(
        "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES(?1,?2,'pending',?3)",
        rusqlite::params![scope(id), KEY, now],
    )
    .map_err(|error| error.to_string())?;
    conn.execute(
        "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES(?1,?2,'pending',?3),(?1,?4,'initial',?3)",
        rusqlite::params![scope(id), SIDECAR_KEY, now, SOURCE_KEY],
    ).map_err(|error| error.to_string())?;
    Ok(())
}

/// 和手动标题写入处于同一事务。删除资格后，即使手动名称恰为默认标题也不再自动覆盖。
pub(super) fn mark_manual(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute(
        "DELETE FROM setting_default WHERE scope=?1 AND key IN (?2,?3,?4)",
        rusqlite::params![scope(id), KEY, BACKUP_KEY, SIDECAR_KEY],
    )
    .map_err(|error| error.to_string())?;
    save_source(conn, id, "manual", session_updated_at(conn, id)?)?;
    Ok(())
}

#[derive(Clone, Copy)]
pub(super) enum Source<'a> {
    Accepted(&'a str),
    Backfill,
    Retry,
}

/// 核对资格、读取首条用户消息和写入标题在同一事务中完成。
pub(super) fn generate(
    conn: &Connection,
    id: &str,
    now: i64,
    source: Source<'_>,
) -> Result<Option<String>, String> {
    let session_scope = scope(id);
    if !conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM setting_default WHERE scope=?1 AND key=?2 AND value='pending')",
        rusqlite::params![session_scope, KEY],
        |row| row.get::<_, bool>(0),
    ).map_err(|e| e.to_string())? {
        return Ok(None);
    }
    let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let eligible: Option<(String, i64)> = tx.query_row(
        "SELECT s.title,k.updatedAt FROM session s JOIN setting_default k ON k.scope=?4 AND k.key=?5 AND k.value='pending'
         WHERE s.id=?1 AND s.sessionRole='ordinary' AND s.featureId IS NULL AND s.title IN (?2,?3)",
        rusqlite::params![id, INITIAL_TITLE, PENDING_TITLE, session_scope, KEY],
        |row| Ok((row.get(0)?, row.get(1)?)))
        .optional().map_err(|error| error.to_string())?;
    let Some((previous, marker_time)) = eligible else {
        return Ok(None);
    };
    if let Source::Accepted(message_id) = source {
        let saved = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM message WHERE id=?1 AND sessionId=?2 AND role='user')",
                [message_id, id],
                |row| row.get::<_, bool>(0),
            )
            .map_err(|error| error.to_string())?;
        if !saved {
            return Ok(None);
        }
    }
    let first = tx.query_row(
        "SELECT substr(content,1,16384) FROM message WHERE sessionId=?1 AND role='user' ORDER BY createdAt,rowid LIMIT 1",
        [id], |row| row.get::<_, String>(0),
    ).optional().map_err(|error| error.to_string())?;
    let Some(first) = first else {
        return Ok(None);
    };
    let title = summarize_first(&first);
    tx.execute(
        "UPDATE session SET title=?2 WHERE id=?1",
        rusqlite::params![id, title],
    )
    .map_err(|error| error.to_string())?;
    tx.execute(
        "DELETE FROM setting_default WHERE scope=?1 AND key=?2",
        rusqlite::params![session_scope, KEY],
    )
    .map_err(|error| error.to_string())?;
    save_source(&tx, id, "fallback", now)?;
    if matches!(source, Source::Backfill) {
        tx.execute(
            "DELETE FROM setting_default WHERE scope=?1 AND key=?2",
            rusqlite::params![session_scope, SIDECAR_KEY],
        )
        .map_err(|error| error.to_string())?;
    }
    if matches!(source, Source::Backfill) {
        let backup = serde_json::json!({"before":previous,"after":title,"pendingAt":marker_time});
        tx.execute(
            "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES(?1,?2,?3,?4)",
            rusqlite::params![session_scope, BACKUP_KEY, backup.to_string(), now],
        )
        .map_err(|error| error.to_string())?;
    }
    tx.commit().map_err(|error| error.to_string())?;
    Ok(Some(title))
}

fn session_updated_at(conn: &Connection, id: &str) -> Result<i64, String> {
    conn.query_row("SELECT updatedAt FROM session WHERE id=?1", [id], |row| {
        row.get(0)
    })
    .map_err(|error| error.to_string())
}

fn save_source(conn: &Connection, id: &str, source: &str, now: i64) -> Result<(), String> {
    conn.execute(
        "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES(?1,?2,?3,?4)
         ON CONFLICT(scope,key) DO UPDATE SET value=excluded.value,updatedAt=excluded.updatedAt",
        rusqlite::params![scope(id), SOURCE_KEY, source, now],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub(super) struct TitleJob {
    pub session_id: String,
    pub input: String,
    marker: String,
    message_id: String,
    input_hash: String,
    expected_title: String,
}

fn first_input(conn: &Connection, id: &str) -> Result<Option<(String, String)>, String> {
    conn.query_row(
        "SELECT id,content FROM message WHERE sessionId=?1 AND role='user' ORDER BY createdAt,rowid LIMIT 1",
        [id], |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional().map_err(|error| error.to_string())
}

fn input_hash(input: &str) -> String {
    format!("{:x}", Sha256::digest(input.as_bytes()))
}

pub(super) fn claim(
    conn: &Connection,
    id: &str,
    generation: &str,
    now: i64,
) -> Result<Option<TitleJob>, String> {
    let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let title: Option<String> = tx.query_row(
        "SELECT s.title FROM session s JOIN setting_default k ON k.scope=?2 AND k.key=?3 AND k.value='pending'
         JOIN setting_default source ON source.scope=k.scope AND source.key=?4 AND source.value='fallback'
         WHERE s.id=?1 AND s.sessionRole='ordinary' AND s.featureId IS NULL",
        rusqlite::params![id, scope(id), SIDECAR_KEY, SOURCE_KEY], |row| row.get(0),
    ).optional().map_err(|error| error.to_string())?;
    let Some(expected_title) = title else {
        return Ok(None);
    };
    let Some((message_id, input)) = first_input(&tx, id)? else {
        return Ok(None);
    };
    let hash = input_hash(&input);
    let marker =
        serde_json::json!({"state":"running","generation":generation,"messageId":message_id,
        "inputHash":hash,"expectedTitle":expected_title})
        .to_string();
    tx.execute(
        "UPDATE setting_default SET value=?3,updatedAt=?4 WHERE scope=?1 AND key=?2",
        rusqlite::params![scope(id), SIDECAR_KEY, marker, now],
    )
    .map_err(|error| error.to_string())?;
    tx.commit().map_err(|error| error.to_string())?;
    let mut end = input.len().min(4096);
    while !input.is_char_boundary(end) {
        end -= 1;
    }
    Ok(Some(TitleJob {
        session_id: id.into(),
        input: input[..end].into(),
        marker,
        message_id,
        input_hash: hash,
        expected_title,
    }))
}

pub(super) fn finish(
    conn: &Connection,
    job: &TitleJob,
    title: Option<&str>,
    now: i64,
) -> Result<bool, String> {
    let tx = rusqlite::Transaction::new_unchecked(conn, TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let eligible: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM session s JOIN setting_default k ON k.scope=?2 AND k.key=?3 AND k.value=?4
         JOIN setting_default source ON source.scope=k.scope AND source.key=?6 AND source.value='fallback'
         WHERE s.id=?1 AND s.sessionRole='ordinary' AND s.featureId IS NULL AND s.title=?5)",
        rusqlite::params![job.session_id, scope(&job.session_id), SIDECAR_KEY, job.marker, job.expected_title, SOURCE_KEY],
        |row| row.get(0),
    ).map_err(|error| error.to_string())?;
    if !eligible {
        return Ok(false);
    }
    let unchanged = first_input(&tx, &job.session_id)?
        .is_some_and(|(id, input)| id == job.message_id && input_hash(&input) == job.input_hash);
    let title = title.filter(|_| unchanged);
    let mut marker: serde_json::Value =
        serde_json::from_str(&job.marker).map_err(|error| error.to_string())?;
    marker["state"] = serde_json::json!(if title.is_some() {
        "generated"
    } else {
        "failed"
    });
    if let Some(title) = title {
        tx.execute(
            "UPDATE session SET title=?2 WHERE id=?1",
            rusqlite::params![job.session_id, title],
        )
        .map_err(|error| error.to_string())?;
        save_source(&tx, &job.session_id, "generated", now)?;
    }
    tx.execute(
        "UPDATE setting_default SET value=?3,updatedAt=?4 WHERE scope=?1 AND key=?2",
        rusqlite::params![scope(&job.session_id), SIDECAR_KEY, marker.to_string(), now],
    )
    .map_err(|error| error.to_string())?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(title.is_some())
}

pub(super) fn parse_title(raw: &str) -> Option<String> {
    if raw.len() > 4096 {
        return None;
    }
    let value: serde_json::Value = serde_json::from_str(raw.trim()).ok()?;
    let object = value.as_object()?;
    if object.len() != 1 {
        return None;
    }
    let title = object.get("title")?.as_str()?;
    if title.chars().any(|ch| ch.is_control() || matches!(ch, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}'))
        || title.contains(['`', '#', '*', '<', '>', '[', ']', '{', '}', '"']) { return None; }
    let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if title.is_empty() || [INITIAL_TITLE, PENDING_TITLE].contains(&title.as_str()) {
        return None;
    }
    Some(title.chars().take(36).collect())
}

pub(super) fn backfill_candidates(
    conn: &Connection,
    after: &str,
    limit: u32,
) -> Result<Vec<String>, String> {
    let mut statement = conn
        .prepare(
            "SELECT s.id FROM setting_default k JOIN session s ON s.id=substr(k.scope,9)
         WHERE k.scope>?1 AND k.scope<'session;' AND k.key=?2 AND k.value='pending'
           AND s.sessionRole='ordinary' AND s.featureId IS NULL AND s.title IN (?3,?4)
           AND EXISTS(SELECT 1 FROM message m WHERE m.sessionId=s.id AND m.role='user')
         ORDER BY k.scope LIMIT ?5",
        )
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map(
            rusqlite::params![scope(after), KEY, INITIAL_TITLE, PENDING_TITLE, limit],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    rows.collect::<Result<_, _>>()
        .map_err(|error| error.to_string())
}

const ACTIONS: &[&str] = &[
    "生成", "修复", "分析", "检查", "整理", "创建", "设计", "实现", "优化", "配置", "查看", "对比",
    "总结", "翻译", "导出", "编写", "调整", "添加", "删除", "重构", "测试",
];
const REQUEST_PREFIXES: &[&str] = &[
    "请你",
    "请",
    "帮我",
    "麻烦你",
    "麻烦",
    "能不能",
    "能否",
    "可以",
    "替我",
    "只需要",
    "只需",
    "需要你",
    "我希望你",
    "我想让你",
    "接下来请",
    "本次请",
];
const TASK_LABELS: &[&str] = &["实际任务", "本次任务", "当前任务", "真正要做的是"];
const ROLE_PREFIXES: &[&str] = &["你是", "你现在是", "作为", "角色", "身份"];
const EXAMPLE_PREFIXES: &[&str] = &[
    "示例",
    "例如",
    "举例",
    "比如",
    "以下示例",
    "以下是示例",
    "下面是示例",
];
const CONDITION_PREFIXES: &[&str] = &["如果", "假如", "假设", "若是", "若需"];
const NON_REQUEST_MARKERS: &[&str] = &[
    "不要",
    "不需要",
    "无需",
    "不必",
    "不能",
    "请勿",
    "禁止",
    "先别",
    "例如",
    "示例",
    "如果",
    "假设",
];
const DISPATCH_VERBS: &[&str] = &["调用", "让", "使用"];
const EACH_PREFIXES: &[&str] = &["每个", "分别", "各自", "各"];

fn strip_prefix<'a>(text: &'a str, prefixes: &[&str]) -> Option<&'a str> {
    prefixes.iter().find_map(|prefix| text.strip_prefix(prefix))
}

fn after_label(text: &str) -> &str {
    text.trim_start_matches(|ch: char| ch.is_whitespace() || matches!(ch, '：' | ':'))
}

/// 既有真实任务标签可退出示例；通用“任务”须有冒号且保留所在上下文。
fn task_label(text: &str) -> Option<(&str, bool)> {
    if let Some(rest) = strip_prefix(text, TASK_LABELS) {
        return Some((after_label(rest), true));
    }
    let rest = text.strip_prefix("任务")?.trim_start();
    let rest = rest.strip_prefix('：').or_else(|| rest.strip_prefix(':'))?;
    Some((rest.trim_start(), false))
}

fn fence_marker(line: &str) -> Option<(u8, usize)> {
    let marker = *line.as_bytes().first()?;
    if !matches!(marker, b'`' | b'~') {
        return None;
    }
    let count = line.bytes().take_while(|byte| *byte == marker).count();
    (count >= 3).then_some((marker, count))
}

/// 引号及行内代码中的标点不开始一个新的用户请求。
fn clauses(line: &str) -> Vec<(&str, bool)> {
    let mut result = Vec::new();
    let mut start = 0;
    let mut quote_end = None;
    let mut code_width = 0;
    let mut chars = line.char_indices().peekable();
    while let Some((at, ch)) = chars.next() {
        if ch == '`' && quote_end.is_none() {
            let mut count = 1;
            while chars.next_if(|(_, next)| *next == '`').is_some() {
                count += 1;
            }
            if code_width == 0 {
                code_width = count;
            } else if code_width == count {
                code_width = 0;
            }
            continue;
        }
        if code_width != 0 {
            continue;
        }
        if let Some(end) = quote_end {
            if ch == end {
                quote_end = None;
            }
            continue;
        }
        quote_end = match ch {
            '“' => Some('”'),
            '「' => Some('」'),
            '『' => Some('』'),
            '‘' => Some('’'),
            '"' => Some('"'),
            _ => None,
        };
        let sentence_end = matches!(ch, '。' | '！' | '？' | '?' | '!' | ';' | '；');
        if sentence_end || matches!(ch, ',' | '，') {
            result.push((&line[start..at], sentence_end));
            start = at + ch.len_utf8();
        }
    }
    result.push((&line[start..], true));
    result
}

fn cli_count(target: &str) -> Option<usize> {
    let words = target.split(|ch: char| !ch.is_ascii_alphanumeric());
    let has_cli = |name: &str| words.clone().any(|word| word.eq_ignore_ascii_case(name));
    let named = ["codex", "claude", "grok"]
        .into_iter()
        .filter(|name| has_cli(name))
        .count();
    if named >= 2 || !has_cli("cli") {
        return (named != 0).then_some(named);
    }
    if ["三个", "3个", "三种"]
        .iter()
        .any(|value| target.contains(value))
    {
        Some(3)
    } else if ["两个", "2个", "两种"]
        .iter()
        .any(|value| target.contains(value))
    {
        Some(2)
    } else {
        Some(1)
    }
}

/// “调用三个 CLI，各生成图片”允许前一从句给出派发目标。
fn dispatch_action<'a>(
    clause: &'a str,
    prior_count: &mut Option<usize>,
) -> (&'a str, Option<usize>) {
    if let (Some(count), Some(action)) = (prior_count.take(), strip_prefix(clause, EACH_PREFIXES)) {
        return (action.trim_start(), Some(count));
    }
    let verb_target = strip_prefix(clause, DISPATCH_VERBS);
    let target = verb_target.unwrap_or(clause).trim_start();
    if let Some(at) = ACTIONS
        .iter()
        .filter_map(|action| target.find(action))
        .min()
    {
        let subject = target[..at].trim_end();
        if !subject.contains(['`', '"', '“', '「', '『', '‘'])
            && !NON_REQUEST_MARKERS
                .iter()
                .any(|marker| subject.contains(marker))
            && (verb_target.is_some() || EACH_PREFIXES.iter().any(|each| subject.ends_with(each)))
        {
            if let Some(count) = cli_count(subject) {
                return (&target[at..], Some(count));
            }
        }
    } else {
        *prior_count = verb_target.and_then(cli_count);
    }
    (clause, None)
}

fn action_title(clause: &str, count: Option<usize>) -> Option<String> {
    let action = ACTIONS
        .iter()
        .copied()
        .find(|action| clause.starts_with(action))?;
    let raw_object = &clause[action.len()..];
    // 先识别完整路径，避免将“查看D:\路径”截成“查看D”。
    if raw_object.contains(['\\', '/', '`', '<', '>', '{', '}', '[', ']']) {
        return None;
    }
    let object = raw_object.split(['：', ':']).next()?.trim();
    let classifiers = ["一张", "一幅", "一个", "一份", "一下", "一篇", "一些"];
    let object = strip_prefix(object, &classifiers)
        .unwrap_or(object)
        .trim_start();
    let endings = ["并返回给我", "返回给我", "交付给我", "给我", "谢谢"];
    let object = endings
        .iter()
        .find_map(|ending| object.strip_suffix(ending))
        .unwrap_or(object);
    let object = object.trim_matches([' ', '「', '」', '“', '”', '"', '。', '！', '？']);
    if object.is_empty()
        || object.chars().count() > 28
        || ["示例如下", "如下所示", "功能介绍"]
            .iter()
            .any(|ending| object.ends_with(ending))
        || object.split_whitespace().any(|word| {
            word.len() >= 24
                && word.bytes().filter(u8::is_ascii_alphanumeric).count() * 5 > word.len() * 4
        })
    {
        return None;
    }
    let target = match count {
        Some(2) => "两个 CLI 分别",
        Some(3) => "三个 CLI 分别",
        _ => "",
    };
    let title = format!("{target}{action}{object}");
    (title.chars().count() <= 32).then_some(title)
}

/// 正向请求必须位于独立从句开头。拿不准时继续保留自动命名资格。
pub(super) fn summarize(input: &str) -> Option<String> {
    let mut fence = None;
    let mut in_example = false;
    let mut fallback = None;
    let mut role_followup = None;
    for raw in input.lines() {
        let line = raw.trim_start();
        if let Some((opening, width)) = fence {
            if fence_marker(line).is_some_and(|(closing, count)| {
                closing == opening && count >= width && line[count..].trim().is_empty()
            }) {
                fence = None;
                in_example = false;
            }
            continue;
        }
        if line.trim().is_empty() {
            in_example = false;
            continue;
        }
        if raw.starts_with('\t')
            || raw.starts_with("    ")
            || line.starts_with(['>', '#', '<'])
            || line.starts_with("[引用")
            || line.starts_with("[附件")
            || line.contains("AGENTS.md instructions")
        {
            continue;
        }
        let line = strip_prefix(line, &["- ", "* ", "+ "]).unwrap_or(line);
        if let Some((opening, width)) = fence_marker(line) {
            if opening == b'~' || !line[width..].contains('`') {
                fence = Some((opening, width));
            }
            continue;
        }
        let mut role_sentence = false;
        let mut ignored_sentence = false;
        let mut dispatch_count = None;
        for (fragment, ends_sentence) in clauses(line) {
            let fragment = fragment.trim();
            let task = task_label(fragment);
            if task.is_some_and(|(_, resets_context)| resets_context) {
                in_example = false;
                ignored_sentence = false;
                role_sentence = false;
            }
            let body = task.map(|(body, _)| body).unwrap_or(fragment);
            if let Some((opening, width)) = fence_marker(body) {
                if opening == b'~' || !body[width..].contains('`') {
                    fence = Some((opening, width));
                    ignored_sentence = true;
                }
            } else if strip_prefix(body, EXAMPLE_PREFIXES).is_some() {
                ignored_sentence = true;
                in_example |= ends_sentence && body.ends_with(['：', ':']);
            } else if strip_prefix(body, CONDITION_PREFIXES).is_some() {
                ignored_sentence = true;
            } else if strip_prefix(body, ROLE_PREFIXES).is_some() {
                role_sentence = true;
            } else if !in_example && !ignored_sentence {
                let mut request = body;
                let mut explicit = task.is_some();
                while let Some(rest) = strip_prefix(request, REQUEST_PREFIXES) {
                    explicit = true;
                    request = after_label(rest);
                }
                request = strip_prefix(request, &["先", "重新", "继续"])
                    .unwrap_or(request)
                    .trim_start();
                let (request, count) = dispatch_action(request, &mut dispatch_count);
                if let Some(title) = action_title(request, count) {
                    match (role_sentence, explicit) {
                        (false, true) => return Some(title),
                        (false, false) => {
                            fallback.get_or_insert(title);
                        }
                        (true, true) => {
                            role_followup.get_or_insert(title);
                        }
                        (true, false) => {}
                    }
                }
            }
            if ends_sentence {
                ignored_sentence = false;
                role_sentence = false;
                dispatch_count = None;
            }
        }
    }
    role_followup.or(fallback)
}

fn topic_phrase(text: &str) -> Option<&str> {
    let text = text.trim_matches([' ', '，', ',', '。', '！', '？', '?', '：', ':']);
    (text.chars().count() <= 24
        && text.chars().filter(|ch| ch.is_alphabetic()).count() >= 3
        && !text.contains([
            '\u{fffd}', '\\', '/', '`', '<', '>', '{', '}', '[', ']', '@', '=', '#', '"', '\'',
            '“', '”',
        ])
        && !text.chars().any(char::is_control)
        && !text.split_whitespace().any(|word| {
            word.len() >= 16
                && word
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        })
        && !text.contains("示例")
        && !text.contains("例如"))
    .then_some(text)
}

fn summarize_first(input: &str) -> String {
    if let Some(title) = summarize(input) {
        return title;
    }
    let input = input.trim();
    if input.is_empty() || input.starts_with("[附件") && !input.contains('\n') {
        return "附件会话".into();
    }
    if ["你好", "您好", "嗨", "哈喽", "hi", "hello", "hey"]
        .iter()
        .any(|greeting| {
            input
                .trim_end_matches(['！', '。', '!', '.'])
                .eq_ignore_ascii_case(greeting)
        })
    {
        return "问候交流".into();
    }
    // 问句和现象描述用去掉语气词的主题。复杂上下文沿用上面的严格任务识别。
    let line = input.lines().next().unwrap_or_default();
    if line.starts_with(['>', '#', '<', '`', '~', '['])
        || strip_prefix(line, ROLE_PREFIXES).is_some()
        || strip_prefix(line, EXAMPLE_PREFIXES).is_some()
        || strip_prefix(line, CONDITION_PREFIXES).is_some()
        || line.contains("AGENTS.md instructions")
    {
        return "资料讨论".into();
    }
    let sentence = line
        .split(['。', '！', '？', '?'])
        .next()
        .unwrap_or_default();
    for (marker, category) in [
        ("为什么", "原因"),
        ("怎么", "方法"),
        ("如何", "方法"),
        ("是什么", "说明"),
    ] {
        if let Some((before, after)) = sentence.split_once(marker) {
            let topic = if after.trim().is_empty() {
                before
            } else {
                after
            };
            let topic = topic.split('，').next().unwrap_or(topic);
            let topic = topic
                .split_once("这么")
                .or_else(|| topic.split_once("那么"))
                .map_or(topic, |(prefix, _)| prefix);
            if let Some(topic) = topic_phrase(topic) {
                if let Some(context) = before
                    .trim_end_matches('，')
                    .strip_suffix('后')
                    .and_then(topic_phrase)
                {
                    if context.chars().count() + topic.chars().count() <= 26 {
                        return format!("{context}后的{topic}");
                    }
                }
                return format!("{topic}{category}");
            }
        }
    }
    let sentence = strip_prefix(sentence, &["我发现", "目前", "现在"]).unwrap_or(sentence);
    for marker in [
        "都是",
        "总是",
        "一直",
        "无法",
        "不能",
        "看不到",
        "不显示",
        "很慢",
        "失败",
    ] {
        if let Some(topic) = sentence
            .split_once(marker)
            .and_then(|(topic, _)| topic_phrase(topic))
        {
            return format!("{topic}问题");
        }
    }
    let lower = sentence.to_ascii_lowercase();
    for prefix in [
        "why is ",
        "why does ",
        "how can i ",
        "how to ",
        "what is ",
        "what are ",
        "please ",
    ] {
        if lower.starts_with(prefix) {
            if let Some(topic) = topic_phrase(&sentence[prefix.len()..]) {
                return format!("{topic} · 咨询");
            }
        }
    }
    if let Some(topic) = sentence
        .split(['，', ',', '；', ';'])
        .next()
        .and_then(topic_phrase)
    {
        return format!("{topic} · 讨论");
    }
    "任务讨论".into()
}

#[cfg(test)]
#[path = "chat_title_tests.rs"]
mod tests;

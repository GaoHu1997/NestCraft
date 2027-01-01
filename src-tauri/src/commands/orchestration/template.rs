//! CR-213：任务模板、全局模板、安全裁剪与预览确认。模板只保存可复用配置，不保存运行痕迹。
use super::{flow, store, types::*};
use crate::models::{new_id, now_ms};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateSummary {
    pub id: String,
    pub scope: String,
    pub project_id: Option<String>,
    pub name: String,
    pub description: String,
    pub direction: String,
    pub node_count: usize,
    pub steps: Vec<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateDetail {
    #[serde(flatten)]
    pub summary: TemplateSummary,
    pub definition: FlowDefinition,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultTemplateInput {
    pub key: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub definition: FlowDefinition,
}

const DEFAULTS_SEEDED_KEY: &str = "defaults.cr220.v1";

/// CR-220：一次性写入既有全局模板（正向开发/逆向整理/重构前重大问题分析）。
/// 它们与其它全局模板完全同类；只初始化一次，之后编辑或删除不会被重新写回。
pub fn seed_defaults(conn: &Connection, defaults: &[DefaultTemplateInput]) -> Result<bool, String> {
    if defaults.is_empty() {
        return Ok(false);
    }
    let seeded: Option<String> = conn
        .query_row(
            "SELECT value FROM orchestration_template_meta WHERE key=?1",
            [DEFAULTS_SEEDED_KEY],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    if seeded.is_some() {
        return Ok(false);
    }
    let mut seen_keys = std::collections::HashSet::new();
    for item in defaults {
        let key = item.key.trim();
        if key.is_empty() || key.chars().count() > 100 || !seen_keys.insert(key.to_string()) {
            return Err("默认模板标识为空、重复或过长".into());
        }
        let name = item.name.trim();
        if name.is_empty() || name.chars().count() > 100 {
            return Err("模板名称需1～100字".into());
        }
        if item.description.chars().count() > 2000 {
            return Err("模板说明不能超过2000字".into());
        }
        let existing: Option<String> = conn
            .query_row(
                "SELECT id FROM orchestration_template WHERE id=?1 OR (scope='global' AND name=?2) LIMIT 1",
                params![key, name],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| error.to_string())?;
        if existing.is_some() {
            continue;
        }
        validate_deliverables(&item.definition)?;
        let definition = sanitize_definition(&item.definition);
        validate_definition(&definition)?;
        let data = serde_json::to_string(&definition).map_err(|error| error.to_string())?;
        if data.len() > 2 * 1024 * 1024 {
            return Err("模板定义过大，请精简节点或提示词。".into());
        }
        let now = now_ms();
        conn.execute(
            "INSERT INTO orchestration_template(id,scope,projectId,name,description,definitionJson,createdAt,updatedAt) VALUES(?1,'global',NULL,?2,?3,?4,?5,?5)",
            params![key, name, item.description.trim(), data, now],
        )
        .map_err(|error| error.to_string())?;
    }
    conn.execute(
        "INSERT INTO orchestration_template_meta(key,value) VALUES(?1,'1') ON CONFLICT(key) DO UPDATE SET value='1'",
        [DEFAULTS_SEEDED_KEY],
    )
    .map_err(|error| error.to_string())?;
    Ok(true)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveTemplateInput {
    #[serde(default)]
    pub project_id: Option<String>,
    pub scope: String,
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub definition: Option<FlowDefinition>,
    /// CR-233：编辑既有模板时以客户端读取的 updatedAt 做条件更新；新建时忽略。
    #[serde(default)]
    pub expected_updated_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateFlowFromTemplateInput {
    pub project_id: String,
    pub scope: String,
    pub template_id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplatePreviewPayload {
    pub name: String,
    pub scope: String,
    #[serde(default)]
    pub description: String,
    pub steps: Vec<String>,
    pub definition: FlowDefinition,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmTemplatePreviewInput {
    #[serde(default)]
    pub project_id: Option<String>,
    pub payload: TemplatePreviewPayload,
    pub preview_hash: String,
}

fn template_row(conn: &Connection, id: &str) -> Result<TemplateDetail, String> {
    let (id, scope, project_id, name, description, data, created_at, updated_at): (
        String,
        String,
        Option<String>,
        String,
        String,
        String,
        i64,
        i64,
    ) = conn
        .query_row(
            "SELECT id,scope,projectId,name,description,definitionJson,createdAt,updatedAt FROM orchestration_template WHERE id=?1",
            [id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                ))
            },
        )
        .map_err(|_| "模板不存在或不属于当前项目".to_string())?;
    let definition: FlowDefinition =
        serde_json::from_str(&data).map_err(|error| format!("模板定义损坏：{error}"))?;
    let steps = definition
        .nodes
        .iter()
        .filter(|node| !matches!(node.kind.as_str(), "start" | "end"))
        .map(|node| node.title.clone())
        .collect::<Vec<_>>();
    Ok(TemplateDetail {
        summary: TemplateSummary {
            id,
            scope,
            project_id,
            name,
            description,
            direction: definition.direction().to_string(),
            node_count: definition.nodes.len(),
            steps,
            created_at,
            updated_at,
        },
        definition,
    })
}

/// 列出当前项目可见模板：项目模板只含本项目，全局模板任一项目均可见同一份。
pub fn list(conn: &Connection, project_id: &str) -> Result<Vec<TemplateSummary>, String> {
    store::project(conn, project_id, None)?;
    let mut statement = conn
        .prepare(
            "SELECT id FROM orchestration_template WHERE scope='global' OR (scope='project' AND projectId=?1) ORDER BY CASE scope WHEN 'project' THEN 0 ELSE 1 END, updatedAt DESC, name",
        )
        .map_err(|error| error.to_string())?;
    let ids = statement
        .query_map([project_id], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    ids.iter()
        .map(|id| template_row(conn, id).map(|detail| detail.summary))
        .collect()
}

/// 校验项目上下文与模板可见性；项目模板跨项目访问按不存在处理。
pub fn get(
    conn: &Connection,
    project_id: &str,
    template_id: &str,
) -> Result<TemplateDetail, String> {
    store::project(conn, project_id, None)?;
    let detail = template_row(conn, template_id)?;
    if detail.summary.scope == "project" && detail.summary.project_id.as_deref() != Some(project_id)
    {
        return Err("模板不存在或不属于当前项目".into());
    }
    Ok(detail)
}

fn validate_definition(definition: &FlowDefinition) -> Result<(), String> {
    let issues: Vec<_> = flow::validate(definition)
        .into_iter()
        .filter(|issue| {
            matches!(
                issue.code.as_str(),
                "SCHEMA"
                    | "NODE_ID"
                    | "NODE_FIELD"
                    | "NODE_TYPE"
                    | "EDGE_DUP"
                    | "EDGE_ENDPOINT"
                    | "EDGE_KIND"
            )
        })
        .collect();
    if issues.is_empty() {
        return Ok(());
    }
    Err(serde_json::to_string(&issues).unwrap_or_else(|_| "模板定义无效".into()))
}

fn prepare_editable_definition(definition: &FlowDefinition) -> Result<FlowDefinition, String> {
    validate_deliverables(definition)?;
    let clean = sanitize_definition(definition);
    let issues: Vec<_> = flow::validate(&clean)
        .into_iter()
        .filter(|issue| {
            matches!(
                issue.code.as_str(),
                "START" | "START_EDGE" | "END_EDGE" | "UNREACHABLE" | "CYCLE" | "SOURCE"
            ) || issue.code.starts_with("RETURN_")
        })
        .collect();
    if !issues.is_empty() {
        return Err(serde_json::to_string(&issues).unwrap_or_else(|_| "模板结构无效".into()));
    }
    validate_definition(&clean)?;
    Ok(clean)
}

fn declaration_has_local_path(location: &str) -> bool {
    let lower = location.to_ascii_lowercase();
    (lower.contains("file:/") || lower.contains("file:\\"))
        || location.contains("\\\\")
        || location.as_bytes().windows(3).any(|part| {
            part[0].is_ascii_alphabetic() && part[1] == b':' && matches!(part[2], b'/' | b'\\')
        })
        || location.char_indices().any(|(index, ch)| {
            if !matches!(ch, '/' | '\\' | '~') {
                return false;
            }
            let prefix = &lower[..index];
            if ch == '/' && (prefix.ends_with("http:") || prefix.ends_with("https:")) {
                return false;
            }
            index == 0
                || location[..index]
                    .chars()
                    .next_back()
                    .is_some_and(|previous| {
                        previous.is_whitespace()
                            || matches!(
                                previous,
                                ':' | '：'
                                    | '\"'
                                    | '\''
                                    | '`'
                                    | '“'
                                    | '”'
                                    | '‘'
                                    | '’'
                                    | '('
                                    | ')'
                                    | '（'
                                    | '）'
                                    | '['
                                    | ']'
                                    | '【'
                                    | '】'
                                    | '{'
                                    | '}'
                                    | '<'
                                    | '>'
                                    | '《'
                                    | '》'
                                    | ','
                                    | '，'
                                    | ';'
                                    | '；'
                                    | '='
                                    | '→'
                            )
                    })
        })
}

fn validate_deliverables(definition: &FlowDefinition) -> Result<(), String> {
    for node in &definition.nodes {
        let Some(value) = node.config.get("deliverables") else {
            continue;
        };
        let items = value.as_array().ok_or("交付物声明必须是列表")?;
        if items.len() > 100 {
            return Err("单个节点交付物声明不能超过100项".into());
        }
        let mut locations = std::collections::HashSet::new();
        for (index, item) in items.iter().enumerate() {
            let error = |reason: &str| format!("节点「{}」交付物{}：{reason}", node.id, index + 1);
            let mut location = "";
            for (key, limit) in [("name", 100), ("type", 100), ("location", 2000)] {
                let raw = item.get(key).and_then(Value::as_str).unwrap_or("");
                let text = raw.trim();
                if text.is_empty() || raw.chars().count() > limit {
                    return Err(error(&format!("{key}需1～{limit}字")));
                }
                if key == "location" {
                    location = text;
                }
            }
            let storage = item.get("storage").and_then(Value::as_str);
            if !matches!(storage, Some("session" | "file" | "managed" | "database")) {
                return Err(error("storage无效"));
            }
            if !matches!(
                item.get("purpose").and_then(Value::as_str),
                Some("final" | "internal")
            ) {
                return Err(error("purpose无效"));
            }
            if item.get("required").and_then(Value::as_bool).is_none() {
                return Err(error("required必须为布尔值"));
            }
            if location.chars().any(char::is_control) || declaration_has_local_path(location) {
                return Err(error("位置不能包含本机绝对路径或控制字符"));
            }
            if matches!(storage, Some("file" | "managed"))
                && (location.split(['/', '\\']).any(|part| part == "..")
                    || location
                        .split(['/', '\\'])
                        .next()
                        .is_some_and(|part| part.contains(':')))
            {
                return Err(error("文件位置必须为安全相对路径，不能包含向上越界或URI"));
            }
            if storage != Some("session")
                && !locations.insert((storage, location.replace('\\', "/")))
            {
                return Err(error("同一存放方式的交付位置不能重复"));
            }
        }
    }
    Ok(())
}

/// 模板定义安全裁剪：复制任务、从任务制模、AI 预览保存共用。
pub fn sanitize_definition(definition: &FlowDefinition) -> FlowDefinition {
    let mut clean = definition.clone();
    for node in &mut clean.nodes {
        node.config = sanitize_value(&node.config);
        if node.kind == "start" {
            if !node.config.is_object() {
                node.config = json!({});
            }
            if let Some(config) = node.config.as_object_mut() {
                config.insert("trigger".into(), json!("manual"));
                config.remove("cron");
                config.remove("nextPlannedAt");
                config.remove("enabled");
            }
        }
    }
    clean
}

fn is_sensitive_key(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "requirementsource"
            | "sourcefiles"
            | "sourcepaths"
            | "sourcemanifest"
            | "manifesthash"
            | "snapshotid"
            | "sourcehash"
            | "baselinehash"
            | "candidatehash"
            | "projectid"
            | "projectroot"
            | "rooturi"
            | "rootpath"
            | "workspaceroot"
            | "workingdirectory"
            | "cwd"
            | "credentials"
            | "credential"
            | "apikey"
            | "api_key"
            | "token"
            | "accesstoken"
            | "refreshtoken"
            | "secret"
            | "password"
            | "passphrase"
            | "privatekey"
            | "env"
            | "environment"
            | "mcpconfig"
            | "mcpservers"
            | "sessionid"
            | "runid"
            | "taskid"
            | "executiontaskid"
            | "attemptid"
            | "artifact"
            | "artifacts"
            | "logs"
            | "messages"
            | "approvals"
            | "history"
            | "runs"
            | "run"
            | "snapshot"
            | "publishedversionid"
            | "draftplanhash"
            | "publishedplanhash"
            | "trustedprograms"
    ) || lower.starts_with("nodecommand")
}

fn sanitize_value(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (key, item) in map {
                if key == "inputFiles" {
                    out.insert(key.clone(), json!([]));
                    continue;
                }
                if is_sensitive_key(key) {
                    continue;
                }
                out.insert(key.clone(), sanitize_value(item));
            }
            Value::Object(out)
        }
        Value::Array(items) => Value::Array(items.iter().map(sanitize_value).collect()),
        Value::String(text) => Value::String(redact_text(text)),
        other => other.clone(),
    }
}

fn redact_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut word = String::new();
    let mut redact_next = false;
    let flush = |word: &mut String, redact_next: &mut bool, out: &mut String| {
        if word.is_empty() {
            return;
        }
        let trimmed = word.trim_matches(|c: char| {
            matches!(
                c,
                '"' | '\''
                    | ','
                    | ';'
                    | ':'
                    | '('
                    | ')'
                    | '['
                    | ']'
                    | '{'
                    | '}'
                    | '，'
                    | '。'
                    | '；'
                    | '：'
            )
        });
        let lower = trimmed.to_ascii_lowercase();
        let trigger = matches!(
            lower.as_str(),
            "bearer"
                | "authorization:"
                | "token="
                | "apikey="
                | "api_key="
                | "secret="
                | "password="
        );
        if trigger {
            out.push_str(word);
            *redact_next = true;
        } else if !trimmed.is_empty()
            && (*redact_next || looks_secret(&lower) || looks_local_path(trimmed))
        {
            out.push_str(&word.replace(trimmed, "[已脱敏]"));
            *redact_next = false;
        } else {
            out.push_str(word);
            *redact_next = false;
        }
        word.clear();
    };
    for ch in text.chars() {
        if ch.is_whitespace() {
            flush(&mut word, &mut redact_next, &mut out);
            out.push(ch);
        } else {
            word.push(ch);
        }
    }
    flush(&mut word, &mut redact_next, &mut out);
    out
}

fn looks_secret(lower: &str) -> bool {
    [
        "sk-",
        "sk_",
        "ghp_",
        "github_pat_",
        "xoxb-",
        "xoxp-",
        "akia",
        "aiza",
    ]
    .iter()
    .any(|prefix| lower.starts_with(prefix))
}

fn looks_local_path(word: &str) -> bool {
    let lower = word.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return false;
    }
    if lower.starts_with("file://") {
        return true;
    }
    let bytes = word.as_bytes();
    if bytes.len() >= 4
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'\\' | b'/')
    {
        return true;
    }
    if word.starts_with("\\\\") {
        return true;
    }
    [
        "/home/",
        "/users/",
        "/root/",
        "/workspace/",
        "/tmp/",
        "/var/",
    ]
    .iter()
    .any(|prefix| lower.starts_with(prefix))
}

/// 新建或编辑模板。编辑时范围与所属项目不可改变；全局模板任一项目可编辑同一份。
pub fn save(conn: &Connection, input: &SaveTemplateInput) -> Result<TemplateDetail, String> {
    let scope = input.scope.trim();
    if !matches!(scope, "project" | "global") {
        return Err("模板范围必须是项目模板或全局模板".into());
    }
    let name = input.name.trim();
    if name.is_empty() || name.chars().count() > 100 {
        return Err("模板名称需1～100字".into());
    }
    if input.description.chars().count() > 2000 {
        return Err("模板说明不能超过2000字".into());
    }
    let project_id = input
        .project_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let now = now_ms();
    let id = if let Some(existing_id) = input.id.as_deref() {
        let existing = template_row(conn, existing_id)?;
        if existing.summary.scope != scope {
            return Err("模板适用范围创建后不可更改，请另存为新模板。".into());
        }
        if existing.summary.scope == "project" {
            let pid = project_id.ok_or("编辑项目模板缺少项目上下文")?;
            store::project(conn, pid, None)?;
            if existing.summary.project_id.as_deref() != Some(pid) {
                return Err("模板不存在或不属于当前项目".into());
            }
        } else if let Some(pid) = project_id {
            store::project(conn, pid, None)?;
        }
        let definition = match &input.definition {
            Some(definition) => prepare_editable_definition(definition)?,
            None => existing.definition.clone(),
        };
        validate_definition(&definition)?;
        let data = serde_json::to_string(&definition).map_err(|error| error.to_string())?;
        if data.len() > 2 * 1024 * 1024 {
            return Err("模板定义过大，请精简节点或提示词。".into());
        }
        // CR-233：编辑器携带读取时的 updatedAt；条件更新避免预览期间覆盖另一窗口的新版本。
        // 旧调用省略该字段时保留既有兼容行为，新模板编辑器始终传值。
        let expected = input
            .expected_updated_at
            .unwrap_or(existing.summary.updated_at);
        let changed = conn.execute(
            "UPDATE orchestration_template SET name=?1,description=?2,definitionJson=?3,updatedAt=?4 WHERE id=?5 AND updatedAt=?6",
            params![name, input.description, data, now, existing_id, expected],
        )
        .map_err(|error| {
            if error.to_string().contains("UNIQUE") {
                format!("{}中已存在同名模板「{name}」", scope_label(scope))
            } else {
                error.to_string()
            }
        })?;
        if changed != 1 {
            return Err("模板已被其他窗口更新。当前草稿已保留，请重新载入并对比后再保存。".into());
        }
        existing_id.to_string()
    } else {
        let stored_project = if scope == "project" {
            let pid = project_id.ok_or("新建项目模板缺少所属项目")?;
            store::project(conn, pid, None)?;
            Some(pid)
        } else {
            if let Some(pid) = project_id {
                store::project(conn, pid, None)?;
            }
            None
        };
        let definition = input.definition.as_ref().ok_or("新建模板缺少流程定义")?;
        let definition = prepare_editable_definition(definition)?;
        validate_definition(&definition)?;
        let data = serde_json::to_string(&definition).map_err(|error| error.to_string())?;
        if data.len() > 2 * 1024 * 1024 {
            return Err("模板定义过大，请精简节点或提示词。".into());
        }
        let id = new_id("tpl");
        conn.execute(
            "INSERT INTO orchestration_template(id,scope,projectId,name,description,definitionJson,createdAt,updatedAt) VALUES(?1,?2,?3,?4,?5,?6,?7,?7)",
            params![id, scope, stored_project, name, input.description, data, now],
        )
        .map_err(|error| {
            if error.to_string().contains("UNIQUE") {
                format!("{}中已存在同名模板「{name}」", scope_label(scope))
            } else {
                error.to_string()
            }
        })?;
        id
    };
    template_row(conn, &id)
}

fn scope_label(scope: &str) -> &'static str {
    if scope == "global" {
        "全局模板"
    } else {
        "项目模板"
    }
}

/// 删除模板：任一未删除任务启用定时或存在活动运行时阻止；不修改已创建任务。
pub fn delete(conn: &Connection, project_id: &str, template_id: &str) -> Result<(), String> {
    get(conn, project_id, template_id)?;
    let blocking: Option<String> = conn
        .query_row(
            "SELECT f.name FROM orchestration_flow f WHERE f.templateId=?1 AND f.deletedAt IS NULL AND (f.enabled=1 OR EXISTS(SELECT 1 FROM orchestration_run r WHERE r.projectId=f.projectId AND r.flowId=f.id AND r.status IN ('queued','running','stopping','waiting_human'))) LIMIT 1",
            [template_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| error.to_string())?;
    if let Some(name) = blocking {
        return Err(format!(
            "任务「{name}」正在运行或已启用定时，请先停止并关闭定时后再删除模板。"
        ));
    }
    conn.execute(
        "DELETE FROM orchestration_template WHERE id=?1",
        [template_id],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

/// 从模板创建独立任务：读取服务端模板定义并安全裁剪，记录来源模板用于删除保护。
pub fn create_flow(
    conn: &Connection,
    input: &CreateFlowFromTemplateInput,
) -> Result<FlowDetail, String> {
    store::project(conn, &input.project_id, Some(&input.scope))?;
    let name = input.name.trim();
    if name.is_empty() || name.chars().count() > 100 {
        return Err("任务名称需1～100字".into());
    }
    let template = get(conn, &input.project_id, &input.template_id)?;
    let definition = sanitize_definition(&template.definition);
    validate_definition(&definition)?;
    let data = serde_json::to_string(&definition).map_err(|error| error.to_string())?;
    let flow_id = new_id("flow");
    let now = now_ms();
    conn.execute(
        "INSERT INTO orchestration_flow(id,projectId,scope,name,description,draftRevision,draftJson,createdAt,updatedAt,templateId) VALUES(?1,?2,?3,?4,?5,1,?6,?7,?7,?8)",
        params![
            flow_id,
            input.project_id,
            input.scope,
            name,
            template.summary.description,
            data,
            now,
            input.template_id
        ],
    )
    .map_err(|error| {
        if error.to_string().contains("UNIQUE") {
            "已有同名任务，请更换任务名称。".to_string()
        } else {
            error.to_string()
        }
    })?;
    store::event(
        conn,
        &input.project_id,
        Some(&flow_id),
        None,
        None,
        "flow_created",
        json!({"templateId":input.template_id}),
    )?;
    flow::get(conn, &input.project_id, &flow_id)
}

/// AI 工具预览：只读生成模板定义与预览哈希，不写数据库。
pub fn draft_preview(
    conn: &Connection,
    project_id: Option<&str>,
    name: &str,
    scope: &str,
    description: &str,
    steps: &[String],
) -> Result<Value, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 100 {
        return Err("模板名称需1～100字".into());
    }
    if description.chars().count() > 2000 {
        return Err("模板说明不能超过2000字".into());
    }
    if !matches!(scope, "project" | "global") {
        return Err("scope 只能是 project 或 global".into());
    }
    if steps.is_empty() || steps.len() > 12 {
        return Err("steps 需要1～12个步骤".into());
    }
    let cleaned: Vec<String> = steps.iter().map(|step| step.trim().to_string()).collect();
    if cleaned
        .iter()
        .any(|title| title.is_empty() || title.chars().count() > 80)
    {
        return Err("每个步骤标题需1～80字".into());
    }
    if scope == "project" {
        let pid = project_id.ok_or("缺少项目上下文：请先选择目标项目，或显式选择全局模板")?;
        store::project(conn, pid, None)?;
    } else if let Some(pid) = project_id {
        store::project(conn, pid, None)?;
    }
    let definition = build_forward_definition(conn, &cleaned)?;
    let definition = sanitize_definition(&definition);
    let payload = TemplatePreviewPayload {
        name: name.to_string(),
        scope: scope.to_string(),
        description: description.to_string(),
        steps: cleaned,
        definition,
    };
    let preview_hash =
        store::hash(serde_json::to_string(&payload).map_err(|error| error.to_string())?);
    let warnings = preview_warnings(conn, &payload.definition)?;
    Ok(json!({
        "kind": "orchestration_template_preview",
        "previewHash": preview_hash,
        "name": payload.name,
        "scope": payload.scope,
        "description": payload.description,
        "steps": payload.steps,
        "definition": payload.definition,
        "warnings": warnings,
        "scopeNotice": if scope == "global" { "保存为全局模板后，其他项目也可见、可用，有权限者可管理；只包含通用配置。" } else { "保存为项目模板后，仅当前项目可见、可用。" }
    }))
}

fn preview_warnings(conn: &Connection, definition: &FlowDefinition) -> Result<Vec<String>, String> {
    let mut warnings = vec![];
    let executors = super::executors::snapshot(conn).unwrap_or_default();
    let has_executor = executors
        .iter()
        .any(|executor| executor.available && !executor.models.is_empty());
    if !has_executor {
        warnings.push("当前没有可用执行器或模型；套用模板后需在节点中选择 CLI 与模型。".into());
    }
    if definition.nodes.iter().any(|node| {
        node.kind == "review" && node.config["members"].as_array().is_none_or(Vec::is_empty)
    }) {
        warnings.push("评审节点尚未配置评审 CLI；套用模板后请补全评审成员。".into());
    }
    Ok(warnings)
}

fn build_forward_definition(conn: &Connection, steps: &[String]) -> Result<FlowDefinition, String> {
    let executors = super::executors::snapshot(conn).unwrap_or_default();
    let executor = executors
        .iter()
        .find(|executor| executor.available && !executor.models.is_empty());
    let model = executor.and_then(|executor| executor.models.first());
    let cli = executor
        .map(|executor| executor.id.clone())
        .unwrap_or_default();
    let provider_id = model
        .map(|model| model.provider_id.clone())
        .unwrap_or_default();
    let model_id = model
        .map(|model| model.model_id.clone())
        .unwrap_or_default();
    let effort = model
        .and_then(|model| model.default_effort.clone())
        .unwrap_or_default();
    let permission = executor
        .map(|executor| executor.default_permission.clone())
        .unwrap_or_else(|| "default".into());
    let mut nodes = vec![FlowNode {
        id: "start".into(),
        kind: "start".into(),
        title: "开始".into(),
        x: 240.0,
        y: 0.0,
        config: json!({
            "trigger": "manual",
            "timezone": "Asia/Shanghai",
            "catchUp": "skip",
            "overlap": "skip",
            "queueLimit": 1,
            "parallelism": 2
        }),
    }];
    let mut edges = vec![];
    let mut previous = "start".to_string();
    for (index, title) in steps.iter().enumerate() {
        let node_id = format!("step-{}", index + 1);
        let is_review = title.contains("评审") || title.contains("复核");
        let prompt = if is_review {
            format!("目标：{title}。\n\n读取上游输入与结果，逐项核对要求，记录通过或不通过、问题、证据和需要修改的位置。")
        } else {
            format!("目标：{title}。\n\n核对输入资料与约束，在当前任务范围内完成工作，说明依据、结果与未解决事项。")
        };
        let config = if is_review {
            let member = |role: &str| {
                json!({
                    "id": new_id("member"),
                    "cli": cli,
                    "providerId": provider_id,
                    "model": model_id,
                    "effort": effort,
                    "permission": permission,
                    "role": role
                })
            };
            let members = if executor.is_some() {
                json!([member("复核正确性与覆盖"), member("独立复核边界与遗漏")])
            } else {
                json!([])
            };
            json!({
                "input": "当前项目资料与上游输出",
                "reference": "项目设计与约定",
                "outputLabel": "",
                "inputFiles": [],
                "prompt": prompt,
                "members": members,
                "rounds": 1,
                "rule": "all_pass",
                "timeoutSec": 300
            })
        } else {
            json!({
                "input": "当前项目资料与上游输出",
                "reference": "项目设计与约定",
                "outputLabel": "",
                "inputFiles": [],
                "cli": cli,
                "providerId": provider_id,
                "model": model_id,
                "effort": effort,
                "permission": permission,
                "prompt": prompt,
                "timeoutSec": 1800,
                "retries": 0
            })
        };
        nodes.push(FlowNode {
            id: node_id.clone(),
            kind: if is_review {
                "review".into()
            } else {
                "exec".into()
            },
            title: title.clone(),
            x: 240.0,
            y: 110.0 * (index as f64 + 1.0),
            config,
        });
        edges.push(FlowEdge {
            id: format!("edge-{previous}-{node_id}"),
            from: previous,
            to: node_id.clone(),
            condition: None,
            kind: None,
        });
        previous = node_id;
    }
    nodes.push(FlowNode {
        id: "end".into(),
        kind: "end".into(),
        title: "结束".into(),
        x: 240.0,
        y: 110.0 * (steps.len() as f64 + 1.0),
        config: json!({"status":"succeeded"}),
    });
    edges.push(FlowEdge {
        id: format!("edge-{previous}-end"),
        from: previous,
        to: "end".into(),
        condition: None,
        kind: None,
    });
    Ok(FlowDefinition {
        schema_version: 1,
        direction: "forward".into(),
        origin: "manual".into(),
        nodes,
        edges,
    })
}

/// 用户确认 AI 预览后保存：规范化 payload 哈希必须一致，防止改动后沿用旧确认。
pub fn confirm_preview(
    conn: &Connection,
    input: &ConfirmTemplatePreviewInput,
) -> Result<TemplateDetail, String> {
    let payload = &input.payload;
    let expected = store::hash(serde_json::to_string(payload).map_err(|error| error.to_string())?);
    if expected != input.preview_hash {
        return Err("预览内容已变化，请重新生成预览后再确认保存。".into());
    }
    save(
        conn,
        &SaveTemplateInput {
            project_id: input.project_id.clone(),
            scope: payload.scope.clone(),
            id: None,
            name: payload.name.clone(),
            description: payload.description.clone(),
            definition: Some(payload.definition.clone()),
            expected_updated_at: None,
        },
    )
}

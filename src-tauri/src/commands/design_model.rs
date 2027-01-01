//! CR-216：数据库设计模型（一表一模型）持久化。
//!
//! 设计模型不再是项目 `docs/DB/*.md` 文件：一个模型就是一张数据表，存于应用 SQLite：
//! - `design_model`：每个模型（数据表）一行，名称由「中文名＋表名」组成；
//! - `design_model_field`：该表的字段结构；
//! - `design_model_feature`：模型与 Feature 的显式关联（挂在特性下的每个模型节点都对应一张表）。
//!
//! 本模块只读写应用数据库，不写项目文件、不执行被设计业务库的 SQL。

use crate::commands::orchestration::{store, with_conn};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::Path;

pub(crate) const FIELD_HEADER: [&str; 6] = ["序号", "字段名", "中文名", "类型", "是否必填", "备注"];
pub(crate) const FIELD_TABLE_MARKDOWN: &str = "| 序号 | 字段名 | 中文名 | 类型 | 是否必填 | 备注 |";

/// 幂等建表；由 `db.rs::migrate` 调用，同时读写入口自检（测试/旧连接不依赖迁移代数）。
pub(crate) fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS design_model (
            projectId TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
            id TEXT NOT NULL,
            modelKey TEXT NOT NULL,
            tableName TEXT NOT NULL,
            chineseName TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            contentHash TEXT NOT NULL,
            createdAt TEXT NOT NULL,
            updatedAt TEXT NOT NULL,
            PRIMARY KEY (projectId, id),
            UNIQUE (projectId, modelKey),
            UNIQUE (projectId, tableName)
        );
        CREATE INDEX IF NOT EXISTS idx_design_model_project ON design_model(projectId);
        CREATE TABLE IF NOT EXISTS design_model_field (
            projectId TEXT NOT NULL,
            modelId TEXT NOT NULL,
            ordinal INTEGER NOT NULL CHECK (ordinal > 0),
            fieldName TEXT NOT NULL,
            chineseName TEXT NOT NULL,
            dataType TEXT NOT NULL,
            required INTEGER NOT NULL CHECK (required IN (0, 1)),
            note TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (projectId, modelId, ordinal),
            UNIQUE (projectId, modelId, fieldName),
            FOREIGN KEY (projectId, modelId) REFERENCES design_model(projectId, id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS design_model_feature (
            projectId TEXT NOT NULL,
            modelId TEXT NOT NULL,
            featureId TEXT NOT NULL,
            createdAt TEXT NOT NULL,
            PRIMARY KEY (projectId, modelId, featureId),
            FOREIGN KEY (projectId, modelId) REFERENCES design_model(projectId, id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_design_model_feature_project ON design_model_feature(projectId, featureId);
        "#,
    )
    .map_err(|e| e.to_string())
}

fn iso_now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn token(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 120
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn valid_feature_id(id: &str) -> bool {
    id.strip_prefix("FEAT-")
        .is_some_and(|number| !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit()))
}

fn valid_table_name(name: &str) -> bool {
    let mut parts = name.split('.');
    let valid_part = |part: &str| {
        !part.is_empty()
            && part.len() <= 64
            && part.chars().enumerate().all(|(i, c)| {
                c == '_' || c.is_ascii_alphanumeric() && (i > 0 || !c.is_ascii_digit())
            })
    };
    parts.all(valid_part) && parts.clone().count() <= 2
}

/// 模型名称 = 中文名＋表名（统一展示格式）。
pub fn model_title(chinese_name: &str, table_name: &str) -> String {
    format!("{chinese_name}（{table_name}）")
}

/// 稳定模型身份：与旧 `DB-编号` 消费口径一致，由稳定模型键派生。
pub(crate) fn model_id(key: &str) -> Result<String, String> {
    if key.trim() != key || key.is_empty() || key.len() > 512 || key.chars().any(char::is_control) {
        return Err("reverse_model_invalid：稳定模型键无效".into());
    }
    let segment = if key.len() <= 80
        && key.split('-').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|character| character.is_ascii_alphanumeric())
        }) {
        key.to_ascii_lowercase()
    } else {
        format!("h-{}", store::hash(key).trim_start_matches("sha256:"))
    };
    Ok(format!("DB-{segment}"))
}

#[derive(Clone, Debug)]
pub(crate) struct ModelField {
    pub(crate) ordinal: i64,
    pub(crate) name: String,
    pub(crate) chinese_name: String,
    pub(crate) data_type: String,
    pub(crate) required: bool,
    pub(crate) note: String,
}

fn field_json(field: &ModelField) -> Value {
    json!({
        "ordinal": field.ordinal,
        "name": field.name,
        "chineseName": field.chinese_name,
        "type": field.data_type,
        "required": field.required,
        "note": field.note,
    })
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ModelDocument {
    pub(crate) model_key: String,
    pub(crate) table_name: String,
    pub(crate) chinese_name: String,
    #[serde(default)]
    pub(crate) description: Option<String>,
    pub(crate) content: String,
    pub(crate) feature_ids: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ModelDocuments {
    pub(crate) documents: Vec<ModelDocument>,
    pub(crate) not_applicable: Option<String>,
}

/// 已校验、等待写入数据库的模型（一张表一条）。
pub(crate) struct PreparedModel {
    pub(crate) id: String,
    pub(crate) model_key: String,
    pub(crate) table_name: String,
    pub(crate) chinese_name: String,
    pub(crate) description: String,
    pub(crate) content_hash: String,
    pub(crate) fields: Vec<ModelField>,
    pub(crate) feature_ids: BTreeSet<String>,
}

pub(crate) enum PreparedModels {
    NotApplicable(String),
    Ready(Vec<PreparedModel>),
}

fn parse_fields(content: &str) -> Result<Vec<ModelField>, String> {
    let lines: Vec<&str> = content.lines().collect();
    let mut header: Option<usize> = None;
    let mut tables = 0usize;
    for (index, line) in lines.iter().enumerate() {
        let cells: Vec<&str> = line.split('|').map(str::trim).collect();
        if cells.len() == 8 && cells[1..7] == FIELD_HEADER {
            tables += 1;
            if header.is_none() {
                header = Some(index);
            }
        }
    }
    if tables == 0 {
        return Err(format!(
            "reverse_model_invalid：字段表格缺失或表头不一致；content 必须包含且只包含一个固定表头 {FIELD_TABLE_MARKDOWN}"
        ));
    }
    if tables > 1 {
        return Err(
            "reverse_model_invalid：一个模型只能对应一张表，content 只允许一个字段表格；多张表必须拆成多个模型文档".into(),
        );
    }
    let header = header.unwrap_or(0);
    let separator = lines
        .get(header + 1)
        .ok_or("reverse_model_invalid：字段表格缺少分隔行")?;
    let separator_cells: Vec<&str> = separator.split('|').map(str::trim).collect();
    if separator_cells.len() != 8
        || !separator_cells[1..7]
            .iter()
            .all(|cell| cell.len() >= 2 && cell.chars().all(|c| matches!(c, '-' | ':' | ' ')))
    {
        return Err("reverse_model_invalid：字段表格缺少合法分隔行".into());
    }
    let mut fields = Vec::new();
    let mut names = BTreeSet::new();
    for line in lines.iter().skip(header + 2) {
        let trimmed = line.trim();
        if trimmed.is_empty() || !trimmed.starts_with('|') {
            break;
        }
        let cells: Vec<&str> = line.split('|').map(str::trim).collect();
        if cells.len() != 8 {
            return Err("reverse_model_invalid：字段表格每行必须为六列".into());
        }
        let ordinal: i64 = cells[1]
            .parse()
            .map_err(|_| "reverse_model_invalid：字段序号必须为正整数".to_string())?;
        if ordinal < 1 {
            return Err("reverse_model_invalid：字段序号必须为正整数".into());
        }
        let field_name = cells[2];
        let chinese_name = cells[3];
        let data_type = cells[4];
        let required = match cells[5] {
            "是" => true,
            "否" => false,
            _ => {
                return Err(format!(
                    "reverse_model_invalid：字段 {field_name} 的「是否必填」只能为 是 或 否"
                ))
            }
        };
        let note = cells[6];
        if field_name.is_empty()
            || chinese_name.is_empty()
            || data_type.is_empty()
            || field_name.chars().count() > 128
            || chinese_name.chars().count() > 128
            || data_type.chars().count() > 128
            || note.chars().count() > 500
            || [field_name, chinese_name, data_type, note]
                .iter()
                .any(|value| value.chars().any(char::is_control))
        {
            return Err("reverse_model_invalid：字段名、中文名、类型或备注为空或超长".into());
        }
        if !valid_table_name(field_name) {
            return Err(format!(
                "reverse_model_invalid：字段名 {field_name} 不是合法标识符"
            ));
        }
        if !names.insert(field_name.to_owned()) {
            return Err(format!(
                "reverse_model_invalid：字段名 {field_name} 在同一张表中重复"
            ));
        }
        fields.push(ModelField {
            ordinal,
            name: field_name.to_owned(),
            chinese_name: chinese_name.to_owned(),
            data_type: data_type.to_owned(),
            required,
            note: note.to_owned(),
        });
    }
    if fields.is_empty() {
        return Err("reverse_model_invalid：字段表格至少需要一行字段".into());
    }
    fields.sort_by_key(|field| field.ordinal);
    if fields
        .windows(2)
        .any(|pair| pair[0].ordinal == pair[1].ordinal)
    {
        return Err("reverse_model_invalid：字段序号不能重复".into());
    }
    Ok(fields)
}

fn safe_relative(path: &str) -> bool {
    !path.is_empty()
        && !path.contains(['\\', ':', '\0'])
        && !path.starts_with('/')
        && path
            .split('/')
            .all(|p| !p.is_empty() && p != "." && p != "..")
}

/// 只读核对 Feature 原件确实存在且唯一；模型关联写入数据库，不再改写 Feature 文档。
fn validate_feature_ids(root: &Path, ids: &BTreeSet<String>) -> Result<(), String> {
    let sources = crate::commands::projects::collect_requirement_sources(root)?;
    if !sources.complete {
        return Err("reverse_model_feature_invalid：需求源清单不完整，无法核验唯一Feature".into());
    }
    for id in ids {
        let matches: Vec<_> = sources
            .sources
            .iter()
            .filter(|source| {
                source
                    .node
                    .as_ref()
                    .is_some_and(|node| node.entity_id == *id)
            })
            .collect();
        if matches.len() != 1 {
            return Err(format!(
                "reverse_model_feature_invalid：{id}缺失或存在歧义（{}个源），不猜测关联",
                matches.len()
            ));
        }
        let source = matches[0];
        if source
            .node
            .as_ref()
            .is_none_or(|node| node.kind != "feature")
            || source.error.is_some()
            || !source.relative_uri.starts_with("docs/Plan/Feature/")
            || !safe_relative(&source.relative_uri)
            || !source.relative_uri.ends_with(".md")
        {
            return Err(format!(
                "reverse_model_feature_invalid：{id}不是有效Feature原件"
            ));
        }
    }
    Ok(())
}

/// 解析并校验模型输出；只做只读文件校验，不触碰数据库或文件写入。
pub(crate) fn prepare_models(
    output: &str,
    root: &Path,
    run: &str,
    node_id: &str,
    attempt: i64,
) -> Result<PreparedModels, String> {
    let batch: ModelDocuments =
        crate::commands::orchestration::model_output_json::parse_model_json(output)
            .map_err(|e| format!("reverse_model_invalid：模型JSON：{e}"))?;
    if batch.documents.is_empty() {
        if batch
            .not_applicable
            .as_deref()
            .is_some_and(|reason| !reason.trim().is_empty())
        {
            return Ok(PreparedModels::NotApplicable(
                batch.not_applicable.unwrap_or_default(),
            ));
        }
        return Err("reverse_model_invalid：DB模型不能为空；无持久数据设计须给出不适用依据".into());
    }
    if batch.not_applicable.is_some() || !token(run) || !token(node_id) || attempt < 1 {
        return Err("reverse_model_invalid：不适用与模型同时提交或运行身份无效".into());
    }
    let mut prepared = Vec::with_capacity(batch.documents.len());
    let mut keys = BTreeSet::new();
    let mut tables = BTreeSet::new();
    let mut feature_ids = BTreeSet::new();
    for doc in batch.documents {
        let id = model_id(&doc.model_key)?;
        if !keys.insert(id.clone()) {
            return Err(format!("reverse_model_invalid：模型键重复 {id}"));
        }
        if doc.table_name.trim() != doc.table_name || !valid_table_name(&doc.table_name) {
            return Err("reverse_model_invalid：tableName 必须是合法表名（字母/数字/下划线，可带一级 schema）".into());
        }
        if !tables.insert(doc.table_name.clone()) {
            return Err(format!(
                "reverse_model_invalid：数据表 {} 在本批次重复，一表只能对应一个模型",
                doc.table_name
            ));
        }
        if doc.chinese_name.trim() != doc.chinese_name
            || doc.chinese_name.is_empty()
            || doc.chinese_name.chars().count() > 80
            || doc.chinese_name.chars().any(char::is_control)
        {
            return Err(
                "reverse_model_invalid：chineseName 必须为非空、无首尾空白、不超过80字的单行中文名"
                    .into(),
            );
        }
        let description = doc.description.unwrap_or_default();
        let description = description.trim().to_owned();
        if description.chars().count() > 500 || description.chars().any(char::is_control) {
            return Err("reverse_model_invalid：description 超过500字或包含控制字符".into());
        }
        let fields = parse_fields(&doc.content)?;
        let feature_len = doc.feature_ids.len();
        let ids: BTreeSet<String> = doc.feature_ids.into_iter().collect();
        if ids.len() != feature_len
            || ids.is_empty()
            || ids.iter().any(|feature| !valid_feature_id(feature))
        {
            return Err(
                "reverse_model_invalid：featureIds 必须非空、不重复且为真实 Feature 编号".into(),
            );
        }
        feature_ids.extend(ids.iter().cloned());
        let content_hash = store::hash(
            json!({
                "modelKey": doc.model_key,
                "tableName": doc.table_name,
                "chineseName": doc.chinese_name,
                "description": description,
                "fields": fields.iter().map(field_json).collect::<Vec<_>>(),
            })
            .to_string(),
        );
        prepared.push(PreparedModel {
            id,
            model_key: doc.model_key,
            table_name: doc.table_name,
            chinese_name: doc.chinese_name,
            description,
            content_hash,
            fields,
            feature_ids: ids,
        });
    }
    validate_feature_ids(root, &feature_ids)?;
    Ok(PreparedModels::Ready(prepared))
}

fn stored_feature_ids(
    conn: &Connection,
    project_id: &str,
    model_id: &str,
) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare("SELECT featureId FROM design_model_feature WHERE projectId=?1 AND modelId=?2 ORDER BY featureId")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![project_id, model_id], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

fn stored_fields(
    conn: &Connection,
    project_id: &str,
    model_id: &str,
) -> Result<Vec<ModelField>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT ordinal, fieldName, chineseName, dataType, required, note
             FROM design_model_field WHERE projectId=?1 AND modelId=?2 ORDER BY ordinal",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![project_id, model_id], |row| {
            Ok(ModelField {
                ordinal: row.get(0)?,
                name: row.get(1)?,
                chinese_name: row.get(2)?,
                data_type: row.get(3)?,
                required: row.get::<_, i64>(4)? != 0,
                note: row.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| e.to_string())?);
    }
    Ok(out)
}

/// 在单个 SQLite 事务内写入模型、字段与 Feature 关联；同键同内容复用，同键异内容拒绝且回滚。
pub(crate) fn store_models(
    conn: &Connection,
    project_id: &str,
    run: &str,
    prepared: &[PreparedModel],
) -> Result<Value, String> {
    ensure_schema(conn)?;
    let project_exists: Option<i64> = conn
        .query_row("SELECT 1 FROM project WHERE id=?1", [project_id], |row| {
            row.get(0)
        })
        .optional()
        .map_err(|e| e.to_string())?;
    if project_exists.is_none() {
        return Err("reverse_model_invalid：项目不存在，无法写入设计模型".into());
    }
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let now = iso_now();
    let mut documents = Vec::with_capacity(prepared.len());
    for model in prepared {
        let existing: Option<(String, String)> = tx
            .query_row(
                "SELECT contentHash, tableName FROM design_model WHERE projectId=?1 AND id=?2",
                params![project_id, model.id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let mode = if let Some((hash, _table)) = existing {
            if hash != model.content_hash {
                return Err(format!(
                    "reverse_model_conflict：{}同键异内容，已保留数据库中的原模型",
                    model.id
                ));
            }
            "reused"
        } else {
            let used: Option<String> = tx
                .query_row(
                    "SELECT id FROM design_model WHERE projectId=?1 AND tableName=?2",
                    params![project_id, model.table_name],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(other) = used {
                return Err(format!(
                    "reverse_model_conflict：数据表 {} 已由模型 {other} 占用，一表只能对应一个模型",
                    model.table_name
                ));
            }
            tx.execute(
                "INSERT INTO design_model
                    (projectId, id, modelKey, tableName, chineseName, description, contentHash, createdAt, updatedAt)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
                params![
                    project_id,
                    model.id,
                    model.model_key,
                    model.table_name,
                    model.chinese_name,
                    model.description,
                    model.content_hash,
                    now
                ],
            )
            .map_err(|e| format!("reverse_model_invalid：写入模型 {} 失败：{e}", model.id))?;
            for field in &model.fields {
                tx.execute(
                    "INSERT INTO design_model_field
                        (projectId, modelId, ordinal, fieldName, chineseName, dataType, required, note)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                    params![
                        project_id,
                        model.id,
                        field.ordinal,
                        field.name,
                        field.chinese_name,
                        field.data_type,
                        i64::from(field.required),
                        field.note
                    ],
                )
                .map_err(|e| format!("reverse_model_invalid：写入字段 {} 失败：{e}", field.name))?;
            }
            "created"
        };
        let mut added = Vec::new();
        let existing_links = stored_feature_ids(&tx, project_id, &model.id)?;
        for feature_id in &model.feature_ids {
            if existing_links.iter().any(|item| item == feature_id) {
                continue;
            }
            tx.execute(
                "INSERT OR IGNORE INTO design_model_feature (projectId, modelId, featureId, createdAt)
                 VALUES (?1, ?2, ?3, ?4)",
                params![project_id, model.id, feature_id, now],
            )
            .map_err(|e| format!("reverse_model_feature_invalid：关联 {feature_id} 失败：{e}"))?;
            added.push(feature_id.clone());
        }
        // 写入后回读：模型头、字段与 Feature 关联必须与输入一致（关联允许已有并集）。
        let readback: (String, String, String, String, String) = tx
            .query_row(
                "SELECT modelKey, tableName, chineseName, description, contentHash
                 FROM design_model WHERE projectId=?1 AND id=?2",
                params![project_id, model.id],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .map_err(|e| format!("reverse_model_invalid：模型 {} 回读失败：{e}", model.id))?;
        if readback
            != (
                model.model_key.clone(),
                model.table_name.clone(),
                model.chinese_name.clone(),
                model.description.clone(),
                model.content_hash.clone(),
            )
        {
            return Err(format!(
                "reverse_model_invalid：模型 {} 回读不一致",
                model.id
            ));
        }
        let fields = stored_fields(&tx, project_id, &model.id)?;
        if fields.len() != model.fields.len()
            || fields.iter().zip(&model.fields).any(|(actual, expected)| {
                actual.ordinal != expected.ordinal
                    || actual.name != expected.name
                    || actual.chinese_name != expected.chinese_name
                    || actual.data_type != expected.data_type
                    || actual.required != expected.required
                    || actual.note != expected.note
            })
        {
            return Err(format!(
                "reverse_model_invalid：模型 {} 字段回读不一致",
                model.id
            ));
        }
        let links = stored_feature_ids(&tx, project_id, &model.id)?;
        if model
            .feature_ids
            .iter()
            .any(|feature| !links.iter().any(|item| item == feature))
        {
            return Err(format!(
                "reverse_model_invalid：模型 {} Feature 关联回读缺失",
                model.id
            ));
        }
        documents.push(json!({
            "modelId": model.id,
            "tableName": model.table_name,
            "chineseName": model.chinese_name,
            "title": model_title(&model.chinese_name, &model.table_name),
            "description": model.description,
            "fieldCount": fields.len(),
            "fields": fields.iter().map(field_json).collect::<Vec<_>>(),
            "featureIds": links,
            "addedFeatureIds": added,
            "mode": mode,
            "state": "stored",
        }));
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(json!({
        "resultAction": "write-design-documents",
        "documentKind": "db",
        "runId": run,
        "documents": documents,
        "receipt": {"readBack": true, "associationsComplete": true, "atomic": true, "storage": "sqlite"},
    }))
}

/// 宿主命令实现：读取项目的全部数据库设计模型（一表一模型）。
pub(crate) fn list_models(conn: &Connection, project_id: &str) -> Result<Value, String> {
    let project_id = project_id.trim();
    if project_id.is_empty() || project_id.len() > 200 || project_id.contains('\0') {
        return Err("design_model_invalid：projectId 无效".into());
    }
    ensure_schema(conn)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, modelKey, tableName, chineseName, description, createdAt, updatedAt
             FROM design_model WHERE projectId=?1 ORDER BY tableName COLLATE NOCASE, id",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([project_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut items = Vec::new();
    for row in rows {
        let (id, model_key, table_name, chinese_name, description, created_at, updated_at) =
            row.map_err(|e| e.to_string())?;
        let fields = stored_fields(conn, project_id, &id)?;
        let feature_ids = stored_feature_ids(conn, project_id, &id)?;
        let title = model_title(&chinese_name, &table_name);
        items.push(json!({
            "id": id,
            "modelKey": model_key,
            "tableName": table_name,
            "chineseName": chinese_name,
            "title": title,
            "description": description,
            "fields": fields.iter().map(field_json).collect::<Vec<_>>(),
            "featureIds": feature_ids,
            "createdAt": created_at,
            "updatedAt": updated_at,
        }));
    }
    Ok(json!({"projectId": project_id, "items": items}))
}

/// 需求工作区/设计页只读查询：不读项目 `docs/DB` 文件，全部来自应用数据库。
#[tauri::command]
pub async fn design_model_list(project_id: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || with_conn(|conn| list_models(conn, &project_id)))
        .await
        .map_err(|error| format!("DESIGN_MODEL_LIST_WORKER_FAILED: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn memory_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE project(id TEXT PRIMARY KEY, name TEXT, type TEXT, rootUri TEXT);",
        )
        .unwrap();
        conn.execute("INSERT INTO project VALUES('p1','项目','code','.')", [])
            .unwrap();
        ensure_schema(&conn).unwrap();
        conn
    }

    fn model(key: &str, table: &str, chinese: &str) -> PreparedModel {
        let fields = parse_fields(
            "## 账户\n\n| 序号 | 字段名 | 中文名 | 类型 | 是否必填 | 备注 |\n| --- | --- | --- | --- | --- | --- |\n| 1 | principal | 本金 | DECIMAL | 是 | 开户金额 |\n| 2 | created_at | 创建时间 | TIMESTAMP | 否 | 默认当前时间 |\n",
        )
        .unwrap();
        let description = "合成测试表".to_owned();
        PreparedModel {
            id: model_id(key).unwrap(),
            model_key: key.to_owned(),
            table_name: table.to_owned(),
            chinese_name: chinese.to_owned(),
            content_hash: store::hash(
                json!({"key": key, "table": table, "chinese": chinese, "description": description,
                    "fields": fields.iter().map(field_json).collect::<Vec<_>>()})
                .to_string(),
            ),
            description,
            fields,
            feature_ids: BTreeSet::from(["FEAT-001".to_owned()]),
        }
    }

    #[test]
    fn cr216_list_and_store_one_table_per_model_with_title() {
        let conn = memory_conn();
        let prepared = vec![model("account", "account", "账户")];
        let receipt = store_models(&conn, "p1", "run", &prepared).unwrap();
        assert_eq!(receipt["receipt"]["storage"], "sqlite");
        assert_eq!(receipt["documents"][0]["mode"], "created");
        assert_eq!(receipt["documents"][0]["title"], "账户（account）");
        let listed = list_models(&conn, "p1").unwrap();
        assert_eq!(listed["items"].as_array().unwrap().len(), 1);
        assert_eq!(listed["items"][0]["title"], "账户（account）");
        assert_eq!(listed["items"][0]["fields"].as_array().unwrap().len(), 2);
        assert_eq!(listed["items"][0]["featureIds"], json!(["FEAT-001"]));
    }

    #[test]
    fn cr216_same_key_same_content_reuses_and_same_key_different_content_rejects() {
        let conn = memory_conn();
        let first = vec![model("account", "account", "账户")];
        store_models(&conn, "p1", "run-1", &first).unwrap();
        let again = store_models(&conn, "p1", "run-2", &first).unwrap();
        assert_eq!(again["documents"][0]["mode"], "reused");
        let mut changed = vec![model("account", "account", "账户")];
        changed[0].description = "改动".into();
        changed[0].content_hash = "different".into();
        let error = store_models(&conn, "p1", "run-3", &changed).unwrap_err();
        assert!(error.contains("同键异内容"), "{error}");
        let listed = list_models(&conn, "p1").unwrap();
        assert_eq!(listed["items"][0]["description"], "合成测试表");
    }

    #[test]
    fn cr216_one_model_must_be_one_table_and_fields_are_structured() {
        let conn = memory_conn();
        let mut two = vec![model("account", "account", "账户")];
        two[0].table_name = "account_a".into();
        let second = model("profile", "profile", "资料");
        let receipt = store_models(&conn, "p1", "run", &two).unwrap();
        assert_eq!(receipt["documents"].as_array().unwrap().len(), 1);
        let listed = list_models(&conn, "p1").unwrap();
        let fields = listed["items"][0]["fields"].as_array().unwrap();
        assert_eq!(fields[0]["name"], "principal");
        assert_eq!(fields[0]["chineseName"], "本金");
        assert_eq!(fields[0]["type"], "DECIMAL");
        assert_eq!(fields[0]["required"], true);
        assert_eq!(fields[1]["required"], false);
        // 第二张表需用另一个稳定键与表名，各自成为独立模型（节点）。
        let receipt2 = store_models(&conn, "p1", "run", &[second]).unwrap();
        assert_eq!(receipt2["documents"][0]["title"], "资料（profile）");
        assert_eq!(
            list_models(&conn, "p1").unwrap()["items"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
    }

    #[test]
    fn cr216_field_table_rejects_multiple_tables_missing_header_and_bad_required() {
        let table = "| 序号 | 字段名 | 中文名 | 类型 | 是否必填 | 备注 |\n| --- | --- | --- | --- | --- | --- |\n| 1 | principal | 本金 | DECIMAL | 是 | 开户金额 |\n";
        assert_eq!(parse_fields(table).unwrap().len(), 1);
        let two = format!("## A\n\n{table}\n## B\n\n{table}");
        assert!(parse_fields(&two)
            .unwrap_err()
            .contains("一个模型只能对应一张表"));
        assert!(parse_fields("## 账户\n\n本金明细\n")
            .unwrap_err()
            .contains("字段表格"));
        assert!(parse_fields(&table.replace("是", "必填"))
            .unwrap_err()
            .contains("是否必填"));
        assert!(parse_fields(&table.replace("本金", "")).is_err());
        assert!(parse_fields(&table.replace(
            "| 1 | principal | 本金 | DECIMAL | 是 | 开户金额 |",
            "| 1 | principal | 本金 | DECIMAL | 是 |"
        ))
        .is_err());
    }

    #[test]
    fn cr216_models_are_isolated_by_project_and_table_name_unique() {
        let conn = memory_conn();
        conn.execute("INSERT INTO project VALUES('p2','项目2','code','.')", [])
            .unwrap();
        let first = vec![model("account", "account", "账户")];
        store_models(&conn, "p1", "run", &first).unwrap();
        let other = store_models(&conn, "p2", "run", &first).unwrap();
        assert_eq!(other["documents"][0]["mode"], "created");
        let listed_p1 = list_models(&conn, "p1").unwrap();
        assert_eq!(listed_p1["items"].as_array().unwrap().len(), 1);
        let listed_p2 = list_models(&conn, "p2").unwrap();
        assert_eq!(listed_p2["items"][0]["id"], "DB-account");
        // 同项目不同模型键占用同一张表必须拒绝（一表一模型）。
        let mut duplicate_table = model("account-copy", "account", "账户副本");
        duplicate_table.content_hash = "other".into();
        assert!(store_models(&conn, "p1", "run", &[duplicate_table]).is_err());
    }

    #[test]
    fn cr216_model_id_is_stable_and_underscore_keys_do_not_alias() {
        assert_eq!(model_id("Account-01").unwrap(), "DB-account-01");
        let first = model_id("account_01").unwrap();
        let second = model_id("account_02").unwrap();
        assert_ne!(first, second);
        assert_ne!(first, model_id("account-01").unwrap());
        assert!(first.starts_with("DB-h-"));
    }
}

//! FEAT-005 / STORY-019,142: pure, versioned reverse coverage contracts.
//! No node topology, filesystem, database, model calls or materialization side effects.
//! A valid structure is not a semantic review or user acceptance.
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

const FACETS: &[&str] = &["interaction", "service", "integration"];
const DISPOSITIONS: &[&str] = &["covered", "partial", "excluded_with_reason", "unresolved"];
const PATH_STATES: &[&str] = &[
    "checked",
    "unsupported",
    "excluded_with_reason",
    "unresolved",
];
const MAX_BYTES: usize = 8 * 1024 * 1024;
const ERROR_PREFIX: &str = "reverse_contract_invalid：";
pub(super) const LOGICAL_DESIGN_FIELDS: &[&str] = &[
    "inputs",
    "outputs",
    "calculations",
    "steps",
    "branches",
    "precision",
];
const STANDARD_TITLES: &[&str] = &["epicTitle", "featureTitle", "storyTitle"];

fn pending(text: &str) -> bool {
    text.starts_with("待核验：") || text.starts_with("待核验:")
}

pub(super) fn business_title_valid(text: &str, kind: &str) -> bool {
    let text = text.trim();
    if pending(text) {
        return text.chars().count() > 5
            && !text.contains(['\n', '\r', '\t', '\0', '#', '/', '\\'])
            && !["sha256", "nestcraft-reverse", "EPIC-", "FEAT-", "STORY-"]
                .iter()
                .any(|s| text.contains(*s));
    }
    if text.chars().count() < (if kind == "storyTitle" { 4 } else { 2 })
        || text.chars().count() > 32
        || text.contains([
            '\n', '\r', '\t', '\0', '：', ':', '，', ',', '；', ';', '#', '/', '\\',
        ])
        || text.contains("sha256")
        || text.contains("nestcraft-reverse")
        || [
            "EPIC-",
            "FEAT-",
            "STORY-",
            "指定参数",
            "当用户",
            "之后",
            "一键生成",
        ]
        .iter()
        .any(|s| text.contains(*s))
    {
        return false;
    }
    if kind != "storyTitle" {
        return !["发起", "触发", "指定", "调用函数", "部署"]
            .iter()
            .any(|s| text.starts_with(*s));
    }
    let actions = [
        "计算",
        "核算",
        "创建",
        "新建",
        "查询",
        "查看",
        "修改",
        "更新",
        "删除",
        "保存",
        "提交",
        "审核",
        "审批",
        "导入",
        "导出",
        "生成",
        "执行",
        "取消",
        "配置",
        "管理",
        "分配",
        "绑定",
        "解除",
        "启用",
        "停用",
        "发送",
        "接收",
        "同步",
        "恢复",
        "重试",
        "获取",
        "筛选",
        "校验",
        "验证",
        "登记",
        "统计",
        "结算",
        "支付",
        "退款",
        "上传",
        "下载",
        "打开",
        "关闭",
        "选择",
        "添加",
        "移除",
        "运行",
        "暂停",
        "终止",
        "连接",
        "断开",
        "归档",
        "搜索",
        "复制",
        "重命名",
    ];
    actions.iter().any(|action| {
        text.strip_prefix(*action).is_some_and(|object| {
            object.chars().count() >= 2
                && ![
                    "操作", "处理", "结果", "参数", "内容", "流程", "功能", "请求", "数据",
                ]
                .contains(&object)
        })
    })
}

pub(super) fn logical_item_valid(text: &str) -> bool {
    let text = text.trim();
    if text.is_empty() || text.contains('\0') {
        return false;
    }
    for prefix in ["待核验", "不适用"] {
        if let Some(reason) = text.strip_prefix(prefix) {
            return reason.trim_start_matches(['：', ':', ' ']).chars().count() >= 2;
        }
    }
    let lower = text.to_ascii_lowercase();
    if [
        "输入",
        "输出",
        "计算",
        "规则",
        "处理流程",
        "分支",
        "精度",
        "字段",
        "参数",
        "结果",
        "流程",
        "步骤",
        "条件",
        "异常",
        "边界",
        "说明",
        "备注",
        "无",
        "暂无",
        "未知",
        "默认",
        "略",
        "同上",
        "待定",
        "待补充",
    ]
    .contains(&text)
        || [
            "todo", "tbd", "n/a", "na", "null", "none", "nil", "no", "ok",
        ]
        .contains(&lower.as_str())
    {
        return false;
    }
    let lexical = text
        .chars()
        .filter(|ch| ch.is_alphanumeric() && !ch.is_ascii_digit())
        .count();
    text.chars().count() >= 2 && lexical >= 2
}

fn visit_business_texts(row: &Value, location: &str, visit: &mut impl FnMut(&str, &str)) {
    fn walk(value: &Value, location: &str, visit: &mut impl FnMut(&str, &str)) {
        match value {
            Value::String(text) => visit(location, text),
            Value::Array(items) => {
                for (index, item) in items.iter().enumerate() {
                    walk(item, &format!("{location}/{index}"), visit);
                }
            }
            Value::Object(fields) => {
                for (field, value) in fields {
                    if field != "evidenceRefs" {
                        let field = field.replace('~', "~0").replace('/', "~1");
                        walk(value, &format!("{location}/{field}"), visit);
                    }
                }
            }
            _ => {}
        }
    }
    if let Some(fields) = row.as_object() {
        for (field, value) in fields {
            if ![
                "id",
                "parentId",
                "capabilityIds",
                "surfaceIds",
                "acceptanceCriteriaIds",
                "evidenceRefs",
                "evidenceIds",
                "claimType",
                "confidence",
            ]
            .contains(&field.as_str())
            {
                let field = field.replace('~', "~0").replace('/', "~1");
                walk(value, &format!("{location}/{field}"), visit);
            }
        }
    }
}

fn source_evidence_marker(text: &str) -> Option<&'static str> {
    if text.contains("冻结源码证据") {
        return Some("业务文本包含冻结源码证据标记");
    }
    if text.contains("源码证据") {
        return Some("业务文本包含源码证据标记");
    }
    let lowercase = text.to_ascii_lowercase();
    if [
        "sha256:",
        "sha256：",
        "sha256=",
        "sourcehash=",
        "sourcehash:",
        "sourcehash：",
    ]
    .iter()
    .any(|marker| lowercase.contains(*marker))
    {
        return Some("业务文本包含内部源码哈希清单标记");
    }
    None
}

fn check_standard_business_texts(check: &mut Check, candidate: &Value) {
    let mut paths = BTreeSet::new();
    let mut hashes = BTreeSet::new();
    for reference in candidate["evidenceRefs"].as_array().into_iter().flatten() {
        if let Some(path) = reference["path"].as_str().filter(|path| !path.is_empty()) {
            paths.insert(path.replace('\\', "/").to_ascii_lowercase());
        }
        if let Some(hash) = reference["sourceHash"]
            .as_str()
            .filter(|hash| !hash.is_empty())
        {
            hashes.insert(hash.to_ascii_lowercase());
            if let Some(digest) = hash.strip_prefix("sha256:").filter(|digest| {
                digest.len() == 64 && digest.bytes().all(|byte| byte.is_ascii_hexdigit())
            }) {
                hashes.insert(digest.to_ascii_lowercase());
            }
        }
    }
    for field in ["epics", "features", "stories", "acceptanceCriteria"] {
        for (index, row) in candidate[field]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
        {
            visit_business_texts(row, &format!("/{field}/{index}"), &mut |location, text| {
                let normalized = text.replace('\\', "/").to_ascii_lowercase();
                let lowercase = text.to_ascii_lowercase();
                let reason = source_evidence_marker(text).or_else(|| {
                    if paths.iter().any(|path| normalized.contains(path)) {
                        Some("业务文本包含当前候选的内部源码证据路径")
                    } else if hashes.iter().any(|hash| lowercase.contains(hash)) {
                        Some("业务文本包含当前候选的内部源码证据哈希")
                    } else {
                        None
                    }
                });
                if let Some(reason) = reason {
                    check.fail("source_evidence_in_business_text", location, reason);
                }
            });
        }
    }
}

pub(super) fn validate_standard_business_texts(candidate: &Value) -> Result<(), String> {
    let mut check = Check::default();
    check_standard_business_texts(&mut check, candidate);
    check.finish(Value::Null).map(|_| ())
}

pub(super) fn normalize_standard_fields(row: &mut Value) -> Result<(), String> {
    if !row.is_object() {
        return Err("standard_fields_object_required".into());
    }
    let mut leak = None;
    visit_business_texts(row, "", &mut |location, text| {
        if leak.is_none() {
            if let Some(reason) = source_evidence_marker(text) {
                leak = Some(format!(
                    "source_evidence_in_business_text:{location}:{reason}"
                ));
            }
        }
    });
    if let Some(reason) = leak {
        return Err(reason);
    }
    let mut unknowns = Vec::new();
    for field in STANDARD_TITLES {
        let title = match row.get(*field) {
            None => format!("待核验：缺少{field}业务名称"),
            Some(value) => {
                let text = value
                    .as_str()
                    .ok_or_else(|| format!("{field}_text_required"))?;
                if text.contains('\0') {
                    return Err(format!("{field}_invalid_text"));
                }
                if business_title_valid(text, field) {
                    text.trim().to_owned()
                } else {
                    format!("待核验：{field}缺少合格业务名称或具体业务对象")
                }
            }
        };
        if pending(&title) {
            unknowns.push(title.clone());
        }
        row[*field] = json!(title);
    }
    match row.get("logicalDesign") {
        None => row["logicalDesign"] = json!({}),
        Some(value) if value.is_object() => {}
        _ => return Err("logicalDesign_object_required".into()),
    }
    if let Some(unknown_key) = row["logicalDesign"]
        .as_object()
        .unwrap()
        .keys()
        .find(|key| !LOGICAL_DESIGN_FIELDS.contains(&key.as_str()))
    {
        let key_preview: String = unknown_key.chars().take(48).collect();
        return Err(format!("logicalDesign_unknown_field:{key_preview}"));
    }
    for field in LOGICAL_DESIGN_FIELDS {
        let rows = match row["logicalDesign"].get(*field) {
            None => vec![json!(format!(
                "待核验：缺少logicalDesign.{field}的源码可证设计"
            ))],
            Some(value) => {
                let rows = value
                    .as_array()
                    .ok_or_else(|| format!("logicalDesign.{field}_array_required"))?;
                for (item_idx, item) in rows.iter().enumerate() {
                    if item.as_str().is_none_or(|text| !logical_item_valid(text)) {
                        let snippet: String = item
                            .as_str()
                            .unwrap_or("<non-string>")
                            .chars()
                            .take(32)
                            .collect();
                        return Err(format!(
                            "logicalDesign.{field}_specific_text_required[{item_idx}:{snippet}]"
                        ));
                    }
                }
                if rows.is_empty() {
                    vec![json!(format!(
                        "待核验：logicalDesign.{field}没有可核验设计内容"
                    ))]
                } else {
                    rows.clone()
                }
            }
        };
        for item in &rows {
            if item.as_str().is_some_and(pending) {
                unknowns.push(item.as_str().unwrap().to_owned());
            }
        }
        row["logicalDesign"][*field] = json!(rows);
    }
    if row.get("unknowns").is_none() {
        row["unknowns"] = json!([]);
    }
    let target = row["unknowns"]
        .as_array_mut()
        .ok_or("unknowns_array_required")?;
    for unknown in unknowns {
        let unknown = json!(unknown);
        if !target.contains(&unknown) {
            target.push(unknown);
        }
    }
    Ok(())
}

pub(super) fn merge_standard_fields(target: &mut Value, incoming: &Value) -> Result<(), String> {
    if target.get("logicalDesign").is_none() && incoming.get("logicalDesign").is_none() {
        return Ok(());
    }
    let mut source = incoming.clone();
    normalize_standard_fields(target)?;
    normalize_standard_fields(&mut source)?;
    for field in STANDARD_TITLES {
        let left = target[*field].as_str().unwrap();
        let right = source[*field].as_str().unwrap();
        let title = if left.contains("跨组业务名称不一致") {
            left.to_owned()
        } else if right.contains("跨组业务名称不一致") {
            right.to_owned()
        } else if left == right || pending(right) {
            left.to_owned()
        } else if pending(left) {
            right.to_owned()
        } else {
            let mut names = [left, right];
            names.sort();
            format!(
                "待核验：{field}跨组业务名称不一致（{}／{}）",
                names[0], names[1]
            )
        };
        target[*field] = json!(title);
    }
    for field in LOGICAL_DESIGN_FIELDS {
        let rows = target["logicalDesign"][*field].as_array_mut().unwrap();
        for item in source["logicalDesign"][*field].as_array().unwrap() {
            if !rows.contains(item) {
                rows.push(item.clone());
            }
        }
    }
    Ok(())
}

#[derive(Default)]
struct Check {
    diagnostics: Vec<Value>,
}
impl Check {
    fn fail(&mut self, code: &str, location: &str, message: impl Into<String>) {
        self.diagnostics
            .push(json!({"code":code,"location":location,"message":message.into()}));
    }
    fn absorb(&mut self, location: &str, error: String) {
        if let Some(items) = error
            .strip_prefix(ERROR_PREFIX)
            .and_then(|s| serde_json::from_str::<Value>(s).ok())
            .and_then(|v| v["diagnostics"].as_array().cloned())
        {
            for mut item in items {
                item["location"] = json!(format!(
                    "{location}{}",
                    item["location"].as_str().unwrap_or("")
                ));
                self.diagnostics.push(item);
            }
        } else {
            self.fail("invalid_source", location, error);
        }
    }
    fn finish(self, value: Value) -> Result<Value, String> {
        if self.diagnostics.is_empty() {
            Ok(value)
        } else {
            Err(format!(
                "{ERROR_PREFIX}{}",
                json!({"diagnostics":self.diagnostics})
            ))
        }
    }
    fn array<'a>(&mut self, value: &'a Value, field: &str, location: &str) -> &'a [Value] {
        match value.get(field).and_then(Value::as_array) {
            Some(items) => items,
            None => {
                self.fail(
                    "array_required",
                    &format!("{location}/{field}"),
                    "必须是数组",
                );
                &[]
            }
        }
    }
    fn text<'a>(&mut self, value: &'a Value, field: &str, location: &str) -> &'a str {
        match value.get(field).and_then(Value::as_str) {
            Some(s) if !s.trim().is_empty() && !s.contains('\0') => s,
            _ => {
                self.fail(
                    "text_required",
                    &format!("{location}/{field}"),
                    "必须是非空文本",
                );
                ""
            }
        }
    }
    fn choice(&mut self, value: &Value, field: &str, choices: &[&str], location: &str) {
        let actual = self.text(value, field, location);
        if !actual.is_empty() && !choices.contains(&actual) {
            self.fail(
                "invalid_enum",
                &format!("{location}/{field}"),
                format!("不支持的值：{actual}"),
            );
        }
    }
    fn refs(
        &mut self,
        value: &Value,
        field: &str,
        location: &str,
        allowed: Option<&BTreeSet<String>>,
        required: bool,
    ) -> BTreeSet<String> {
        let mut out = BTreeSet::new();
        for (i, item) in self.array(value, field, location).iter().enumerate() {
            let path = format!("{location}/{field}/{i}");
            match item.as_str().filter(|s| token(s)) {
                Some(id) => {
                    if !out.insert(id.to_owned()) {
                        self.fail("duplicate_ref", &path, format!("重复引用：{id}"));
                    }
                    if allowed.is_some_and(|set| !set.contains(id)) {
                        self.fail("unknown_ref", &path, format!("未知编号：{id}"));
                    }
                }
                None => self.fail("invalid_id", &path, "引用必须是有效稳定编号"),
            }
        }
        if required && out.is_empty() {
            self.fail(
                "empty_refs",
                &format!("{location}/{field}"),
                "至少需要一条引用",
            );
        }
        out
    }
    fn rows(&mut self, value: &Value, field: &str, location: &str) -> BTreeMap<String, Value> {
        let mut out = BTreeMap::new();
        for (i, row) in self.array(value, field, location).iter().enumerate() {
            let path = format!("{location}/{field}/{i}");
            let id = self.text(row, "id", &path);
            if !token(id) {
                self.fail(
                    "invalid_id",
                    &format!("{path}/id"),
                    "编号只允许1～120个ASCII字母数字、连字符和下划线",
                );
            }
            if out.contains_key(id) {
                self.fail(
                    "duplicate_id",
                    &format!("{path}/id"),
                    format!("重复编号：{id}"),
                );
            } else {
                out.insert(id.to_owned(), row.clone());
            }
        }
        out
    }
    fn texts(&mut self, row: &Value, fields: &[&str], location: &str) {
        for field in fields {
            self.text(row, field, location);
        }
    }
    fn facts(&mut self, row: &Value, fields: &[&str], location: &str) {
        for field in fields {
            for (i, item) in self.array(row, field, location).iter().enumerate() {
                if item.as_str().is_none_or(|s| s.trim().is_empty()) {
                    self.fail(
                        "invalid_fact",
                        &format!("{location}/{field}/{i}"),
                        "事实项必须是非空文本",
                    );
                }
            }
        }
    }
}
fn token(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 120
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}
fn relative(s: &str) -> bool {
    !s.is_empty()
        && !s.contains(['\\', ':', '\0'])
        && !s.starts_with('/')
        && s.split('/').all(|p| !p.is_empty() && p != "." && p != "..")
}
fn hash(s: impl AsRef<[u8]>) -> String {
    format!("sha256:{:x}", Sha256::digest(s.as_ref()))
}
fn keys(map: &BTreeMap<String, Value>) -> BTreeSet<String> {
    map.keys().cloned().collect()
}
fn same_set(c: &mut Check, actual: &BTreeSet<String>, expected: &BTreeSet<String>, location: &str) {
    for id in expected.difference(actual) {
        c.fail("missing_disposition", location, format!("缺少：{id}"));
    }
    for id in actual.difference(expected) {
        c.fail("unexpected_disposition", location, format!("额外：{id}"));
    }
}
fn envelope(c: &mut Check, value: &Value, kind: &str) {
    if !value.is_object() {
        c.fail("object_required", "", "产物必须是JSON对象");
    }
    if value["kind"] != kind || value["schemaVersion"] != 1 {
        c.fail("invalid_envelope", "", format!("必须为{kind}:v1"));
    }
    for field in ["unknowns", "omissions"] {
        c.array(value, field, "");
    }
}

struct Frozen {
    snapshot: String,
    manifest: String,
    ledger: BTreeMap<String, Value>,
}
fn frozen(c: &mut Check, snapshots: &Value) -> Frozen {
    let scope = &snapshots["__sourceScope"];
    let snapshot = c
        .text(scope, "snapshotId", "/snapshots/__sourceScope")
        .to_owned();
    let manifest = c
        .text(scope, "manifestHash", "/snapshots/__sourceScope")
        .to_owned();
    let ledger = scope["evidenceFiles"]
        .as_object()
        .or_else(|| snapshots["__reverseSources"].as_object())
        .map(|map| {
            map.iter()
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect::<BTreeMap<_, _>>()
        })
        .unwrap_or_else(|| {
            c.fail("missing_ledger", "/snapshots", "缺少冻结源码证据清单");
            BTreeMap::new()
        });
    if ledger.is_empty() {
        c.fail("empty_ledger", "/snapshots", "冻结源码清单不能为空");
    }
    let mut paths = BTreeSet::new();
    for (i, item) in c
        .array(scope, "paths", "/snapshots/__sourceScope")
        .iter()
        .enumerate()
    {
        match item.as_str().filter(|s| relative(s)) {
            Some(path) => {
                if !paths.insert(path.to_owned()) {
                    c.fail(
                        "duplicate_path",
                        &format!("/snapshots/__sourceScope/paths/{i}"),
                        path,
                    );
                }
            }
            _ => c.fail(
                "invalid_path",
                &format!("/snapshots/__sourceScope/paths/{i}"),
                "无效的冻结路径",
            ),
        }
    }
    same_set(c, &paths, &keys(&ledger), "/snapshots/__sourceScope/paths");
    for (path, proof) in &ledger {
        if !relative(path) {
            c.fail("invalid_path", "/snapshots/ledger", path);
        }
        c.text(proof, "hash", &format!("/snapshots/ledger/{path}"));
        if proof["totalLines"].as_u64().is_none() {
            c.fail(
                "missing_line_count",
                &format!("/snapshots/ledger/{path}"),
                "缺少冻结总行数",
            );
        }
    }
    Frozen {
        snapshot,
        manifest,
        ledger,
    }
}
fn bind(c: &mut Check, value: &mut Value, f: &Frozen) -> BTreeSet<String> {
    let evidence = c.rows(value, "evidenceRefs", "");
    for (field, expected) in [("snapshotId", &f.snapshot), ("manifestHash", &f.manifest)] {
        if value
            .get(field)
            .is_some_and(|v| v.as_str() != Some(expected))
        {
            c.fail(
                "snapshot_mismatch",
                &format!("/{field}"),
                "引用了其他冻结源码版本",
            );
        }
    }
    if let Some(refs) = value.get_mut("evidenceRefs").and_then(Value::as_array_mut) {
        for (i, row) in refs.iter_mut().enumerate() {
            let loc = format!("/evidenceRefs/{i}");
            let path = c.text(row, "path", &loc).to_owned();
            if !relative(&path) {
                c.fail(
                    "invalid_path",
                    &format!("{loc}/path"),
                    "须为安全项目相对路径",
                );
            }
            let Some(proof) = f.ledger.get(&path) else {
                c.fail(
                    "unknown_path",
                    &format!("{loc}/path"),
                    format!("不属于冻结清单：{path}"),
                );
                continue;
            };
            let start = row["startLine"].as_u64().unwrap_or(0);
            let end = row["endLine"].as_u64().unwrap_or(0);
            if start == 0 || end < start || proof["totalLines"].as_u64().is_none_or(|max| end > max)
            {
                c.fail(
                    "invalid_range",
                    &loc,
                    format!("{path}的证据行范围无效或超出冻结总行数"),
                );
            }
            for (field, expected) in [
                ("sourceHash", proof["hash"].as_str().unwrap_or("")),
                ("snapshotId", &f.snapshot),
            ] {
                if row.get(field).is_some_and(|v| v.as_str() != Some(expected)) {
                    c.fail(
                        "snapshot_mismatch",
                        &format!("{loc}/{field}"),
                        "证据内容版本不符",
                    );
                }
            }
            let receipt = hash(format!(
                "{}\0{}\0{}\0{}\0{}",
                f.snapshot,
                path,
                proof["hash"].as_str().unwrap_or(""),
                start,
                end
            ));
            if row.get("receiptId").is_some_and(|v| v != &receipt) {
                c.fail(
                    "receipt_mismatch",
                    &format!("{loc}/receiptId"),
                    "冻结行范围回执不符",
                );
            }
            if row.is_object() {
                row["sourceHash"] = proof["hash"].clone();
                row["snapshotId"] = json!(f.snapshot);
                row["receiptId"] = json!(receipt);
                row["receiptKind"] = json!("frozen_range_validation");
            }
        }
    }
    if value.is_object() {
        value["snapshotId"] = json!(f.snapshot);
        value["manifestHash"] = json!(f.manifest);
    }
    keys(&evidence)
}
fn receipts(c: &mut Check, value: &Value, evidence: &BTreeSet<String>) {
    if value.get("issueReceipts").is_none() {
        return;
    }
    let mut seen = BTreeSet::new();
    for (i, row) in c.array(value, "issueReceipts", "").iter().enumerate() {
        let loc = format!("/issueReceipts/{i}");
        let id = c.text(row, "issueId", &loc);
        if !token(id) || !seen.insert(id) {
            c.fail("invalid_issue_id", &loc, "问题编号无效或重复");
        }
        c.choice(row, "status", &["resolved", "partial", "blocked"], &loc);
        c.text(row, "receipt", &loc);
        c.refs(row, "evidenceRefs", &loc, Some(evidence), true);
    }
}

/// Normalize the complete surface ledger; every frozen path must have an explicit disposition.
pub(super) fn normalize_inventory(raw: &Value, snapshots: &Value) -> Result<Value, String> {
    let mut c = Check::default();
    envelope(&mut c, raw, "surface_inventory");
    let f = frozen(&mut c, snapshots);
    let mut value = raw.clone();
    let evidence = bind(&mut c, &mut value, &f);
    let surfaces = c.rows(&value, "surfaces", "");
    // An empty scan may be retained as partial only when an explicit unknown/omission explains it.
    if surfaces.is_empty()
        && value["unknowns"].as_array().is_none_or(Vec::is_empty)
        && value["omissions"].as_array().is_none_or(Vec::is_empty)
    {
        c.fail(
            "empty_inventory",
            "/surfaces",
            "空表面清单必须显式说明未知或遗漏",
        );
    }
    for (id, row) in &surfaces {
        let loc = format!("/surfaces/{id}");
        c.texts(row, &["title", "description"], &loc);
        c.choice(row, "facet", FACETS, &loc);
        c.refs(row, "evidenceRefs", &loc, Some(&evidence), true);
        if row
            .get("domainId")
            .is_some_and(|v| v.as_str().is_none_or(|s| !token(s)))
        {
            c.fail(
                "invalid_domain",
                &format!("{loc}/domainId"),
                "domainId必须是有效稳定编号",
            );
        }
    }
    let mut paths = BTreeSet::new();
    for (i, row) in c.array(&value, "checkedPaths", "").iter().enumerate() {
        let loc = format!("/checkedPaths/{i}");
        let path = c.text(row, "path", &loc);
        if !paths.insert(path.to_owned()) {
            c.fail("duplicate_path", &loc, format!("重复处置：{path}"));
        }
        c.choice(row, "status", PATH_STATES, &loc);
        if row["status"] != "checked" {
            c.text(row, "reason", &loc);
        }
        c.refs(row, "evidenceRefs", &loc, Some(&evidence), false);
    }
    same_set(&mut c, &paths, &keys(&f.ledger), "/checkedPaths");
    receipts(&mut c, &value, &evidence);
    c.finish(value)
}

fn disposition_rows(
    c: &mut Check,
    value: &Value,
    field: &str,
    entity_field: &str,
    entities: &BTreeSet<String>,
    surfaces: &BTreeSet<String>,
) -> BTreeMap<String, Value> {
    let mut out = BTreeMap::new();
    for (i, row) in c.array(value, field, "").iter().enumerate() {
        let loc = format!("/{field}/{i}");
        let id = c.text(row, "surfaceId", &loc);
        if out.insert(id.to_owned(), row.clone()).is_some() {
            c.fail("duplicate_disposition", &loc, format!("重复处置表面：{id}"));
        }
        c.choice(row, "status", DISPOSITIONS, &loc);
        c.refs(
            row,
            entity_field,
            &loc,
            Some(entities),
            row["status"] == "covered",
        );
        if row["status"] != "covered" {
            c.text(row, "reason", &loc);
        }
    }
    same_set(c, &keys(&out), surfaces, &format!("/{field}"));
    out
}

fn assigned_surfaces(
    c: &mut Check,
    facet: &str,
    inventory: &Value,
    allow_unresolved_empty_facet: bool,
) -> BTreeSet<String> {
    if !FACETS.contains(&facet) {
        c.fail("invalid_facet", "/facet", "未知取证维度");
    }
    let expected = inventory["surfaces"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|row| row["facet"] == facet)
        .filter_map(|row| row["id"].as_str().map(str::to_owned))
        .collect::<BTreeSet<_>>();
    if expected.is_empty() && !allow_unresolved_empty_facet {
        for (index, row) in inventory["checkedPaths"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
        {
            if row["status"] != "checked" {
                c.fail(
                    "incomplete_facet_inventory",
                    &format!("/inventory/checkedPaths/{index}"),
                    format!(
                        "{facet}尚无已确认入口，但路径{}状态为{}，不能证明该维度不适用；请先续扫入口账本，禁止猜造surfaceId或声明不适用",
                        row["path"].as_str().unwrap_or(""),
                        row["status"].as_str().unwrap_or("")
                    ),
                );
            }
        }
    }
    expected
}

pub(super) fn shard_surface_ids(
    facet: &str,
    inventory: &Value,
    snapshots: &Value,
) -> Result<BTreeSet<String>, String> {
    shard_surface_ids_with_policy(facet, inventory, snapshots, false)
}

pub(super) fn shard_surface_ids_v6(
    facet: &str,
    inventory: &Value,
    snapshots: &Value,
) -> Result<BTreeSet<String>, String> {
    shard_surface_ids_with_policy(facet, inventory, snapshots, true)
}

fn shard_surface_ids_with_policy(
    facet: &str,
    inventory: &Value,
    snapshots: &Value,
    allow_unresolved_empty_facet: bool,
) -> Result<BTreeSet<String>, String> {
    let inventory = normalize_inventory(inventory, snapshots)?;
    let mut check = Check::default();
    let expected = assigned_surfaces(&mut check, facet, &inventory, allow_unresolved_empty_facet);
    check.finish(Value::Null)?;
    Ok(expected)
}

/// Validate a facet assignment without assumptions about producer node names.
pub(super) fn validate_shard(
    node_id: &str,
    facet: &str,
    raw: &Value,
    inventory: &Value,
    snapshots: &Value,
) -> Result<Value, String> {
    validate_shard_with_policy(node_id, facet, raw, inventory, snapshots, false)
}

pub(super) fn validate_shard_v6(
    node_id: &str,
    facet: &str,
    raw: &Value,
    inventory: &Value,
    snapshots: &Value,
) -> Result<Value, String> {
    validate_shard_with_policy(node_id, facet, raw, inventory, snapshots, true)
}

fn validate_shard_with_policy(
    node_id: &str,
    facet: &str,
    raw: &Value,
    inventory: &Value,
    snapshots: &Value,
    allow_unresolved_empty_facet: bool,
) -> Result<Value, String> {
    let mut c = Check::default();
    envelope(&mut c, raw, "capability_shard");
    if !token(node_id) {
        c.fail("invalid_node", "/nodeId", "无效生产节点编号");
    }
    let inventory = match normalize_inventory(inventory, snapshots) {
        Ok(value) => value,
        Err(e) => {
            c.absorb("/inventory", e);
            inventory.clone()
        }
    };
    let expected = assigned_surfaces(&mut c, facet, &inventory, allow_unresolved_empty_facet);
    let mut value = raw.clone();
    let f = frozen(&mut c, snapshots);
    let evidence = bind(&mut c, &mut value, &f);
    for (field, expected) in [("nodeId", node_id), ("facet", facet)] {
        if value
            .get(field)
            .is_some_and(|v| v.as_str() != Some(expected))
        {
            c.fail(
                "producer_mismatch",
                &format!("/{field}"),
                "生产者或维度不符",
            );
        }
        if value.is_object() {
            value[field] = json!(expected);
        }
    }
    let assigned = c.refs(&value, "surfaceIds", "", None, false);
    same_set(&mut c, &assigned, &expected, "/surfaceIds");
    if allow_unresolved_empty_facet {
        for (index, row) in value
            .get_mut("capabilities")
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
            .enumerate()
        {
            if let Err(reason) = normalize_standard_fields(row) {
                c.fail(
                    "invalid_standard_fields",
                    &format!("/capabilities/{index}"),
                    reason,
                );
            }
        }
    }
    let caps = c.rows(&value, "capabilities", "");
    if expected.is_empty() {
        c.text(&value["notApplicable"], "reason", "/notApplicable");
    } else if value.get("notApplicable").is_some_and(|v| !v.is_null()) {
        c.fail(
            "invalid_not_applicable",
            "/notApplicable",
            "存在分配表面的facet不能声明不适用",
        );
    }
    for (id, row) in &caps {
        let loc = format!("/capabilities/{id}");
        c.texts(row, &["actor", "goal", "trigger", "behavior"], &loc);
        c.facts(
            row,
            &["rules", "states", "errors", "recovery", "sideEffects"],
            &loc,
        );
        c.array(row, "unknowns", &loc);
        c.choice(row, "claimType", &["observed", "inferred"], &loc);
        c.refs(row, "surfaceIds", &loc, Some(&expected), true);
        c.refs(row, "evidenceRefs", &loc, Some(&evidence), true);
    }
    let dispositions = disposition_rows(
        &mut c,
        &value,
        "dispositions",
        "capabilityIds",
        &keys(&caps),
        &expected,
    );
    for (surface, row) in &dispositions {
        for id in row["capabilityIds"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            if let Some(cap) = caps.get(id) {
                if !contains(cap, "surfaceIds", surface) {
                    c.fail(
                        "unlinked_capability",
                        &format!("/dispositions/{surface}"),
                        format!("能力{id}未反向关联该表面"),
                    );
                }
            }
        }
    }
    for (id, cap) in &caps {
        for surface in cap["surfaceIds"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            if dispositions
                .get(surface)
                .is_some_and(|row| !contains(row, "capabilityIds", id))
            {
                c.fail(
                    "unused_capability",
                    &format!("/capabilities/{id}/surfaceIds"),
                    format!("表面{surface}的处置未关联此能力"),
                );
            }
        }
    }
    c.array(&value, "conflicts", "");
    receipts(&mut c, &value, &evidence);
    c.finish(value)
}
fn contains(row: &Value, field: &str, id: &str) -> bool {
    row[field]
        .as_array()
        .is_some_and(|items| items.iter().any(|v| v == id))
}
fn gap(gaps: &mut Vec<Value>, code: &str, location: &str, message: impl Into<String>) {
    gaps.push(json!({"code":code,"location":location,"message":message.into()}));
}
fn gaps_from(gaps: &mut Vec<Value>, value: &Value, prefix: &str) {
    for field in ["unknowns", "omissions", "conflicts"] {
        for (i, row) in value[field].as_array().into_iter().flatten().enumerate() {
            gap(
                gaps,
                field,
                &format!("{prefix}/{field}/{i}"),
                row.to_string(),
            );
        }
    }
    for (i, row) in value["issueReceipts"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
    {
        if row["status"] != "resolved" {
            gap(
                gaps,
                "open_receipt",
                &format!("{prefix}/issueReceipts/{i}"),
                row.to_string(),
            );
        }
    }
}
fn title(c: &mut Check, row: &Value, loc: &str) {
    let s = c.text(row, "title", loc);
    if s.trim() != s || s.contains(['\r', '\n']) || s.contains("nestcraft-reverse:") {
        c.fail(
            "invalid_title",
            &format!("{loc}/title"),
            "标题不能含换行、保留marker或首尾空白",
        );
    }
}
// IDs may be repeated across artifacts only when they denote the same frozen range.
fn merge_evidence_ids(
    c: &mut Check,
    table: &mut BTreeMap<String, Value>,
    value: &Value,
    location: &str,
) {
    for (i, row) in value["evidenceRefs"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
    {
        let Some(id) = row["id"].as_str() else {
            continue;
        };
        let identity = json!([
            row["path"],
            row["startLine"],
            row["endLine"],
            row["sourceHash"],
            row["snapshotId"]
        ]);
        if table.get(id).is_some_and(|previous| previous != &identity) {
            c.fail(
                "global_evidence_conflict",
                &format!("{location}/evidenceRefs/{i}"),
                format!("证据编号{id}在不同产物中指向不同冻结范围"),
            );
        } else {
            table.insert(id.to_owned(), identity);
        }
    }
}
fn overlap(left: &Value, right: &Value) -> bool {
    left["path"] == right["path"]
        && matches!((left["startLine"].as_u64(),left["endLine"].as_u64(),right["startLine"].as_u64(),right["endLine"].as_u64()),
        (Some(a),Some(b),Some(c),Some(d)) if a<=d && c<=b)
}

/// Strong E/F/S/AC validation. Only explicit, structurally valid gaps produce partial.
/// Unknown IDs, incomplete dispositions, fake coverage and source drift always fail closed.
pub(super) fn validate_requirements(
    candidate: &Value,
    inventory: &Value,
    shards: &[Value],
    snapshots: &Value,
) -> Result<Value, String> {
    validate_requirements_with_policy(candidate, inventory, shards, snapshots, false)
}

pub(super) fn validate_requirements_v6(
    candidate: &Value,
    inventory: &Value,
    shards: &[Value],
    snapshots: &Value,
) -> Result<Value, String> {
    validate_requirements_with_policy(candidate, inventory, shards, snapshots, true)
}

fn validate_requirements_with_policy(
    candidate: &Value,
    inventory: &Value,
    shards: &[Value],
    snapshots: &Value,
    allow_unresolved_empty_facet: bool,
) -> Result<Value, String> {
    let mut c = Check::default();
    envelope(&mut c, candidate, "requirements_candidate");
    let inventory = match normalize_inventory(inventory, snapshots) {
        Ok(v) => v,
        Err(e) => {
            c.absorb("/inventory", e);
            inventory.clone()
        }
    };
    let surfaces = c.rows(&inventory, "surfaces", "/inventory");
    let surface_ids = keys(&surfaces);
    let f = frozen(&mut c, snapshots);
    let mut value = candidate.clone();
    let evidence = bind(&mut c, &mut value, &f);
    if allow_unresolved_empty_facet {
        if value
            .get("standardVersion")
            .is_some_and(|version| version.as_u64() != Some(1))
        {
            c.fail(
                "invalid_standard_version",
                "/standardVersion",
                "只支持standardVersion:1",
            );
        }
        if value["standardVersion"] == 1 {
            check_standard_business_texts(&mut c, &value);
            for (index, row) in value["stories"]
                .as_array_mut()
                .into_iter()
                .flatten()
                .enumerate()
            {
                if let Err(reason) = normalize_standard_fields(row) {
                    c.fail(
                        "invalid_standard_fields",
                        &format!("/stories/{index}"),
                        reason,
                    );
                }
            }
            for (field, kind) in [
                ("epics", "epicTitle"),
                ("features", "featureTitle"),
                ("stories", "storyTitle"),
            ] {
                for (index, row) in value[field]
                    .as_array_mut()
                    .into_iter()
                    .flatten()
                    .enumerate()
                {
                    if let Some(text) = row["title"].as_str() {
                        if !business_title_valid(text, kind) {
                            c.fail(
                                "invalid_business_title",
                                &format!("/{field}/{index}/title"),
                                "标题必须是简短业务名称；Story须含动作和业务对象",
                            );
                        }
                    }
                }
            }
        }
    }
    let epics = c.rows(&value, "epics", "");
    let features = c.rows(&value, "features", "");
    let stories = c.rows(&value, "stories", "");
    let acs = c.rows(&value, "acceptanceCriteria", "");
    let mut all = BTreeSet::new();
    for (field, rows) in [
        ("epics", &epics),
        ("features", &features),
        ("stories", &stories),
        ("acceptanceCriteria", &acs),
    ] {
        if rows.is_empty() {
            c.fail(
                "empty_entities",
                &format!("/{field}"),
                "必须包含非空实体数组",
            );
        }
        for id in rows.keys() {
            if !all.insert(id.clone()) {
                c.fail(
                    "global_id_conflict",
                    &format!("/{field}/{id}"),
                    "实体及AC编号必须全局唯一",
                );
            }
        }
    }
    let mut evidence_identities = BTreeMap::new();
    merge_evidence_ids(&mut c, &mut evidence_identities, &inventory, "/inventory");
    merge_evidence_ids(&mut c, &mut evidence_identities, &value, "");
    let mut capabilities = BTreeMap::new();
    let mut covered_sources = BTreeMap::<String, Vec<(String, Value, Value)>>::new();
    let mut producers = BTreeSet::new();
    let mut facets = BTreeSet::new();
    let mut gaps = vec![];
    gaps_from(&mut gaps, &inventory, "/inventory");
    gaps_from(&mut gaps, &value, "");
    for (i, row) in inventory["checkedPaths"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
    {
        if row["status"] != "checked" {
            gap(
                &mut gaps,
                "path_not_checked",
                &format!("/inventory/checkedPaths/{i}"),
                row.to_string(),
            );
        }
    }
    for (i, shard) in shards.iter().enumerate() {
        let loc = format!("/shards/{i}");
        let node = c.text(shard, "nodeId", &loc).to_owned();
        let facet = c.text(shard, "facet", &loc).to_owned();
        if !producers.insert(node.clone()) {
            c.fail("duplicate_producer", &loc, format!("重复生产节点：{node}"));
        }
        // This contract assigns the entire facet; multiple domain subsets require a future explicit assignment contract.
        if !facets.insert(facet.clone()) {
            c.fail(
                "duplicate_facet",
                &loc,
                format!("重复全量维度分片：{facet}"),
            );
        }
        let shard = match validate_shard_with_policy(
            &node,
            &facet,
            shard,
            &inventory,
            snapshots,
            allow_unresolved_empty_facet,
        ) {
            Ok(v) => v,
            Err(e) => {
                c.absorb(&loc, e);
                shard.clone()
            }
        };
        merge_evidence_ids(&mut c, &mut evidence_identities, &shard, &loc);
        gaps_from(&mut gaps, &shard, &loc);
        let caps = c.rows(&shard, "capabilities", &loc);
        for (id, cap) in &caps {
            if capabilities.insert(id.clone(), cap.clone()).is_some() {
                c.fail(
                    "global_capability_conflict",
                    &format!("{loc}/capabilities/{id}"),
                    "能力编号跨分片冲突",
                );
            }
            gaps_from(&mut gaps, cap, &format!("{loc}/capabilities/{id}"));
        }
        for (j, disposition) in shard["dispositions"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
        {
            let surface = disposition["surfaceId"].as_str().unwrap_or("").to_owned();
            if disposition["status"] == "covered" {
                for id in disposition["capabilityIds"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                {
                    if let Some(cap) = caps.get(id) {
                        covered_sources.entry(surface.clone()).or_default().push((
                            id.to_owned(),
                            cap.clone(),
                            shard["evidenceRefs"].clone(),
                        ));
                    }
                }
            } else {
                gap(
                    &mut gaps,
                    "shard_not_covered",
                    &format!("{loc}/dispositions/{j}"),
                    disposition.to_string(),
                );
            }
        }
    }
    for (id, surface) in &surfaces {
        if surface["facet"]
            .as_str()
            .is_some_and(|facet| !facets.contains(facet))
        {
            c.fail(
                "missing_facet",
                &format!("/inventory/surfaces/{id}"),
                "缺少此表面所属维度的完整取证分片",
            );
        }
    }
    let cap_ids = keys(&capabilities);
    let epic_ids = keys(&epics);
    let feature_ids = keys(&features);
    let ac_ids = keys(&acs);
    let mut used_epics = BTreeSet::new();
    let mut used_features = BTreeSet::new();
    let mut used_acs = BTreeSet::new();
    let mut used_capabilities = BTreeSet::new();
    for (id, row) in &epics {
        let loc = format!("/epics/{id}");
        title(&mut c, row, &loc);
        if allow_unresolved_empty_facet && value["standardVersion"] == 1 {
            gaps_from(&mut gaps, row, &loc);
        }
        c.texts(row, &["actor", "outcome"], &loc);
        if row.get("parentId").is_some_and(|v| !v.is_null()) {
            c.fail("invalid_parent", &loc, "Epic不能有父项");
        }
        c.refs(row, "evidenceRefs", &loc, Some(&evidence), true);
    }
    for (id, row) in &features {
        let loc = format!("/features/{id}");
        title(&mut c, row, &loc);
        if allow_unresolved_empty_facet && value["standardVersion"] == 1 {
            gaps_from(&mut gaps, row, &loc);
        }
        c.text(row, "value", &loc);
        let parent = c.text(row, "parentId", &loc);
        if !epic_ids.contains(parent) {
            c.fail(
                "unknown_parent",
                &format!("{loc}/parentId"),
                format!("未知Epic：{parent}"),
            );
        }
        used_epics.insert(parent.to_owned());
        used_capabilities.extend(c.refs(row, "capabilityIds", &loc, Some(&cap_ids), true));
        c.refs(row, "evidenceRefs", &loc, Some(&evidence), true);
    }
    for id in cap_ids.difference(&used_capabilities) {
        gap(
            &mut gaps,
            "unmerged_capability",
            &format!("/capabilities/{id}"),
            "已取证能力未映射到任何Feature",
        );
    }
    for (id, row) in &stories {
        let loc = format!("/stories/{id}");
        title(&mut c, row, &loc);
        c.texts(row, &["actor", "goal", "value", "behavior"], &loc);
        c.facts(row, &["rules"], &loc);
        c.array(row, "unknowns", &loc);
        gaps_from(&mut gaps, row, &loc);
        c.choice(row, "claimType", &["observed", "inferred"], &loc);
        c.choice(row, "confidence", &["high", "medium", "low"], &loc);
        let parent = c.text(row, "parentId", &loc);
        if !feature_ids.contains(parent) {
            c.fail(
                "unknown_parent",
                &format!("{loc}/parentId"),
                format!("未知Feature：{parent}"),
            );
        }
        used_features.insert(parent.to_owned());
        let story_surfaces = c.refs(row, "surfaceIds", &loc, Some(&surface_ids), true);
        if let Some(feature) = features.get(parent) {
            for surface in story_surfaces {
                let mapped = capabilities.iter().any(|(cap_id, cap)| {
                    contains(feature, "capabilityIds", cap_id)
                        && contains(cap, "surfaceIds", &surface)
                });
                if !mapped {
                    c.fail(
                        "story_capability_mismatch",
                        &format!("{loc}/surfaceIds"),
                        format!("表面{surface}未由所属Feature的能力支持"),
                    );
                }
            }
        }
        c.refs(row, "evidenceRefs", &loc, Some(&evidence), true);
        for ac_id in c.refs(row, "acceptanceCriteriaIds", &loc, Some(&ac_ids), true) {
            if !used_acs.insert(ac_id.clone()) {
                c.fail("shared_ac", &loc, format!("AC被多个Story引用：{ac_id}"));
            }
            if acs.get(&ac_id).is_some_and(|ac| ac["storyId"] != *id) {
                c.fail(
                    "ac_owner_mismatch",
                    &loc,
                    format!("AC{ac_id}不属于Story{id}"),
                );
            }
        }
    }
    for (id, row) in &acs {
        let loc = format!("/acceptanceCriteria/{id}");
        c.texts(row, &["given", "when", "then"], &loc);
        let story = c.text(row, "storyId", &loc);
        if !stories.contains_key(story) {
            c.fail("unknown_story", &format!("{loc}/storyId"), story);
        }
        c.choice(row, "validationStatus", &["unverified"], &loc);
        c.refs(row, "evidenceRefs", &loc, Some(&evidence), true);
    }
    for (field, expected, used) in [
        ("epics", &epic_ids, &used_epics),
        ("features", &feature_ids, &used_features),
        ("acceptanceCriteria", &ac_ids, &used_acs),
    ] {
        for id in expected.difference(used) {
            c.fail(
                "orphan_entity",
                &format!("/{field}/{id}"),
                "实体没有必需子项或唯一所属Story",
            );
        }
    }
    let entities = epic_ids
        .union(&feature_ids)
        .cloned()
        .chain(stories.keys().cloned())
        .collect();
    let coverage = disposition_rows(
        &mut c,
        &value,
        "coverage",
        "entityIds",
        &entities,
        &surface_ids,
    );
    let evidence_rows = c.rows(&value, "evidenceRefs", "");
    let mut covered = 0usize;
    let mut disposed = 0usize;
    for (surface, row) in &coverage {
        let loc = format!("/coverage/{surface}");
        let refs = c.refs(
            row,
            "evidenceRefs",
            &loc,
            Some(&evidence),
            row["status"] == "covered",
        );
        if row["status"] != "covered" {
            gap(&mut gaps, "surface_not_covered", &loc, row.to_string());
            if row["status"] == "excluded_with_reason" {
                disposed += 1;
            }
            continue;
        }
        covered += 1;
        disposed += 1;
        let mut supported = BTreeSet::new();
        let mut supported_entities = BTreeSet::new();
        for story in stories.values() {
            let Some(feature) = story["parentId"].as_str().and_then(|id| features.get(id)) else {
                continue;
            };
            let linked = [
                story["id"].as_str(),
                feature["id"].as_str(),
                feature["parentId"].as_str(),
            ]
            .into_iter()
            .flatten()
            .any(|id| contains(row, "entityIds", id));
            if !linked || !contains(story, "surfaceIds", surface) {
                continue;
            }
            for (cap_id, cap, source_refs) in covered_sources.get(surface).into_iter().flatten() {
                if !contains(feature, "capabilityIds", cap_id) {
                    continue;
                }
                for reference in story["evidenceRefs"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                {
                    let Some(proof) = evidence_rows.get(reference) else {
                        continue;
                    };
                    if source_refs.as_array().into_iter().flatten().any(|source| {
                        contains(cap, "evidenceRefs", source["id"].as_str().unwrap_or(""))
                            && overlap(proof, source)
                    }) {
                        supported.insert(reference.to_owned());
                        supported_entities.extend(
                            [
                                story["id"].as_str(),
                                feature["id"].as_str(),
                                feature["parentId"].as_str(),
                            ]
                            .into_iter()
                            .flatten()
                            .map(str::to_owned),
                        );
                    }
                }
            }
        }
        for entity in row["entityIds"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            if !supported_entities.contains(entity) {
                c.fail(
                    "unlinked_coverage_entity",
                    &format!("{loc}/entityIds"),
                    format!("实体{entity}没有该表面的关联Story/能力及证据支持"),
                );
            }
        }
        if supported.is_empty() {
            c.fail(
                "unsupported_coverage",
                &loc,
                "covered须有明确Story→Feature→已取证能力→同表面及重叠冻结证据链",
            );
        }
        for reference in refs.difference(&supported) {
            c.fail(
                "unlinked_coverage_evidence",
                &loc,
                format!("覆盖证据未由关联故事及能力支持：{reference}"),
            );
        }
    }
    c.array(&value, "conflicts", "");
    receipts(&mut c, &value, &evidence);
    if value.is_object() {
        value["validation"] = json!({"status":if gaps.is_empty(){"valid"}else{"partial"},"gaps":gaps,
            "metrics":{"epics":epics.len(),"features":features.len(),"stories":stories.len(),"acceptanceCriteria":acs.len(),"known":surface_ids.len(),"covered":covered,"disposed":disposed}});
    }
    c.finish(value)
}

/// Read all supplied pages. Pagination commits totalPages so a missing final page cannot pass.
/// Never recover a valid prefix, silently ignore a page, or mix result.json with page files.
pub(super) fn collect_requirements(
    files: &[(String, String)],
    inventory: &Value,
    shards: &[Value],
    snapshots: &Value,
) -> Result<Value, String> {
    collect_requirements_with_policy(files, inventory, shards, snapshots, false)
}

pub(super) fn collect_requirements_v6(
    files: &[(String, String)],
    inventory: &Value,
    shards: &[Value],
    snapshots: &Value,
) -> Result<Value, String> {
    collect_requirements_with_policy(files, inventory, shards, snapshots, true)
}

fn collect_requirements_with_policy(
    files: &[(String, String)],
    inventory: &Value,
    shards: &[Value],
    snapshots: &Value,
    allow_unresolved_empty_facet: bool,
) -> Result<Value, String> {
    let mut c = Check::default();
    let pages = parse_files(&mut c, files, "requirements_candidate");
    let merged = merge_pages(&mut c, &pages, snapshots);
    match validate_requirements_with_policy(
        &merged,
        inventory,
        shards,
        snapshots,
        allow_unresolved_empty_facet,
    ) {
        Ok(v) => c.finish(v),
        Err(e) => {
            c.absorb("", e);
            c.finish(merged)
        }
    }
}

fn parse_files(c: &mut Check, files: &[(String, String)], kind: &str) -> Vec<Value> {
    let mut pages = vec![];
    if files.is_empty() {
        c.fail("missing_output", "/files", "未交付结构化JSON");
    }
    let single = files.len() == 1 && files[0].0 == "result.json";
    let mut names = BTreeSet::new();
    let mut sorted: Vec<_> = files.iter().collect();
    sorted.sort_by(|a, b| a.0.cmp(&b.0));
    for (i, (name, body)) in sorted.iter().enumerate() {
        let loc = format!("/files/{name}");
        if !names.insert(name.as_str()) {
            c.fail("duplicate_page", &loc, "重复文件名");
        }
        if !single && *name != format!("page-{:03}.json", i + 1) {
            c.fail(
                "invalid_page_sequence",
                &loc,
                "必须单独result.json或从page-001.json连续编号",
            );
        }
        if body.len() > MAX_BYTES {
            c.fail("output_too_large", &loc, "单页超过8MiB");
            continue;
        }
        let page: Value = match serde_json::from_str(body) {
            Ok(v) => v,
            Err(e) => {
                c.fail(
                    "invalid_json",
                    &loc,
                    format!("JSON不完整：第{}行第{}列", e.line(), e.column()),
                );
                continue;
            }
        };
        if single {
            if page.get("pagination").is_some() {
                c.fail("unexpected_pagination", &loc, "单result不得混用分页封套");
            }
        } else {
            if page["pagination"]["pageNumber"].as_u64() != Some((i + 1) as u64)
                || page["pagination"]["totalPages"].as_u64() != Some(files.len() as u64)
            {
                c.fail(
                    "incomplete_pagination",
                    &loc,
                    "pageNumber/totalPages必须与完整连续文件清单一致",
                );
            }
        }
        envelope(c, &page, kind);
        pages.push(page);
    }
    pages
}

/// Collect a single scan or complete inventory pages; validate the frozen path ledger only after aggregation.
pub(super) fn collect_inventory(
    files: &[(String, String)],
    snapshots: &Value,
) -> Result<Value, String> {
    let mut c = Check::default();
    let pages = parse_files(&mut c, files, "surface_inventory");
    let merged = merge_fact_pages(&mut c, &pages, "surface_inventory", snapshots);
    match normalize_inventory(&merged, snapshots) {
        Ok(v) => c.finish(v),
        Err(e) => {
            c.absorb("", e);
            c.finish(merged)
        }
    }
}

/// Aggregate business-domain pages into one complete facet shard before enforcing its assignment.
pub(super) fn collect_shard(
    files: &[(String, String)],
    node_id: &str,
    facet: &str,
    inventory: &Value,
    snapshots: &Value,
) -> Result<Value, String> {
    collect_shard_with_policy(files, node_id, facet, inventory, snapshots, false)
}

pub(super) fn collect_shard_v6(
    files: &[(String, String)],
    node_id: &str,
    facet: &str,
    inventory: &Value,
    snapshots: &Value,
) -> Result<Value, String> {
    collect_shard_with_policy(files, node_id, facet, inventory, snapshots, true)
}

fn collect_shard_with_policy(
    files: &[(String, String)],
    node_id: &str,
    facet: &str,
    inventory: &Value,
    snapshots: &Value,
    allow_unresolved_empty_facet: bool,
) -> Result<Value, String> {
    let mut c = Check::default();
    let pages = parse_files(&mut c, files, "capability_shard");
    let merged = merge_fact_pages(&mut c, &pages, "capability_shard", snapshots);
    match validate_shard_with_policy(
        node_id,
        facet,
        &merged,
        inventory,
        snapshots,
        allow_unresolved_empty_facet,
    ) {
        Ok(v) => c.finish(v),
        Err(e) => {
            c.absorb("", e);
            c.finish(merged)
        }
    }
}

fn merge_fact_pages(c: &mut Check, pages: &[Value], kind: &str, snapshots: &Value) -> Value {
    let fields: &[&str] = if kind == "surface_inventory" {
        &[
            "surfaces",
            "checkedPaths",
            "evidenceRefs",
            "issueReceipts",
            "unknowns",
            "omissions",
        ]
    } else {
        &[
            "surfaceIds",
            "capabilities",
            "dispositions",
            "actionDispositions",
            "evidenceRefs",
            "issueReceipts",
            "unknowns",
            "conflicts",
            "omissions",
        ]
    };
    let f = frozen(c, snapshots);
    let mut normalized = Vec::new();
    for (i, page) in pages.iter().enumerate() {
        let mut page = page.clone();
        let mut local = Check::default();
        bind(&mut local, &mut page, &f);
        if !local.diagnostics.is_empty() {
            for mut diagnostic in local.diagnostics {
                diagnostic["location"] = json!(format!(
                    "/pages/{i}{}",
                    diagnostic["location"].as_str().unwrap_or("")
                ));
                c.diagnostics.push(diagnostic);
            }
        }
        normalized.push(page);
    }
    let mut merged = json!({"kind":kind,"schemaVersion":1});
    // Retain profile / N/A / other shared metadata only when identical across all declaring pages.
    // Per-page domainId is navigation metadata; each surface keeps its own domainId.
    for (i, page) in normalized.iter().enumerate() {
        if let Some(object) = page.as_object() {
            for (key, value) in object {
                if kind == "capability_shard"
                    && matches!(key.as_str(), "checkedPaths" | "pathUpdates")
                {
                    c.fail(
                        "unexpected_page_field",
                        &format!("/pages/{i}/{key}"),
                        "能力分片不得携带入口账本路径处置字段",
                    );
                    continue;
                }
                if fields.contains(&key.as_str())
                    || matches!(key.as_str(), "pagination" | "domainId")
                {
                    continue;
                }
                if merged.get(key).is_some_and(|previous| previous != value) {
                    c.fail(
                        "page_metadata_conflict",
                        &format!("/pages/{i}/{key}"),
                        "跨页共享元数据冲突",
                    );
                } else {
                    merged[key] = value.clone();
                }
            }
        }
    }
    for field in fields {
        if *field == "actionDispositions"
            && !normalized.iter().any(|page| page.get(*field).is_some())
        {
            continue;
        }
        let mut result = Vec::new();
        let mut seen = BTreeMap::<String, Value>::new();
        for (i, page) in normalized.iter().enumerate() {
            if matches!(*field, "issueReceipts" | "actionDispositions")
                && page.get(*field).is_none()
            {
                continue;
            }
            let mut page_ids = BTreeSet::new();
            for (j, row) in c
                .array(page, field, &format!("/pages/{i}"))
                .iter()
                .enumerate()
            {
                let loc = format!("/pages/{i}/{field}/{j}");
                let id_field = match *field {
                    "surfaces" | "capabilities" | "evidenceRefs" => Some("id"),
                    "checkedPaths" => Some("path"),
                    "dispositions" => Some("surfaceId"),
                    "actionDispositions" => Some("actionId"),
                    "issueReceipts" => Some("issueId"),
                    _ => None,
                };
                let id = if *field == "surfaceIds" {
                    match row.as_str().filter(|s| token(s)) {
                        Some(id) => Some(id.to_owned()),
                        None => {
                            c.fail("invalid_id", &loc, "表面编号无效");
                            None
                        }
                    }
                } else {
                    id_field.map(|key| c.text(row, key, &loc).to_owned())
                };
                if let Some(id) = id {
                    if !page_ids.insert(id.clone()) {
                        c.fail("duplicate_page_id", &loc, format!("同页重复：{id}"));
                    }
                    if let Some(previous) = seen.get(&id) {
                        if matches!(
                            *field,
                            "checkedPaths"
                                | "dispositions"
                                | "actionDispositions"
                                | "issueReceipts"
                        ) || previous != row
                        {
                            c.fail(
                                "page_id_conflict",
                                &loc,
                                format!("跨页编号冲突或重复处置：{id}"),
                            );
                        }
                        continue;
                    }
                    seen.insert(id, row.clone());
                }
                result.push(row.clone());
            }
        }
        merged[*field] = json!(result);
    }
    merged
}
fn merge_pages(c: &mut Check, pages: &[Value], snapshots: &Value) -> Value {
    let f = frozen(c, snapshots);
    let mut merged = json!({"kind":"requirements_candidate","schemaVersion":1});
    for (index, page) in pages.iter().enumerate() {
        if let Some(version) = page.get("standardVersion") {
            if merged
                .get("standardVersion")
                .is_some_and(|previous| previous != version)
            {
                c.fail(
                    "page_metadata_conflict",
                    &format!("/pages/{index}/standardVersion"),
                    "跨页正文标准版本冲突",
                );
            } else {
                merged["standardVersion"] = version.clone();
            }
        }
    }
    for field in [
        "epics",
        "features",
        "stories",
        "acceptanceCriteria",
        "evidenceRefs",
        "coverage",
        "issueReceipts",
        "unknowns",
        "conflicts",
        "omissions",
    ] {
        let mut result = vec![];
        let mut seen = BTreeMap::<String, Value>::new();
        for (i, page) in pages.iter().enumerate() {
            let mut page_ids = BTreeSet::new();
            for (key, expected) in [("snapshotId", &f.snapshot), ("manifestHash", &f.manifest)] {
                if page.get(key).is_some_and(|v| v.as_str() != Some(expected)) {
                    c.fail(
                        "snapshot_mismatch",
                        &format!("/pages/{i}/{key}"),
                        "分页来源与冻结版本不符",
                    );
                }
            }
            if field == "issueReceipts" && page.get(field).is_none() {
                continue;
            }
            for (j, row) in c
                .array(page, field, &format!("/pages/{i}"))
                .iter()
                .enumerate()
            {
                let id_field = match field {
                    "coverage" => Some("surfaceId"),
                    "issueReceipts" => Some("issueId"),
                    "unknowns" | "conflicts" | "omissions" => None,
                    _ => Some("id"),
                };
                if let Some(id_field) = id_field {
                    let id = c
                        .text(row, id_field, &format!("/pages/{i}/{field}/{j}"))
                        .to_owned();
                    if !page_ids.insert(id.clone()) {
                        c.fail(
                            "duplicate_page_id",
                            &format!("/pages/{i}/{field}/{j}"),
                            format!("同页编号重复：{id}"),
                        );
                    }
                    if let Some(previous) = seen.get(&id) {
                        if matches!(field, "coverage" | "issueReceipts") || previous != row {
                            c.fail(
                                "page_id_conflict",
                                &format!("/pages/{i}/{field}/{j}"),
                                format!("跨页编号冲突或重复覆盖：{id}"),
                            );
                        }
                        continue;
                    }
                    seen.insert(id, row.clone());
                }
                result.push(row.clone());
            }
        }
        merged[field] = json!(result);
    }
    merged
}

// Entity documents carry only their own/subtree gaps. Global scan/path issues remain
// in the content-addressed candidate's complete validation ledger, not N copies per entity.
fn entity_gaps(row: &Value, field: &str, candidate: &Value, shards: &[Value]) -> Vec<Value> {
    let mut prefixes = BTreeSet::new();
    let id = row["id"].as_str().unwrap_or("");
    prefixes.insert(format!("/{field}/{id}"));
    let mut relevant_features = BTreeSet::new();
    if field == "features" {
        relevant_features.insert(id.to_owned());
    }
    if field == "epics" {
        for feature in candidate["features"].as_array().into_iter().flatten() {
            if feature["parentId"] == id {
                if let Some(fid) = feature["id"].as_str() {
                    relevant_features.insert(fid.to_owned());
                }
            }
        }
    }
    let mut relevant = vec![row];
    for feature in candidate["features"].as_array().into_iter().flatten() {
        if feature["id"]
            .as_str()
            .is_some_and(|fid| relevant_features.contains(fid))
        {
            relevant.push(feature);
        }
    }
    for story in candidate["stories"].as_array().into_iter().flatten() {
        if story["parentId"]
            .as_str()
            .is_some_and(|fid| relevant_features.contains(fid))
        {
            relevant.push(story);
        }
    }
    let mut surfaces = BTreeSet::new();
    let mut capabilities = BTreeSet::new();
    for entity in relevant {
        if let Some(eid) = entity["id"].as_str() {
            let category = if entity.get("acceptanceCriteriaIds").is_some() {
                "stories"
            } else if entity.get("capabilityIds").is_some() {
                "features"
            } else {
                "epics"
            };
            prefixes.insert(format!("/{category}/{eid}"));
        }
        for sid in entity["surfaceIds"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            surfaces.insert(sid.to_owned());
        }
        for cid in entity["capabilityIds"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            capabilities.insert(cid.to_owned());
        }
        for aid in entity["acceptanceCriteriaIds"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            prefixes.insert(format!("/acceptanceCriteria/{aid}"));
        }
    }
    // A Story is related only to parent capabilities that actually include its surfaces.
    if field == "stories" {
        if let Some(feature) = candidate["features"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|f| f["id"] == row["parentId"])
        {
            for shard in shards {
                for cap in shard["capabilities"].as_array().into_iter().flatten() {
                    if cap["id"]
                        .as_str()
                        .is_some_and(|cid| contains(feature, "capabilityIds", cid))
                        && surfaces.iter().any(|sid| contains(cap, "surfaceIds", sid))
                    {
                        if let Some(cid) = cap["id"].as_str() {
                            capabilities.insert(cid.to_owned());
                        }
                    }
                }
            }
        }
    }
    for sid in &surfaces {
        prefixes.insert(format!("/coverage/{sid}"));
    }
    for cid in &capabilities {
        prefixes.insert(format!("/capabilities/{cid}"));
    }
    for (i, shard) in shards.iter().enumerate() {
        for cid in &capabilities {
            prefixes.insert(format!("/shards/{i}/capabilities/{cid}"));
        }
        for (j, disposition) in shard["dispositions"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
        {
            if disposition["surfaceId"]
                .as_str()
                .is_some_and(|sid| surfaces.contains(sid))
            {
                prefixes.insert(format!("/shards/{i}/dispositions/{j}"));
            }
        }
    }
    candidate["validation"]["gaps"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|gap| {
            gap["location"].as_str().is_some_and(|location| {
                prefixes.iter().any(|p| {
                    location == p
                        || location
                            .strip_prefix(p.as_str())
                            .is_some_and(|suffix| suffix.starts_with('/'))
                })
            })
        })
        .cloned()
        .collect()
}

fn render(
    row: &Value,
    acs: &BTreeMap<String, Value>,
    validation: &Value,
    local_gaps: &[Value],
    candidate_hash: &str,
    include_evidence: bool,
) -> String {
    let mut out = format!(
        "# {}\n\n> 源码逆向候选；待确认，未验证，不代表用户验收。\n\n",
        row["title"].as_str().unwrap_or("")
    );
    for (field, label) in [
        ("actor", "角色"),
        ("outcome", "业务成果"),
        ("goal", "目标"),
        ("value", "价值"),
        ("scope", "范围"),
        ("inference", "推断"),
        ("behavior", "行为"),
        ("claimType", "断言类型"),
        ("confidence", "置信度"),
        ("rules", "业务规则"),
        ("states", "状态"),
        ("errors", "错误"),
        ("recovery", "恢复"),
        ("sideEffects", "副作用"),
        ("surfaceIds", "表面编号"),
        ("capabilityIds", "能力编号"),
        ("unknowns", "未知项"),
    ] {
        if let Some(v) = row.get(field) {
            out.push_str(&format!(
                "## {label}\n\n{}\n\n",
                v.as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| v.to_string())
            ));
        }
    }
    for id in row["acceptanceCriteriaIds"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        if let Some(ac) = acs.get(id) {
            if include_evidence {
                out.push_str(&format!("## {id}\n\n- Given：{}\n- When：{}\n- Then：{}\n- 验证状态：unverified\n- 证据：{}\n\n",ac["given"].as_str().unwrap_or(""),ac["when"].as_str().unwrap_or(""),ac["then"].as_str().unwrap_or(""),ac["evidenceRefs"]));
            } else {
                out.push_str(&format!(
                    "## {id}\n\n- Given：{}\n- When：{}\n- Then：{}\n- 验证状态：unverified\n\n",
                    ac["given"].as_str().unwrap_or(""),
                    ac["when"].as_str().unwrap_or(""),
                    ac["then"].as_str().unwrap_or("")
                ));
            }
        }
    }
    out.push_str("## 来源与完整性\n\n");
    if include_evidence {
        out.push_str(&format!("- 证据：{}\n", row["evidenceRefs"]));
    }
    out.push_str(&format!(
        "- 结构／覆盖状态：{}\n- 本实体／子树相关缺口：{}\n- 全局未解决项：{}条；完整受管候选引用：requirements_candidate:v1@{}#/validation/gaps（须由宿主封存回读；不表示问题已解决）。\n",
        validation["status"], json!(local_gaps),
        validation["gaps"].as_array().map_or(0,Vec::len), candidate_hash
    ));
    out
}

/// Adapt only a strongly validated candidate to reverse_template's exact registration contract.
/// `content` is intentional: the host rejects contentMarkdown and extra envelope/proof fields.
/// Partial candidates retain their complete gap ledger in the normalized candidate.
/// The caller MUST seal that candidate (hash of Value::to_string()) as a managed artifact
/// before materialization; entity bodies refer to it by hash plus #/validation/gaps.
/// This pure adapter cannot itself write or attest artifact custody.
pub(super) fn registration_batch(
    candidate: &Value,
    inventory: &Value,
    shards: &[Value],
    snapshots: &Value,
) -> Result<Value, String> {
    registration_batch_with_policy(candidate, inventory, shards, snapshots, false, true)
}

pub(super) fn registration_batch_v6(
    candidate: &Value,
    inventory: &Value,
    shards: &[Value],
    snapshots: &Value,
) -> Result<Value, String> {
    registration_batch_with_policy(candidate, inventory, shards, snapshots, true, false)
}

fn registration_batch_with_policy(
    candidate: &Value,
    inventory: &Value,
    shards: &[Value],
    snapshots: &Value,
    allow_unresolved_empty_facet: bool,
    include_evidence: bool,
) -> Result<Value, String> {
    let value = validate_requirements_with_policy(
        candidate,
        inventory,
        shards,
        snapshots,
        allow_unresolved_empty_facet,
    )?;
    let mut c = Check::default();
    let acs = c.rows(&value, "acceptanceCriteria", "");
    let evidence_table = c.rows(&value, "evidenceRefs", "");
    let candidate_hash = hash(value.to_string());
    let mut requirements = vec![];
    for (field, kind) in [
        ("epics", "epic"),
        ("features", "feature"),
        ("stories", "story"),
    ] {
        for row in value[field].as_array().into_iter().flatten() {
            let mut ids: BTreeSet<String> = row["evidenceRefs"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect();
            for id in row["acceptanceCriteriaIds"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                if let Some(ac) = acs.get(id) {
                    ids.extend(
                        ac["evidenceRefs"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(Value::as_str)
                            .map(str::to_owned),
                    );
                }
            }
            let local_gaps = entity_gaps(row, field, &value, shards);
            let mut content = render(
                row,
                &acs,
                &value["validation"],
                &local_gaps,
                &candidate_hash,
                include_evidence,
            );
            if include_evidence {
                content.push_str(&format!(
                    "\n- 快照：{}\n- 清单版本：{}\n\n### 冻结源码证据\n\n",
                    value["snapshotId"], value["manifestHash"]
                ));
                for id in &ids {
                    if let Some(proof) = evidence_table.get(id) {
                        content.push_str(&format!(
                            "- {id}：{}:{}–{}；sourceHash={}；snapshotId={}\n",
                            proof["path"].as_str().unwrap_or(""),
                            proof["startLine"],
                            proof["endLine"],
                            proof["sourceHash"].as_str().unwrap_or(""),
                            proof["snapshotId"].as_str().unwrap_or("")
                        ));
                    }
                }
            }
            if content.contains("nestcraft-reverse:") {
                c.fail(
                    "reserved_marker",
                    &format!("/{field}/{}", row["id"]),
                    "正文不能包含宿主保留marker",
                );
            }
            requirements.push(json!({"key":row["id"],"kind":kind,"parentKey":row.get("parentId").unwrap_or(&Value::Null),"title":row["title"],"content":content,"evidenceIds":ids}));
        }
    }
    let refs:Vec<_>=value["evidenceRefs"].as_array().into_iter().flatten().map(|row|json!({"id":row["id"],"path":row["path"],"startLine":row["startLine"],"endLine":row["endLine"]})).collect();
    let batch =
        json!({"requirements":requirements,"evidenceRefs":refs,"coverage":value["coverage"]});
    if batch.to_string().len() > MAX_BYTES {
        c.fail(
            "registration_too_large",
            "",
            "登记批超过宿主8MiB上限，不能截断登记",
        );
    }
    c.finish(batch)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cr207_standard_facts_reject_evidence_markers_in_business_texts_only() {
        for (field, value, location) in [
            ("epicTitle", json!("源码证据任务领域"), "/epicTitle"),
            ("actor", json!("冻结源码证据管理员"), "/actor"),
            (
                "rules",
                json!(["## 源码证据\nV1：src/interest.rs:1-4"]),
                "/rules/0",
            ),
            (
                "unknowns",
                json!(["SHA256：内部源码哈希清单"]),
                "/unknowns/0",
            ),
            (
                "logicalDesign",
                json!({"inputs":["源码证据V1：src/interest.rs:1-4"]}),
                "/logicalDesign/inputs/0",
            ),
        ] {
            let mut row = json!({});
            row[field] = value;
            let error = normalize_standard_fields(&mut row).unwrap_err();
            assert!(
                error.contains("source_evidence_in_business_text") && error.contains(location),
                "{error}"
            );
        }
        let evidence =
            json!([{"id":"V1","path":"src/interest.rs","sourceHash":"sha256:private-source"}]);
        let mut row = json!({"evidenceRefs":evidence,"evidenceIds":["V1"],"logicalDesign":{"inputs":["业务版本V1用于利息规则选择"]}});
        normalize_standard_fields(&mut row).unwrap();
        assert_eq!(row["evidenceRefs"], evidence);
    }

    #[test]
    fn cr207_standard_candidate_rejects_current_source_paths_in_all_business_fields() {
        let (snapshots, inventory, shards, original) = fixture();
        for (entity, field, value, suffix) in [
            ("epics", "title", json!("src/main.rs业务成果"), "/title"),
            ("epics", "actor", json!("src/main.rs管理员"), "/actor"),
            ("epics", "outcome", json!("处理src/main.rs来源"), "/outcome"),
            ("features", "value", json!("读取SRC\\MAIN.RS源码"), "/value"),
            (
                "features",
                "rules",
                json!(["读取src/main.rs:1-4"]),
                "/rules/0",
            ),
            (
                "features",
                "dependencies",
                json!(["依赖src/main.rs源码"]),
                "/dependencies/0",
            ),
            (
                "stories",
                "behavior",
                json!("完成src/main.rs处理"),
                "/behavior",
            ),
            (
                "stories",
                "unknowns",
                json!(["待核验：src/main.rs处理规则"]),
                "/unknowns/0",
            ),
            (
                "stories",
                "logicalDesign",
                json!({"inputs":["输入来自src/main.rs:1-4"]}),
                "/logicalDesign/inputs/0",
            ),
        ] {
            let mut candidate = original.clone();
            candidate["standardVersion"] = json!(1);
            candidate[entity][0][field] = value;
            let error =
                validate_requirements_v6(&candidate, &inventory, &shards, &snapshots).unwrap_err();
            assert!(
                error.contains("source_evidence_in_business_text"),
                "{error}"
            );
            assert!(error.contains(&format!("/{entity}/0{suffix}")), "{error}");
            assert!(error.contains("内部源码证据路径"), "{error}");
            assert_eq!(candidate["evidenceRefs"], original["evidenceRefs"]);
        }
    }

    #[test]
    fn cr207_standard_candidate_rejects_hash_digest_after_frozen_binding() {
        let (mut snapshots, inventory, shards, mut candidate) = fixture();
        let digest = "a".repeat(64);
        snapshots["__sourceScope"]["evidenceFiles"]["src/main.rs"]["hash"] =
            json!(format!("sha256:{digest}"));
        candidate["standardVersion"] = json!(1);
        candidate["stories"][0]["logicalDesign"] =
            json!({"precision":[format!("内部校验值{}", digest.to_uppercase())]});
        assert!(candidate["evidenceRefs"][0].get("sourceHash").is_none());
        let error =
            validate_requirements_v6(&candidate, &inventory, &shards, &snapshots).unwrap_err();
        assert!(
            error.contains("source_evidence_in_business_text"),
            "{error}"
        );
        assert!(
            error.contains("/stories/0/logicalDesign/precision/0"),
            "{error}"
        );
        assert!(error.contains("内部源码证据哈希"), "{error}");
        assert!(!error.contains(&digest.to_uppercase()));
    }

    #[test]
    fn cr207_standard_candidate_preserves_internal_evidence_and_business_short_ids() {
        let (snapshots, inventory, shards, mut candidate) = fixture();
        candidate["standardVersion"] = json!(1);
        candidate["epics"][0]["outcome"] = json!("支持业务版本V1完成任务");
        candidate["features"][0]["rules"] = json!(["业务编号V1选择任务规则"]);
        candidate["stories"][0]["behavior"] = json!("返回V1版任务结果");
        candidate["stories"][0]["logicalDesign"] =
            json!({"inputs":["输入业务版本V1以选择任务规则"]});
        let checked =
            validate_requirements_v6(&candidate, &inventory, &shards, &snapshots).unwrap();
        assert_eq!(checked["stories"][0]["behavior"], "返回V1版任务结果");
        assert_eq!(checked["stories"][0]["evidenceRefs"], json!(["V1"]));
        assert_eq!(checked["evidenceRefs"][0]["path"], "src/main.rs");
        assert_eq!(checked["evidenceRefs"][0]["sourceHash"], "sha256:source");
    }

    #[test]
    fn cr207_source_evidence_business_rejection_does_not_upgrade_legacy_candidates() {
        let (snapshots, inventory, shards, mut candidate) = fixture();
        candidate["stories"][0]["rules"] = json!(["源码证据V1：src/main.rs:1-4"]);
        assert!(validate_requirements(&candidate, &inventory, &shards, &snapshots).is_ok());
        assert!(validate_requirements_v6(&candidate, &inventory, &shards, &snapshots).is_ok());
        candidate["standardVersion"] = json!(1);
        let error =
            validate_requirements_v6(&candidate, &inventory, &shards, &snapshots).unwrap_err();
        assert!(error.contains("source_evidence_in_business_text"));
        assert!(error.contains("/stories/0/rules/0"));
    }

    #[test]
    fn cr207_standard_candidate_accepts_marker_and_explicit_missing_logic_gaps() {
        let (snapshots, inventory, shards, mut candidate) = fixture();
        let legacy = validate_requirements(&candidate, &inventory, &shards, &snapshots).unwrap();
        candidate["standardVersion"] = json!(1);
        let checked =
            validate_requirements_v6(&candidate, &inventory, &shards, &snapshots).unwrap();
        assert_eq!(checked["standardVersion"], 1);
        assert_eq!(checked["validation"]["status"], "partial");
        assert_eq!(legacy["validation"]["status"], "valid");
        assert!(legacy["stories"][0].get("logicalDesign").is_none());
        for field in LOGICAL_DESIGN_FIELDS {
            assert!(checked["stories"][0]["logicalDesign"][*field][0]
                .as_str()
                .unwrap()
                .starts_with("待核验："));
        }
        assert!(candidate["stories"][0].get("logicalDesign").is_none());
    }

    #[test]
    fn cr207_standard_candidate_rejects_missing_business_object_and_invalid_logic_types() {
        let (snapshots, inventory, shards, mut candidate) = fixture();
        candidate["standardVersion"] = json!(1);
        candidate["stories"][0]["title"] = json!("发起一键生成");
        assert!(
            validate_requirements_v6(&candidate, &inventory, &shards, &snapshots)
                .unwrap_err()
                .contains("invalid_business_title")
        );
        candidate["stories"][0]["title"] = json!("执行合法任务");
        for invalid in [
            json!(null),
            json!([]),
            json!("逻辑正文"),
            json!({"inputs":[true]}),
            json!({"precision":"两位小数"}),
            json!({"formulas":[]}),
        ] {
            candidate["stories"][0]["logicalDesign"] = invalid;
            assert!(
                validate_requirements_v6(&candidate, &inventory, &shards, &snapshots)
                    .unwrap_err()
                    .contains("invalid_standard_fields")
            );
        }
        candidate["stories"][0]
            .as_object_mut()
            .unwrap()
            .remove("logicalDesign");
        candidate["standardVersion"] = json!(2);
        assert!(
            validate_requirements_v6(&candidate, &inventory, &shards, &snapshots)
                .unwrap_err()
                .contains("invalid_standard_version")
        );
    }

    #[test]
    fn cr207_standard_logic_requires_specific_unknown_or_not_applicable_reasons() {
        for invalid in ["不适用", "待核验", "待核验：", "输入", "未知", ""] {
            let mut row = json!({"logicalDesign":{"inputs":[invalid]}});
            assert!(normalize_standard_fields(&mut row).is_err(), "{invalid}");
        }
        let mut row = json!({"logicalDesign":{"inputs":["待核验：源码没有展开输入参数"],"precision":["不适用：此故事没有数值计算和日期处理"]}});
        normalize_standard_fields(&mut row).unwrap();
        assert_eq!(
            row["logicalDesign"]["precision"][0],
            "不适用：此故事没有数值计算和日期处理"
        );
        assert_eq!(row["logicalDesign"]["outputs"].as_array().unwrap().len(), 1);
        let mut empty = json!({"logicalDesign":{"inputs":[]}});
        normalize_standard_fields(&mut empty).unwrap();
        assert!(empty["logicalDesign"]["inputs"][0]
            .as_str()
            .unwrap()
            .starts_with("待核验："));
    }

    #[test]
    fn bug070_logical_items_accept_concise_business_nouns_and_reject_placeholders() {
        for valid in [
            "批次号",
            "发送方",
            "接收方",
            "初始化",
            "本金",
            "利率",
            "batchNo",
        ] {
            let mut row = json!({"logicalDesign":{"inputs":[valid]}});
            assert!(
                normalize_standard_fields(&mut row).is_ok(),
                "should accept {valid}"
            );
            assert_eq!(row["logicalDesign"]["inputs"][0], valid);
        }
        for invalid in [
            "字段",
            "参数",
            "结果",
            "步骤",
            "条件",
            "N/A",
            "null",
            "TODO",
            "1.",
            "12.",
            "--",
            "不适用：",
        ] {
            let mut row = json!({"logicalDesign":{"inputs":[invalid]}});
            let err = normalize_standard_fields(&mut row).unwrap_err();
            assert!(
                err.contains("logicalDesign.inputs_specific_text_required"),
                "should reject {invalid}, got {err}"
            );
        }
    }

    fn fixture() -> (Value, Value, Vec<Value>, Value) {
        let snapshots = json!({"__sourceScope":{"snapshotId":"snapshot-fixture","manifestHash":"sha256:manifest","paths":["src/main.rs"],"evidenceFiles":{"src/main.rs":{"hash":"sha256:source","totalLines":20}}}});
        let refs = json!([{"id":"V1","path":"src/main.rs","startLine":1,"endLine":4}]);
        let inventory = json!({"kind":"surface_inventory","schemaVersion":1,"surfaces":[{"id":"S1","title":"任务执行","facet":"service","domainId":"tasks","description":"运行任务入口","evidenceRefs":["V1"]}],"checkedPaths":[{"path":"src/main.rs","status":"checked","evidenceRefs":["V1"]}],"evidenceRefs":refs,"unknowns":[],"omissions":[]});
        let shard = json!({"kind":"capability_shard","schemaVersion":1,"nodeId":"facts-service","facet":"service","surfaceIds":["S1"],"capabilities":[{"id":"CAP1","actor":"用户","goal":"运行任务","trigger":"执行","behavior":"完成后保存结果","rules":["先校验权限"],"states":[],"errors":[],"recovery":[],"sideEffects":[],"surfaceIds":["S1"],"evidenceRefs":["V1"],"claimType":"observed","unknowns":[]}],"dispositions":[{"surfaceId":"S1","status":"covered","capabilityIds":["CAP1"]}],"evidenceRefs":refs,"unknowns":[],"conflicts":[],"omissions":[]});
        let candidate = json!({"kind":"requirements_candidate","schemaVersion":1,"epics":[{"id":"E1","title":"任务成果","actor":"用户","outcome":"取得结果","evidenceRefs":["V1"]}],"features":[{"id":"F1","parentId":"E1","title":"运行任务","value":"取得输出","capabilityIds":["CAP1"],"evidenceRefs":["V1"]}],"stories":[{"id":"T1","parentId":"F1","title":"执行合法任务","actor":"用户","goal":"执行","value":"取得结果","behavior":"执行并保存结果","rules":[],"unknowns":[],"confidence":"high","claimType":"observed","surfaceIds":["S1"],"acceptanceCriteriaIds":["A1"],"evidenceRefs":["V1"]}],"acceptanceCriteria":[{"id":"A1","storyId":"T1","given":"合法输入且有权限","when":"选择执行","then":"结果保存且可读取","validationStatus":"unverified","evidenceRefs":["V1"]}],"coverage":[{"surfaceId":"S1","status":"covered","entityIds":["T1"],"evidenceRefs":["V1"]}],"evidenceRefs":refs,"unknowns":[],"conflicts":[],"omissions":[]});
        (snapshots, inventory, vec![shard], candidate)
    }
    #[test]
    fn valid_contract_binds_sources_and_adapter_is_exact() {
        let (s, i, shards, c) = fixture();
        let inventory = normalize_inventory(&i, &s).unwrap();
        assert_eq!(inventory["snapshotId"], "snapshot-fixture");
        let shard = validate_shard("facts-service", "service", &shards[0], &i, &s).unwrap();
        assert_eq!(
            shard["evidenceRefs"][0]["receiptKind"],
            "frozen_range_validation"
        );
        let checked = validate_requirements(&c, &i, &shards, &s).unwrap();
        assert_eq!(checked["validation"]["status"], "valid");
        assert_eq!(
            validate_requirements(&checked, &inventory, &[shard], &s).unwrap(),
            checked
        );
        let batch = registration_batch(&c, &i, &shards, &s).unwrap();
        assert_eq!(batch.as_object().unwrap().len(), 3);
        assert_eq!(batch["evidenceRefs"][0].as_object().unwrap().len(), 4);
        let story = &batch["requirements"][2];
        assert_eq!(story.as_object().unwrap().len(), 6);
        assert!(story.get("contentMarkdown").is_none());
        assert_eq!(story["parentKey"], "F1");
        for text in [
            "Given：合法输入且有权限",
            "When：选择执行",
            "Then：结果保存且可读取",
            "unverified",
        ] {
            assert!(story["content"].as_str().unwrap().contains(text));
        }
    }
    #[test]
    fn reverse_v6_content_omits_source_evidence_but_keeps_internal_binding() {
        let (s, i, shards, c) = fixture();
        let batch = registration_batch_v6(&c, &i, &shards, &s).unwrap();
        for row in batch["requirements"].as_array().unwrap() {
            let content = row["content"].as_str().unwrap();
            for forbidden in ["- 证据：", "冻结源码证据", "sourceHash=", "snapshotId="] {
                assert!(!content.contains(forbidden), "{forbidden}: {content}");
            }
            assert!(content.contains("## 来源与完整性"));
            assert!(content.contains("结构／覆盖状态"));
        }
        let story = &batch["requirements"][2];
        assert_eq!(story["evidenceIds"], json!(["V1"]));
        assert_eq!(batch["evidenceRefs"].as_array().unwrap().len(), 1);
        let legacy = registration_batch(&c, &i, &shards, &s).unwrap();
        let legacy_content = legacy["requirements"][2]["content"].as_str().unwrap();
        assert!(legacy_content.contains("- 证据："));
        assert!(legacy_content.contains("### 冻结源码证据"));
    }
    #[test]
    fn inventory_requires_every_frozen_path() {
        let (s, mut i, _, _) = fixture();
        i["checkedPaths"] = json!([]);
        assert!(normalize_inventory(&i, &s)
            .unwrap_err()
            .contains("src/main.rs"));
        i["checkedPaths"] = json!([{"path":"other.rs","status":"checked","evidenceRefs":[]}]);
        let e = normalize_inventory(&i, &s).unwrap_err();
        assert!(e.contains("missing_disposition") && e.contains("unexpected_disposition"));
    }
    #[test]
    fn shard_rejects_unknown_ids_wrong_facet_and_missing_recovery() {
        let (s, i, mut shards, _) = fixture();
        let raw = &mut shards[0];
        raw["capabilities"][0]["surfaceIds"] = json!(["shortened"]);
        raw["capabilities"][0]
            .as_object_mut()
            .unwrap()
            .remove("recovery");
        let e = validate_shard("facts-service", "service", raw, &i, &s).unwrap_err();
        assert!(e.contains("unknown_ref") && e.contains("recovery"));
        assert!(validate_shard("other", "interaction", raw, &i, &s)
            .unwrap_err()
            .contains("producer_mismatch"));
    }
    #[test]
    fn reports_many_structural_errors_without_repair() {
        let (s, i, shards, mut c) = fixture();
        c["features"][0]["capabilityIds"] = json!(["unknown-cap"]);
        c["stories"][0]["parentId"] = json!("unknown-feature");
        c["acceptanceCriteria"][0]["then"] = json!(" ");
        let e = validate_requirements(&c, &i, &shards, &s).unwrap_err();
        for text in [
            "unknown-cap",
            "unknown-feature",
            "/acceptanceCriteria/A1/then",
            "orphan_entity",
        ] {
            assert!(e.contains(text), "{e}");
        }
        assert_eq!(c["features"][0]["capabilityIds"][0], "unknown-cap");
    }
    #[test]
    fn coverage_is_total_and_requires_real_capability_story_proof() {
        let (s, i, shards, c) = fixture();
        for change in ["missing", "fake", "far", "wrong-story"] {
            let mut bad = c.clone();
            match change {
                "missing" => bad["coverage"] = json!([]),
                "fake" => bad["coverage"][0]["surfaceId"] = json!("S404"),
                "far" => {
                    bad["evidenceRefs"][0]["startLine"] = json!(10);
                    bad["evidenceRefs"][0]["endLine"] = json!(12);
                }
                _ => bad["stories"][0]["surfaceIds"] = json!(["S404"]),
            }
            assert!(
                validate_requirements(&bad, &i, &shards, &s).is_err(),
                "{change}"
            );
        }
        assert!(validate_requirements(&c, &i, &[], &s)
            .unwrap_err()
            .contains("missing_facet"));
    }
    #[test]
    fn explicit_partial_survives_adapter_and_cannot_claim_valid() {
        let (s, i, shards, mut c) = fixture();
        c["coverage"][0]["status"] = json!("partial");
        c["coverage"][0]["reason"] = json!("错误恢复待核实");
        c["validation"] = json!({"status":"valid","gaps":[]});
        let checked = validate_requirements(&c, &i, &shards, &s).unwrap();
        assert_eq!(checked["validation"]["status"], "partial");
        let batch = registration_batch(&checked, &i, &shards, &s).unwrap();
        assert!(batch["requirements"][2]["content"]
            .as_str()
            .unwrap()
            .contains("错误恢复待核实"));
    }
    #[test]
    fn rejects_snapshot_hash_receipt_and_line_drift() {
        let (s, i, shards, c) = fixture();
        for change in ["snapshot", "manifest", "hash", "receipt", "range", "path"] {
            let mut bad = c.clone();
            match change {
                "snapshot" => bad["snapshotId"] = json!("other"),
                "manifest" => bad["manifestHash"] = json!("other"),
                "hash" => bad["evidenceRefs"][0]["sourceHash"] = json!("other"),
                "receipt" => bad["evidenceRefs"][0]["receiptId"] = json!("other"),
                "range" => bad["evidenceRefs"][0]["endLine"] = json!(21),
                _ => bad["evidenceRefs"][0]["path"] = json!("../secret"),
            }
            assert!(
                validate_requirements(&bad, &i, &shards, &s).is_err(),
                "{change}"
            );
        }
    }
    fn page(mut c: Value, n: u64, total: u64) -> String {
        c["pagination"] = json!({"pageNumber":n,"totalPages":total});
        c.to_string()
    }
    #[test]
    fn pagination_rejects_mixing_missing_middle_and_missing_tail() {
        let (s, i, shards, c) = fixture();
        let p = page(c.clone(), 1, 2);
        for files in [
            vec![
                ("result.json".into(), c.to_string()),
                ("page-001.json".into(), p.clone()),
            ],
            vec![("page-001.json".into(), p.clone())],
            vec![("page-002.json".into(), p.clone())],
            vec![("result.json".into(), p.clone())],
            vec![
                ("page-001.json".into(), p),
                ("page-003.json".into(), page(c.clone(), 3, 3)),
            ],
        ] {
            assert!(collect_requirements(&files, &i, &shards, &s).is_err());
        }
        assert!(
            collect_requirements(&[("result.json".into(), c.to_string())], &i, &shards, &s).is_ok()
        );
    }
    #[test]
    fn pagination_preserves_cross_page_refs_and_detects_conflicts() {
        let (s, i, shards, c) = fixture();
        let mut a = c.clone();
        let mut b = c.clone();
        a["stories"] = json!([]);
        a["acceptanceCriteria"] = json!([]);
        a["coverage"] = json!([]);
        b["epics"] = json!([]);
        b["features"] = json!([]);
        let files = vec![
            ("page-002.json".into(), page(b.clone(), 2, 2)),
            ("page-001.json".into(), page(a.clone(), 1, 2)),
        ];
        let value = collect_requirements(&files, &i, &shards, &s).unwrap();
        assert_eq!(value["validation"]["status"], "valid");
        b["features"] = c["features"].clone();
        b["features"][0]["title"] = json!("冲突标题");
        let files = vec![
            ("page-001.json".into(), page(a, 1, 2)),
            ("page-002.json".into(), page(b, 2, 2)),
        ];
        assert!(collect_requirements(&files, &i, &shards, &s)
            .unwrap_err()
            .contains("page_id_conflict"));
    }
    #[test]
    fn malformed_json_never_recovers_valid_prefix() {
        let (s, i, shards, c) = fixture();
        let files = vec![
            ("page-001.json".into(), page(c, 1, 2)),
            ("page-002.json".into(), "{".into()),
        ];
        assert!(collect_requirements(&files, &i, &shards, &s)
            .unwrap_err()
            .contains("invalid_json"));
    }
    #[test]
    fn shared_ac_global_ids_and_empty_children_fail() {
        let (s, i, shards, c) = fixture();
        for change in ["duplicate", "orphan", "empty", "owner", "status"] {
            let mut bad = c.clone();
            match change {
                "duplicate" => bad["acceptanceCriteria"][0]["id"] = json!("F1"),
                "orphan" => bad["stories"][0]["acceptanceCriteriaIds"] = json!([]),
                "empty" => bad["stories"] = json!([]),
                "owner" => bad["acceptanceCriteria"][0]["storyId"] = json!("unknown"),
                _ => bad["acceptanceCriteria"][0]["validationStatus"] = json!("passed"),
            }
            assert!(
                validate_requirements(&bad, &i, &shards, &s).is_err(),
                "{change}"
            );
        }
    }
    #[test]
    fn global_evidence_ids_cannot_silently_change_meaning() {
        let (s, i, mut shards, c) = fixture();
        shards[0]["evidenceRefs"][0]["endLine"] = json!(5);
        assert!(validate_requirements(&c, &i, &shards, &s)
            .unwrap_err()
            .contains("global_evidence_conflict"));
    }
    #[test]
    fn same_page_duplicates_fail_even_when_identical() {
        let (s, i, shards, mut c) = fixture();
        let duplicate = c["features"][0].clone();
        c["features"].as_array_mut().unwrap().push(duplicate);
        assert!(
            collect_requirements(&[("result.json".into(), c.to_string())], &i, &shards, &s)
                .unwrap_err()
                .contains("duplicate_page_id")
        );
    }
    #[test]
    fn duplicate_shards_and_unmapped_capabilities_are_not_silent() {
        let (s, i, mut shards, c) = fixture();
        let other = shards[0].clone();
        assert!(validate_requirements(&c, &i, &[other.clone(), other], &s)
            .unwrap_err()
            .contains("duplicate_producer"));
        let mut cap = shards[0]["capabilities"][0].clone();
        cap["id"] = json!("CAP2");
        shards[0]["capabilities"].as_array_mut().unwrap().push(cap);
        shards[0]["dispositions"][0]["capabilityIds"] = json!(["CAP1", "CAP2"]);
        let checked = validate_requirements(&c, &i, &shards, &s).unwrap();
        assert_eq!(checked["validation"]["status"], "partial");
        assert!(checked["validation"]["gaps"]
            .to_string()
            .contains("unmerged_capability"));
    }
    #[test]
    fn ancestor_coverage_is_allowed_but_wrong_capability_association_is_not() {
        let (s, i, shards, mut c) = fixture();
        c["coverage"][0]["entityIds"] = json!(["E1"]);
        assert!(validate_requirements(&c, &i, &shards, &s).is_ok());
        c["features"][0]["capabilityIds"] = json!(["unknown"]);
        assert!(validate_requirements(&c, &i, &shards, &s)
            .unwrap_err()
            .contains("story_capability_mismatch"));
    }
    #[test]
    fn fallback_ledger_and_partial_paths_remain_bound() {
        let (mut s, mut i, shards, c) = fixture();
        s["__reverseSources"] = s["__sourceScope"]["evidenceFiles"].clone();
        s["__sourceScope"]
            .as_object_mut()
            .unwrap()
            .remove("evidenceFiles");
        i["checkedPaths"][0]["status"] = json!("unresolved");
        i["checkedPaths"][0]["reason"] = json!("其余行为待巡检");
        let checked = validate_requirements(&c, &i, &shards, &s).unwrap();
        assert_eq!(checked["validation"]["status"], "partial");
        let batch = registration_batch(&c, &i, &shards, &s).unwrap();
        assert!(batch["requirements"][2]["content"]
            .as_str()
            .unwrap()
            .contains("src/main.rs:1–4"));
    }
    #[test]
    fn v6_allows_empty_facet_with_explicit_unverified_path_gaps_only() {
        let (s, mut i, _, _) = fixture();
        i["checkedPaths"][0]["status"] = json!("unresolved");
        i["checkedPaths"][0]["reason"] = json!("扫描域失败，源码路径未核");
        i["unknowns"] = json!(["未核路径可能包含尚未识别的入口"]);
        assert!(shard_surface_ids("interaction", &i, &s).is_err());
        assert!(shard_surface_ids_v6("interaction", &i, &s)
            .unwrap()
            .is_empty());
        let empty = json!({
            "kind":"capability_shard",
            "schemaVersion":1,
            "nodeId":"facts-interaction",
            "facet":"interaction",
            "surfaceIds":[],
            "capabilities":[],
            "dispositions":[],
            "evidenceRefs":[],
            "issueReceipts":[],
            "unknowns":[],
            "conflicts":[],
            "omissions":[],
            "notApplicable":{"reason":"当前账本未识别交互入口；未核路径仍可能包含入口"}
        });
        let files = [("result.json".into(), empty.to_string())];
        assert!(collect_shard(&files, "facts-interaction", "interaction", &i, &s).is_err());
        let shard = collect_shard_v6(&files, "facts-interaction", "interaction", &i, &s).unwrap();
        assert!(shard["capabilities"].as_array().unwrap().is_empty());
        assert_eq!(
            shard["notApplicable"]["reason"],
            "当前账本未识别交互入口；未核路径仍可能包含入口"
        );
    }
    fn domain_shard_pages() -> (Value, Value, Vec<(String, String)>, Value) {
        let (s, mut i, shards, c) = fixture();
        let mut surface = i["surfaces"][0].clone();
        surface["id"] = json!("S2");
        surface["domainId"] = json!("other-domain");
        i["surfaces"].as_array_mut().unwrap().push(surface);
        let a = shards[0].clone();
        let mut b = a.clone();
        b["surfaceIds"] = json!(["S2"]);
        b["capabilities"][0]["id"] = json!("CAP2");
        b["capabilities"][0]["surfaceIds"] = json!(["S2"]);
        b["dispositions"][0]["surfaceId"] = json!("S2");
        b["dispositions"][0]["capabilityIds"] = json!(["CAP2"]);
        let files = vec![
            ("page-001.json".into(), page(a, 1, 2)),
            ("page-002.json".into(), page(b, 2, 2)),
        ];
        (s, i, files, c)
    }
    #[test]
    fn shard_domain_pages_validate_only_after_complete_aggregation() {
        let (s, i, files, _) = domain_shard_pages();
        let shard = collect_shard(&files, "facts-service", "service", &i, &s).unwrap();
        assert_eq!(shard["surfaceIds"], json!(["S1", "S2"]));
        assert_eq!(shard["capabilities"].as_array().unwrap().len(), 2);
        assert_eq!(shard["evidenceRefs"].as_array().unwrap().len(), 1);
        assert_eq!(shard["snapshotId"], "snapshot-fixture");
        let raw: Value = serde_json::from_str(&files[0].1).unwrap();
        assert!(validate_shard("facts-service", "service", &raw, &i, &s).is_err());
    }
    #[test]
    fn capability_pages_reject_inventory_path_ledgers_but_inventory_accepts_them() {
        let (s, i, files, _) = domain_shard_pages();
        for field in ["checkedPaths", "pathUpdates"] {
            let mut bad = files.clone();
            let mut page: Value = serde_json::from_str(&bad[0].1).unwrap();
            page[field] = json!([{"path":"src/main.rs","status":"checked","evidenceRefs":[]}]);
            bad[0].1 = page.to_string();
            let error = collect_shard(&bad, "facts-service", "service", &i, &s).unwrap_err();
            assert!(error.contains("unexpected_page_field"), "{field}: {error}");
            assert!(
                error.contains(&format!("/pages/0/{field}")),
                "{field}: {error}"
            );
        }
        assert_eq!(
            collect_inventory(&[("result.json".into(), i.to_string())], &s).unwrap()
                ["checkedPaths"],
            i["checkedPaths"]
        );
    }
    #[test]
    fn shard_paging_rejects_mixed_missing_or_corrupt_pages() {
        let (s, i, files, _) = domain_shard_pages();
        assert!(
            collect_shard(&files[..1], "facts-service", "service", &i, &s)
                .unwrap_err()
                .contains("incomplete_pagination")
        );
        let mut mixed = files.clone();
        mixed[0].0 = "result.json".into();
        assert!(collect_shard(&mixed, "facts-service", "service", &i, &s)
            .unwrap_err()
            .contains("invalid_page_sequence"));
        let mut bad = files.clone();
        bad[1].1 = "{".into();
        assert!(collect_shard(&bad, "facts-service", "service", &i, &s)
            .unwrap_err()
            .contains("invalid_json"));
    }
    #[test]
    fn shard_paging_rejects_conflicting_global_ids_and_duplicate_dispositions() {
        let (s, i, files, _) = domain_shard_pages();
        for field in [
            "capability",
            "evidence",
            "disposition",
            "producer",
            "snapshot",
        ] {
            let mut files = files.clone();
            let mut b: Value = serde_json::from_str(&files[1].1).unwrap();
            match field {
                "capability" => b["capabilities"][0]["id"] = json!("CAP1"),
                "evidence" => b["evidenceRefs"][0]["endLine"] = json!(6),
                "disposition" => b["dispositions"][0]["surfaceId"] = json!("S1"),
                "producer" => b["nodeId"] = json!("other-node"),
                _ => b["snapshotId"] = json!("other-snapshot"),
            }
            files[1].1 = b.to_string();
            assert!(
                collect_shard(&files, "facts-service", "service", &i, &s).is_err(),
                "{field}"
            );
        }
    }
    #[test]
    fn collect_inventory_supports_single_and_domain_pages_without_losing_profile() {
        let (s, mut i, _, _) = fixture();
        i["profile"] = json!({"kind":"backend_only"});
        let single = collect_inventory(&[("result.json".into(), i.to_string())], &s).unwrap();
        assert_eq!(single["profile"], i["profile"]);
        let mut a = i.clone();
        let mut b = i.clone();
        a["checkedPaths"] = json!([]);
        b["surfaces"] = json!([]);
        let files = vec![
            ("page-001.json".into(), page(a, 1, 2)),
            ("page-002.json".into(), page(b, 2, 2)),
        ];
        let merged = collect_inventory(&files, &s).unwrap();
        assert_eq!(merged["surfaces"], i["surfaces"]);
        assert_eq!(merged["profile"], i["profile"]);
        let mut duplicate = files.clone();
        let mut b: Value = serde_json::from_str(&duplicate[1].1).unwrap();
        let repeated_path = b["checkedPaths"][0].clone();
        b["checkedPaths"]
            .as_array_mut()
            .unwrap()
            .push(repeated_path);
        duplicate[1].1 = b.to_string();
        assert!(collect_inventory(&duplicate, &s)
            .unwrap_err()
            .contains("duplicate_page_id"));
    }
    #[test]
    fn empty_facet_has_explicit_na_without_fabricated_capabilities() {
        let (s, i, mut shards, c) = fixture();
        let empty = json!({"kind":"capability_shard","schemaVersion":1,"nodeId":"facts-ui","facet":"interaction","surfaceIds":[],"capabilities":[],"dispositions":[],"evidenceRefs":[],"unknowns":[],"omissions":[],"conflicts":[],"notApplicable":{"reason":"冻结入口清单不存在interaction表面"}});
        let mut validated = validate_shard("facts-ui", "interaction", &empty, &i, &s).unwrap();
        validated["issueReceipts"] = json!([]); // collectors canonicalize the optional receipts list.
        let collected = collect_shard(
            &[("result.json".into(), empty.to_string())],
            "facts-ui",
            "interaction",
            &i,
            &s,
        )
        .unwrap();
        assert_eq!(collected, validated);
        shards.push(collected);
        assert_eq!(
            validate_requirements(&c, &i, &shards, &s).unwrap()["validation"]["status"],
            "valid"
        );
        let mut missing = empty.clone();
        missing.as_object_mut().unwrap().remove("notApplicable");
        assert!(validate_shard("facts-ui", "interaction", &missing, &i, &s)
            .unwrap_err()
            .contains("notApplicable"));
        let mut fake = shards[0].clone();
        fake["notApplicable"] = empty["notApplicable"].clone();
        assert!(validate_shard("facts-service", "service", &fake, &i, &s)
            .unwrap_err()
            .contains("invalid_not_applicable"));
    }
    #[test]
    fn empty_facet_requires_all_source_paths_checked_before_launch_and_sealing() {
        let (snapshots, inventory, shards, _) = fixture();
        let empty = json!({"kind":"capability_shard","schemaVersion":1,"nodeId":"facts-ui","facet":"interaction","surfaceIds":[],"capabilities":[],"dispositions":[],"evidenceRefs":[],"unknowns":[],"omissions":[],"conflicts":[],"notApplicable":{"reason":"没有交互入口"}});
        assert!(shard_surface_ids("interaction", &inventory, &snapshots)
            .unwrap()
            .is_empty());
        assert_eq!(
            shard_surface_ids("service", &inventory, &snapshots).unwrap(),
            BTreeSet::from(["S1".into()])
        );
        for status in ["unresolved", "unsupported", "excluded_with_reason"] {
            let mut partial = inventory.clone();
            partial["checkedPaths"][0]["status"] = json!(status);
            partial["checkedPaths"][0]["reason"] = json!("尚未核查生产行为");
            assert!(shard_surface_ids("interaction", &partial, &snapshots)
                .unwrap_err()
                .contains("incomplete_facet_inventory"));
            assert!(
                validate_shard("facts-ui", "interaction", &empty, &partial, &snapshots)
                    .unwrap_err()
                    .contains("incomplete_facet_inventory")
            );
            assert!(
                validate_shard("facts-service", "service", &shards[0], &partial, &snapshots)
                    .is_ok()
            );
        }
        let mut unknown = inventory;
        unknown["surfaces"] = json!([]);
        unknown["unknowns"] = json!(["入口尚未核清"]);
        unknown["checkedPaths"][0]["status"] = json!("unresolved");
        unknown["checkedPaths"][0]["reason"] = json!("未读完");
        assert!(shard_surface_ids("service", &unknown, &snapshots)
            .unwrap_err()
            .contains("incomplete_facet_inventory"));
    }
    fn two_independent_trees() -> (Value, Value, Vec<Value>, Value) {
        let (s, i, files, mut c) = domain_shard_pages();
        let shard = collect_shard(&files, "facts-service", "service", &i, &s).unwrap();
        for field in [
            "epics",
            "features",
            "stories",
            "acceptanceCriteria",
            "coverage",
        ] {
            let mut row = c[field][0].clone();
            match field {
                "epics" => row["id"] = json!("E2"),
                "features" => {
                    row["id"] = json!("F2");
                    row["parentId"] = json!("E2");
                    row["capabilityIds"] = json!(["CAP2"]);
                }
                "stories" => {
                    row["id"] = json!("T2");
                    row["parentId"] = json!("F2");
                    row["surfaceIds"] = json!(["S2"]);
                    row["acceptanceCriteriaIds"] = json!(["A2"]);
                }
                "acceptanceCriteria" => {
                    row["id"] = json!("A2");
                    row["storyId"] = json!("T2");
                }
                _ => {
                    row["surfaceId"] = json!("S2");
                    row["entityIds"] = json!(["T2"]);
                }
            }
            c[field].as_array_mut().unwrap().push(row);
        }
        (s, i, vec![shard], c)
    }
    #[test]
    fn coverage_rejects_unrelated_valid_story_mixed_with_supported_story() {
        let (s, i, shards, mut c) = two_independent_trees();
        assert!(validate_requirements(&c, &i, &shards, &s).is_ok());
        c["coverage"][0]["entityIds"] = json!(["T1", "T2"]);
        let e = validate_requirements(&c, &i, &shards, &s).unwrap_err();
        assert!(e.contains("unlinked_coverage_entity") && e.contains("T2"));
        assert!(registration_batch(&c, &i, &shards, &s).is_err());
    }
    #[test]
    fn coverage_rejects_unrelated_valid_feature_and_epic_mixed_with_supported_ancestor() {
        let (s, i, shards, c) = two_independent_trees();
        for unrelated in ["F2", "E2"] {
            let mut bad = c.clone();
            bad["coverage"][0]["entityIds"] = json!(["E1", unrelated]);
            let e = validate_requirements(&bad, &i, &shards, &s).unwrap_err();
            assert!(e.contains("unlinked_coverage_entity") && e.contains(unrelated));
        }
        let mut good = c.clone();
        good["coverage"][0]["entityIds"] = json!(["T1", "F1", "E1"]);
        assert!(validate_requirements(&good, &i, &shards, &s).is_ok());
    }
    #[test]
    fn large_partial_keeps_complete_global_gaps_once_and_entity_specific_gaps_only() {
        let (mut s, mut i, shards, mut c) = fixture();
        for n in 0..595 {
            let path = format!("src/unreviewed-{n}.rs");
            s["__sourceScope"]["paths"]
                .as_array_mut()
                .unwrap()
                .push(json!(path));
            s["__sourceScope"]["evidenceFiles"][&path] =
                json!({"hash":format!("sha256:source-{n}"),"totalLines":1});
            i["checkedPaths"].as_array_mut().unwrap().push(json!({"path":path,"status":"unresolved","reason":format!("未检查路径{n}：{}","仍需独立巡检".repeat(25)),"evidenceRefs":[]}));
        }
        c["stories"][0]["unknowns"] = json!(["ONLY_T1_LOCAL_GAP"]);
        for n in 2..82 {
            let mut story = c["stories"][0].clone();
            story["id"] = json!(format!("T{n}"));
            story["unknowns"] = json!([]);
            story["acceptanceCriteriaIds"] = json!([format!("A{n}")]);
            let mut ac = c["acceptanceCriteria"][0].clone();
            ac["id"] = json!(format!("A{n}"));
            ac["storyId"] = json!(format!("T{n}"));
            c["stories"].as_array_mut().unwrap().push(story);
            c["acceptanceCriteria"].as_array_mut().unwrap().push(ac);
        }
        let checked = validate_requirements(&c, &i, &shards, &s).unwrap();
        assert_eq!(checked["validation"]["gaps"].as_array().unwrap().len(), 596);
        let before = checked.clone();
        let batch = registration_batch(&checked, &i, &shards, &s).unwrap();
        assert_eq!(checked, before);
        assert!(batch.to_string().len() < MAX_BYTES);
        let content_for = |id: &str| {
            batch["requirements"]
                .as_array()
                .unwrap()
                .iter()
                .find(|r| r["key"] == id)
                .unwrap()["content"]
                .as_str()
                .unwrap()
        };
        assert!(content_for("T1").contains("ONLY_T1_LOCAL_GAP"));
        assert!(!content_for("T2").contains("ONLY_T1_LOCAL_GAP"));
        for row in batch["requirements"].as_array().unwrap() {
            let content = row["content"].as_str().unwrap();
            assert!(content.contains(&format!(
                "requirements_candidate:v1@{}#/validation/gaps",
                hash(checked.to_string())
            )));
            assert!(content.contains("全局未解决项：596条"));
            assert!(!content.contains("unreviewed-594.rs"));
        }
        assert!(checked["validation"]["gaps"]
            .to_string()
            .contains("unreviewed-594.rs"));
    }
    #[test]
    fn arbitrary_json_types_do_not_panic() {
        let (s, i, shards, _) = fixture();
        for v in [Value::Null, json!([]), json!(true), json!(42), json!({})] {
            assert!(normalize_inventory(&v, &s).is_err());
            assert!(validate_shard("facts-service", "service", &v, &i, &s).is_err());
            assert!(validate_requirements(&v, &i, &shards, &s).is_err());
        }
    }
}

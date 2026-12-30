//! CR-121 / FEAT-031：线格式与不可变定义。
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowNode {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub title: String,
    pub x: f64,
    pub y: f64,
    #[serde(default = "empty_object")]
    pub config: Value,
}
impl FlowNode {
    pub fn uses_execution_cli(&self) -> bool {
        self.kind == "exec"
            || (self.kind == "join" && cfg_str(&self.config, "mode", "local") == "model")
    }

    pub fn is_parallel_branch(&self) -> bool {
        self.kind == "branch" && cfg_str(&self.config, "mode", "conditional") == "parallel"
    }
}
fn empty_object() -> Value {
    json!({})
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowEdge {
    pub id: String,
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub condition: Option<String>,
    /// 普通依赖必须无环；return 是判断失败后的受限返工边。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}
impl FlowEdge {
    pub fn is_return(&self) -> bool {
        self.kind.as_deref() == Some("return")
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowDefinition {
    #[serde(default = "schema_one")]
    pub schema_version: u32,
    /// CR-136：正向与逆向共用同一执行账本；缺省按正向解释。
    #[serde(default = "default_direction")]
    pub direction: String,
    /// CR-136：manual 为用户/模板创建，ai 为规划模型生成的可编辑草稿。
    #[serde(default = "default_origin")]
    pub origin: String,
    pub nodes: Vec<FlowNode>,
    pub edges: Vec<FlowEdge>,
}
fn schema_one() -> u32 {
    1
}
fn default_direction() -> String {
    "forward".into()
}
fn default_origin() -> String {
    "manual".into()
}
impl FlowDefinition {
    pub fn direction(&self) -> &str {
        if self.direction == "reverse" {
            "reverse"
        } else {
            "forward"
        }
    }
    pub fn is_reverse(&self) -> bool {
        self.direction() == "reverse"
    }
    /// 六步逆向流程的显式版本；非逆向或缺标记时返回 None，避免误命中其它内置模板。
    pub(crate) fn reverse_template_version(&self) -> Option<u64> {
        if !self.is_reverse() {
            return None;
        }
        let start = start_config(self);
        if start["templateRef"] != "reverse" {
            return None;
        }
        start["templateVersion"].as_u64()
    }
    /// reverse@8 仅扩展评分层级，扫描、冻结取证、读视图、自动登记与对账仍继承 v6 合同。
    /// 新旧模板是否进入这些执行分支统一由此判定，新增继承版本时在此登记。
    pub(crate) fn uses_reverse_v6_contract(&self) -> bool {
        matches!(self.reverse_template_version(), Some(6 | 7 | 8 | 9))
    }
    pub(crate) fn uses_reverse_quality_contract(&self) -> bool {
        self.reverse_template_version() == Some(9)
            && start_config(self)["reverseQualityContract"] == "reverse-quality-v1"
    }
    pub fn uses_project_source(&self) -> bool {
        self.nodes.iter().any(|node| {
            cfg_str(&node.config, "sourceScope", "") == "project-source"
                || (node.kind == "system"
                    && cfg_str(&node.config, "action", "") == "source_manifest")
                || cfg_str(&node.config, "templateId", "").starts_with("reverse-default@")
        })
    }
    /// CR-136 v3：整轮源码验收节点。模板字段缺失（v1/v2 或尚未升级的 v3 草稿）
    /// 时返回 None，共享调度保持原有行为。
    pub fn acceptance_node(&self) -> Option<&FlowNode> {
        self.nodes.iter().find(|node| {
            node.id == "r11_accept"
                && cfg_str(&node.config, "reverseOutput", "") == "acceptance_report:v1"
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveFlowInput {
    pub project_id: String,
    pub scope: String,
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub revision: i64,
    pub definition: FlowDefinition,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowSummary {
    pub id: String,
    pub project_id: String,
    pub scope: String,
    pub name: String,
    pub description: String,
    pub revision: i64,
    pub enabled: bool,
    pub published_version_id: Option<String>,
    pub version_no: Option<i64>,
    pub trigger: String,
    pub cron: Option<String>,
    pub next_runs: Vec<i64>,
    pub last_status: Option<String>,
    pub last_started_at: Option<i64>,
    pub updated_at: i64,
    /// 由当前草稿或已发布定义派生；旧数据缺省正向。
    pub direction: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowDetail {
    #[serde(flatten)]
    pub summary: FlowSummary,
    pub definition: FlowDefinition,
    pub published_definition: Option<FlowDefinition>,
    pub draft_plan_hash: String,
    pub published_plan_hash: Option<String>,
}

/// CR-136：源码范围只暴露路径元信息，不返回正文。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceFile {
    pub path: String,
    pub size: u64,
    pub modified_at: i64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceExclusion {
    pub path: String,
    pub rule: String,
    pub reason: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceScope {
    pub manifest_hash: String,
    pub file_count: usize,
    pub total_bytes: u64,
    pub paths: Vec<String>,
    pub files: Vec<SourceFile>,
    pub truncated: bool,
    pub excluded_dirs: Vec<String>,
    #[serde(default)]
    pub excluded_sources: Vec<SourceExclusion>,
    pub generated_at: i64,
    pub note: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanExecutor {
    pub node_id: String,
    pub title: String,
    pub kind: String,
    pub cli: String,
    pub provider_id: String,
    pub model: String,
    #[serde(default)]
    pub effort: String,
    pub permission: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanPrepare {
    pub project_id: String,
    pub flow_id: String,
    pub direction: String,
    pub plan_hash: String,
    pub published_version_id: String,
    pub version_no: i64,
    pub executors: Vec<PlanExecutor>,
    pub source_scope: Option<SourceScope>,
    pub blockers: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiDraftInput {
    pub project_id: String,
    pub direction: String,
    #[serde(default)]
    pub objective: String,
    pub provider_id: String,
    pub model_id: String,
    pub protocol: String,
    pub max_nodes: Option<u64>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiDraftResult {
    pub definition: FlowDefinition,
    pub summary: String,
    pub provider_id: String,
    pub model_id: String,
    pub elapsed_ms: i64,
    pub source_scope: SourceScope,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationIssue {
    pub code: String,
    pub message: String,
    pub focus: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
    pub cache_tokens: Option<u64>,
    pub cost: Option<f64>,
}
impl Usage {
    pub fn total(&self) -> Option<u64> {
        self.input_tokens?.checked_add(self.output_tokens?)
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeRun {
    pub id: String,
    pub node_id: String,
    pub title: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub status: String,
    pub attempt: i64,
    pub reason: Option<String>,
    pub failure_class: Option<String>,
    pub started_at: Option<i64>,
    pub ended_at: Option<i64>,
    pub execution_task_id: Option<String>,
    pub execution_attempt_id: Option<String>,
    pub output: Option<String>,
    pub input: Option<String>,
    pub consumed: Value,
    pub usage: Usage,
    pub config: Value,
    pub artifact: Option<Value>,
    pub review: Option<Value>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeMessage {
    pub id: String,
    pub run_id: String,
    pub node_run_id: String,
    pub seq: i64,
    pub role: String,
    pub content: String,
    pub meta: Value,
    pub created_at: i64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunSummary {
    pub id: String,
    pub project_id: String,
    pub flow_id: String,
    pub name: String,
    pub version_id: String,
    pub version_no: i64,
    pub trigger: String,
    pub status: String,
    pub completion_level: String,
    pub planned_at: Option<i64>,
    pub started_at: Option<i64>,
    pub ended_at: Option<i64>,
    pub created_at: i64,
    pub reason: Option<String>,
    pub completed: i64,
    pub total: i64,
    pub tokens: Option<u64>,
    pub cost: Option<f64>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunDetail {
    #[serde(flatten)]
    pub summary: RunSummary,
    pub definition: FlowDefinition,
    pub nodes: Vec<NodeRun>,
    pub history: Vec<NodeRun>,
    pub events: Vec<Value>,
    pub edges: Value,
    /// CR-136：整轮验收轮次、报告与返工计划回执。v1/v2 或尚未开始时为 None。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acceptance: Option<Value>,
}
/// CR-222：失败重试/续跑时对单个执行节点的运行级执行器覆盖（CLI、供应商、模型、思考等级、权限）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeExecutorOverride {
    pub node_id: String,
    pub cli: String,
    pub provider_id: String,
    pub model: String,
    #[serde(default)]
    pub effort: String,
    #[serde(default)]
    pub permission: Option<String>,
}
pub fn cfg_str<'a>(config: &'a Value, key: &str, fallback: &'a str) -> &'a str {
    config.get(key).and_then(Value::as_str).unwrap_or(fallback)
}
pub fn cfg_u64(config: &Value, key: &str, fallback: u64) -> u64 {
    config.get(key).and_then(Value::as_u64).unwrap_or(fallback)
}
pub fn start_config(definition: &FlowDefinition) -> Value {
    definition
        .nodes
        .iter()
        .find(|n| n.kind == "start")
        .map(|n| n.config.clone())
        .unwrap_or_else(empty_object)
}
pub fn terminal(status: &str) -> bool {
    matches!(
        status,
        "succeeded" | "failed" | "cancelled" | "skipped" | "blocked"
    )
}

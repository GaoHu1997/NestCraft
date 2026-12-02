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
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowDefinition {
    #[serde(default = "schema_one")]
    pub schema_version: u32,
    pub nodes: Vec<FlowNode>,
    pub edges: Vec<FlowEdge>,
}
fn schema_one() -> u32 {
    1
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
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowDetail {
    #[serde(flatten)]
    pub summary: FlowSummary,
    pub definition: FlowDefinition,
    pub published_definition: Option<FlowDefinition>,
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
pub struct RunSummary {
    pub id: String,
    pub project_id: String,
    pub flow_id: String,
    pub name: String,
    pub version_id: String,
    pub version_no: i64,
    pub trigger: String,
    pub status: String,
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

//! CR-118 / CR-161：模型路由组配置、高/中/低难度分层、条件规则引擎与虚拟模型候选。
//! 组只保存真实 provider/model 引用与规则参数；不复制端点、凭证、上下文或模型配置。

use crate::{
    db,
    models::{EffortMap, ModelCandidate, Provider},
};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub(crate) const ROUTE_PROVIDER_ID: &str = "__route_groups__";
const ROUTE_SETTINGS_KEY: &str = "model.routing.v1";
const MAX_GROUPS: usize = 64;
const MAX_MEMBERS: usize = 32;
const MAX_TIER_MEMBERS: usize = 16;
const MAX_FALLBACK_MEMBERS: usize = 8;
const MAX_RULES: usize = 24;
const MAX_REGEX_LEN: usize = 256;

fn default_weight() -> u32 {
    100
}

fn default_mode() -> String {
    "flat".to_string()
}

fn default_strategy() -> String {
    "order".to_string()
}

fn default_true() -> bool {
    true
}

fn default_preset() -> String {
    "balanced".to_string()
}

fn default_low_to_medium() -> f64 {
    0.15
}

fn default_medium_to_high() -> f64 {
    0.48
}

fn default_confidence_threshold() -> f64 {
    0.70
}

fn default_ambiguous_tier() -> String {
    "medium".to_string()
}

fn default_hold_turns() -> u8 {
    2
}

fn default_judge_timeout_ms() -> u32 {
    1500
}

fn default_rule_action_kind() -> String {
    "set_tier".to_string()
}

fn default_rule_tier() -> String {
    "high".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteMember {
    pub provider_id: String,
    pub model_id: String,
    #[serde(default = "default_weight")]
    pub weight: u32,
}

impl RouteMember {
    #[cfg(test)]
    pub(crate) fn simple(provider_id: impl Into<String>, model_id: impl Into<String>) -> Self {
        Self {
            provider_id: provider_id.into(),
            model_id: model_id.into(),
            weight: default_weight(),
        }
    }

    pub(crate) fn same_model(&self, other: &Self) -> bool {
        self.provider_id == other.provider_id && self.model_id == other.model_id
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteTierPool {
    #[serde(default = "default_strategy")]
    pub strategy: String,
    #[serde(default)]
    pub default_effort: String,
    #[serde(default)]
    pub members: Vec<RouteMember>,
}

impl Default for RouteTierPool {
    fn default() -> Self {
        Self {
            strategy: default_strategy(),
            default_effort: String::new(),
            members: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteTiers {
    #[serde(default)]
    pub low: RouteTierPool,
    #[serde(default)]
    pub medium: RouteTierPool,
    #[serde(default)]
    pub high: RouteTierPool,
}

impl Default for RouteTiers {
    fn default() -> Self {
        Self {
            low: RouteTierPool {
                strategy: "speed".into(),
                default_effort: "low".into(),
                members: Vec::new(),
            },
            medium: RouteTierPool {
                strategy: "order".into(),
                default_effort: "medium".into(),
                members: Vec::new(),
            },
            high: RouteTierPool {
                strategy: "order".into(),
                default_effort: "high".into(),
                members: Vec::new(),
            },
        }
    }
}

impl RouteTiers {
    pub(crate) fn pool(&self, tier: &str) -> &RouteTierPool {
        match tier {
            "low" => &self.low,
            "high" => &self.high,
            _ => &self.medium,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteFallbackPolicy {
    #[serde(default = "default_true")]
    pub escalate_on_exhausted: bool,
    #[serde(default)]
    pub allow_downgrade: bool,
    #[serde(default)]
    pub fallback_members: Vec<RouteMember>,
}

impl Default for RouteFallbackPolicy {
    fn default() -> Self {
        Self {
            escalate_on_exhausted: true,
            allow_downgrade: false,
            fallback_members: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteLlmJudgeConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub only_when_ambiguous: bool,
    #[serde(default)]
    pub provider_id: String,
    #[serde(default)]
    pub model_id: String,
    #[serde(default = "default_judge_timeout_ms")]
    pub timeout_ms: u32,
}

impl Default for RouteLlmJudgeConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            only_when_ambiguous: true,
            provider_id: String::new(),
            model_id: String::new(),
            timeout_ms: default_judge_timeout_ms(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteClassifierConfig {
    #[serde(default = "default_preset")]
    pub preset: String,
    #[serde(default = "default_low_to_medium")]
    pub low_to_medium: f64,
    #[serde(default = "default_medium_to_high")]
    pub medium_to_high: f64,
    #[serde(default = "default_confidence_threshold")]
    pub confidence_threshold: f64,
    #[serde(default = "default_ambiguous_tier")]
    pub ambiguous_default_tier: String,
    #[serde(default = "default_hold_turns")]
    pub hold_turns_after_escalate: u8,
    #[serde(default)]
    pub llm_judge: RouteLlmJudgeConfig,
}

impl Default for RouteClassifierConfig {
    fn default() -> Self {
        Self {
            preset: default_preset(),
            low_to_medium: default_low_to_medium(),
            medium_to_high: default_medium_to_high(),
            confidence_threshold: default_confidence_threshold(),
            ambiguous_default_tier: default_ambiguous_tier(),
            hold_turns_after_escalate: default_hold_turns(),
            llm_judge: RouteLlmJudgeConfig::default(),
        }
    }
}

impl RouteClassifierConfig {
    pub(crate) fn effective_thresholds(&self) -> (f64, f64, f64) {
        match self.preset.as_str() {
            "eco" => (0.24, 0.62, 0.65),
            "quality" => (0.06, 0.34, 0.75),
            "custom" => (
                self.low_to_medium,
                self.medium_to_high,
                self.confidence_threshold,
            ),
            _ => (0.15, 0.48, 0.70),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteRuleWhen {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub threshold: Option<u64>,
    #[serde(default)]
    pub value: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteRuleAction {
    #[serde(default = "default_rule_action_kind")]
    pub kind: String,
    #[serde(default = "default_rule_tier")]
    pub tier: String,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub model_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteConditionRule {
    pub id: String,
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub when: RouteRuleWhen,
    pub action: RouteRuleAction,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteGroup {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub enabled: bool,
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default = "default_strategy")]
    pub strategy: String,
    #[serde(default)]
    pub members: Vec<RouteMember>,
    #[serde(default)]
    pub tiers: RouteTiers,
    #[serde(default)]
    pub fallback_policy: RouteFallbackPolicy,
    #[serde(default)]
    pub classifier: RouteClassifierConfig,
    #[serde(default)]
    pub rules: Vec<RouteConditionRule>,
}

impl RouteGroup {
    pub(crate) fn is_tiered(&self) -> bool {
        self.mode == "tiered"
    }

    /// 按确定性优先级返回该路由组引用的全部成员（去重保留首次出现顺序），供候选派生、协议校验与失效检查共用。
    pub(crate) fn all_members(&self) -> Vec<RouteMember> {
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        let mut push_list = |items: &[RouteMember]| {
            for m in items {
                let key = (m.provider_id.clone(), m.model_id.clone());
                if seen.insert(key) {
                    out.push(m.clone());
                }
            }
        };
        if self.is_tiered() {
            // 中档优先于高/低档，保证平台默认协议偏好与主干模型一致
            push_list(&self.tiers.medium.members);
            push_list(&self.tiers.high.members);
            push_list(&self.tiers.low.members);
            push_list(&self.fallback_policy.fallback_members);
        } else {
            push_list(&self.members);
        }
        out
    }

    pub(crate) fn has_member(&self, member: &RouteMember) -> bool {
        self.all_members().iter().any(|m| m.same_model(member))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteConfig {
    pub version: u32,
    pub groups: Vec<RouteGroup>,
}

/* ============================================================================
   CR-161：本地多维难度评分 & 条件覆写规则评估引擎（后端与试算器同源）
   ============================================================================ */

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteSignalInput {
    pub prompt: String,
    #[serde(default)]
    pub estimated_tokens: u64,
    #[serde(default)]
    pub has_image: bool,
    #[serde(default)]
    pub has_tools: bool,
    #[serde(default)]
    pub recent_tool_errors: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteScoreDim {
    pub id: String,
    pub label: String,
    pub weight: f64,
    pub raw: f64,
    pub contribution: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteDifficultyEvaluation {
    pub tier: String,
    pub raw_tier: String,
    pub total_score: f64,
    pub confidence: f64,
    pub low_to_medium: f64,
    pub medium_to_high: f64,
    pub confidence_threshold: f64,
    pub ambiguous_fallback: bool,
    pub matched_rule_id: Option<String>,
    pub matched_rule_name: Option<String>,
    pub pinned_member: Option<RouteMember>,
    pub dims: Vec<RouteScoreDim>,
}

fn count_matches(lower: &str, keywords: &[&str]) -> usize {
    keywords.iter().filter(|kw| lower.contains(**kw)).count()
}

pub(crate) fn score_prompt_signals(input: &RouteSignalInput) -> (f64, Vec<RouteScoreDim>) {
    let lower = input.prompt.to_lowercase();

    let reasoning_hits = count_matches(
        &lower,
        &[
            "证明", "推导", "根因", "架构", "权衡", "死锁", "算法", "复杂度", "prove",
            "theorem", "root cause", "architecture", "deadlock", "tradeoff", "trade-off",
            "formal",
        ],
    );
    let code_hits = count_matches(
        &lower,
        &[
            "```", "function", "class ", "async ", "interface ", "select ", "let ", "const ",
            "fn ", "impl ", "rust", "typescript", "sql", "单元测试", "重构", "stack trace",
            "panic",
        ],
    );
    let multi_hits = count_matches(
        &lower,
        &[
            "1.", "2.", "步骤", "首先", "然后", "最后", "分步", "完整", "阶段", "step 1",
            "end-to-end", "refactor", "first", "finally",
        ],
    );
    let domain_hits = count_matches(
        &lower,
        &[
            "并发", "事务", "分布式", "编译器", "lsp", "sqlite", "内存", "锁", "安全",
            "kubernetes", "concurrency", "transaction", "distributed", "kernel", "mutex",
        ],
    );
    let constraint_hits = count_matches(
        &lower,
        &[
            "严格", "零数据丢失", "兼容", "边界", "o(", "json", "schema", "不超过", "必须",
            "at most", "strictly", "invariant",
        ],
    );
    let simple_hits = count_matches(
        &lower,
        &[
            "什么是", "解释一下", "翻译", "润色", "你好", "怎么拼", "总结一下", "what is",
            "define ", "translate", "hello", "summarize",
        ],
    );

    let tok = input.estimated_tokens;
    let token_raw = if tok < 800 {
        -0.45
    } else if tok < 6000 {
        0.15
    } else if tok < 20000 {
        0.55
    } else {
        0.95
    };

    let agentic_raw = if input.has_tools {
        if input.recent_tool_errors > 0 {
            1.0
        } else {
            0.65
        }
    } else {
        0.0
    };

    let raw_specs: [(&str, &str, f64, f64); 8] = [
        (
            "reasoning",
            "推理与深度分析",
            0.22,
            (reasoning_hits as f64 * 0.42).min(1.0),
        ),
        (
            "code_density",
            "代码与工程密度",
            0.18,
            (code_hits as f64 * 0.30).min(1.0),
        ),
        (
            "multi_step",
            "多步规划与拆解",
            0.14,
            (multi_hits as f64 * 0.28).min(0.8),
        ),
        ("token_scale", "输入与上下文规模", 0.14, token_raw),
        ("agentic", "工具与代理复杂度", 0.10, agentic_raw),
        (
            "constraints",
            "约束与格式严格度",
            0.08,
            (constraint_hits as f64 * 0.35).min(0.7),
        ),
        (
            "domain_tech",
            "领域专业术语",
            0.06,
            (domain_hits as f64 * 0.32).min(0.8),
        ),
        (
            "simple_signal",
            "简单问答抑制",
            0.08,
            -(simple_hits as f64 * 0.55).min(1.0),
        ),
    ];

    let mut total = 0.0;
    let dims = raw_specs
        .into_iter()
        .map(|(id, label, weight, raw)| {
            let contribution = (weight * raw * 1000.0).round() / 1000.0;
            total += weight * raw;
            RouteScoreDim {
                id: id.into(),
                label: label.into(),
                weight,
                raw,
                contribution,
            }
        })
        .collect();

    let total_rounded = (total * 1000.0).round() / 1000.0;
    (total_rounded, dims)
}

pub(crate) fn evaluate_condition_rule(rule: &RouteConditionRule, input: &RouteSignalInput) -> bool {
    if !rule.enabled {
        return false;
    }
    match rule.when.kind.as_str() {
        "token_gte" => input.estimated_tokens >= rule.when.threshold.unwrap_or(0),
        "has_image" => input.has_image,
        "has_tools" => input.has_tools,
        "tool_errors_gte" => {
            (input.recent_tool_errors as u64) >= rule.when.threshold.unwrap_or(1)
        }
        "keyword_any" => {
            let lower = input.prompt.to_lowercase();
            rule.when
                .value
                .as_deref()
                .unwrap_or("")
                .split(|c| c == ',' || c == '，' || c == '\n')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .any(|kw| lower.contains(&kw.to_lowercase()))
        }
        "regex" => {
            let pat = rule.when.value.as_deref().unwrap_or("").trim();
            if pat.is_empty() || pat.len() > MAX_REGEX_LEN {
                return false;
            }
            regex::RegexBuilder::new(pat)
                .size_limit(1 << 18)
                .build()
                .is_ok_and(|re| re.is_match(&input.prompt))
        }
        _ => false,
    }
}

pub(crate) fn evaluate_group_difficulty(
    group: &RouteGroup,
    input: &RouteSignalInput,
) -> RouteDifficultyEvaluation {
    let (t_low, t_high, conf_thresh) = group.classifier.effective_thresholds();
    let (total_score, dims) = score_prompt_signals(input);

    for rule in &group.rules {
        if evaluate_condition_rule(rule, input) {
            let pinned_member = if rule.action.kind == "pin_model" {
                match (&rule.action.provider_id, &rule.action.model_id) {
                    (Some(p), Some(m)) if !p.trim().is_empty() && !m.trim().is_empty() => {
                        Some(RouteMember {
                            provider_id: p.trim().to_string(),
                            model_id: m.trim().to_string(),
                            weight: default_weight(),
                        })
                    }
                    _ => None,
                }
            } else {
                None
            };
            let tier = if matches!(rule.action.tier.as_str(), "low" | "medium" | "high") {
                rule.action.tier.clone()
            } else {
                "high".to_string()
            };
            return RouteDifficultyEvaluation {
                tier: tier.clone(),
                raw_tier: tier,
                total_score,
                confidence: 1.0,
                low_to_medium: t_low,
                medium_to_high: t_high,
                confidence_threshold: conf_thresh,
                ambiguous_fallback: false,
                matched_rule_id: Some(rule.id.clone()),
                matched_rule_name: Some(rule.name.clone()),
                pinned_member,
                dims,
            };
        }
    }

    let raw_tier = if total_score < t_low {
        "low"
    } else if total_score >= t_high {
        "high"
    } else {
        "medium"
    };
    let dist = (total_score - t_low).abs().min((total_score - t_high).abs());
    // Sigmoid 置信度校准（steepness = 12）：距离边界 ≥ 0.08 即达到 ≥ 0.72 置信度，仅紧贴分界线的模糊请求才回落默认档。
    let confidence = ((1.0 / (1.0 + (-12.0 * dist).exp())) * 100.0).round() / 100.0;
    let ambiguous_fallback = confidence < conf_thresh;
    let tier = if ambiguous_fallback {
        match group.classifier.ambiguous_default_tier.as_str() {
            "low" => "low",
            "high" => "high",
            _ => "medium",
        }
    } else {
        raw_tier
    };

    RouteDifficultyEvaluation {
        tier: tier.into(),
        raw_tier: raw_tier.into(),
        total_score,
        confidence,
        low_to_medium: t_low,
        medium_to_high: t_high,
        confidence_threshold: conf_thresh,
        ambiguous_fallback,
        matched_rule_id: None,
        matched_rule_name: None,
        pinned_member: None,
        dims,
    }
}

/* ============================================================================
   配置读写与校验（v1 自动内存升格至 v2，写回 v2）
   ============================================================================ */

fn read_config(conn: &rusqlite::Connection) -> Result<RouteConfig, String> {
    let raw: Option<Option<String>> = conn
        .query_row(
            "SELECT value FROM setting_default WHERE scope='global' AND key=?1",
            [ROUTE_SETTINGS_KEY],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(Some(raw)) = raw else {
        return Ok(RouteConfig {
            version: 2,
            groups: Vec::new(),
        });
    };
    let mut config: RouteConfig =
        serde_json::from_str(&raw).map_err(|_| "模型路由配置格式损坏，请修复后重试".to_string())?;
    if !matches!(config.version, 1 | 2) || config.groups.len() > MAX_GROUPS {
        return Err("模型路由配置版本或数量无效".into());
    }
    // v1 历史数据在内存中自动兼容为 flat 模式，不修改数据库直到用户主动保存
    if config.version == 1 {
        for group in &mut config.groups {
            group.mode = "flat".into();
        }
        config.version = 2;
    }
    validate_config_shape(&config)?;
    Ok(config)
}

fn validate_member_list(
    group_name: &str,
    scope_label: &str,
    members: &[RouteMember],
    max_len: usize,
) -> Result<(), String> {
    if members.len() > max_len {
        return Err(format!(
            "路由组「{group_name}」{scope_label}成员数量不能超过 {max_len}"
        ));
    }
    let mut seen = HashSet::new();
    for member in members {
        if member.provider_id.trim().is_empty() || member.model_id.trim().is_empty() {
            return Err("路由成员缺少供应商或模型 ID".into());
        }
        if member.provider_id == ROUTE_PROVIDER_ID {
            return Err("路由组不能嵌套".into());
        }
        if !(1..=100).contains(&member.weight) {
            return Err(format!("路由组「{group_name}」成员权重须在 1～100 之间"));
        }
        if !seen.insert((member.provider_id.as_str(), member.model_id.as_str())) {
            return Err(format!("路由组「{group_name}」{scope_label}含有重复模型"));
        }
    }
    Ok(())
}

fn validate_strategy(strategy: &str) -> Result<(), String> {
    if !matches!(strategy, "order" | "rotate" | "speed" | "weight") {
        return Err("路由组规则无效".into());
    }
    Ok(())
}

fn validate_config_shape(config: &RouteConfig) -> Result<(), String> {
    if !matches!(config.version, 1 | 2) || config.groups.len() > MAX_GROUPS {
        return Err("路由组最多可配置 64 个且版本必须为 1 或 2".into());
    }
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    for group in &config.groups {
        if !group.id.starts_with("route-")
            || group.id.len() > 80
            || !group
                .id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-')
            || !ids.insert(group.id.as_str())
        {
            return Err("路由组编号无效或重复".into());
        }
        let name = group.name.trim();
        if name.is_empty() || name.chars().count() > 80 || !names.insert(name.to_lowercase()) {
            return Err("路由组名称为空、过长或重复".into());
        }
        if !matches!(group.mode.as_str(), "flat" | "tiered") {
            return Err("路由组模式必须为 flat 或 tiered".into());
        }
        if group.is_tiered() {
            validate_strategy(&group.tiers.low.strategy)?;
            validate_strategy(&group.tiers.medium.strategy)?;
            validate_strategy(&group.tiers.high.strategy)?;
            validate_member_list(name, "低难度档", &group.tiers.low.members, MAX_TIER_MEMBERS)?;
            validate_member_list(
                name,
                "中难度档",
                &group.tiers.medium.members,
                MAX_TIER_MEMBERS,
            )?;
            validate_member_list(
                name,
                "高难度档",
                &group.tiers.high.members,
                MAX_TIER_MEMBERS,
            )?;
            validate_member_list(
                name,
                "全局兜底池",
                &group.fallback_policy.fallback_members,
                MAX_FALLBACK_MEMBERS,
            )?;
            let total_tier_members = group.tiers.low.members.len()
                + group.tiers.medium.members.len()
                + group.tiers.high.members.len();
            if total_tier_members == 0 {
                return Err(format!(
                    "路由组「{name}」的高/中/低三档合计至少需要添加 1 个模型"
                ));
            }
            if !matches!(
                group.classifier.preset.as_str(),
                "eco" | "balanced" | "quality" | "custom"
            ) {
                return Err("难度判定灵敏度预设无效".into());
            }
            if !matches!(
                group.classifier.ambiguous_default_tier.as_str(),
                "low" | "medium" | "high"
            ) {
                return Err("模糊默认档无效".into());
            }
            if group.classifier.hold_turns_after_escalate > 5 {
                return Err("防抖保持轮次须在 0～5 之间".into());
            }
            if group.classifier.preset == "custom" {
                let low = group.classifier.low_to_medium;
                let high = group.classifier.medium_to_high;
                if !low.is_finite()
                    || !high.is_finite()
                    || low < -0.5
                    || high > 1.5
                    || low >= high
                {
                    return Err("自定义阈值无效：低→中分界必须小于中→高分界且在合法区间内".into());
                }
            }
            let conf = group.classifier.confidence_threshold;
            if !conf.is_finite() || !(0.5..=0.95).contains(&conf) {
                return Err("置信度阈值须在 0.50～0.95 之间".into());
            }
            if group.classifier.llm_judge.enabled {
                if group.classifier.llm_judge.provider_id.trim().is_empty()
                    || group.classifier.llm_judge.model_id.trim().is_empty()
                {
                    return Err("已开启小模型裁判，请选择一个可用的文本模型".into());
                }
                if !(500..=5000).contains(&group.classifier.llm_judge.timeout_ms) {
                    return Err("小模型裁判超时时间须在 500～5000ms 之间".into());
                }
            }
            if group.rules.len() > MAX_RULES {
                return Err(format!("路由组「{name}」条件规则最多 {MAX_RULES} 条"));
            }
            for rule in &group.rules {
                if rule.id.trim().is_empty() || rule.name.trim().is_empty() {
                    return Err("条件规则必须有稳定编号和非空名称".into());
                }
                if group.rules.iter().filter(|r| r.id == rule.id).count() != 1 {
                    return Err("条件规则编号重复".into());
                }
                if !matches!(
                    rule.when.kind.as_str(),
                    "token_gte"
                        | "has_image"
                        | "has_tools"
                        | "tool_errors_gte"
                        | "keyword_any"
                        | "regex"
                ) {
                    return Err(format!("规则「{}」条件类型无效", rule.name));
                }
                if !matches!(rule.action.kind.as_str(), "set_tier" | "pin_model") {
                    return Err(format!("规则「{}」动作类型无效", rule.name));
                }
                if !matches!(rule.action.tier.as_str(), "low" | "medium" | "high") {
                    return Err(format!("规则「{}」目标难度档无效", rule.name));
                }
                if rule.enabled && matches!(rule.when.kind.as_str(), "token_gte" | "tool_errors_gte")
                    && rule.when.threshold.is_none_or(|v| v == 0)
                {
                    return Err(format!("规则「{}」需要正整数阈值", rule.name));
                }
                if rule.enabled && rule.when.kind == "keyword_any"
                    && !rule.when.value.as_deref().unwrap_or("").split([',', '，', '\n']).any(|v| !v.trim().is_empty())
                {
                    return Err(format!("规则「{}」关键词不能为空", rule.name));
                }
                if rule.action.kind == "pin_model" {
                    let member = RouteMember {
                        provider_id: rule.action.provider_id.clone().unwrap_or_default(),
                        model_id: rule.action.model_id.clone().unwrap_or_default(),
                        weight: 100,
                    };
                    if !group.has_member(&member) {
                        return Err(format!("规则「{}」指定模型必须属于本组模型池", rule.name));
                    }
                }
                if rule.enabled && rule.when.kind == "regex" {
                    let pat = rule.when.value.as_deref().unwrap_or("").trim();
                    if pat.is_empty() || pat.len() > MAX_REGEX_LEN {
                        return Err(format!(
                            "规则「{}」正则为空或超过 {} 字符",
                            rule.name, MAX_REGEX_LEN
                        ));
                    }
                    regex::RegexBuilder::new(pat)
                        .size_limit(1 << 18)
                        .build()
                        .map_err(|_| format!("规则「{}」的正则表达式语法无效", rule.name))?;
                }
            }
        } else {
            validate_strategy(&group.strategy)?;
            if group.members.is_empty() || group.members.len() > MAX_MEMBERS {
                return Err(format!("路由组「{name}」成员数量须为 1～{MAX_MEMBERS}"));
            }
            validate_member_list(name, "", &group.members, MAX_MEMBERS)?;
        }
    }
    Ok(())
}

fn validate_new_member(conn: &rusqlite::Connection, member: &RouteMember) -> Result<(), String> {
    let provider: Provider = crate::commands::providers::load_providers_inner(conn)?
        .into_iter()
        .find(|p| p.id == member.provider_id)
        .ok_or("路由成员供应商不存在")?;
    let model = provider
        .models
        .iter()
        .find(|m| m.model_id == member.model_id)
        .ok_or("路由成员模型不存在")?;
    if !model.text || model.image_gen {
        return Err("路由组只能添加可对话的文本模型".into());
    }
    Ok(())
}

#[tauri::command]
pub fn model_routing_list() -> Result<RouteConfig, String> {
    let guard = db::conn()?;
    read_config(guard.as_ref().ok_or("db not initialized")?)
}

#[tauri::command]
pub fn model_routing_save(route_group: RouteGroup) -> Result<RouteConfig, String> {
    let mut guard = db::conn()?;
    let conn = guard.as_mut().ok_or("db not initialized")?;
    save_group(conn, route_group)
}

fn save_group(
    conn: &mut rusqlite::Connection,
    route_group: RouteGroup,
) -> Result<RouteConfig, String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut config = read_config(&tx)?;
    config.version = 2;
    let previous = config.groups.iter().find(|g| g.id == route_group.id);
    for member in route_group.all_members() {
        if previous.is_none_or(|old| !old.has_member(&member)) {
            validate_new_member(&tx, &member)?;
        }
    }
    if route_group.is_tiered() && route_group.classifier.llm_judge.enabled {
        let judge_member = RouteMember {
            provider_id: route_group.classifier.llm_judge.provider_id.clone(),
            model_id: route_group.classifier.llm_judge.model_id.clone(),
            weight: 100,
        };
        let judge_unchanged = previous.is_some_and(|old| {
            old.classifier.llm_judge.provider_id == judge_member.provider_id
                && old.classifier.llm_judge.model_id == judge_member.model_id
        });
        if !judge_unchanged {
            validate_new_member(&tx, &judge_member)?;
        }
    }
    let mut next = route_group;
    next.name = next.name.trim().to_string();
    next.description = next.description.trim().to_string();
    let position = config.groups.iter().position(|g| g.id == next.id);
    if let Some(index) = position {
        config.groups[index] = next;
    } else {
        config.groups.push(next);
    }
    validate_config_shape(&config)?;
    tx.execute(
        "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('global',?1,?2,?3) ON CONFLICT(scope,key) DO UPDATE SET value=excluded.value,updatedAt=excluded.updatedAt",
        rusqlite::params![ROUTE_SETTINGS_KEY, serde_json::to_string(&config).map_err(|e| e.to_string())?, crate::models::now_ms()],
    ).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(config)
}

#[tauri::command]
pub fn model_routing_delete(id: String) -> Result<RouteConfig, String> {
    let mut guard = db::conn()?;
    let conn = guard.as_mut().ok_or("db not initialized")?;
    delete_group(conn, &id)
}

fn delete_group(conn: &mut rusqlite::Connection, id: &str) -> Result<RouteConfig, String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut config = read_config(&tx)?;
    config.version = 2;
    config.groups.retain(|g| g.id != id);
    tx.execute(
        "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('global',?1,?2,?3) ON CONFLICT(scope,key) DO UPDATE SET value=excluded.value,updatedAt=excluded.updatedAt",
        rusqlite::params![ROUTE_SETTINGS_KEY, serde_json::to_string(&config).map_err(|e| e.to_string())?, crate::models::now_ms()],
    ).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(config)
}

/* ============================================================================
   CR-161：离线路由试算 IPC（完全本地演算，零网络请求）
   ============================================================================ */

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteSimulateRequest {
    pub group_draft: RouteGroup,
    pub prompt: String,
    #[serde(default)]
    pub estimated_tokens: u64,
    #[serde(default)]
    pub has_image: bool,
    #[serde(default)]
    pub has_tools: bool,
    #[serde(default)]
    pub recent_tool_errors: u32,
    #[serde(default)]
    pub protocol: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteSimCandidate {
    pub provider_id: String,
    pub provider_name: String,
    pub model_id: String,
    pub display_name: String,
    pub protocol: String,
    pub source_tag: String,
    pub weight: u32,
    pub context_window: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteSimSkipped {
    pub label: String,
    pub reason: String,
    pub source_tag: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteSimulateResult {
    pub mode: String,
    pub tier: Option<String>,
    pub strategy: String,
    pub default_effort: String,
    pub evaluation: Option<RouteDifficultyEvaluation>,
    pub hold_notice: Option<String>,
    pub selected: Option<RouteSimCandidate>,
    pub chain: Vec<RouteSimCandidate>,
    pub skipped: Vec<RouteSimSkipped>,
}

#[tauri::command]
pub fn model_routing_simulate(request: RouteSimulateRequest) -> Result<RouteSimulateResult, String> {
    if request.prompt.len() > 128 * 1024 {
        return Err("试算提示词不能超过 128KiB".into());
    }
    validate_config_shape(&RouteConfig { version: 2, groups: vec![request.group_draft.clone()] })?;
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let providers = crate::commands::providers::load_providers_inner(conn)?;
    let real = crate::commands::model_route::model_candidates_from(&providers);
    let speeds = crate::commands::model_routing_gateway::model_routing_speeds();
    Ok(simulate_with_candidates(&request, &providers, &real, &speeds))
}

pub(crate) fn simulate_with_candidates(
    request: &RouteSimulateRequest,
    providers: &[Provider],
    real: &[ModelCandidate],
    speeds: &[crate::commands::model_routing_gateway::SpeedSample],
) -> RouteSimulateResult {
    let group = &request.group_draft;
    let required_tokens = request.estimated_tokens.saturating_mul(11).div_ceil(10).saturating_add(4096);
    let protocol_filter = request
        .protocol
        .as_deref()
        .filter(|p| matches!(*p, "openai" | "anthropic"))
        .or_else(|| {
            group.all_members().iter().find_map(|m| real.iter().find(|c| c.provider_id == m.provider_id && c.model_id == m.model_id))
                .map(|c| c.protocol.as_str())
        });

    let display_label = |m: &RouteMember| -> String {
        if let Some(p) = providers.iter().find(|p| p.id == m.provider_id) {
            if let Some(model) = p.models.iter().find(|x| x.model_id == m.model_id) {
                return format!("{} · {}", p.name, model.display_name);
            }
            return format!("{} · {}", p.name, m.model_id);
        }
        m.model_id.clone()
    };

    let eval_pool = |members: &[RouteMember],
                     strategy: &str,
                     source_tag: &str|
     -> (Vec<RouteSimCandidate>, Vec<RouteSimSkipped>) {
        let mut eligible = Vec::new();
        let mut pairs = Vec::new();
        let mut skipped = Vec::new();
        for mem in members {
            let matching: Vec<&ModelCandidate> = real
                .iter()
                .filter(|c| c.provider_id == mem.provider_id && c.model_id == mem.model_id)
                .collect();
            if matching.is_empty() {
                skipped.push(RouteSimSkipped {
                    label: display_label(mem),
                    reason: "模型已失效或供应商未启用".into(),
                    source_tag: source_tag.into(),
                });
                continue;
            }
            let picked = if let Some(proto) = protocol_filter {
                match matching.iter().find(|c| c.protocol == proto) {
                    Some(c) => *c,
                    None => {
                        skipped.push(RouteSimSkipped {
                            label: display_label(mem),
                            reason: format!("协议不兼容（需 {proto}）"),
                            source_tag: source_tag.into(),
                        });
                        continue;
                    }
                }
            } else {
                matching[0]
            };
            let ctx = picked.context_window.filter(|n| *n > 0).unwrap_or(32768) as u64;
            if required_tokens > 0 && ctx < required_tokens {
                skipped.push(RouteSimSkipped {
                    label: format!("{} · {}", picked.provider_name, picked.display_name),
                    reason: format!(
                        "上下文窗口不足（{}K < {}K）",
                        ctx / 1000,
                        required_tokens.div_ceil(1000)
                    ),
                    source_tag: source_tag.into(),
                });
                continue;
            }
            if request.has_image && !picked.vision {
                skipped.push(RouteSimSkipped {
                    label: format!("{} · {}", picked.provider_name, picked.display_name),
                    reason: "不支持视觉附件".into(),
                    source_tag: source_tag.into(),
                });
                continue;
            }
            let mut effective = picked.clone();
            let tier = match source_tag { "低难度档" => Some("low"), "中难度档" => Some("medium"), "高难度档" => Some("high"), _ => None };
            effective.default_effort = tier.map(|t| group.tiers.pool(t).default_effort.clone());
            let mut body = serde_json::json!({"max_tokens":4096});
            crate::commands::model_routing_gateway::apply_tier_effort(&mut body, &effective, &picked.protocol);
            if !crate::commands::model_routing_gateway::payload_compatible(&body, &effective) {
                skipped.push(RouteSimSkipped { label: display_label(mem), reason:"输出上限或思考档位不兼容".into(), source_tag:source_tag.into() });
                continue;
            }
            pairs.push((mem.clone(), effective));
            eligible.push(RouteSimCandidate {
                provider_id: picked.provider_id.clone(),
                provider_name: picked.provider_name.clone(),
                model_id: picked.model_id.clone(),
                display_name: picked.display_name.clone(),
                protocol: picked.protocol.clone(),
                source_tag: source_tag.into(),
                weight: mem.weight,
                context_window: picked.context_window.map(|n| n as u64),
            });
        }
        let proto = pairs.first().map(|(_, c)| c.protocol.as_str()).unwrap_or("openai");
        let suffix = match source_tag { "低难度档" => "low", "中难度档" => "medium", "高难度档" => "high", "全局兜底" => "fallback", "规则指定" => "pin", _ => "" };
        let scope = if group.is_tiered() { format!("{}:{}:{}", group.id, proto, suffix) } else { format!("{}:{}", group.id, proto) };
        let ordered = crate::commands::model_routing_gateway::preview_pool_order(&scope, strategy, &pairs, speeds);
        let result = ordered.into_iter().filter_map(|(m, _)| eligible.iter().find(|c| c.provider_id == m.provider_id && c.model_id == m.model_id).cloned()).collect();
        (result, skipped)
    };

    if !group.is_tiered() {
        let (chain, skipped) = eval_pool(&group.members, &group.strategy, "基础池");
        let selected = chain.first().cloned();
        return RouteSimulateResult {
            mode: "flat".into(),
            tier: None,
            strategy: group.strategy.clone(),
            default_effort: String::new(),
            evaluation: None,
            hold_notice: None,
            selected,
            chain,
            skipped,
        };
    }

    let signals = RouteSignalInput {
        prompt: request.prompt.clone(),
        estimated_tokens: request.estimated_tokens,
        has_image: request.has_image,
        has_tools: request.has_tools,
        recent_tool_errors: request.recent_tool_errors,
    };
    let eval = evaluate_group_difficulty(group, &signals);
    let tier_label = |t: &str| match t {
        "low" => "低难度档",
        "high" => "高难度档",
        _ => "中难度档",
    };

    let mut tier_order = vec![eval.tier.as_str()];
    if group.fallback_policy.escalate_on_exhausted {
        match eval.tier.as_str() {
            "low" => {
                tier_order.push("medium");
                tier_order.push("high");
            }
            "medium" => tier_order.push("high"),
            _ => {}
        }
    }
    if group.fallback_policy.allow_downgrade && eval.tier == "high" {
        tier_order.push("medium");
    }

    let mut seen = HashSet::new();
    let mut chain = Vec::new();
    let mut skipped = Vec::new();

    if let Some(pinned) = &eval.pinned_member {
        let (items, sk) = eval_pool(std::slice::from_ref(pinned), "order", "规则指定");
        for item in items {
            if seen.insert((item.provider_id.clone(), item.model_id.clone())) {
                chain.push(item);
            }
        }
        skipped.extend(sk);
    }

    for tid in tier_order {
        let pool = group.tiers.pool(tid);
        let (items, sk) = eval_pool(&pool.members, &pool.strategy, tier_label(tid));
        for item in items {
            if seen.insert((item.provider_id.clone(), item.model_id.clone())) {
                chain.push(item);
            }
        }
        skipped.extend(sk);
    }

    if !group.fallback_policy.fallback_members.is_empty() {
        let (items, sk) = eval_pool(
            &group.fallback_policy.fallback_members,
            "order",
            "全局兜底",
        );
        for item in items {
            if seen.insert((item.provider_id.clone(), item.model_id.clone())) {
                chain.push(item);
            }
        }
        skipped.extend(sk);
    }

    let primary_pool = group.tiers.pool(&eval.tier);
    let hold_notice = if eval.tier == "high" && group.classifier.hold_turns_after_escalate > 0 {
        Some(format!(
            "命中高难度后将在当前会话防抖保持 {} 轮，避免排障中途降回轻量模型",
            group.classifier.hold_turns_after_escalate
        ))
    } else {
        None
    };

    let selected = chain.first().cloned();
    RouteSimulateResult {
        mode: "tiered".into(),
        tier: Some(eval.tier.clone()),
        strategy: primary_pool.strategy.clone(),
        default_effort: primary_pool.default_effort.clone(),
        evaluation: Some(eval),
        hold_notice,
        selected,
        chain,
        skipped,
    }
}

/* ============================================================================
   虚拟模型候选、协议验证与子代理继承（CR-118 / CR-122 / CR-161）
   ============================================================================ */

pub(crate) fn config_for(conn: &rusqlite::Connection) -> Result<RouteConfig, String> {
    read_config(conn)
}

pub(crate) fn parse_model_id(model: &str, protocol: &str) -> Result<String, String> {
    let (id, selected) = model
        .rsplit_once("::")
        .ok_or("路由模型标识无效，请重新选择路由组")?;
    if selected != protocol || !matches!(selected, "anthropic" | "openai") {
        return Err("路由组与当前请求协议不兼容".into());
    }
    Ok(id.to_string())
}

pub(crate) fn validate_selection(
    conn: &rusqlite::Connection,
    model: &str,
    protocol: &str,
    effort: Option<&str>,
) -> Result<ModelCandidate, String> {
    let providers = crate::commands::providers::load_providers_inner(conn)?;
    validate_selection_from(conn, &providers, model, protocol, effort)
}

fn validate_selection_from(
    conn: &rusqlite::Connection,
    providers: &[Provider],
    model: &str,
    protocol: &str,
    effort: Option<&str>,
) -> Result<ModelCandidate, String> {
    let group_id = parse_model_id(model, protocol)?;
    let group = read_config(conn)?
        .groups
        .into_iter()
        .find(|g| g.id == group_id)
        .ok_or("路由组已删除，请重新选择模型")?;
    if !group.enabled {
        return Err(format!("路由组「{}」已停用", group.name));
    }
    let real = crate::commands::model_route::model_candidates_from(providers);
    let candidate = candidates(conn, &real)?
        .into_iter()
        .find(|c| c.model_id == model && c.protocol == protocol)
        .ok_or_else(|| {
            let cli = if protocol == "anthropic" {
                "claude"
            } else {
                "codex"
            };
            let reasons: Vec<_> = group
                .all_members()
                .iter()
                .filter_map(|member| {
                    crate::commands::model_route::resolve_for_cli(
                        providers,
                        &member.provider_id,
                        cli,
                        &member.model_id,
                    )
                    .err()
                })
                .take(4)
                .collect();
            format!(
                "路由组「{}」存在，但没有可用的 {} 成员；{}",
                group.name,
                protocol,
                reasons.join("；")
            )
        })?;
    if effort.is_some_and(|e| !e.is_empty() && !candidate.efforts.contains_key(e)) {
        return Err("路由组成员不共同支持当前思考档位，请重新选择档位".into());
    }
    Ok(candidate)
}

/// 仅供“跟随父路由组”：保留稳定组身份，按子 CLI 重新验证协议资格。
/// 显式子模型和已配置任务槽仍调用 validate_selection，不能自动纠正错误协议。
pub(crate) fn inherit_selection_for_cli(
    conn: &rusqlite::Connection,
    parent_model: &str,
    cli_id: &str,
    effort: Option<&str>,
) -> Result<String, String> {
    let selected = inherited_model_id(parent_model, cli_id)?;
    let protocol = crate::commands::model_route::cli_protocol(cli_id)?;
    validate_selection(conn, &selected, protocol, effort)?;
    Ok(selected)
}

fn inherited_model_id(parent_model: &str, cli_id: &str) -> Result<String, String> {
    let (_, parent_protocol) = parent_model
        .rsplit_once("::")
        .ok_or("父会话路由模型标识无效，请重新选择路由组")?;
    let id = parse_model_id(parent_model, parent_protocol)?;
    let protocol = crate::commands::model_route::cli_protocol(cli_id)?;
    Ok(format!("{id}::{protocol}"))
}

pub(crate) fn candidates(
    conn: &rusqlite::Connection,
    real: &[ModelCandidate],
) -> Result<Vec<ModelCandidate>, String> {
    let config = read_config(conn)?;
    let mut output = Vec::new();
    for group in config.groups.iter().filter(|g| g.enabled) {
        let all = group.all_members();
        let members: Vec<&ModelCandidate> = all
            .iter()
            .flat_map(|member| {
                real.iter().filter(move |m| {
                    m.provider_id == member.provider_id && m.model_id == member.model_id
                })
            })
            .collect();
        // 保留组成员顺序及真实候选的上游协议偏好，不按协议名称排序。
        let mut protocols = Vec::new();
        for member in &members {
            if !protocols.contains(&member.protocol) {
                protocols.push(member.protocol.clone());
            }
        }
        if members.is_empty() {
            continue;
        }
        for protocol in protocols {
            let compatible: Vec<&&ModelCandidate> =
                members.iter().filter(|m| m.protocol == protocol).collect();
            if compatible.is_empty() {
                continue;
            }
            let compatible_refs: Vec<&ModelCandidate> = compatible.iter().map(|m| **m).collect();
            output.push(ModelCandidate {
                provider_id: ROUTE_PROVIDER_ID.into(),
                provider_name: "路由组".into(),
                protocol: protocol.clone(),
                model_row_id: format!("{}:{}:{}", ROUTE_PROVIDER_ID, group.id, protocol),
                model_id: format!("{}::{}", group.id, protocol),
                display_name: group.name.clone(),
                // 分层组运行时逐候选过滤，不再用低档模型能力把高档入口提前封死。
                vision: if group.is_tiered() { compatible.iter().any(|m| m.vision) } else { compatible.iter().all(|m| m.vision) },
                default_effort: common_default(&compatible),
                // 客户端显式档位仅公开共同 wire 映射，避免跨成员错误转译；各档建议仍由网关按实际成员应用。
                efforts: common_efforts(&compatible_refs),
                context_window: if group.is_tiered() {
                    compatible.iter().map(|m| m.context_window.filter(|n| *n > 0).unwrap_or(32768)).max()
                } else {
                    compatible.iter().map(|m| m.context_window.filter(|n| *n > 0).unwrap_or(32768)).min()
                },
                max_tokens: if group.is_tiered() { compatible.iter().filter_map(|m| m.max_tokens).max() } else { compatible.iter().filter_map(|m| m.max_tokens).min() },
            });
        }
    }
    Ok(output)
}

fn common_efforts(members: &[&ModelCandidate]) -> EffortMap {
    let Some(first) = members.first() else {
        return EffortMap::new();
    };
    first
        .efforts
        .iter()
        .filter(|(key, wire)| members.iter().all(|m| m.efforts.get(*key) == Some(*wire)))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

fn common_default(members: &[&&ModelCandidate]) -> Option<String> {
    let Some(default) = members.first().and_then(|m| m.default_effort.clone()) else {
        return None;
    };
    members
        .iter()
        .all(|m| {
            m.default_effort.as_deref() == Some(default.as_str())
                && m.efforts.contains_key(&default)
        })
        .then_some(default)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flat_group(id: &str, name: &str, strategy: &str, members: Vec<RouteMember>) -> RouteGroup {
        RouteGroup {
            id: id.into(),
            name: name.into(),
            description: String::new(),
            enabled: true,
            mode: "flat".into(),
            strategy: strategy.into(),
            members,
            tiers: RouteTiers::default(),
            fallback_policy: RouteFallbackPolicy::default(),
            classifier: RouteClassifierConfig::default(),
            rules: Vec::new(),
        }
    }

    #[test]
    fn route_config_rejects_duplicate_and_nested_members() {
        let group = flat_group(
            "route-1",
            "组",
            "rotate",
            vec![RouteMember::simple("p", "m"), RouteMember::simple("p", "m")],
        );
        assert!(validate_config_shape(&RouteConfig {
            version: 1,
            groups: vec![group]
        })
        .unwrap_err()
        .contains("重复"));
    }

    #[test]
    fn route_config_rejects_invalid_strategy() {
        let group = flat_group("route-1", "组", "auto", vec![RouteMember::simple("p", "m")]);
        assert!(validate_config_shape(&RouteConfig {
            version: 1,
            groups: vec![group]
        })
        .unwrap_err()
        .contains("规则"));
    }

    #[test]
    fn cr161_tiered_group_validation_and_difficulty_scoring() {
        let mut group = flat_group("route-tiered-1", "编码分层", "order", vec![]);
        group.mode = "tiered".into();
        group.tiers.low.strategy = "speed".into();
        group.tiers.low.members = vec![RouteMember::simple("p1", "fast-mini")];
        group.tiers.medium.strategy = "weight".into();
        group.tiers.medium.members = vec![
            RouteMember {
                provider_id: "p1".into(),
                model_id: "mid-a".into(),
                weight: 70,
            },
            RouteMember {
                provider_id: "p1".into(),
                model_id: "mid-b".into(),
                weight: 30,
            },
        ];
        group.tiers.high.strategy = "order".into();
        group.tiers.high.members = vec![RouteMember::simple("p1", "flagship")];
        group.rules = vec![
            RouteConditionRule {
                id: "r1".into(),
                name: "超长上下文升档".into(),
                enabled: true,
                when: RouteRuleWhen {
                    kind: "token_gte".into(),
                    threshold: Some(64000),
                    value: None,
                },
                action: RouteRuleAction {
                    kind: "set_tier".into(),
                    tier: "high".into(),
                    provider_id: None,
                    model_id: None,
                },
            },
            RouteConditionRule {
                id: "r2".into(),
                name: "工具连错升档".into(),
                enabled: true,
                when: RouteRuleWhen {
                    kind: "tool_errors_gte".into(),
                    threshold: Some(2),
                    value: None,
                },
                action: RouteRuleAction {
                    kind: "set_tier".into(),
                    tier: "high".into(),
                    provider_id: None,
                    model_id: None,
                },
            },
        ];

        validate_config_shape(&RouteConfig {
            version: 2,
            groups: vec![group.clone()],
        })
        .expect("合法分层组应通过校验");

        // 1. 简单问答 → 低难度
        let low_eval = evaluate_group_difficulty(
            &group,
            &RouteSignalInput {
                prompt: "你好，什么是 HTTP 429？请用一句话解释一下。".into(),
                estimated_tokens: 180,
                has_image: false,
                has_tools: false,
                recent_tool_errors: 0,
            },
        );
        assert_eq!(low_eval.tier, "low");
        assert!(low_eval.matched_rule_id.is_none());

        // 2. 复杂排障 → 高难度
        let high_eval = evaluate_group_difficulty(
            &group,
            &RouteSignalInput {
                prompt: "Rust SQLite 并发事务出现死锁，请分步骤根因分析：1. 对比锁升级路径；2. 给出零数据丢失的重构架构方案。\n```rust\nlet tx = conn.transaction()?;\n```".into(),
                estimated_tokens: 16000,
                has_image: false,
                has_tools: true,
                recent_tool_errors: 0,
            },
        );
        assert_eq!(high_eval.tier, "high");

        // 3. 条件规则短路命中（工具连错 2 次，即便提示词很短也直升高档）
        let rule_eval = evaluate_group_difficulty(
            &group,
            &RouteSignalInput {
                prompt: "重试".into(),
                estimated_tokens: 120,
                has_image: false,
                has_tools: true,
                recent_tool_errors: 2,
            },
        );
        assert_eq!(rule_eval.tier, "high");
        assert_eq!(rule_eval.matched_rule_id.as_deref(), Some("r2"));

        // 4. 非法正则与无效权重必须拒绝
        let mut bad_regex = group.clone();
        bad_regex.rules.push(RouteConditionRule {
            id: "r-bad".into(),
            name: "坏正则".into(),
            enabled: true,
            when: RouteRuleWhen {
                kind: "regex".into(),
                threshold: None,
                value: Some("[unclosed(".into()),
            },
            action: RouteRuleAction {
                kind: "set_tier".into(),
                tier: "high".into(),
                provider_id: None,
                model_id: None,
            },
        });
        assert!(validate_config_shape(&RouteConfig {
            version: 2,
            groups: vec![bad_regex]
        })
        .unwrap_err()
        .contains("正则"));

        let mut bad_weight = group.clone();
        bad_weight.tiers.medium.members[0].weight = 0;
        assert!(validate_config_shape(&RouteConfig {
            version: 2,
            groups: vec![bad_weight]
        })
        .unwrap_err()
        .contains("权重"));
    }
}

#[cfg(test)]
mod persistence_tests {
    use super::*;
    fn group() -> RouteGroup {
        RouteGroup {
            id: "route-test".into(),
            name: "测试组".into(),
            description: String::new(),
            enabled: true,
            mode: "flat".into(),
            strategy: "order".into(),
            members: vec![RouteMember::simple("deleted-provider", "removed-model")],
            tiers: RouteTiers::default(),
            fallback_policy: RouteFallbackPolicy::default(),
            classifier: RouteClassifierConfig::default(),
            rules: Vec::new(),
        }
    }
    fn fixture() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,updatedAt INTEGER,PRIMARY KEY(scope,key));").unwrap();
        let config = RouteConfig {
            version: 1,
            groups: vec![group()],
        };
        conn.execute(
            "INSERT INTO setting_default VALUES('global',?1,?2,0)",
            rusqlite::params![ROUTE_SETTINGS_KEY, serde_json::to_string(&config).unwrap()],
        )
        .unwrap();
        conn
    }
    #[test]
    fn persists_edits_invalid_references_and_deletion() {
        let mut conn = fixture();
        let mut g = group();
        g.name = " 改名 ".into();
        g.enabled = false;
        g.strategy = "speed".into();
        let saved = save_group(&mut conn, g).unwrap();
        assert_eq!(saved.version, 2);
        assert_eq!(saved.groups[0].name, "改名");
        assert_eq!(
            read_config(&conn).unwrap().groups[0].members,
            group().members
        );
        assert!(delete_group(&mut conn, "route-test")
            .unwrap()
            .groups
            .is_empty());
        assert!(read_config(&conn).unwrap().groups.is_empty());
    }
    #[test]
    fn v1_json_reads_cleanly_as_v2_flat() {
        let conn = fixture();
        conn.execute(
            "UPDATE setting_default SET value=?1",
            [r#"{"version":1,"groups":[{"id":"route-legacy","name":"旧组","enabled":true,"strategy":"rotate","members":[{"providerId":"p1","modelId":"m1"}]}]}"#],
        )
        .unwrap();
        let loaded = read_config(&conn).unwrap();
        assert_eq!(loaded.version, 2);
        assert_eq!(loaded.groups.len(), 1);
        assert_eq!(loaded.groups[0].mode, "flat");
        assert_eq!(loaded.groups[0].strategy, "rotate");
        assert_eq!(loaded.groups[0].members[0].weight, 100);
    }
    #[test]
    fn failed_save_rolls_back_and_shape_limits_are_checked() {
        let mut conn = fixture();
        let mut g = group();
        g.name = "".into();
        assert!(save_group(&mut conn, g).is_err());
        assert_eq!(read_config(&conn).unwrap().groups[0].name, "测试组");
        let mut config = RouteConfig {
            version: 2,
            groups: (0..65)
                .map(|i| {
                    let mut g = group();
                    g.id = format!("route-{i}");
                    g.name = format!("组{i}");
                    g
                })
                .collect(),
        };
        assert!(validate_config_shape(&config).is_err());
        config.groups = vec![group()];
        config.groups[0].members[0].provider_id = ROUTE_PROVIDER_ID.into();
        assert!(validate_config_shape(&config).unwrap_err().contains("嵌套"));
    }
    #[test]
    fn damaged_and_unknown_version_configs_are_reported() {
        let conn = fixture();
        conn.execute("UPDATE setting_default SET value='broken'", [])
            .unwrap();
        assert!(read_config(&conn).is_err());
        conn.execute(
            r#"UPDATE setting_default SET value='{"version":3,"groups":[]}'"#,
            [],
        )
        .unwrap();
        assert!(read_config(&conn).is_err());
    }
    #[test]
    fn virtual_candidates_keep_protocol_and_conservative_capacity() {
        let conn = fixture();
        let mut first = ModelCandidate {
            provider_id: "deleted-provider".into(),
            provider_name: "提供者".into(),
            protocol: "openai".into(),
            model_row_id: "m".into(),
            model_id: "removed-model".into(),
            display_name: "模型".into(),
            vision: true,
            default_effort: None,
            efforts: Default::default(),
            context_window: None,
            max_tokens: Some(1000),
        };
        let mut second = first.clone();
        second.protocol = "anthropic".into();
        second.context_window = Some(200000);
        let rows = candidates(&conn, &[first.clone(), second.clone()]).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].protocol, "openai", "遵循上游偏好，不按协议字母排序");
        assert!(rows.iter().all(|r| r.display_name == "测试组"));
        let reversed = candidates(&conn, &[second, first.clone()]).unwrap();
        assert_eq!(reversed[0].protocol, "anthropic");
        assert!(rows
            .iter()
            .any(|r| r.model_id == "route-test::openai" && r.context_window == Some(32768)));
        assert_eq!(
            parse_model_id("route-test::openai", "openai").unwrap(),
            "route-test"
        );
        assert!(parse_model_id("route-test::anthropic", "openai").is_err());
        first.provider_id = "other".into();
        assert!(candidates(&conn, &[first]).unwrap().is_empty());
    }

    #[test]
    fn cr122_route_candidates_follow_member_order_and_keep_original_name() {
        let conn = fixture();
        let mut config = read_config(&conn).unwrap();
        config.groups[0].name = "OpenAI 与 Anthropic 备用".into();
        config.groups[0]
            .members
            .push(RouteMember::simple("second-provider", "second-model"));
        let write_config = |config: &RouteConfig| {
            conn.execute(
                "UPDATE setting_default SET value=?1",
                [serde_json::to_string(config).unwrap()],
            )
            .unwrap();
        };
        write_config(&config);
        let first = ModelCandidate {
            provider_id: "deleted-provider".into(),
            provider_name: "上游A".into(),
            protocol: "openai".into(),
            model_row_id: "m1".into(),
            model_id: "removed-model".into(),
            display_name: "真实模型A".into(),
            vision: true,
            default_effort: Some("high".into()),
            efforts: [("high".into(), Some("high".into()))].into(),
            context_window: Some(128000),
            max_tokens: Some(8192),
        };
        let mut second = first.clone();
        second.provider_id = "second-provider".into();
        second.model_id = "second-model".into();
        second.model_row_id = "m2".into();
        second.protocol = "anthropic".into();
        second.context_window = Some(64000);
        second.vision = false;
        let mut first_anthropic = first.clone();
        first_anthropic.protocol = "anthropic".into();
        // 全部候选可按供应商顺序排列，组内首成员仍决定协议偏好。
        let real = vec![second, first, first_anthropic];
        let rows = candidates(&conn, &real).unwrap();
        assert_eq!(
            rows.iter().map(|r| r.protocol.as_str()).collect::<Vec<_>>(),
            ["openai", "anthropic"]
        );
        assert!(rows
            .iter()
            .all(|r| r.display_name == "OpenAI 与 Anthropic 备用"));
        assert_eq!(rows[0].model_id, "route-test::openai");
        assert_eq!(rows[1].model_id, "route-test::anthropic");
        assert_eq!(rows[0].context_window, Some(128000));
        assert_eq!(rows[1].context_window, Some(64000));
        assert!(rows[0].vision);
        assert!(!rows[1].vision);
        assert_eq!(rows[1].default_effort.as_deref(), Some("high"));
        config.groups[0].members.swap(0, 1);
        write_config(&config);
        assert_eq!(candidates(&conn, &real).unwrap()[0].protocol, "anthropic");
        config.groups[0].enabled = false;
        write_config(&config);
        assert!(candidates(&conn, &real).unwrap().is_empty());
    }

    #[test]
    fn cr122_inheritance_reselects_protocol_and_revalidates_credentials() {
        let conn = fixture();
        let mut provider: Provider = serde_json::from_value(serde_json::json!({
            "id":"deleted-provider","name":"测试双协议","protocol":"openai","disabled":false,
            "headersJson":null,"fingerprintJson":null,"keys":[{"id":"k","alias":null,"masked":"placeholder","enabled":true,"protocol":"","models":[]}],
            "endpoints":[{"id":"eo","enabled":true,"protocol":"openai","baseUrl":"https://example.invalid/v1"},{"id":"ea","enabled":true,"protocol":"anthropic","baseUrl":"https://example.invalid"}],
            "models":[{"id":"r","providerId":"deleted-provider","modelId":"removed-model","displayName":"m","text":true,"vision":false,"imageGen":false,"efforts":{},"defaultEffort":null,"contextWindow":10000,"maxTokens":1000}]
        })).unwrap();
        let validate = |p: &Provider, cli: &str, effort: Option<&str>| {
            let selected = inherited_model_id("route-test::openai", cli)?;
            validate_selection_from(
                &conn,
                std::slice::from_ref(p),
                &selected,
                crate::commands::model_route::cli_protocol(cli)?,
                effort,
            )
        };
        assert_eq!(
            validate(&provider, "codex", None).unwrap().model_id,
            "route-test::openai"
        );
        assert_eq!(
            validate(&provider, "grok", None).unwrap().model_id,
            "route-test::openai"
        );
        assert_eq!(
            validate(&provider, "claude", None).unwrap().model_id,
            "route-test::anthropic"
        );
        assert_eq!(
            provider.keys.len(),
            1,
            "同一条通用密钥满足两类端点，不复制凭证"
        );
        provider.keys[0].protocol = "Responses".into();
        let error = validate(&provider, "claude", None).unwrap_err();
        assert!(
            error.contains("端点已启用") && error.contains("显式协议"),
            "{error}"
        );
        assert_eq!(
            validate(&provider, "codex", None).unwrap().model_id,
            "route-test::openai"
        );
        provider.keys[0].protocol.clear();
        assert!(validate_selection_from(
            &conn,
            std::slice::from_ref(&provider),
            "route-test::openai",
            "anthropic",
            None
        )
        .unwrap_err()
        .contains("不兼容"));
        assert!(validate(&provider, "claude", Some("high"))
            .unwrap_err()
            .contains("思考档位"));
        provider.keys[0].models = vec!["other".into()];
        assert!(validate(&provider, "claude", None)
            .unwrap_err()
            .contains("模型范围"));
        assert!(inherited_model_id("route-test::bad", "claude").is_err());
    }
}

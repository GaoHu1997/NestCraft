//! CR-118 / CR-122 / CR-174：精简模型路由配置（系统内置默认 Auto 难度分发组 + 用户自定义纯模型路由组）。
//! 组只保存真实 provider/model 引用与精简规则参数；不复制端点、凭证、上下文或模型配置。

use crate::{
    db,
    models::{EffortMap, ModelCandidate, Provider},
};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub(crate) const ROUTE_PROVIDER_ID: &str = "__route_groups__";
pub(crate) const AUTO_GROUP_ID: &str = "route-auto";
pub(crate) const AUTO_GROUP_NAME: &str = "Auto";
const ROUTE_SETTINGS_KEY: &str = "model.routing.v1";
const MAX_GROUPS: usize = 64;
const MAX_MEMBERS: usize = 32;
const MAX_TIER_MEMBERS: usize = 16;

fn default_weight() -> u32 {
    100
}

fn default_strategy() -> String {
    "order".to_string()
}

fn default_true() -> bool {
    true
}

fn default_auto_id() -> String {
    AUTO_GROUP_ID.to_string()
}

fn default_auto_name() -> String {
    AUTO_GROUP_NAME.to_string()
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AutoRouteTiers {
    #[serde(default)]
    pub low: Vec<RouteMember>,
    #[serde(default)]
    pub medium: Vec<RouteMember>,
    #[serde(default)]
    pub high: Vec<RouteMember>,
}

impl AutoRouteTiers {
    pub(crate) fn tier(&self, tier: &str) -> &[RouteMember] {
        match tier {
            "low" => &self.low,
            "high" => &self.high,
            _ => &self.medium,
        }
    }
}

/// 系统内置默认 Auto 路由组：固定 ID `route-auto`、名称 `Auto`，不可删除/改名，按任务高/中/低难度分发。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AutoRouteGroup {
    #[serde(default = "default_auto_id")]
    pub id: String,
    #[serde(default = "default_auto_name")]
    pub name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub escalate_on_exhausted: bool,
    #[serde(default)]
    pub tiers: AutoRouteTiers,
}

impl Default for AutoRouteGroup {
    fn default() -> Self {
        Self {
            id: AUTO_GROUP_ID.into(),
            name: AUTO_GROUP_NAME.into(),
            enabled: true,
            escalate_on_exhausted: true,
            tiers: AutoRouteTiers::default(),
        }
    }
}

impl AutoRouteGroup {
    /// 按确定性优先级返回 Auto 组三档引用的全部成员（去重保留首次出现位置）。
    pub(crate) fn all_members(&self) -> Vec<RouteMember> {
        dedup_members([
            self.tiers.medium.as_slice(),
            self.tiers.high.as_slice(),
            self.tiers.low.as_slice(),
        ])
    }

    pub(crate) fn has_member(&self, member: &RouteMember) -> bool {
        self.all_members().iter().any(|m| m.same_model(member))
    }
}

/// 用户创建的自定义模型路由组：统一按顺序 / 流速 / 轮流 / 权重规则优先选模，失败自动换下一个，全失败再报错。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteGroup {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub enabled: bool,
    #[serde(default = "default_strategy")]
    pub strategy: String,
    #[serde(default)]
    pub members: Vec<RouteMember>,
}

impl RouteGroup {
    pub(crate) fn all_members(&self) -> Vec<RouteMember> {
        dedup_members([self.members.as_slice()])
    }

    pub(crate) fn has_member(&self, member: &RouteMember) -> bool {
        self.members.iter().any(|m| m.same_model(member))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RouteConfig {
    pub version: u32,
    #[serde(default)]
    pub auto_group: AutoRouteGroup,
    #[serde(default)]
    pub groups: Vec<RouteGroup>,
}

impl Default for RouteConfig {
    fn default() -> Self {
        Self {
            version: 3,
            auto_group: AutoRouteGroup::default(),
            groups: Vec::new(),
        }
    }
}

/// CR-201：默认路由 Auto 的只读可用性投影（供模型选择器在未配置/停用/不兼容时仍能显示 Auto）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AutoRouteStatus {
    pub enabled: bool,
    pub has_valid_members: bool,
    pub protocols: Vec<String>,
}

impl AutoRouteStatus {
    /// 配置缺失或损坏时的安全默认：不报错、无有效成员，避免拖垮模型选择器。
    fn unavailable_default() -> Self {
        Self {
            enabled: true,
            has_valid_members: false,
            protocols: Vec::new(),
        }
    }
}

/// 由当前 Auto 配置与真实已配置候选计算启用态、是否存在有效成员及有效成员覆盖协议（去重、保持候选顺序）。
fn auto_status_for(auto: &AutoRouteGroup, real: &[ModelCandidate]) -> AutoRouteStatus {
    let mut protocols: Vec<String> = Vec::new();
    let mut has_valid_members = false;
    for member in auto.all_members() {
        for candidate in real
            .iter()
            .filter(|m| m.provider_id == member.provider_id && m.model_id == member.model_id)
        {
            has_valid_members = true;
            if !protocols.contains(&candidate.protocol) {
                protocols.push(candidate.protocol.clone());
            }
        }
    }
    AutoRouteStatus {
        enabled: auto.enabled,
        has_valid_members,
        protocols,
    }
}

/// 容错读取：配置缺失/损坏或供应商读取失败时返回安全默认，不向模型选择器抛错。
fn auto_status_from_conn(conn: &rusqlite::Connection) -> AutoRouteStatus {
    let Ok(config) = read_config(conn) else {
        return AutoRouteStatus::unavailable_default();
    };
    let real = crate::commands::providers::load_providers_inner(conn)
        .map(|providers| crate::commands::model_route::model_candidates_from(&providers))
        .unwrap_or_default();
    auto_status_for(&config.auto_group, &real)
}

/// 供网关、候选校验、CLI 能力与编排规划统一消费的路由组视图（涵盖内置 Auto 组与自定义路由组）。
#[derive(Debug, Clone, Serialize)]
pub(crate) enum ResolvedRouteGroup {
    Auto(AutoRouteGroup),
    Custom(RouteGroup),
}

impl ResolvedRouteGroup {
    pub(crate) fn id(&self) -> &str {
        match self {
            Self::Auto(g) => &g.id,
            Self::Custom(g) => &g.id,
        }
    }

    pub(crate) fn name(&self) -> &str {
        match self {
            Self::Auto(g) => &g.name,
            Self::Custom(g) => &g.name,
        }
    }

    pub(crate) fn enabled(&self) -> bool {
        match self {
            Self::Auto(g) => g.enabled,
            Self::Custom(g) => g.enabled,
        }
    }

    pub(crate) fn is_auto(&self) -> bool {
        matches!(self, Self::Auto(_))
    }

    pub(crate) fn all_members(&self) -> Vec<RouteMember> {
        match self {
            Self::Auto(g) => g.all_members(),
            Self::Custom(g) => g.all_members(),
        }
    }
}

impl RouteConfig {
    pub(crate) fn find_group(&self, id: &str) -> Option<ResolvedRouteGroup> {
        if id == AUTO_GROUP_ID {
            return Some(ResolvedRouteGroup::Auto(self.auto_group.clone()));
        }
        self.groups
            .iter()
            .find(|g| g.id == id)
            .cloned()
            .map(ResolvedRouteGroup::Custom)
    }
}

fn dedup_members<'a>(slices: impl IntoIterator<Item = &'a [RouteMember]>) -> Vec<RouteMember> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for slice in slices {
        for m in slice {
            let key = (m.provider_id.clone(), m.model_id.clone());
            if seen.insert(key) {
                out.push(m.clone());
            }
        }
    }
    out
}

/* ============================================================================
CR-174：默认 Auto 组本地轻量离线难度判定（< 1ms、零额外费用、零前端调参）
============================================================================ */

#[derive(Debug, Clone, Default)]
pub(crate) struct RouteSignalInput {
    pub prompt: String,
    pub estimated_tokens: u64,
    #[allow(dead_code)]
    pub has_image: bool,
    pub has_tools: bool,
    pub recent_tool_errors: u32,
}

fn count_matches(lower: &str, keywords: &[&str]) -> usize {
    keywords.iter().filter(|kw| lower.contains(**kw)).count()
}

/// 纯本地轻量高/中/低难度判定，专供默认 Auto 路由组在网关实时分发使用。
pub(crate) fn evaluate_auto_difficulty(input: &RouteSignalInput) -> &'static str {
    // 明确的高复杂运行信号：超长上下文或工具连续出错直接走高难度档
    if input.estimated_tokens >= 64_000 || input.recent_tool_errors >= 2 {
        return "high";
    }

    let lower = input.prompt.to_lowercase();
    let reasoning_hits = count_matches(
        &lower,
        &[
            "证明",
            "推导",
            "根因",
            "架构",
            "权衡",
            "死锁",
            "算法",
            "复杂度",
            "prove",
            "theorem",
            "root cause",
            "architecture",
            "deadlock",
            "tradeoff",
            "trade-off",
            "formal",
        ],
    );
    let code_hits = count_matches(
        &lower,
        &[
            "```",
            "function",
            "class ",
            "async ",
            "interface ",
            "select ",
            "let ",
            "const ",
            "fn ",
            "impl ",
            "rust",
            "typescript",
            "sql",
            "单元测试",
            "重构",
            "stack trace",
            "panic",
        ],
    );
    let multi_hits = count_matches(
        &lower,
        &[
            "1.",
            "2.",
            "步骤",
            "首先",
            "然后",
            "最后",
            "分步",
            "完整",
            "阶段",
            "step 1",
            "end-to-end",
            "refactor",
            "first",
            "finally",
        ],
    );
    let domain_hits = count_matches(
        &lower,
        &[
            "并发",
            "事务",
            "分布式",
            "编译器",
            "lsp",
            "sqlite",
            "内存",
            "锁",
            "安全",
            "kubernetes",
            "concurrency",
            "transaction",
            "distributed",
            "kernel",
            "mutex",
        ],
    );
    let constraint_hits = count_matches(
        &lower,
        &[
            "严格",
            "零数据丢失",
            "兼容",
            "边界",
            "o(",
            "json",
            "schema",
            "不超过",
            "必须",
            "at most",
            "strictly",
            "invariant",
        ],
    );
    let simple_hits = count_matches(
        &lower,
        &[
            "什么是",
            "解释一下",
            "翻译",
            "润色",
            "你好",
            "怎么拼",
            "总结一下",
            "what is",
            "define ",
            "translate",
            "hello",
            "summarize",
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

    let total = 0.22 * (reasoning_hits as f64 * 0.42).min(1.0)
        + 0.18 * (code_hits as f64 * 0.30).min(1.0)
        + 0.14 * (multi_hits as f64 * 0.28).min(0.8)
        + 0.14 * token_raw
        + 0.10 * agentic_raw
        + 0.08 * (constraint_hits as f64 * 0.35).min(0.7)
        + 0.06 * (domain_hits as f64 * 0.32).min(0.8)
        - 0.08 * (simple_hits as f64 * 0.55).min(1.0);

    if total < 0.15 {
        "low"
    } else if total >= 0.48 {
        "high"
    } else {
        "medium"
    }
}

/* ============================================================================
配置读写、v1/v2 → v3 无损内存升格与校验
============================================================================ */

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyTierPool {
    #[serde(default)]
    members: Vec<RouteMember>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct LegacyTiers {
    #[serde(default)]
    low: Option<LegacyTierPool>,
    #[serde(default)]
    medium: Option<LegacyTierPool>,
    #[serde(default)]
    high: Option<LegacyTierPool>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct LegacyFallbackPolicy {
    #[serde(default = "default_true")]
    escalate_on_exhausted: bool,
    #[serde(default)]
    fallback_members: Vec<RouteMember>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyRouteGroupV1V2 {
    id: String,
    name: String,
    #[serde(default)]
    description: String,
    enabled: bool,
    #[serde(default)]
    mode: String,
    #[serde(default = "default_strategy")]
    strategy: String,
    #[serde(default)]
    members: Vec<RouteMember>,
    #[serde(default)]
    tiers: LegacyTiers,
    #[serde(default)]
    fallback_policy: LegacyFallbackPolicy,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyRouteConfigV1V2 {
    version: u32,
    #[serde(default)]
    groups: Vec<LegacyRouteGroupV1V2>,
}

fn sanitize_member(m: RouteMember) -> RouteMember {
    RouteMember {
        provider_id: m.provider_id,
        model_id: m.model_id,
        weight: m.weight.clamp(1, 100),
    }
}

fn dedup_and_cap(members: Vec<RouteMember>, cap: usize) -> Vec<RouteMember> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for m in members {
        if out.len() >= cap {
            break;
        }
        let m = sanitize_member(m);
        if seen.insert((m.provider_id.clone(), m.model_id.clone())) {
            out.push(m);
        }
    }
    out
}

fn migrate_v1_v2_to_v3(legacy: LegacyRouteConfigV1V2) -> Result<RouteConfig, String> {
    if !matches!(legacy.version, 1 | 2) || legacy.groups.len() > MAX_GROUPS {
        return Err("模型路由配置版本或数量无效".into());
    }
    let mut auto_group = AutoRouteGroup::default();
    let mut migrated_auto = false;
    let mut used_names = HashSet::<String>::new();
    let mut groups = Vec::with_capacity(legacy.groups.len());

    for g in legacy.groups {
        let is_tiered = legacy.version == 2 && g.mode == "tiered";
        if is_tiered && !migrated_auto {
            let low = dedup_and_cap(
                g.tiers
                    .low
                    .as_ref()
                    .map(|p| p.members.clone())
                    .unwrap_or_default(),
                MAX_TIER_MEMBERS,
            );
            let medium = dedup_and_cap(
                g.tiers
                    .medium
                    .as_ref()
                    .map(|p| p.members.clone())
                    .unwrap_or_default(),
                MAX_TIER_MEMBERS,
            );
            let high = dedup_and_cap(
                g.tiers
                    .high
                    .as_ref()
                    .map(|p| p.members.clone())
                    .unwrap_or_default(),
                MAX_TIER_MEMBERS,
            );
            if !low.is_empty() || !medium.is_empty() || !high.is_empty() {
                auto_group.tiers = AutoRouteTiers { low, medium, high };
                auto_group.escalate_on_exhausted = g.fallback_policy.escalate_on_exhausted;
                migrated_auto = true;
            }
        }

        // 若历史记录恰好命名为 Auto，避让系统保留名，同时保留原稳定 id 防止已绑定会话断链
        let trimmed = g.name.trim();
        let mut safe_name = if trimmed.eq_ignore_ascii_case(AUTO_GROUP_NAME) {
            format!("{trimmed}（自定义）")
        } else {
            trimmed.to_string()
        };
        if used_names.contains(&safe_name.to_lowercase()) {
            let mut n = 2usize;
            loop {
                let candidate = format!("{safe_name} {n}");
                if !used_names.contains(&candidate.to_lowercase()) {
                    safe_name = candidate;
                    break;
                }
                n += 1;
            }
        }
        used_names.insert(safe_name.to_lowercase());

        let (strategy, members) = if is_tiered {
            let merged = dedup_members([
                g.tiers
                    .medium
                    .as_ref()
                    .map(|p| p.members.as_slice())
                    .unwrap_or(&[]),
                g.tiers
                    .high
                    .as_ref()
                    .map(|p| p.members.as_slice())
                    .unwrap_or(&[]),
                g.tiers
                    .low
                    .as_ref()
                    .map(|p| p.members.as_slice())
                    .unwrap_or(&[]),
                g.fallback_policy.fallback_members.as_slice(),
            ]);
            ("order".to_string(), dedup_and_cap(merged, MAX_MEMBERS))
        } else {
            let st = if matches!(g.strategy.as_str(), "order" | "rotate" | "speed" | "weight") {
                g.strategy
            } else {
                return Err("路由组规则无效".into());
            };
            (st, g.members)
        };

        groups.push(RouteGroup {
            id: g.id,
            name: safe_name,
            description: g.description.trim().to_string(),
            enabled: g.enabled,
            strategy,
            members,
        });
    }

    let config = RouteConfig {
        version: 3,
        auto_group,
        groups,
    };
    validate_config_shape(&config)?;
    Ok(config)
}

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
        return Ok(RouteConfig::default());
    };
    let value: serde_json::Value =
        serde_json::from_str(&raw).map_err(|_| "模型路由配置格式损坏，请修复后重试".to_string())?;
    let version = value
        .get("version")
        .and_then(|v| v.as_u64())
        .ok_or("模型路由配置版本无效")?;

    match version {
        1 | 2 => {
            let legacy: LegacyRouteConfigV1V2 = serde_json::from_value(value)
                .map_err(|_| "模型路由配置格式损坏，请修复后重试".to_string())?;
            migrate_v1_v2_to_v3(legacy)
        }
        3 => {
            let mut config: RouteConfig = serde_json::from_value(value)
                .map_err(|_| "模型路由配置格式损坏，请修复后重试".to_string())?;
            config.auto_group.id = AUTO_GROUP_ID.into();
            config.auto_group.name = AUTO_GROUP_NAME.into();
            validate_config_shape(&config)?;
            Ok(config)
        }
        _ => Err("模型路由配置版本或数量无效".into()),
    }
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

fn validate_auto_group(auto: &AutoRouteGroup) -> Result<(), String> {
    if auto.id != AUTO_GROUP_ID || auto.name != AUTO_GROUP_NAME {
        return Err("系统默认 Auto 分组标识或名称不可更改".into());
    }
    validate_member_list(
        AUTO_GROUP_NAME,
        "低难度档",
        &auto.tiers.low,
        MAX_TIER_MEMBERS,
    )?;
    validate_member_list(
        AUTO_GROUP_NAME,
        "中难度档",
        &auto.tiers.medium,
        MAX_TIER_MEMBERS,
    )?;
    validate_member_list(
        AUTO_GROUP_NAME,
        "高难度档",
        &auto.tiers.high,
        MAX_TIER_MEMBERS,
    )?;
    Ok(())
}

fn validate_config_shape(config: &RouteConfig) -> Result<(), String> {
    if config.version != 3 || config.groups.len() > MAX_GROUPS {
        return Err("路由组最多可配置 64 个且版本必须为 3".into());
    }
    validate_auto_group(&config.auto_group)?;
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    for group in &config.groups {
        if group.id == AUTO_GROUP_ID {
            return Err("路由组编号不能占用系统默认 Auto 标识".into());
        }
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
        if name.eq_ignore_ascii_case(AUTO_GROUP_NAME) {
            return Err("「Auto」为系统保留默认分组名称，请使用其他名称".into());
        }
        if name.is_empty() || name.chars().count() > 80 || !names.insert(name.to_lowercase()) {
            return Err("路由组名称为空、过长或重复".into());
        }
        validate_strategy(&group.strategy)?;
        if group.members.is_empty() || group.members.len() > MAX_MEMBERS {
            return Err(format!("路由组「{name}」成员数量须为 1～{MAX_MEMBERS}"));
        }
        validate_member_list(name, "", &group.members, MAX_MEMBERS)?;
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

fn write_config_tx(tx: &rusqlite::Transaction<'_>, config: &RouteConfig) -> Result<(), String> {
    tx.execute(
        "INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('global',?1,?2,?3) ON CONFLICT(scope,key) DO UPDATE SET value=excluded.value,updatedAt=excluded.updatedAt",
        rusqlite::params![
            ROUTE_SETTINGS_KEY,
            serde_json::to_string(config).map_err(|e| e.to_string())?,
            crate::models::now_ms()
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn model_routing_list() -> Result<RouteConfig, String> {
    let guard = db::conn()?;
    read_config(guard.as_ref().ok_or("db not initialized")?)
}

/// CR-201：只读返回默认 Auto 组的启用态、是否存在有效成员及覆盖协议；不修改配置、无数据库迁移。
#[tauri::command]
pub fn model_routing_auto_status() -> Result<AutoRouteStatus, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    Ok(auto_status_from_conn(conn))
}

#[tauri::command]
pub fn model_routing_save_auto(auto_group: AutoRouteGroup) -> Result<RouteConfig, String> {
    let mut guard = db::conn()?;
    let conn = guard.as_mut().ok_or("db not initialized")?;
    save_auto_group(conn, auto_group)
}

fn save_auto_group(
    conn: &mut rusqlite::Connection,
    mut auto_group: AutoRouteGroup,
) -> Result<RouteConfig, String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut config = read_config(&tx)?;
    config.version = 3;
    auto_group.id = AUTO_GROUP_ID.into();
    auto_group.name = AUTO_GROUP_NAME.into();
    for member in auto_group.all_members() {
        if !config.auto_group.has_member(&member) {
            validate_new_member(&tx, &member)?;
        }
    }
    config.auto_group = auto_group;
    validate_config_shape(&config)?;
    write_config_tx(&tx, &config)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(config)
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
    config.version = 3;
    let previous = config.groups.iter().find(|g| g.id == route_group.id);
    for member in route_group.all_members() {
        if previous.is_none_or(|old| !old.has_member(&member)) {
            validate_new_member(&tx, &member)?;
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
    write_config_tx(&tx, &config)?;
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
    if id == AUTO_GROUP_ID {
        return Err("默认 Auto 路由组为系统内置分组，不可删除".into());
    }
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut config = read_config(&tx)?;
    config.version = 3;
    config.groups.retain(|g| g.id != id);
    write_config_tx(&tx, &config)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(config)
}

/* ============================================================================
虚拟模型候选、协议验证与子代理继承（CR-118 / CR-122 / CR-174）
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
        .find_group(&group_id)
        .ok_or("路由组已删除，请重新选择模型")?;
    if !group.enabled() {
        return Err(format!("路由组「{}」已停用", group.name()));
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
            if reasons.is_empty() {
                format!("路由组「{}」尚未配置可用的 {} 模型", group.name(), protocol)
            } else {
                format!(
                    "路由组「{}」存在，但没有可用的 {} 成员；{}",
                    group.name(),
                    protocol,
                    reasons.join("；")
                )
            }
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

fn push_group_candidates(
    group: &ResolvedRouteGroup,
    real: &[ModelCandidate],
    output: &mut Vec<ModelCandidate>,
) {
    if !group.enabled() {
        return;
    }
    let all = group.all_members();
    let members: Vec<&ModelCandidate> = all
        .iter()
        .flat_map(|member| {
            real.iter().filter(move |m| {
                m.provider_id == member.provider_id && m.model_id == member.model_id
            })
        })
        .collect();
    if members.is_empty() {
        return;
    }
    // 保留组成员顺序及真实候选的上游协议偏好，不按协议名称排序。
    let mut protocols = Vec::new();
    for member in &members {
        if !protocols.contains(&member.protocol) {
            protocols.push(member.protocol.clone());
        }
    }
    let is_auto = group.is_auto();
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
            model_row_id: format!("{}:{}:{}", ROUTE_PROVIDER_ID, group.id(), protocol),
            model_id: format!("{}::{}", group.id(), protocol),
            display_name: group.name().to_string(),
            // Auto 按档位运行时逐候选过滤，不让低档模型能力封死高档入口；自定义组保持保守交集。
            vision: if is_auto {
                compatible.iter().any(|m| m.vision)
            } else {
                compatible.iter().all(|m| m.vision)
            },
            default_effort: common_default(&compatible),
            efforts: common_efforts(&compatible_refs),
            context_window: if is_auto {
                compatible
                    .iter()
                    .map(|m| m.context_window.filter(|n| *n > 0).unwrap_or(32768))
                    .max()
            } else {
                compatible
                    .iter()
                    .map(|m| m.context_window.filter(|n| *n > 0).unwrap_or(32768))
                    .min()
            },
            max_tokens: if is_auto {
                compatible.iter().filter_map(|m| m.max_tokens).max()
            } else {
                compatible.iter().filter_map(|m| m.max_tokens).min()
            },
        });
    }
}

pub(crate) fn candidates(
    conn: &rusqlite::Connection,
    real: &[ModelCandidate],
) -> Result<Vec<ModelCandidate>, String> {
    let config = read_config(conn)?;
    let mut output = Vec::new();
    // 系统默认 Auto 组（当配置了至少 1 个有效成员且启用时）排在首位
    push_group_candidates(
        &ResolvedRouteGroup::Auto(config.auto_group),
        real,
        &mut output,
    );
    for group in config.groups {
        push_group_candidates(&ResolvedRouteGroup::Custom(group), real, &mut output);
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

    fn custom_group(id: &str, name: &str, strategy: &str, members: Vec<RouteMember>) -> RouteGroup {
        RouteGroup {
            id: id.into(),
            name: name.into(),
            description: String::new(),
            enabled: true,
            strategy: strategy.into(),
            members,
        }
    }

    #[test]
    fn route_config_rejects_duplicate_nested_auto_name_and_bad_weight() {
        let dup = custom_group(
            "route-1",
            "组",
            "rotate",
            vec![RouteMember::simple("p", "m"), RouteMember::simple("p", "m")],
        );
        assert!(validate_config_shape(&RouteConfig {
            version: 3,
            auto_group: AutoRouteGroup::default(),
            groups: vec![dup],
        })
        .unwrap_err()
        .contains("重复"));

        let reserved_name = custom_group(
            "route-2",
            "auto",
            "order",
            vec![RouteMember::simple("p", "m")],
        );
        assert!(validate_config_shape(&RouteConfig {
            version: 3,
            auto_group: AutoRouteGroup::default(),
            groups: vec![reserved_name],
        })
        .unwrap_err()
        .contains("系统保留"));

        let mut bad_weight = custom_group(
            "route-3",
            "权重组",
            "weight",
            vec![RouteMember::simple("p", "m")],
        );
        bad_weight.members[0].weight = 0;
        assert!(validate_config_shape(&RouteConfig {
            version: 3,
            auto_group: AutoRouteGroup::default(),
            groups: vec![bad_weight],
        })
        .unwrap_err()
        .contains("权重"));
    }

    #[test]
    fn route_config_rejects_invalid_strategy() {
        let group = custom_group(
            "route-1",
            "组",
            "unknown",
            vec![RouteMember::simple("p", "m")],
        );
        assert!(validate_config_shape(&RouteConfig {
            version: 3,
            auto_group: AutoRouteGroup::default(),
            groups: vec![group],
        })
        .unwrap_err()
        .contains("规则"));
    }

    #[test]
    fn cr174_auto_difficulty_classifies_low_medium_high() {
        assert_eq!(
            evaluate_auto_difficulty(&RouteSignalInput {
                prompt: "你好，什么是 HTTP 429？请用一句话解释一下。".into(),
                estimated_tokens: 180,
                has_image: false,
                has_tools: false,
                recent_tool_errors: 0,
            }),
            "low"
        );
        assert_eq!(
            evaluate_auto_difficulty(&RouteSignalInput {
                prompt: "请帮我用 TypeScript 写一个带防抖的 fetch 封装函数并补单元测试。".into(),
                estimated_tokens: 3200,
                has_image: false,
                has_tools: true,
                recent_tool_errors: 0,
            }),
            "medium"
        );
        assert_eq!(
            evaluate_auto_difficulty(&RouteSignalInput {
                prompt: "Rust SQLite 并发事务出现死锁，请分步骤根因分析：1. 对比锁升级路径；2. 给出零数据丢失的重构架构方案。\n```rust\nlet tx = conn.transaction()?;\n```".into(),
                estimated_tokens: 16000,
                has_image: false,
                has_tools: true,
                recent_tool_errors: 0,
            }),
            "high"
        );
        assert_eq!(
            evaluate_auto_difficulty(&RouteSignalInput {
                prompt: "继续".into(),
                estimated_tokens: 120,
                has_image: false,
                has_tools: true,
                recent_tool_errors: 2,
            }),
            "high"
        );
        assert_eq!(
            evaluate_auto_difficulty(&RouteSignalInput {
                prompt: "总结".into(),
                estimated_tokens: 72000,
                has_image: false,
                has_tools: false,
                recent_tool_errors: 0,
            }),
            "high"
        );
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
            strategy: "order".into(),
            members: vec![RouteMember::simple("deleted-provider", "removed-model")],
        }
    }
    fn fixture() -> rusqlite::Connection {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE setting_default(scope TEXT,key TEXT,value TEXT,updatedAt INTEGER,PRIMARY KEY(scope,key));").unwrap();
        let config = RouteConfig {
            version: 3,
            auto_group: AutoRouteGroup::default(),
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
    fn persists_edits_invalid_references_and_deletion_and_protects_auto() {
        let mut conn = fixture();
        assert!(delete_group(&mut conn, AUTO_GROUP_ID)
            .unwrap_err()
            .contains("不可删除"));
        let mut g = group();
        g.name = " 改名 ".into();
        g.enabled = false;
        g.strategy = "weight".into();
        g.members[0].weight = 65;
        let saved = save_group(&mut conn, g).unwrap();
        assert_eq!(saved.version, 3);
        assert_eq!(saved.groups[0].name, "改名");
        assert_eq!(saved.groups[0].strategy, "weight");
        assert_eq!(saved.groups[0].members[0].weight, 65);
        assert!(delete_group(&mut conn, "route-test")
            .unwrap()
            .groups
            .is_empty());
        assert!(read_config(&conn).unwrap().groups.is_empty());
    }

    #[test]
    fn v1_and_v2_configs_migrate_losslessly_to_v3() {
        let conn = fixture();
        // v1 → v3
        conn.execute(
            "UPDATE setting_default SET value=?1",
            [r#"{"version":1,"groups":[{"id":"route-legacy","name":"旧组","enabled":true,"strategy":"rotate","members":[{"providerId":"p1","modelId":"m1"}]}]}"#],
        )
        .unwrap();
        let loaded = read_config(&conn).unwrap();
        assert_eq!(loaded.version, 3);
        assert_eq!(loaded.auto_group.id, AUTO_GROUP_ID);
        assert!(loaded.auto_group.all_members().is_empty());
        assert_eq!(loaded.groups.len(), 1);
        assert_eq!(loaded.groups[0].strategy, "rotate");
        assert_eq!(loaded.groups[0].members[0].weight, 100);

        // v2（含 CR-161 tiered 组 + weight flat 组 + 重名 auto 组）→ v3
        conn.execute(
            "UPDATE setting_default SET value=?1",
            [r#"{"version":2,"groups":[
                {"id":"route-old-tier","name":"auto","enabled":true,"mode":"tiered","strategy":"order","members":[],
                 "tiers":{"low":{"members":[{"providerId":"p1","modelId":"fast"}]},"medium":{"members":[{"providerId":"p1","modelId":"mid"}]},"high":{"members":[{"providerId":"p1","modelId":"pro"}]}},
                 "fallbackPolicy":{"escalateOnExhausted":false,"fallbackMembers":[{"providerId":"p2","modelId":"fb"}]}},
                {"id":"route-old-weight","name":"权重池","enabled":true,"mode":"flat","strategy":"weight","members":[{"providerId":"p1","modelId":"mid","weight":70},{"providerId":"p1","modelId":"pro","weight":30}]}
            ]}"#],
        )
        .unwrap();
        let v3 = read_config(&conn).unwrap();
        assert_eq!(v3.version, 3);
        assert_eq!(v3.auto_group.tiers.low[0].model_id, "fast");
        assert_eq!(v3.auto_group.tiers.medium[0].model_id, "mid");
        assert_eq!(v3.auto_group.tiers.high[0].model_id, "pro");
        assert!(!v3.auto_group.escalate_on_exhausted);
        assert_eq!(v3.groups.len(), 2);
        assert_eq!(v3.groups[0].id, "route-old-tier");
        assert_eq!(v3.groups[0].name, "auto（自定义）");
        assert_eq!(v3.groups[0].members.len(), 4);
        assert_eq!(v3.groups[1].strategy, "weight");
        assert_eq!(v3.groups[1].members[0].weight, 70);
        assert_eq!(v3.groups[1].members[1].weight, 30);
    }

    #[test]
    fn failed_save_rolls_back_and_shape_limits_are_checked() {
        let mut conn = fixture();
        let mut g = group();
        g.name = "".into();
        assert!(save_group(&mut conn, g).is_err());
        assert_eq!(read_config(&conn).unwrap().groups[0].name, "测试组");
        let mut config = RouteConfig {
            version: 3,
            auto_group: AutoRouteGroup::default(),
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
            r#"UPDATE setting_default SET value='{"version":4,"groups":[]}'"#,
            [],
        )
        .unwrap();
        assert!(read_config(&conn).is_err());
    }

    #[test]
    fn virtual_candidates_hide_empty_auto_and_put_configured_auto_first() {
        let conn = fixture();
        let first = ModelCandidate {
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
        // Auto 为空时不出现在候选中
        let rows = candidates(&conn, &[first.clone(), second.clone()]).unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().all(|r| r.display_name == "测试组"));
        assert_eq!(rows[0].protocol, "openai", "遵循上游偏好，不按协议字母排序");

        // 配置 Auto 低档后，Auto 排在候选最前且显示名为 Auto
        let mut config = read_config(&conn).unwrap();
        config
            .auto_group
            .tiers
            .low
            .push(RouteMember::simple("deleted-provider", "removed-model"));
        conn.execute(
            "UPDATE setting_default SET value=?1",
            [serde_json::to_string(&config).unwrap()],
        )
        .unwrap();
        let rows_with_auto = candidates(&conn, &[first.clone(), second]).unwrap();
        assert_eq!(rows_with_auto[0].model_id, "route-auto::openai");
        assert_eq!(rows_with_auto[0].display_name, "Auto");
        assert_eq!(rows_with_auto[1].model_id, "route-auto::anthropic");
        assert_eq!(rows_with_auto[2].model_id, "route-test::openai");

        assert_eq!(
            parse_model_id("route-auto::openai", "openai").unwrap(),
            "route-auto"
        );
        assert!(parse_model_id("route-auto::anthropic", "openai").is_err());
        let mut other = first;
        other.provider_id = "other".into();
        assert!(candidates(&conn, &[other]).unwrap().is_empty());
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

    fn real_model(provider_id: &str, model_id: &str, protocol: &str) -> ModelCandidate {
        ModelCandidate {
            provider_id: provider_id.into(),
            provider_name: "提供者".into(),
            protocol: protocol.into(),
            model_row_id: format!("{provider_id}:{model_id}:{protocol}"),
            model_id: model_id.into(),
            display_name: format!("{model_id}（{protocol}）"),
            vision: false,
            default_effort: None,
            efforts: Default::default(),
            context_window: Some(128000),
            max_tokens: None,
        }
    }

    #[test]
    fn cr201_auto_status_covers_unconfigured_configured_disabled_and_invalid_members() {
        let conn = fixture();
        let real = vec![
            real_model("deleted-provider", "removed-model", "openai"),
            real_model("deleted-provider", "removed-model", "anthropic"),
            real_model("other", "other-model", "openai"),
        ];
        // 1. 配置未包含任何成员 → 启用但无有效成员
        let unconfigured = auto_status_from_conn(&conn);
        assert_eq!(
            unconfigured,
            AutoRouteStatus {
                enabled: true,
                has_valid_members: false,
                protocols: vec![],
            }
        );
        let by_default = auto_status_for(&AutoRouteGroup::default(), &real);
        assert!(
            by_default.enabled && !by_default.has_valid_members && by_default.protocols.is_empty()
        );

        // 2. 有有效成员（同一成员可覆盖多协议）→ hasValidMembers + 协议去重保持顺序
        let mut auto = AutoRouteGroup::default();
        auto.tiers
            .low
            .push(RouteMember::simple("deleted-provider", "removed-model"));
        let configured = auto_status_for(&auto, &real);
        assert_eq!(
            configured,
            AutoRouteStatus {
                enabled: true,
                has_valid_members: true,
                protocols: vec!["openai".into(), "anthropic".into()],
            }
        );

        // 3. Auto 停用 → enabled=false，但仍报告有效成员与协议
        auto.enabled = false;
        let disabled = auto_status_for(&auto, &real);
        assert_eq!(
            disabled,
            AutoRouteStatus {
                enabled: false,
                has_valid_members: true,
                protocols: vec!["openai".into(), "anthropic".into()],
            }
        );

        // 4. 仅配置失效成员（供应商停用/模型删除后不在真实候选中）→ 无有效成员、无协议
        let mut invalid_only = AutoRouteGroup::default();
        invalid_only
            .tiers
            .high
            .push(RouteMember::simple("gone-provider", "gone-model"));
        assert_eq!(
            auto_status_for(&invalid_only, &real),
            AutoRouteStatus {
                enabled: true,
                has_valid_members: false,
                protocols: vec![],
            }
        );
        // 混入一个有效成员后只统计能解析到的成员
        invalid_only
            .tiers
            .high
            .push(RouteMember::simple("other", "other-model"));
        let mixed = auto_status_for(&invalid_only, &real);
        assert!(mixed.has_valid_members);
        assert_eq!(mixed.protocols, vec!["openai".to_string()]);

        // 5. 配置损坏 → 安全默认，不返回错误
        conn.execute("UPDATE setting_default SET value='broken'", [])
            .unwrap();
        assert_eq!(
            auto_status_from_conn(&conn),
            AutoRouteStatus {
                enabled: true,
                has_valid_members: false,
                protocols: vec![],
            }
        );
    }

    #[test]
    fn cr201_candidates_expose_auto_when_enabled_and_configured() {
        let conn = fixture();
        let real = vec![
            real_model("deleted-provider", "removed-model", "openai"),
            real_model("deleted-provider", "removed-model", "anthropic"),
        ];
        let read = |conn: &rusqlite::Connection| read_config(conn).unwrap();
        let write = |conn: &rusqlite::Connection, config: &RouteConfig| {
            conn.execute(
                "UPDATE setting_default SET value=?1",
                [serde_json::to_string(config).unwrap()],
            )
            .unwrap();
        };
        let mut config = read(&conn);
        let status = auto_status_for(&config.auto_group, &real);
        assert!(!status.has_valid_members);
        assert!(candidates(&conn, &real)
            .unwrap()
            .iter()
            .all(|c| !c.model_id.starts_with("route-auto::") && c.display_name != "Auto"));

        // 启用且配置有效成员后，候选输出 route-auto::<protocol>，协议与 auto status 一致
        config
            .auto_group
            .tiers
            .low
            .push(RouteMember::simple("deleted-provider", "removed-model"));
        write(&conn, &config);
        let status = auto_status_for(&config.auto_group, &real);
        assert!(status.enabled && status.has_valid_members);
        let rows = candidates(&conn, &real).unwrap();
        let auto_models: Vec<&str> = rows
            .iter()
            .filter(|c| c.model_id.starts_with("route-auto::"))
            .map(|c| c.model_id.as_str())
            .collect();
        assert_eq!(
            auto_models,
            vec!["route-auto::openai", "route-auto::anthropic"]
        );
        assert_eq!(rows[0].display_name, "Auto");
        assert!(rows[0..2]
            .iter()
            .all(|c| c.provider_id == ROUTE_PROVIDER_ID && c.provider_name == "路由组"));
        let candidate_protocols: Vec<String> = rows
            .iter()
            .filter(|c| c.model_id.starts_with("route-auto::"))
            .map(|c| c.protocol.clone())
            .collect();
        assert_eq!(candidate_protocols, status.protocols);

        // 停用 Auto 后候选不再输出 route-auto（状态仍可读出停用），自定义组保持原有行为
        config.auto_group.enabled = false;
        write(&conn, &config);
        let status = auto_status_for(&config.auto_group, &real);
        assert!(!status.enabled && status.has_valid_members);
        let rows = candidates(&conn, &real).unwrap();
        assert!(rows.iter().all(|c| !c.model_id.starts_with("route-auto::")));
        assert!(rows.iter().any(|c| c.model_id.starts_with("route-test::")));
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

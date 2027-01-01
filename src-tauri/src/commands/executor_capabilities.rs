//! CR-139 / FEAT-014：新增普通会话执行器的能力、模型和启动配置合同。
//!
//! 此模块不替换原三 CLI 的通用资格，也不启动进程或读取明文凭据。目录是
//! 实例事实来源，供应商/模型服务是模型事实来源。当前新增适配器没有发行版
//! 验证证据，生产发布门禁始终关闭；协议夹具不能将其打开。

use crate::commands::{model_route, model_routing, providers, sdk};
use crate::models::{EffortMap, ModelCandidate, Provider};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

pub(crate) use model_route::ModelApi;

pub(crate) const CAPABILITY_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Support {
    Supported,
    Unsupported,
    Unverified,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Capability {
    ModelSelection,
    EffortSelection,
    PermissionModes,
    Approvals,
    Questions,
    Attachments,
    McpStdio,
    McpHttp,
    McpSse,
    Skills,
    NativeResume,
    ResumeReplay,
    Cancel,
    ClientFilesystem,
    ClientTerminal,
    Subagents,
    UsageCompleteTurn,
}

const CAPABILITIES: [Capability; 17] = [
    Capability::ModelSelection,
    Capability::EffortSelection,
    Capability::PermissionModes,
    Capability::Approvals,
    Capability::Questions,
    Capability::Attachments,
    Capability::McpStdio,
    Capability::McpHttp,
    Capability::McpSse,
    Capability::Skills,
    Capability::NativeResume,
    Capability::ResumeReplay,
    Capability::Cancel,
    Capability::ClientFilesystem,
    Capability::ClientTerminal,
    Capability::Subagents,
    Capability::UsageCompleteTurn,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ControlProtocol {
    Acp,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PermissionOption {
    pub id: String,
    pub native_id: String,
    pub name: String,
    pub description: String,
}

/// 只能由内部适配器/宿主构造，不能通过通用设置 IPC 导入能力结论。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CapabilityLayer {
    pub evidence_revision: String,
    pub features: BTreeMap<Capability, Support>,
    pub model_apis: BTreeSet<ModelApi>,
    pub permissions: Vec<PermissionOption>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct InstanceStamp {
    pub executor_id: String,
    pub instance_id: String,
    pub revision: u64,
    pub entry_hash: String,
    pub version: String,
    pub path: String,
    pub profile: String,
    pub configuration_scope: String,
    pub configuration_fingerprint: String,
    pub account_fingerprint: String,
}

impl InstanceStamp {
    /// account/config 指纹来自当前授权的内部探针；不读取或搬运其他工具登录凭据。
    pub(crate) fn current(
        conn: &Connection,
        executor_id: &str,
        configuration_fingerprint: &str,
        account_fingerprint: &str,
    ) -> Result<Self, String> {
        let readiness = sdk::executor_readiness(conn, executor_id)?;
        if !readiness.enabled || readiness.install != "detected" {
            return Err("executorNotReady：执行器未启用或入口未检测通过".into());
        }
        let instance = readiness
            .instance
            .ok_or("executorInstanceMissing：缺少受检实例")?;
        if configuration_fingerprint.is_empty() || account_fingerprint.is_empty() {
            return Err("configurationUnverified：缺少配置或账号主体指纹".into());
        }
        Ok(Self {
            executor_id: executor_id.into(),
            instance_id: instance.instance_id,
            revision: readiness.revision,
            entry_hash: instance.entry_hash,
            version: instance.version,
            path: instance.path,
            profile: instance.profile,
            configuration_scope: instance.configuration_scope,
            configuration_fingerprint: configuration_fingerprint.into(),
            account_fingerprint: account_fingerprint.into(),
        })
    }
}

#[derive(Debug, Clone)]
pub(crate) struct EffectiveCapabilities {
    pub schema_version: u32,
    pub stamp: InstanceStamp,
    pub control_protocol: ControlProtocol,
    pub evidence_revision: String,
    pub features: BTreeMap<Capability, Support>,
    pub model_apis: BTreeSet<ModelApi>,
    pub permissions: Vec<PermissionOption>,
}

impl EffectiveCapabilities {
    pub(crate) fn supports(&self, feature: Capability) -> bool {
        self.features.get(&feature) == Some(&Support::Supported)
    }

    pub(crate) fn require(&self, feature: Capability) -> Result<(), String> {
        if self.supports(feature) {
            Ok(())
        } else {
            Err(format!(
                "capabilityUnavailable：执行器未验证所需能力 {feature:?}"
            ))
        }
    }
}

pub(crate) fn is_external_executor(id: &str) -> bool {
    sdk::executor_descriptor(id).is_some_and(|descriptor| !descriptor.legacy)
}

/// 可保存的配置配方与已核验的运行能力分开。安装前可配置，不代表已认证或可发送。
pub(crate) fn configuration_model_apis(id: &str) -> Result<BTreeSet<ModelApi>, String> {
    match id {
        "mimo" => Ok([ModelApi::OpenaiChatCompletions].into()),
        "dsh" | "kimi" => Ok([
            ModelApi::OpenaiChatCompletions,
            ModelApi::OpenaiResponses,
            ModelApi::AnthropicMessages,
        ]
        .into()),
        // 原生认证、原生模型目录不等于工作台三种模型 API 中的任意一种。
        "antigravity" => Err("executorCancelled：Antigravity 不在本次范围内".into()),
        "zcode" => Err("executorRetired：ZCode 已从执行器目录移除".into()),
        _ => Err("unknownExternalExecutor".into()),
    }
}

pub(crate) fn configuration_permissions(id: &str) -> Result<Vec<PermissionOption>, String> {
    configuration_model_apis(id)?;
    // CR-162：按 ccgui 的 provider 门控给出逐 CLI 权限选项。
    // 无头 CLI 统一三档：默认模式 / 代理模式 / 全自动（ccgui 的 default / acceptEdits / bypassPermissions）。
    let option = |id: &str, native_id: &str, name: &str, description: &str| PermissionOption {
        id: id.into(),
        native_id: native_id.into(),
        name: name.into(),
        description: description.into(),
    };
    Ok(match id {
        "mimo" => vec![
            option(
                "default",
                "build",
                "默认模式",
                "需要手动确认每个操作，适合谨慎使用",
            ),
            option(
                "agent",
                "build",
                "代理模式",
                "自动接受文件创建/编辑，减少确认步骤",
            ),
            option(
                "full",
                "build",
                "全自动",
                "完全自动化，绕过所有权限检查【谨慎使用】",
            ),
        ],
        "kimi" => vec![
            option(
                "default",
                "default",
                "默认模式",
                "需要手动确认每个操作，适合谨慎使用",
            ),
            option(
                "agent",
                "yolo",
                "代理模式",
                "自动接受文件创建/编辑，减少确认步骤",
            ),
            option(
                "full",
                "auto",
                "全自动",
                "完全自动化，绕过所有权限检查【谨慎使用】",
            ),
        ],
        "dsh" => vec![
            option(
                "default",
                "workspace-write",
                "默认模式",
                "需要手动确认每个操作，适合谨慎使用",
            ),
            option(
                "agent",
                "workspace-write-allow",
                "代理模式",
                "自动接受文件创建/编辑，减少确认步骤",
            ),
            option(
                "full",
                "danger-full-access",
                "全自动",
                "完全自动化，绕过所有权限检查【谨慎使用】",
            ),
        ],
        _ => return Err("unknownExternalExecutor".into()),
    })
}

pub(crate) fn validate_configuration_permission(
    id: &str,
    permission: Option<&str>,
) -> Result<Option<String>, String> {
    let selected = permission.unwrap_or("default");
    let option = configuration_permissions(id)?
        .into_iter()
        .find(|option| option.id == selected)
        .ok_or_else(|| "permissionUnavailable：该执行器不支持所选权限模式".to_string())?;
    Ok(match id {
        "mimo" => Some("build".into()),
        "kimi" => Some(option.native_id),
        _ => None,
    })
}

fn candidate_api(provider: &Provider, protocol: &str) -> Option<ModelApi> {
    match protocol {
        "anthropic" => Some(ModelApi::AnthropicMessages),
        "openai" if provider.api_mode == "Chat" => Some(ModelApi::OpenaiChatCompletions),
        "openai" if provider.api_mode == "Responses" => Some(ModelApi::OpenaiResponses),
        _ => None,
    }
}

fn configured_efforts(id: &str, efforts: &EffortMap) -> EffortMap {
    efforts
        .iter()
        .filter(|(level, value)| {
            !level.is_empty()
                && !level.chars().any(char::is_control)
                && (id != "dsh"
                    || matches!(
                        level.as_str(),
                        "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
                    ))
                && (id != "kimi"
                    || value.as_deref().unwrap_or("off") == "off"
                    || matches!(
                        value.as_deref(),
                        Some("low" | "medium" | "high" | "xhigh" | "max")
                    ))
                && (id != "mimo" || !level.contains('/'))
                && value
                    .as_ref()
                    .is_none_or(|value| !value.is_empty() && !value.chars().any(char::is_control))
        })
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect()
}

fn route_configuration_api(
    conn: &Connection,
    providers: &[Provider],
    model_id: &str,
    protocol: &str,
) -> Result<ModelApi, String> {
    let group_id = model_routing::parse_model_id(model_id, protocol)?;
    let group = model_routing::config_for(conn)?
        .find_group(&group_id)
        .ok_or("routeGroupMissing")?;
    let mut selected = None;
    for member in group.all_members() {
        let Some(provider) = providers
            .iter()
            .find(|provider| provider.id == member.provider_id)
        else {
            continue;
        };
        let Some(api) = candidate_api(provider, protocol) else {
            continue;
        };
        if model_route::resolve_for_model_api(providers, &member.provider_id, api, &member.model_id)
            .is_err()
        {
            continue;
        }
        if selected.is_some_and(|previous| previous != api) {
            return Err(
                "routeModelApiMismatch：当前执行器要求路由组成员使用同一种 API 请求格式".into(),
            );
        }
        selected = Some(api);
    }
    selected.ok_or_else(|| "routeModelApiMismatch：路由组没有可用请求格式".into())
}

/// 设置和发送前的模型资格使用同一精确 API 判定，保留供应商/原生模型身份。
pub(crate) fn configuration_models(
    conn: &Connection,
    id: &str,
) -> Result<Vec<ModelCandidate>, String> {
    let apis = configuration_model_apis(id)?;
    if apis.is_empty() {
        return Ok(Vec::new());
    }
    let providers = providers::load_providers_inner(conn)?;
    let real = model_route::model_candidates_from(&providers);
    let mut models: Vec<_> = real
        .iter()
        .filter(|candidate| {
            providers
                .iter()
                .find(|provider| provider.id == candidate.provider_id)
                .and_then(|provider| {
                    candidate_api(provider, &candidate.protocol).map(|api| (provider, api))
                })
                .is_some_and(|(provider, api)| {
                    apis.contains(&api)
                        && model_route::resolve_for_model_api(
                            &providers,
                            &provider.id,
                            api,
                            &candidate.model_id,
                        )
                        .is_ok()
                })
        })
        .cloned()
        .collect();
    // 路由组只在每个可落选成员都能通过当前配方时公开；不能把首成员当整组。
    if let Ok(routes) = model_routing::candidates(conn, &real) {
        for route in routes {
            let Ok(group_id) = model_routing::parse_model_id(&route.model_id, &route.protocol)
            else {
                continue;
            };
            let Ok(config) = model_routing::config_for(conn) else {
                continue;
            };
            let Some(group) = config.find_group(&group_id) else {
                continue;
            };
            let possible: Vec<_> = group
                .all_members()
                .into_iter()
                .filter_map(|member| {
                    real.iter().find(|candidate| {
                        candidate.provider_id == member.provider_id
                            && candidate.model_id == member.model_id
                            && candidate.protocol == route.protocol
                    })
                })
                .collect();
            if route_configuration_api(conn, &providers, &route.model_id, &route.protocol).is_ok()
                && !possible.is_empty()
                && possible.iter().all(|member| {
                    models.iter().any(|model| {
                        model.provider_id == member.provider_id
                            && model.model_id == member.model_id
                            && model.protocol == member.protocol
                    })
                })
            {
                models.push(route);
            }
        }
    }
    for candidate in &mut models {
        candidate.efforts = configured_efforts(id, &candidate.efforts);
        candidate.default_effort = candidate
            .default_effort
            .take()
            .filter(|effort| candidate.efforts.contains_key(effort));
    }
    Ok(models)
}

/// 只持有受检配置引用，明文密钥在子进程准备阶段读取，绝不序列化到设置或消息。
pub(crate) struct ProviderSelection {
    pub executor_id: String,
    pub provider_id: String,
    pub model_id: String,
    pub model_api: ModelApi,
    pub base_url: Option<String>,
    pub secret_ref: Option<String>,
    pub selected_effort: Option<String>,
    pub native_effort: Option<String>,
    pub efforts: EffortMap,
    pub context_window: Option<i64>,
    pub max_tokens: Option<i64>,
    pub native_provider_id: String,
    pub display_name: String,
    pub configuration_fingerprint: String,
    pub route_candidate: Option<ModelCandidate>,
}

pub(crate) fn resolve_provider_selection(
    conn: &Connection,
    id: &str,
    provider_id: &str,
    model_id: &str,
    effort: Option<&str>,
) -> Result<ProviderSelection, String> {
    let candidate = configuration_models(conn, id)?
        .into_iter()
        .find(|candidate| candidate.provider_id == provider_id && candidate.model_id == model_id)
        .ok_or("modelUnavailable：所选模型没有该执行器可用的协议、端点与密钥")?;
    let effort = effort.filter(|value| !value.is_empty());
    if effort.is_some_and(|effort| !candidate.efforts.contains_key(effort)) {
        return Err("effortUnavailable：所选模型未配置该思考等级".into());
    }
    let native_effort = effort.and_then(|effort| candidate.efforts.get(effort).cloned().flatten());
    if native_effort
        .as_ref()
        .is_some_and(|value| value.is_empty() || value.chars().any(char::is_control))
    {
        return Err("nativeEffortInvalid".into());
    }
    let route = provider_id == model_routing::ROUTE_PROVIDER_ID;
    let providers = providers::load_providers_inner(conn)?;
    let (api, base_url, secret_ref) = if route {
        model_routing::validate_selection(conn, model_id, &candidate.protocol, effort)?;
        let api = route_configuration_api(conn, &providers, model_id, &candidate.protocol)?;
        (api, None, None)
    } else {
        let provider = providers
            .iter()
            .find(|provider| provider.id == provider_id)
            .ok_or("providerMissing")?;
        let api = candidate_api(provider, &candidate.protocol).ok_or("modelApiUnavailable")?;
        let selected = model_route::resolve_for_model_api(&providers, provider_id, api, model_id)?;
        let secret_ref: Option<String> = conn
            .query_row(
                "SELECT secretRef FROM provider_key WHERE id=?1 AND providerId=?2",
                rusqlite::params![selected.key.id, provider_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| "secretRefLookupFailed")?
            .flatten();
        let secret_ref = secret_ref
            .filter(|value| !value.trim().is_empty())
            .ok_or("providerAuthenticationRequired：请重新保存所选供应商密钥")?;
        (
            api,
            Some(selected.endpoint.base_url.clone()),
            Some(secret_ref),
        )
    };
    let custom_headers = if route {
        BTreeMap::new()
    } else {
        providers
            .iter()
            .find(|p| p.id == provider_id)
            .map(|p| {
                crate::commands::dispatch::sanitize_provider_headers(p.headers_json.as_deref())
            })
            .unwrap_or_default()
    };
    let fingerprint_bytes = if custom_headers.is_empty() {
        serde_json::to_vec(&(
            id,
            provider_id,
            model_id,
            api,
            &base_url,
            &secret_ref,
            effort,
            &candidate.efforts,
            candidate.context_window,
            candidate.max_tokens,
        ))
    } else {
        serde_json::to_vec(&(
            id,
            provider_id,
            model_id,
            api,
            &base_url,
            &secret_ref,
            effort,
            &candidate.efforts,
            candidate.context_window,
            candidate.max_tokens,
            &custom_headers,
        ))
    }
    .map_err(|_| "configurationEncodingFailed")?;
    let configuration_fingerprint = digest(&fingerprint_bytes);
    Ok(ProviderSelection {
        executor_id: id.into(),
        provider_id: provider_id.into(),
        model_id: model_id.into(),
        model_api: api,
        base_url,
        secret_ref,
        selected_effort: effort.map(String::from),
        native_effort,
        efforts: candidate.efforts.clone(),
        context_window: candidate.context_window,
        max_tokens: candidate.max_tokens,
        native_provider_id: "nestcraft".into(),
        display_name: candidate.display_name.clone(),
        configuration_fingerprint,
        route_candidate: route.then_some(candidate),
    })
}

fn control_protocol(executor_id: &str) -> Result<ControlProtocol, String> {
    match executor_id {
        "mimo" | "dsh" | "kimi" => Ok(ControlProtocol::Acp),
        "zcode" => Err("executorRetired：ZCode 已从执行器目录移除".into()),
        _ => Err("unknownExternalExecutor：未知普通会话适配器".into()),
    }
}

/// 版本静态上限只是交集上限，不等于已通过真实发行版验证。
fn static_ceiling(executor_id: &str) -> Result<CapabilityLayer, String> {
    use Capability::*;
    const COMMON: &[Capability] = &[
        ModelSelection,
        EffortSelection,
        Approvals,
        NativeResume,
        Cancel,
    ];
    let (supported, unsupported): (&[Capability], &[Capability]) = match executor_id {
        "mimo" => (
            &[
                PermissionModes,
                Attachments,
                McpStdio,
                McpHttp,
                McpSse,
                ResumeReplay,
            ],
            &[Subagents],
        ),
        "kimi" => (
            &[
                PermissionModes,
                Questions,
                Attachments,
                McpStdio,
                McpHttp,
                McpSse,
                ResumeReplay,
            ],
            &[Subagents],
        ),
        "dsh" => (
            &[Attachments, McpStdio, McpHttp],
            &[
                PermissionModes,
                Questions,
                McpSse,
                ResumeReplay,
                ClientFilesystem,
                ClientTerminal,
                Subagents,
            ],
        ),
        _ => return Err("unknownExternalExecutor：未知普通会话适配器".into()),
    };
    let mut layer = CapabilityLayer {
        evidence_revision: "cr138-static-v1".into(),
        ..Default::default()
    };
    for feature in CAPABILITIES {
        let status = if COMMON.contains(&feature) || supported.contains(&feature) {
            Support::Supported
        } else if unsupported.contains(&feature) {
            Support::Unsupported
        } else {
            Support::Unverified
        };
        layer.features.insert(feature, status);
    }
    layer.model_apis = configuration_model_apis(executor_id)?;
    Ok(layer)
}

fn intersect_support(states: [Support; 3]) -> Support {
    if states.contains(&Support::Unsupported) {
        Support::Unsupported
    } else if states.contains(&Support::Unverified) {
        Support::Unverified
    } else {
        Support::Supported
    }
}

fn safe_permission(executor_id: &str, option: &PermissionOption) -> bool {
    let known = match executor_id {
        "mimo" => matches!(
            (option.id.as_str(), option.native_id.as_str()),
            ("build", "build")
                | ("plan", "plan")
                | ("default", "build")
                | ("agent", "build")
                | ("full", "build")
        ),
        "kimi" => matches!(
            (option.id.as_str(), option.native_id.as_str()),
            ("default", "default") | ("agent", "yolo") | ("full", "auto")
        ),
        "dsh" => matches!(
            (option.id.as_str(), option.native_id.as_str()),
            ("default", "workspace-write")
                | ("agent", "workspace-write-allow")
                | ("full", "danger-full-access")
        ),
        _ => false,
    };
    known && !option.name.trim().is_empty() && !option.description.trim().is_empty()
}

/// 所有有效项必须同时存在于受支持版本上限、实时握手和已实现宿主合同。
pub(crate) fn intersect_capabilities(
    stamp: InstanceStamp,
    handshake: &CapabilityLayer,
    host: &CapabilityLayer,
) -> Result<EffectiveCapabilities, String> {
    let ceiling = static_ceiling(&stamp.executor_id)?;
    if stamp.instance_id.is_empty()
        || stamp.entry_hash.is_empty()
        || stamp.version.is_empty()
        || stamp.configuration_fingerprint.is_empty()
        || stamp.account_fingerprint.is_empty()
    {
        return Err("invalidInstanceStamp：缺少实例、配置或账号来源".into());
    }
    let missing_evidence =
        handshake.evidence_revision.is_empty() || host.evidence_revision.is_empty();
    let features = CAPABILITIES
        .into_iter()
        .map(|feature| {
            let status = intersect_support([
                ceiling
                    .features
                    .get(&feature)
                    .copied()
                    .unwrap_or(Support::Unverified),
                handshake
                    .features
                    .get(&feature)
                    .copied()
                    .unwrap_or(Support::Unverified),
                host.features
                    .get(&feature)
                    .copied()
                    .unwrap_or(Support::Unverified),
            ]);
            (
                feature,
                if missing_evidence && status == Support::Supported {
                    Support::Unverified
                } else {
                    status
                },
            )
        })
        .collect::<BTreeMap<_, _>>();
    let model_apis = if features.get(&Capability::ModelSelection) == Some(&Support::Supported) {
        ceiling
            .model_apis
            .intersection(&handshake.model_apis)
            .copied()
            .filter(|api| host.model_apis.contains(api))
            .collect()
    } else {
        BTreeSet::new()
    };
    let mut seen = BTreeSet::new();
    let permissions = if features.get(&Capability::PermissionModes) == Some(&Support::Supported) {
        handshake
            .permissions
            .iter()
            .filter(|option| {
                safe_permission(&stamp.executor_id, option)
                    && host
                        .permissions
                        .iter()
                        .any(|host_option| host_option == *option)
                    && seen.insert(option.id.clone())
            })
            .cloned()
            .collect()
    } else {
        Vec::new()
    };
    let evidence_revision = digest(
        &serde_json::to_vec(&(&ceiling, handshake, host))
            .map_err(|_| "capabilityEncodingFailed")?,
    );
    Ok(EffectiveCapabilities {
        schema_version: CAPABILITY_SCHEMA_VERSION,
        control_protocol: control_protocol(&stamp.executor_id)?,
        stamp,
        evidence_revision,
        features,
        model_apis,
        permissions,
    })
}

/// 受检实例版本必须同时通过目录和会话驱动的正式发行门禁。
pub(crate) fn ensure_external_chat_release(
    conn: &Connection,
    executor_id: &str,
) -> Result<(), String> {
    if !is_external_executor(executor_id) {
        return Err("unknownExternalExecutor".into());
    }
    sdk::ensure_executor_surface(executor_id, sdk::ExecutorSurface::OrdinaryChat)?;
    let readiness = sdk::executor_readiness(conn, executor_id)?;
    if !readiness.enabled || readiness.install != "detected" {
        return Err("executorNotReady：执行器未启用或入口未检测通过，输入已保留".into());
    }
    if readiness.adapter != "verified" {
        return Err(
            "adapterUnverified：该执行器尚未通过真实发行版与普通会话验证，输入已保留".into(),
        );
    }
    let instance = readiness.instance.ok_or("executorNotInstalled")?;
    if !super::external_chat::driver::supports_release(executor_id, &instance.version) {
        return Err(
            "adapterReleaseUnavailable：当前版本没有已签发的执行器运行合同，输入已保留".into(),
        );
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CapabilityProjection {
    pub schema_version: u32,
    pub executor_id: String,
    pub control_protocol: ControlProtocol,
    pub available_for_chat: bool,
    pub reason_codes: Vec<String>,
    pub features: BTreeMap<Capability, Support>,
    pub model_apis: BTreeSet<ModelApi>,
    pub permissions: Vec<PermissionOption>,
    /// 表单可保存的配方；它们不声明已认证、已握手或可用于会话。
    pub configuration_model_apis: BTreeSet<ModelApi>,
    pub configuration_permissions: Vec<PermissionOption>,
    pub configuration_models: Vec<ModelCandidate>,
}

/// 设置/会话共用的只读投影。尚无真实握手时不从静态源码或缓存制造可选能力。
#[tauri::command]
pub fn executor_capability_snapshot(executor_id: String) -> Result<CapabilityProjection, String> {
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    capability_projection(conn, &executor_id)
}

pub(crate) fn capability_projection(
    conn: &Connection,
    executor_id: &str,
) -> Result<CapabilityProjection, String> {
    let ceiling = static_ceiling(executor_id)?;
    let readiness = sdk::executor_readiness(conn, executor_id)?;
    let released = ensure_external_chat_release(conn, executor_id).is_ok();
    let mut reasons = readiness.reason_codes;
    if readiness.adapter != "verified"
        && !reasons.iter().any(|reason| reason == "adapterUnverified")
    {
        reasons.push("adapterUnverified".into());
    }
    Ok(CapabilityProjection {
        schema_version: CAPABILITY_SCHEMA_VERSION,
        executor_id: executor_id.into(),
        control_protocol: control_protocol(executor_id)?,
        available_for_chat: released,
        reason_codes: reasons,
        features: ceiling
            .features
            .into_iter()
            .map(|(feature, value)| {
                (
                    feature,
                    if value == Support::Unsupported {
                        value
                    } else {
                        Support::Unverified
                    },
                )
            })
            .collect(),
        model_apis: BTreeSet::new(),
        permissions: Vec::new(),
        configuration_model_apis: configuration_model_apis(executor_id)?,
        configuration_permissions: configuration_permissions(executor_id)?,
        configuration_models: configuration_models(conn, executor_id)?,
    })
}

/// 原生模型 ID 与平台模型引用显式绑定；不能按名称推断或把展示名当 wire ID。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ModelMapping {
    pub provider_id: String,
    pub model_ref: String,
    pub native_provider_id: String,
    pub native_model_id: String,
    pub model_api: ModelApi,
    pub native_efforts: EffortMap,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ResolvedModel {
    pub provider_id: String,
    pub model_ref: String,
    pub native_provider_id: String,
    pub native_model_id: String,
    pub model_api: ModelApi,
    pub endpoint_id: Option<String>,
    pub secret_ref: Option<String>,
    pub selected_effort: Option<String>,
    pub native_effort: Option<String>,
    pub configuration_fingerprint: String,
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn exact_provider_route<'a>(
    providers: &'a [Provider],
    mapping: &ModelMapping,
) -> Result<
    (
        &'a Provider,
        &'a crate::models::ProviderEndpoint,
        &'a crate::models::ProviderKey,
    ),
    String,
> {
    // 同源资格同时复核端点、模态、启用状态、模型范围和精确 API 请求格式。
    let route = model_route::resolve_for_model_api(
        providers,
        &mapping.provider_id,
        mapping.model_api,
        &mapping.model_ref,
    )?;
    let provider = providers
        .iter()
        .find(|provider| provider.id == mapping.provider_id)
        .ok_or("providerMissing")?;
    Ok((provider, route.endpoint, route.key))
}

fn resolve_model(
    conn: &Connection,
    capabilities: &EffectiveCapabilities,
    mapping: &ModelMapping,
    selected_effort: Option<&str>,
) -> Result<ResolvedModel, String> {
    capabilities.require(Capability::ModelSelection)?;
    if !capabilities.model_apis.contains(&mapping.model_api) {
        return Err("modelApiUnavailable：执行器未验证所选 API 请求格式".into());
    }
    if [&mapping.native_provider_id, &mapping.native_model_id]
        .into_iter()
        .any(|value| {
            value.trim().is_empty() || value.trim() != value || value.contains(['\r', '\n', '\0'])
        })
    {
        return Err("unmappedNativeModel：没有有效的原生模型映射".into());
    }
    let all = providers::load_providers_inner(conn)?;
    let (endpoint_id, secret_ref, efforts, configuration) =
        if mapping.provider_id == model_routing::ROUTE_PROVIDER_ID {
            let candidate = model_routing::validate_selection(
                conn,
                &mapping.model_ref,
                mapping.model_api.protocol(),
                selected_effort,
            )?;
            let group_id =
                model_routing::parse_model_id(&mapping.model_ref, mapping.model_api.protocol())?;
            let group = model_routing::config_for(conn)?
                .find_group(&group_id)
                .ok_or("routeGroupMissing")?;
            let mut compatible = Vec::new();
            for member in &group.all_members() {
                let member_mapping = ModelMapping {
                    provider_id: member.provider_id.clone(),
                    model_ref: member.model_id.clone(),
                    ..mapping.clone()
                };
                if let Ok((provider, endpoint, key)) = exact_provider_route(&all, &member_mapping) {
                    let model = provider
                        .models
                        .iter()
                        .find(|model| model.model_id == member.model_id)
                        .ok_or("modelMissing")?;
                    if selected_effort.is_some_and(|effort| !model.efforts.contains_key(effort)) {
                        continue;
                    }
                    compatible.push((provider, endpoint, key, model));
                }
            }
            if compatible.is_empty() {
                return Err("routeModelApiMismatch：路由组没有可用的精确 API 请求格式成员".into());
            }
            (
                None,
                None,
                candidate.efforts,
                serde_json::to_vec(&(&group, compatible)).map_err(|_| "modelEncodingFailed")?,
            )
        } else {
            let (provider, endpoint, key) = exact_provider_route(&all, mapping)?;
            let model = provider
                .models
                .iter()
                .find(|model| model.model_id == mapping.model_ref)
                .ok_or("modelMissing")?;
            let secret_ref: Option<String> = conn
                .query_row(
                    "SELECT secretRef FROM provider_key WHERE id=?1 AND providerId=?2",
                    rusqlite::params![key.id, provider.id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|_| "secretRefLookupFailed")?
                .flatten();
            let secret_ref = secret_ref
                .filter(|reference| !reference.trim().is_empty())
                .ok_or("providerAuthenticationRequired：供应商密钥引用缺失")?;
            (
                Some(endpoint.id.clone()),
                Some(secret_ref),
                model.efforts.clone(),
                serde_json::to_vec(&(provider, endpoint, key, model))
                    .map_err(|_| "modelEncodingFailed")?,
            )
        };
    let selected_effort = selected_effort.filter(|effort| !effort.is_empty());
    let native_effort = if let Some(effort) = selected_effort {
        capabilities.require(Capability::EffortSelection)?;
        if !efforts.contains_key(effort) {
            return Err("effortUnavailable：当前平台模型不支持所选思考档位".into());
        }
        mapping
            .native_efforts
            .get(effort)
            .ok_or("nativeEffortUnavailable：原生模型未声明所选思考档位")?
            .clone()
    } else {
        None
    };
    if native_effort
        .as_deref()
        .is_some_and(|value| value.trim().is_empty() || value.contains(['\r', '\n', '\0']))
    {
        return Err("nativeEffortInvalid".into());
    }
    // secretRef 也进入配置指纹；明文凭据不读、不缓存、不序列化到快照。
    let configuration_fingerprint = digest(
        &serde_json::to_vec(&(configuration, &secret_ref, mapping))
            .map_err(|_| "modelEncodingFailed")?,
    );
    Ok(ResolvedModel {
        provider_id: mapping.provider_id.clone(),
        model_ref: mapping.model_ref.clone(),
        native_provider_id: mapping.native_provider_id.clone(),
        native_model_id: mapping.native_model_id.clone(),
        model_api: mapping.model_api,
        endpoint_id,
        secret_ref,
        selected_effort: selected_effort.map(str::to_string),
        native_effort,
        configuration_fingerprint,
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct LaunchScope {
    pub session_id: String,
    pub turn_id: String,
    pub attempt_id: String,
    pub generation: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct LaunchSnapshot {
    pub scope: LaunchScope,
    pub schema_version: u32,
    pub stamp: InstanceStamp,
    pub capability_revision: String,
    pub model: ResolvedModel,
    pub permission_id: Option<String>,
    pub native_permission_id: Option<String>,
    pub requested_features: BTreeSet<Capability>,
}

/// 当前配置与认证主体指纹须从本轮准备和探针读取，不能复制上一次快照。
pub(crate) fn prepare_external_launch(
    conn: &Connection,
    capabilities: &EffectiveCapabilities,
    mapping: &ModelMapping,
    scope: LaunchScope,
    selected_effort: Option<&str>,
    permission_id: Option<&str>,
    requested_features: BTreeSet<Capability>,
    current_configuration_fingerprint: &str,
    current_account_fingerprint: &str,
) -> Result<LaunchSnapshot, String> {
    ensure_external_chat_release(conn, &capabilities.stamp.executor_id)?;
    let current = InstanceStamp::current(
        conn,
        &capabilities.stamp.executor_id,
        current_configuration_fingerprint,
        current_account_fingerprint,
    )?;
    if current != capabilities.stamp {
        return Err("capabilityStale：实例或配置已经变化，请重新检测".into());
    }
    build_launch(
        conn,
        capabilities,
        mapping,
        scope,
        selected_effort,
        permission_id,
        requested_features,
    )
}

fn build_launch(
    conn: &Connection,
    capabilities: &EffectiveCapabilities,
    mapping: &ModelMapping,
    scope: LaunchScope,
    selected_effort: Option<&str>,
    permission_id: Option<&str>,
    requested_features: BTreeSet<Capability>,
) -> Result<LaunchSnapshot, String> {
    if capabilities.schema_version != CAPABILITY_SCHEMA_VERSION {
        return Err("unsupportedCapabilitySchema".into());
    }
    if [&scope.session_id, &scope.turn_id, &scope.attempt_id]
        .iter()
        .any(|id| id.trim().is_empty())
    {
        return Err("invalidLaunchScope：缺少当前会话、轮次或尝试身份".into());
    }
    capabilities.require(Capability::Approvals)?;
    capabilities.require(Capability::Cancel)?;
    for feature in &requested_features {
        capabilities.require(*feature)?;
    }
    let permission_id = permission_id.filter(|permission| !permission.is_empty());
    let native_permission_id = match permission_id {
        Some(id) => {
            capabilities.require(Capability::PermissionModes)?;
            Some(
                capabilities
                    .permissions
                    .iter()
                    .find(|option| {
                        option.id == id && safe_permission(&capabilities.stamp.executor_id, option)
                    })
                    .ok_or("permissionUnavailable：未知或未验证的权限档位")?
                    .native_id
                    .clone(),
            )
        }
        None if capabilities.stamp.executor_id != "dsh"
            || capabilities.features.get(&Capability::PermissionModes)
                != Some(&Support::Unsupported) =>
        {
            return Err("permissionRequired：请选择经过验证的权限档位".into())
        }
        None => None,
    };
    let model = resolve_model(conn, capabilities, mapping, selected_effort)?;
    Ok(LaunchSnapshot {
        scope,
        schema_version: CAPABILITY_SCHEMA_VERSION,
        stamp: capabilities.stamp.clone(),
        capability_revision: capabilities.evidence_revision.clone(),
        model,
        permission_id: permission_id.map(str::to_string),
        native_permission_id,
        requested_features,
    })
}

/// 这是适配器收到的实时确认，不得由配置缓存或请求成功的 ACK 合成。
#[derive(Debug, Clone, Default)]
pub(crate) struct NativeConfigurationAck {
    pub scope: Option<LaunchScope>,
    pub confirmed: bool,
    pub transport_ready: bool,
    pub provider_authenticated: bool,
    pub account_fingerprint: String,
    pub configuration_fingerprint: String,
    pub native_provider_id: String,
    pub native_model_id: String,
    pub native_effort: Option<String>,
    pub native_permission_id: Option<String>,
}

impl LaunchSnapshot {
    /// prompt 写出前重新准备 current，并核对目标实际采用值。拒绝/回退不发 prompt。
    pub(crate) fn confirm_before_prompt(
        &self,
        current: &Self,
        ack: &NativeConfigurationAck,
    ) -> Result<(), String> {
        if self.schema_version != CAPABILITY_SCHEMA_VERSION || self != current {
            return Err("launchSnapshotStale：模型、账号、配置或实例已经变化，发送已拒绝".into());
        }
        if ack.scope.as_ref() != Some(&self.scope)
            || !ack.confirmed
            || !ack.transport_ready
            || !ack.provider_authenticated
            || ack.account_fingerprint != self.stamp.account_fingerprint
            || ack.configuration_fingerprint != self.model.configuration_fingerprint
            || ack.native_provider_id != self.model.native_provider_id
            || ack.native_model_id != self.model.native_model_id
            || ack.native_effort != self.model.native_effort
            || ack.native_permission_id != self.native_permission_id
        {
            return Err(
                "nativeConfigurationRejected：目标未确认所选模型、思考、认证或权限，发送已拒绝"
                    .into(),
            );
        }
        Ok(())
    }
}

fn cache_key(executor_id: &str) -> String {
    format!("executor.capability.{executor_id}.v1")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CapabilityHint {
    schema_version: u32,
    stamp: InstanceStamp,
    evidence_revision: String,
    checked_at: i64,
    pub features: BTreeMap<Capability, Support>,
}

/// 缓存只含可失效的提示，返回类型无法用于发送。它不包含原生选项或认证结果。
pub(crate) fn save_capability_hint(
    conn: &Connection,
    capabilities: &EffectiveCapabilities,
) -> Result<(), String> {
    if capabilities.schema_version != CAPABILITY_SCHEMA_VERSION {
        return Err("unsupportedCapabilitySchema".into());
    }
    control_protocol(&capabilities.stamp.executor_id)?;
    let checked_at = crate::models::now_ms();
    let hint = CapabilityHint {
        schema_version: CAPABILITY_SCHEMA_VERSION,
        stamp: capabilities.stamp.clone(),
        evidence_revision: capabilities.evidence_revision.clone(),
        checked_at,
        features: capabilities.features.clone(),
    };
    let value = serde_json::to_string(&hint).map_err(|_| "capabilityEncodingFailed")?;
    conn.execute("INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('executor-capability',?1,?2,?3) ON CONFLICT(scope,key) DO UPDATE SET value=excluded.value,updatedAt=excluded.updatedAt",
        rusqlite::params![cache_key(&hint.stamp.executor_id), value, checked_at]).map_err(|_| "capabilityCacheWriteFailed")?;
    Ok(())
}

pub(crate) fn load_capability_hint(
    conn: &Connection,
    stamp: &InstanceStamp,
) -> Result<Option<CapabilityHint>, String> {
    control_protocol(&stamp.executor_id)?;
    let value: Option<String> = conn
        .query_row(
            "SELECT value FROM setting_default WHERE scope='executor-capability' AND key=?1",
            [cache_key(&stamp.executor_id)],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| "capabilityCacheReadFailed")?
        .flatten();
    let Some(hint) = value.and_then(|value| serde_json::from_str::<CapabilityHint>(&value).ok())
    else {
        return Ok(None);
    };
    Ok((hint.schema_version == CAPABILITY_SCHEMA_VERSION && hint.stamp == *stamp).then_some(hint))
}

#[cfg(test)]
#[path = "executor_capabilities_tests.rs"]
mod tests;

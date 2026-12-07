//! CR-139 / FEAT-014：新增普通会话执行器的能力、模型和启动配置合同。
//!
//! 此模块不替换原三 CLI 的通用资格，也不启动进程或读取明文凭据。目录是
//! 实例事实来源，供应商/模型服务是模型事实来源。当前新增适配器没有发行版
//! 验证证据，生产发布门禁始终关闭；协议夹具不能将其打开。

use crate::commands::{model_route, model_routing, providers, sdk};
use crate::models::{EffortMap, Provider};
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
    ZcodeAppServer,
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

fn control_protocol(executor_id: &str) -> Result<ControlProtocol, String> {
    match executor_id {
        "mimo" | "dsh" => Ok(ControlProtocol::Acp),
        "zcode" => Ok(ControlProtocol::ZcodeAppServer),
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
        "zcode" => (&[PermissionModes, Questions, McpStdio], &[Subagents]),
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
    layer.model_apis.extend([
        ModelApi::OpenaiChatCompletions,
        ModelApi::OpenaiResponses,
        ModelApi::AnthropicMessages,
    ]);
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
        "mimo" | "zcode" => matches!(
            (option.id.as_str(), option.native_id.as_str()),
            ("build", "build") | ("plan", "plan")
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

/// 当前目录没有新适配器的已验证发行范围，任何旧设置或合成夹具都不能绕开它。
pub(crate) fn ensure_external_chat_release(
    conn: &Connection,
    executor_id: &str,
) -> Result<(), String> {
    if !is_external_executor(executor_id) {
        return Err("unknownExternalExecutor".into());
    }
    sdk::ensure_executor_surface(executor_id, sdk::ExecutorSurface::OrdinaryChat)?;
    let descriptor = sdk::executor_descriptor(executor_id).ok_or("unknownExternalExecutor")?;
    let readiness = sdk::executor_readiness(conn, executor_id)?;
    if !readiness.enabled || readiness.install != "detected" {
        return Err("executorNotReady：执行器未启用或入口未检测通过，输入已保留".into());
    }
    if descriptor.tested_version_ranges.is_empty() || readiness.adapter != "verified" {
        return Err(
            "adapterUnverified：该执行器尚未通过真实发行版与普通会话验证，输入已保留".into(),
        );
    }
    // 此分支须由完成真实 adapter/权限/停止/恢复验证的后续版本替换；非空范围
    // 不自动意味着当前精确入口已放行。保持失败关闭，避免登记一条范围即开放。
    Err("adapterReleaseUnavailable：当前版本没有已签发的执行器运行合同，输入已保留".into())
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
    let mut reasons = readiness.reason_codes;
    if !reasons.iter().any(|reason| reason == "adapterUnverified") {
        reasons.push("adapterUnverified".into());
    }
    Ok(CapabilityProjection {
        schema_version: CAPABILITY_SCHEMA_VERSION,
        executor_id: executor_id.into(),
        control_protocol: control_protocol(executor_id)?,
        available_for_chat: false,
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
                .groups
                .into_iter()
                .find(|group| group.id == group_id)
                .ok_or("routeGroupMissing")?;
            let mut compatible = Vec::new();
            for member in &group.members {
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

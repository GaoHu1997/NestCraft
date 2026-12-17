//! CR-068 J06：会话候选与派发共用的「有效协议」资格解析。
//!
//! 规则唯一来源：
//! - CLI 决定有效协议：claude → anthropic，codex/grok → openai；
//! - 供应商默认协议只代表默认偏好，不覆盖另一协议端点；
//! - 密钥协议为空时通用；显式 Chat/Responses → openai，Anthropic → anthropic；
//! - 端点必须启用、协议匹配且地址非空；
//! - 密钥必须启用、协议匹配，且 modelsJson 为空/未限定或包含该模型；
//! - 模型必须属于该供应商、支持文本且不是生图模型。
//!
//! 本模块不读取密钥文件，只做配置层资格判断。调用方仅在解析成功后读取 secretRef。

use crate::models::{ModelCandidate, ModelConfig, Provider, ProviderEndpoint, ProviderKey};

/// 新增普通会话适配器要求验证请求格式，原有路由仍按协议族解析。
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, serde::Serialize, serde::Deserialize,
)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum ModelApi {
    OpenaiChatCompletions,
    OpenaiResponses,
    AnthropicMessages,
}

impl ModelApi {
    pub(crate) fn protocol(self) -> &'static str {
        match self {
            Self::OpenaiChatCompletions | Self::OpenaiResponses => "openai",
            Self::AnthropicMessages => "anthropic",
        }
    }

    fn accepts_key(self, protocol: &str) -> bool {
        protocol.is_empty()
            || matches!(
                (self, protocol),
                (Self::OpenaiChatCompletions, "Chat")
                    | (Self::OpenaiResponses, "Responses")
                    | (Self::AnthropicMessages, "Anthropic")
            )
    }

    fn accepts_provider(self, provider: &Provider) -> bool {
        match self {
            Self::OpenaiChatCompletions => provider.api_mode == "Chat",
            Self::OpenaiResponses => provider.api_mode == "Responses",
            // 已配置的 Anthropic 端点可独立使用。
            Self::AnthropicMessages => true,
        }
    }
}

#[derive(Debug)]
pub(crate) struct ResolvedRoute<'a> {
    pub protocol: &'static str,
    pub endpoint: &'a ProviderEndpoint,
    pub key: &'a ProviderKey,
}

/// CLI 自身可执行的协议。未知 CLI 不做协议猜测。
pub(crate) fn cli_protocol(cli_id: &str) -> Result<&'static str, String> {
    match cli_id {
        "claude" => Ok("anthropic"),
        "codex" | "grok" => Ok("openai"),
        other => Err(format!("未知 CLI：{}", other)),
    }
}

/// CR-122：空协议密钥通用；只有显式协议才限制用途，未知值不猜测。
pub(crate) fn key_supports_protocol(key_protocol: &str, requested_protocol: &str) -> bool {
    match key_protocol {
        "" => matches!(requested_protocol, "openai" | "anthropic"),
        "Chat" | "Responses" => requested_protocol == "openai",
        "Anthropic" => requested_protocol == "anthropic",
        _ => false,
    }
}

/// modelsJson 为空/未限定表示全部模型；非空必须精确包含远端模型 ID。
fn key_allows_model(key: &ProviderKey, model_id: &str) -> bool {
    key.models.is_empty() || key.models.iter().any(|m| m == model_id)
}

fn endpoint_for_protocol<'a>(
    provider: &'a Provider,
    protocol: &str,
) -> Option<&'a ProviderEndpoint> {
    provider.endpoints.iter().find(|endpoint| {
        endpoint.enabled && endpoint.protocol == protocol && !endpoint.base_url.trim().is_empty()
    })
}

fn key_for_protocol<'a>(
    provider: &'a Provider,
    protocol: &str,
    model_id: &str,
) -> Option<&'a ProviderKey> {
    provider.keys.iter().find(|key| {
        key.enabled
            && key_supports_protocol(&key.protocol, protocol)
            && key_allows_model(key, model_id)
    })
}

fn endpoint_diagnostic(provider: &Provider, protocol: &str, cli: &str) -> String {
    let matching: Vec<_> = provider
        .endpoints
        .iter()
        .filter(|e| e.protocol == protocol)
        .collect();
    let reason = if matching.is_empty() {
        "未配置"
    } else if matching.iter().all(|e| !e.enabled) {
        "已配置但全部停用"
    } else {
        "已启用但地址为空"
    };
    format!(
        "供应商「{}」的 {} 端点{}；CLI「{}」需要该协议",
        provider.name, protocol, reason, cli
    )
}

fn key_diagnostic(provider: &Provider, protocol: &str, cli: &str, model: &str) -> String {
    let matching: Vec<_> = provider
        .keys
        .iter()
        .filter(|k| key_supports_protocol(&k.protocol, protocol))
        .collect();
    let reason = if provider.keys.is_empty() {
        "尚未配置密钥".to_string()
    } else if matching.is_empty() {
        format!(
            "已配置密钥的显式协议不支持 {} 或协议值无效；没有通用或匹配协议密钥",
            protocol
        )
    } else if matching.iter().all(|k| !k.enabled) {
        format!("可用于 {} 的通用或匹配协议密钥全部停用", protocol)
    } else {
        format!("可用于 {} 的启用密钥模型范围不覆盖「{}」", protocol, model)
    };
    format!("供应商「{}」的 {} 端点已启用；CLI「{}」无法使用模型「{}」：{}。请检查密钥的协议限制、启用状态与模型范围", provider.name, protocol, cli, model, reason)
}

fn candidate_protocol_order(provider_protocol: &str) -> [&'static str; 2] {
    match provider_protocol {
        "anthropic" => ["anthropic", "openai"],
        _ => ["openai", "anthropic"],
    }
}

/// 某模型在供应商配置下可用的协议；每个协议都要求端点与密钥同时合格。
pub(crate) fn candidate_protocols(provider: &Provider, model: &ModelConfig) -> Vec<&'static str> {
    if provider.disabled || !model.text || model.image_gen {
        return Vec::new();
    }
    candidate_protocol_order(&provider.protocol)
        .into_iter()
        .filter(|protocol| {
            endpoint_for_protocol(provider, protocol).is_some()
                && key_for_protocol(provider, protocol, &model.model_id).is_some()
        })
        .collect()
}

/// 候选清单：同一供应商模型可分别在兼容协议下各出一条候选。
pub(crate) fn model_candidates_from(providers: &[Provider]) -> Vec<ModelCandidate> {
    let mut candidates = Vec::new();
    for provider in providers.iter().filter(|provider| !provider.disabled) {
        for model in provider
            .models
            .iter()
            .filter(|model| model.text && !model.image_gen)
        {
            for protocol in candidate_protocols(provider, model) {
                candidates.push(ModelCandidate {
                    context_window: model.context_window,
                    default_effort: model.default_effort.clone(),
                    display_name: model.display_name.clone(),
                    efforts: model.efforts.clone(),
                    model_id: model.model_id.clone(),
                    max_tokens: model.max_tokens,
                    model_row_id: model.id.clone(),
                    provider_id: provider.id.clone(),
                    provider_name: provider.name.clone(),
                    protocol: protocol.to_string(),
                    vision: model.vision,
                });
            }
        }
    }
    candidates
}

/// 派发资格：按 CLI 有效协议解析唯一的端点与密钥。
///
/// `model_id` 是模型表中的远端模型 ID（会话/候选保存的 `modelId`），不是 `model.id` 行 ID。
pub(crate) fn resolve_for_cli<'a>(
    providers: &'a [Provider],
    provider_id: &str,
    cli_id: &str,
    model_id: &str,
) -> Result<ResolvedRoute<'a>, String> {
    resolve_route(
        providers,
        provider_id,
        "",
        model_id,
        None,
        Some(cli_id),
        None,
    )
}

/// Shared eligibility for an explicit protocol and (optionally) exact endpoint.
/// Does not resolve CLI, MCP, secrets, sessions or dispatch configuration.
pub(crate) fn resolve_for_protocol<'a>(
    providers: &'a [Provider],
    provider_id: &str,
    protocol: &str,
    model_id: &str,
    endpoint_id: Option<&str>,
) -> Result<ResolvedRoute<'a>, String> {
    resolve_route(
        providers,
        provider_id,
        protocol,
        model_id,
        endpoint_id,
        None,
        None,
    )
}

/// 新普通会话专用。保留旧协议族解析行为，同时区分 Chat 和 Responses。
pub(crate) fn resolve_for_model_api<'a>(
    providers: &'a [Provider],
    provider_id: &str,
    api: ModelApi,
    model_id: &str,
) -> Result<ResolvedRoute<'a>, String> {
    resolve_route(
        providers,
        provider_id,
        api.protocol(),
        model_id,
        None,
        None,
        Some(api),
    )
}

fn resolve_route<'a>(
    providers: &'a [Provider],
    provider_id: &str,
    protocol: &str,
    model_id: &str,
    endpoint_id: Option<&str>,
    cli_id: Option<&str>,
    api: Option<ModelApi>,
) -> Result<ResolvedRoute<'a>, String> {
    let provider = providers
        .iter()
        .find(|provider| provider.id == provider_id)
        .ok_or_else(|| "会话绑定的供应商不存在（可能已被删除），请改选或修复设置".to_string())?;
    if provider.disabled {
        return Err(format!("供应商「{}」已停用，请启用或改选", provider.name));
    }

    let protocol = if let Some(cli) = cli_id {
        cli_protocol(cli)?
    } else {
        match protocol {
            "openai" => "openai",
            "anthropic" => "anthropic",
            _ => return Err("不支持的模型协议".into()),
        }
    };
    if api.is_some_and(|api| !api.accepts_provider(provider)) {
        return Err("modelApiMismatch：供应商请求格式与执行器配置不兼容".into());
    }
    let model_id = model_id.trim();
    if model_id.is_empty() {
        return Err("会话未选择模型，无法解析供应商调用资格；请先选择模型".into());
    }
    let model = provider
        .models
        .iter()
        .find(|model| model.model_id == model_id)
        .ok_or_else(|| {
            format!(
                "模型「{}」不属于供应商「{}」，请改选模型或修复设置",
                model_id, provider.name
            )
        })?;
    if !model.text {
        return Err(format!(
            "模型「{}」不支持文本对话，不能用于 CLI 派发",
            model_id
        ));
    }
    if model.image_gen {
        return Err(format!("模型「{}」是生图模型，不能用于 CLI 对话", model_id));
    }

    let endpoint = match endpoint_id {
        Some(id) => provider.endpoints.iter().find(|endpoint| {
            endpoint.id == id
                && endpoint.enabled
                && endpoint.protocol == protocol
                && !endpoint.base_url.trim().is_empty()
        }),
        None => endpoint_for_protocol(provider, protocol),
    }
    .ok_or_else(|| match cli_id {
        Some(cli) => endpoint_diagnostic(provider, protocol, cli),
        None => format!(
            "供应商「{}」没有启用且地址非空的 {} 端点",
            provider.name, protocol
        ),
    })?;
    let key = if let Some(api) = api {
        provider
            .keys
            .iter()
            .find(|key| {
                key.enabled && api.accepts_key(&key.protocol) && key_allows_model(key, model_id)
            })
            .ok_or("modelApiKeyMismatch：没有匹配该 API 请求格式与模型范围的密钥")?
    } else {
        key_for_protocol(provider, protocol, model_id).ok_or_else(|| match cli_id {
            Some(cli) => key_diagnostic(provider, protocol, cli, model_id),
            None => format!(
                "供应商「{}」没有启用的 {} 密钥覆盖模型「{}」，请补充密钥或调整协议/模型范围",
                provider.name, protocol, model_id
            ),
        })?
    };

    Ok(ResolvedRoute {
        protocol,
        endpoint,
        key,
    })
}

#[cfg(test)]
mod cr122_tests {
    use super::*;
    fn provider() -> Provider {
        serde_json::from_value(serde_json::json!({
            "id":"p","name":"合成供应商","protocol":"openai","disabled":false,
            "headersJson":null,"fingerprintJson":null,"keys":[{"id":"k","alias":null,"masked":"placeholder","enabled":true,"protocol":"","models":[]}],
            "endpoints":[{"id":"e","enabled":true,"protocol":"anthropic","baseUrl":"https://example.invalid"}],
            "models":[{"id":"r","providerId":"p","modelId":"m","displayName":"m","text":true,"vision":false,"imageGen":false,"efforts":{},"defaultEffort":null,"contextWindow":10000,"maxTokens":1000}]
        })).unwrap()
    }
    #[test]
    fn universal_key_serves_both_protocols_without_duplicating_credentials() {
        for default in ["openai", "anthropic"] {
            let mut p = provider();
            p.protocol = default.into();
            p.endpoints.push(ProviderEndpoint {
                id: "eo".into(),
                enabled: true,
                protocol: "openai".into(),
                base_url: "https://example.invalid/v1".into(),
            });
            let providers = [p];
            let rows = model_candidates_from(&providers);
            assert_eq!(rows.len(), 2);
            assert_eq!(rows[0].protocol, default, "供应商默认仅决定候选顺序");
            for (cli, protocol) in [
                ("claude", "anthropic"),
                ("codex", "openai"),
                ("grok", "openai"),
            ] {
                let route = resolve_for_cli(&providers, "p", cli, "m").unwrap();
                assert_eq!(route.protocol, protocol);
                assert_eq!(route.endpoint.protocol, protocol);
                assert_eq!(route.key.id, "k");
                assert!(route.key.protocol.is_empty());
            }
            assert_eq!(providers[0].keys.len(), 1);
        }
    }

    #[test]
    fn explicit_protocol_and_unknown_values_keep_their_limits() {
        for (key, openai, anthropic) in [
            ("", true, true),
            ("Chat", true, false),
            ("Responses", true, false),
            ("Anthropic", false, true),
            ("OpenAI", false, false),
        ] {
            assert_eq!(key_supports_protocol(key, "openai"), openai);
            assert_eq!(key_supports_protocol(key, "anthropic"), anthropic);
            assert!(!key_supports_protocol(key, "unknown"));
        }
    }

    #[test]
    fn distinguishes_explicit_key_limits_disabled_scope_and_endpoint() {
        let mut p = provider();
        let error = |p: &Provider| {
            resolve_for_cli(std::slice::from_ref(p), "p", "claude", "m").unwrap_err()
        };
        assert!(resolve_for_cli(std::slice::from_ref(&p), "p", "claude", "m").is_ok());
        for protocol in ["Chat", "Responses", "unknown"] {
            p.keys[0].protocol = protocol.into();
            assert!(error(&p).contains("端点已启用") && error(&p).contains("显式协议"));
            assert!(!error(&p).contains("继承"));
        }
        p.keys[0].protocol.clear();
        p.keys[0].enabled = false;
        assert!(error(&p).contains("密钥全部停用"));
        p.keys[0].enabled = true;
        p.keys[0].models = vec!["other".into()];
        assert!(error(&p).contains("模型范围不覆盖"));
        p.keys[0].models.clear();
        assert!(resolve_for_cli(&[p.clone()], "p", "claude", "m").is_ok());
        p.endpoints[0].enabled = false;
        assert!(error(&p).contains("端点已配置但全部停用"));
        p.endpoints[0].enabled = true;
        p.endpoints[0].base_url.clear();
        assert!(error(&p).contains("端点已启用但地址为空"));
        p.endpoints.clear();
        assert!(error(&p).contains("端点未配置"));
    }
}

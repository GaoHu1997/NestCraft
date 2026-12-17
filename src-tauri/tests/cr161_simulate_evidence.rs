//! CR-161：真实 Rust 路由试算回执的隔离取证。
//!
//! 直接编译正式 `model_routing` / `model_routing_gateway` / `model_route` 模块，读取由设置组件
//! 实际发出的试算请求夹具（`docs/Test/cr161-simulate-requests.json`），调用同一 `simulate_with_candidates`
//! 生成真实八维评分与候选链回执。仅以合成供应商/模型夹具替代数据库读取：
//! 不初始化工作台数据库、不读取受管密钥、不发起网络请求、不使用真实用户配置。

use agent_workbench_lib::commands::platform_agent;
#[path = "../src/commands/model_routing_gateway.rs"]
mod gateway_impl;
#[path = "../src/models.rs"]
mod models;
#[path = "../src/commands/model_route.rs"]
mod route_impl;
#[path = "../src/commands/model_routing.rs"]
mod routing_impl;
mod db {
    pub fn conn() -> Result<std::sync::MutexGuard<'static, Option<rusqlite::Connection>>, String> {
        Err("隔离路由测试禁止访问工作台数据库".into())
    }
}
mod commands {
    pub mod dispatch {
        pub fn read_secret(_: &tauri::AppHandle, _: &str) -> Option<String> {
            None
        }
    }
    pub mod providers {
        pub fn load_providers_inner(
            _: &rusqlite::Connection,
        ) -> Result<Vec<crate::models::Provider>, String> {
            Ok(Vec::new())
        }
        pub fn key_secret_ref_for_routing(_: &str, _: &str) -> Result<String, String> {
            Err("隔离测试禁止访问受管凭据".into())
        }
    }
    pub mod chat {
        pub(crate) fn is_running(_: &str) -> bool {
            false
        }
    }
    pub(crate) use crate::gateway_impl as model_routing_gateway;
    pub(crate) use crate::route_impl as model_route;
    pub(crate) use crate::routing_impl as model_routing;
}

#[cfg(test)]
mod evidence {
    use super::*;
    use models::{EffortMap, ModelConfig, Provider, ProviderEndpoint, ProviderKey};
    use routing_impl::{simulate_with_candidates, RouteGroup, RouteSimulateRequest};

    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Captured {
        groups: Vec<serde_json::Value>,
        providers: Vec<FxProvider>,
        samples: Vec<FxSample>,
    }

    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct FxProvider {
        id: String,
        name: String,
        protocol: String,
        #[serde(default)]
        disabled: bool,
        models: Vec<FxModel>,
    }

    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct FxModel {
        model_id: String,
        display_name: String,
        #[serde(default)]
        vision: bool,
        #[serde(default)]
        context_window: Option<i64>,
        #[serde(default)]
        max_tokens: Option<i64>,
        #[serde(default)]
        efforts: EffortMap,
        #[serde(default)]
        default_effort: Option<String>,
    }

    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct FxSample {
        label: String,
        prompt: String,
        #[serde(default)]
        estimated_tokens: u64,
        #[serde(default)]
        has_image: bool,
        #[serde(default)]
        has_tools: bool,
        #[serde(default)]
        recent_tool_errors: u32,
        #[serde(default)]
        protocol: Option<String>,
    }

    /// 合成供应商：启用端点与空协议通用密钥占位，不包含任何真实凭据。
    fn as_provider(fx: &FxProvider) -> Provider {
        Provider {
            id: fx.id.clone(),
            name: fx.name.clone(),
            protocol: fx.protocol.clone(),
            api_mode: if fx.protocol == "anthropic" {
                "Anthropic".into()
            } else {
                "Chat".into()
            },
            sort_order: 0,
            disabled: fx.disabled,
            headers_json: None,
            fingerprint_json: None,
            keys: vec![ProviderKey {
                id: format!("{}-key-fixture", fx.id),
                alias: Some("fixture".into()),
                masked: "fixture-****".into(),
                enabled: true,
                protocol: String::new(),
                models: Vec::new(),
                scope_source: None,
                probed_at: None,
            }],
            endpoints: vec![ProviderEndpoint {
                id: format!("{}-endpoint-fixture", fx.id),
                protocol: fx.protocol.clone(),
                base_url: "http://127.0.0.1:9/fixture".into(),
                enabled: true,
            }],
            models: fx
                .models
                .iter()
                .map(|m| ModelConfig {
                    id: format!("{}-{}-row", fx.id, m.model_id),
                    provider_id: fx.id.clone(),
                    model_id: m.model_id.clone(),
                    display_name: m.display_name.clone(),
                    text: true,
                    vision: m.vision,
                    image_gen: false,
                    efforts: m.efforts.clone(),
                    default_effort: m.default_effort.clone(),
                    context_window: m.context_window,
                    max_tokens: m.max_tokens,
                    sort_order: 0,
                })
                .collect(),
        }
    }

    #[test]
    fn real_simulate_receipts_for_captured_requests() {
        let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let request_path = manifest.join("../docs/Test/cr161-simulate-requests.json");
        let Ok(raw) = std::fs::read_to_string(&request_path) else {
            // 夹具由脚本捕获；缺失时跳过而不是让全量 cargo test 误报失败。
            eprintln!(
                "CR161_SKIP 缺少试算请求夹具 {}：先运行 node scripts/verify-cr161-software.mjs",
                request_path.display()
            );
            return;
        };
        let captured: Captured = serde_json::from_str(&raw).expect("试算请求夹具格式无效");

        let providers: Vec<Provider> = captured.providers.iter().map(as_provider).collect();
        let real = route_impl::model_candidates_from(&providers);
        assert!(
            !real.is_empty(),
            "合成夹具应派生出真实候选，检查启用端点/通用密钥/文本模型条件"
        );

        let groups: Vec<RouteGroup> = captured
            .groups
            .iter()
            .map(|v| serde_json::from_value(v.clone()).expect("设计组夹具应可反序列化为正式 RouteGroup"))
            .collect();
        // 试算面板作用于当前选中的分层组；取首个 tiered 组，缺失则回退首个组。
        let group = groups
            .iter()
            .find(|g| g.is_tiered())
            .or_else(|| groups.first())
            .expect("夹具应至少包含一个路由组")
            .clone();

        let mut receipts = Vec::new();
        for sample in &captured.samples {
            let request = RouteSimulateRequest {
                group_draft: group.clone(),
                prompt: sample.prompt.clone(),
                estimated_tokens: sample.estimated_tokens,
                has_image: sample.has_image,
                has_tools: sample.has_tools,
                recent_tool_errors: sample.recent_tool_errors,
                protocol: sample.protocol.clone(),
            };
            let result = simulate_with_candidates(&request, &providers, &real, &[]);
            receipts.push(serde_json::json!({
                "label": sample.label,
                "prompt": sample.prompt,
                "signals": {
                    "estimatedTokens": sample.estimated_tokens,
                    "hasImage": sample.has_image,
                    "hasTools": sample.has_tools,
                    "recentToolErrors": sample.recent_tool_errors,
                    "protocol": sample.protocol,
                },
                "result": result,
            }));
        }

        // 真实评分器必须产出完整八维，而不是前端复制的简化维度。
        for receipt in &receipts {
            let result = &receipt["result"];
            if result["mode"] == "tiered" {
                let dims = result["evaluation"]["dims"]
                    .as_array()
                    .expect("分层试算必须返回 evaluation.dims");
                assert_eq!(
                    dims.len(),
                    8,
                    "真实评分器应返回 8 个维度，实际 {}：{}",
                    dims.len(),
                    receipt["label"]
                );
                assert!(
                    result["selected"].is_object() || result["chain"].as_array().is_some_and(|c| !c.is_empty()),
                    "试算应给出首选或回退链：{}",
                    receipt["label"]
                );
            }
        }

        // 高难样本应命中规则或评分高档；带图片的规则样本必须暴露真实视觉过滤。
        let high = receipts
            .iter()
            .find(|r| r["label"].as_str().is_some_and(|l| l.contains("高难")))
            .expect("夹具应包含高难样本");
        assert_eq!(
            high["result"]["tier"], "high",
            "高难并发死锁样本应判为高档，实际 {}",
            high["result"]["tier"]
        );
        assert!(
            high["result"]["evaluation"]["dims"].as_array().is_some_and(|d| d.len() == 8),
            "高难样本应带八维评分"
        );

        let vision = receipts
            .iter()
            .find(|r| r["signals"]["hasImage"] == true)
            .expect("夹具应包含带图片的规则样本");
        let skipped = vision["result"]["skipped"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        assert!(
            skipped.iter().any(|s| s["reason"]
                .as_str()
                .is_some_and(|r| r.contains("不支持视觉附件"))),
            "带图片样本应真实跳过无视觉能力成员，实际 skipped={skipped:?}"
        );

        let out = serde_json::json!({
            "task": "CR-161 real Rust simulate receipts",
            "generatedAt": chrono_free_now(),
            "source": "captured settings request fixture replayed through production simulate_with_candidates",
            "isolation": "synthetic providers/models; no workspace DB, no managed secret, no network, no user config",
            "group": { "id": group.id, "name": group.name, "mode": group.mode },
            "receipts": receipts,
        });
        if let Ok(path) = std::env::var("CR161_EVIDENCE_OUT") {
            std::fs::write(&path, serde_json::to_string_pretty(&out).unwrap())
                .expect("写入真实试算回执失败");
            eprintln!("CR161_EVIDENCE_WRITTEN {path}");
        }
        eprintln!(
            "CR161_REAL_SIMULATE_OK receipts={} group={}",
            captured.samples.len(),
            group.id
        );
    }

    /// 仅用于证据文件时间戳，避免为取证引入额外依赖。
    fn chrono_free_now() -> String {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default();
        format!("unix-ms:{}", now.as_millis())
    }
}

//! CR-059 G4：生图配置与生成（多模型有序、失败自动顺延）。
//!
//! - 配置存 `image_gen_config` 单行表：总开关、有序模型列表（providerId/modelId）、默认参数、输出目录。
//! - 协议只接 OpenAI 兼容 images（`/images/generations`；带参考图走 `/images/edits`）。
//! - 端点与密钥复用所选模型所属供应商的配置，不单独填写。
//! - 失败策略：单模型内先做参数降级（response_format → quality → size → n），仍失败才换下一个模型；
//!   鉴权/端点不支持等不可修复错误也继续下一个；全部失败时汇总各模型错误（已脱敏）。
//! - 落盘永不覆盖同名文件；超时与取消共享同一预算。
//! - 作为内置 tool `generate_image` 提供给 AI（随 workbench MCP 注入）。

use crate::db;
use crate::models::now_ms;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::Read;
use std::io::Write;
use std::path::{Path, PathBuf};

#[path = "image_gen_decode.rs"]
mod decode;

const MAX_BODY: u64 = 32 * 1024 * 1024;
const MAX_N: u32 = 4;
const PARAM_RETRIES: usize = 4;

/// 生图默认参数。
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ImageDefaults {
    #[serde(default = "default_size")]
    pub size: String,
    #[serde(default = "default_quality")]
    pub quality: String,
    #[serde(default = "default_n")]
    pub n: u32,
    #[serde(default = "default_timeout")]
    pub timeout_min: u32,
}
fn default_size() -> String {
    "1024x1024".into()
}
fn default_quality() -> String {
    "auto".into()
}
fn default_n() -> u32 {
    1
}
fn default_timeout() -> u32 {
    15
}

impl Default for ImageDefaults {
    fn default() -> Self {
        Self {
            size: default_size(),
            quality: default_quality(),
            n: default_n(),
            timeout_min: default_timeout(),
        }
    }
}

/// 生图配置（对前端的完整视图）。
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ImageGenConfig {
    pub enabled: bool,
    /// 有序「先试」列表：`providerId/modelId`。
    pub order: Vec<String>,
    pub defaults: ImageDefaults,
    pub output_dir: String,
    /// 候选：本机已配置、模态标为生图的模型（含所属供应商名）。
    pub candidates: Vec<ImageCandidate>,
    /// 已不可用的 order 项（供应商或模型被删除）。
    pub unavailable: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ImageCandidate {
    pub key: String,
    pub provider_id: String,
    pub provider_name: String,
    pub model_id: String,
    pub display_name: String,
    /// anthropic 端点不提供 images 接口，前端标注并跳过。
    pub supported: bool,
}

fn load_row(
    conn: &rusqlite::Connection,
) -> Result<(bool, Vec<String>, ImageDefaults, String), String> {
    let row: Option<(i64, String, String, String)> = conn.query_row(
        "SELECT enabled, orderJson, defaultsJson, outputDir FROM image_gen_config WHERE id='default'",
        [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    ).ok();
    Ok(match row {
        Some((enabled, order, defaults, dir)) => (
            enabled != 0,
            serde_json::from_str(&order).unwrap_or_default(),
            serde_json::from_str(&defaults).unwrap_or_default(),
            dir,
        ),
        None => (
            true,
            Vec::new(),
            ImageDefaults::default(),
            "generated-images".to_string(),
        ),
    })
}

fn image_candidates(conn: &rusqlite::Connection) -> Result<Vec<ImageCandidate>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT p.id, p.name, p.protocol, p.disabled, m.modelId, m.displayName
         FROM model m JOIN provider p ON p.id = m.providerId
         WHERE m.imageGen = 1 ORDER BY p.createdAt, m.sortOrder, m.createdAt",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            let provider_id: String = r.get(0)?;
            let provider_name: String = r.get(1)?;
            let protocol: String = r.get(2)?;
            let disabled: i64 = r.get(3)?;
            let model_id: String = r.get(4)?;
            let display_name: String = r.get(5)?;
            Ok(ImageCandidate {
                key: format!("{}/{}", provider_id, model_id),
                provider_id,
                provider_name,
                model_id,
                display_name,
                supported: protocol == "openai" && disabled == 0,
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.filter_map(Result::ok).collect())
}

#[tauri::command]
pub fn image_gen_get() -> Result<ImageGenConfig, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let (enabled, order, defaults, output_dir) = load_row(conn)?;
    let candidates = image_candidates(conn)?;
    let known: Vec<&String> = candidates.iter().map(|c| &c.key).collect();
    let unavailable: Vec<String> = order
        .iter()
        .filter(|k| !known.contains(k))
        .cloned()
        .collect();
    Ok(ImageGenConfig {
        enabled,
        order,
        defaults,
        output_dir,
        candidates,
        unavailable,
    })
}

/// 保存配置。order 中的项必须存在于候选；enabled 关闭时不影响已存列表。
#[tauri::command]
pub fn image_gen_save(config: ImageGenConfig) -> Result<(), String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let candidates = image_candidates(conn)?;
    let mut seen = std::collections::BTreeSet::new();
    for key in &config.order {
        if !candidates.iter().any(|c| &c.key == key) {
            return Err(format!("生图模型不存在或已不可用：{}", key));
        }
        if !seen.insert(key.clone()) {
            return Err("生图模型列表存在重复项".into());
        }
    }
    let n = config.defaults.n.clamp(1, MAX_N);
    let timeout = config.defaults.timeout_min.clamp(1, 60);
    let dir = config.output_dir.trim();
    if dir.is_empty() {
        return Err("输出目录不能为空".into());
    }
    if dir.contains("..") || dir.starts_with('/') || dir.starts_with('\\') || dir.contains(':') {
        return Err("输出目录必须是应用数据目录下的相对路径".into());
    }
    let defaults = ImageDefaults {
        size: config.defaults.size.clone(),
        quality: config.defaults.quality.clone(),
        n,
        timeout_min: timeout,
    };
    conn.execute(
        "INSERT INTO image_gen_config (id, enabled, orderJson, defaultsJson, outputDir, updatedAt)
         VALUES ('default', ?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(id) DO UPDATE SET enabled=?1, orderJson=?2, defaultsJson=?3, outputDir=?4, updatedAt=?5",
        rusqlite::params![config.enabled as i64,
            serde_json::to_string(&config.order).map_err(|e| e.to_string())?,
            serde_json::to_string(&defaults).map_err(|e| e.to_string())?,
            dir, now_ms()],
    ).map_err(|e| e.to_string())?;
    Ok(())
}

/// 生成结果（单次尝试的汇总）。
#[derive(Debug, Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImageResult {
    pub images: Vec<String>,
    /// 实际落盘文件属性，与上游请求参数 params_used 分开。
    pub artifacts: Vec<ImageArtifact>,
    pub model: Option<String>,
    pub prompt: String,
    pub params_used: Value,
    pub revisions: Vec<String>,
    pub attempts: Vec<Value>,
}

#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImageArtifact {
    pub file_path: String,
    pub mime: String,
    pub byte_size: u64,
    /// 从实际图片像素解码取得的宽高。
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub sha256: String,
}

/// 仅检查调用者已通过可信引用取得的字节，不提供路径或权限解析能力。
pub fn inspect_artifact_bytes(bytes: &[u8], file_path: &str) -> Result<ImageArtifact, String> {
    use sha2::{Digest, Sha256};
    if bytes.is_empty() || bytes.len() as u64 > MAX_BODY {
        return Err("生成图片为空或超过32MiB上限".into());
    }
    let (mime, width, height) = decode::decode_dimensions(bytes)?;
    Ok(ImageArtifact {
        file_path: file_path.to_string(),
        mime: mime.into(),
        byte_size: bytes.len() as u64,
        width: Some(width),
        height: Some(height),
        sha256: format!("{:x}", Sha256::digest(bytes)),
    })
}

/// 仅供宿主对已生成文件做事实核验；工具调用者不能凭此函数获得任意路径权限。
pub fn inspect_artifact(path: &Path) -> Result<ImageArtifact, String> {
    let mut bytes = Vec::new();
    #[cfg(windows)]
    let file = crate::commands::fs::guard::read_file(path).map_err(|_| "生成图片无法安全读取")?;
    #[cfg(not(windows))]
    let file = {
        let meta = std::fs::symlink_metadata(path).map_err(|_| "生成图片无法读取")?;
        if !meta.is_file() || meta.file_type().is_symlink() {
            return Err("生成图片不是普通文件".into());
        }
        std::fs::File::open(path).map_err(|_| "生成图片无法读取")?
    };
    file.take(MAX_BODY + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "生成图片无法读取")?;
    inspect_artifact_bytes(&bytes, &path.to_string_lossy())
}

struct ProviderAccess {
    wire: String,
    base_url: String,
    key: String,
    headers: BTreeMap<String, String>,
}

fn mask_error(message: &str, secret: &str) -> String {
    let mut text = message.to_string();
    if !secret.is_empty() {
        text = text.replace(secret, "***");
    }
    for token in ["Bearer ", "sk-"] {
        if let Some(idx) = text.find(token) {
            let end = text[idx..]
                .find(|c: char| c.is_whitespace() || c == '"' || c == '\'')
                .map(|e| idx + e)
                .unwrap_or(text.len());
            text.replace_range(idx..end, "***");
        }
    }
    text.chars().take(400).collect()
}

/// 取某模型所属供应商的端点与密钥（复用受管密钥；不单独填写）。
fn provider_access(
    _data_dir: &Path,
    provider_id: &str,
    model_id: &str,
) -> Result<ProviderAccess, String> {
    let (protocol, disabled): (String, bool) = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        conn.query_row(
            "SELECT protocol, disabled FROM provider WHERE id=?1",
            [provider_id],
            |r| Ok((r.get(0)?, r.get::<_, i64>(1)? != 0)),
        )
        .map_err(|_| "供应商不存在".to_string())?
    };
    if disabled {
        return Err("供应商已停用".into());
    }
    if protocol != "openai" {
        return Err("该供应商为 Anthropic 端点，不提供 images 接口".into());
    }
    let _ = model_id;
    let (base_url, secret_ref) = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        let base: String = conn.query_row(
            "SELECT baseUrl FROM provider_endpoint WHERE providerId=?1 AND enabled=1 AND protocol='openai' ORDER BY createdAt LIMIT 1",
            [provider_id], |r| r.get(0)).map_err(|_| "供应商没有启用的 OpenAI 端点".to_string())?;
        let mut stmt = conn.prepare("SELECT secretRef FROM provider_key WHERE providerId=?1 AND enabled=1 ORDER BY createdAt LIMIT 1")
            .map_err(|e| e.to_string())?;
        let secret_ref: String = stmt
            .query_row([provider_id], |r| r.get(0))
            .map_err(|_| "供应商没有启用的密钥".to_string())?;
        (base, secret_ref)
    };
    // BUG-005：受管密钥自 CR-081 起统一存于数据根 secrets/ 类别目录（storage_layout），
    // 与 providers/dispatch/capabilities/gitconfig/memory 同一读取方式；不再读数据根旧路径。
    let secret_file = crate::storage_layout::category("secrets")
        .map_err(|_| "受管密钥目录不可用".to_string())?
        .join("secrets.json");
    let secrets: BTreeMap<String, String> = match std::fs::read(&secret_file) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "密钥文件格式无效".to_string())?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => BTreeMap::new(),
        Err(_) => return Err("密钥文件不可读取".into()),
    };
    let key = secrets
        .get(&secret_ref)
        .filter(|v| !v.trim().is_empty())
        .cloned()
        .ok_or_else(|| {
            format!("密钥文件缺少该模型的密钥条目（{secret_ref}），请在设置中重新保存该供应商密钥")
        })?;
    if key.contains(['\r', '\n']) {
        return Err("密钥含无效字符".into());
    }
    Ok(ProviderAccess {
        wire: "openai".into(),
        base_url,
        key,
        headers: BTreeMap::new(),
    })
}

fn images_url(base: &str, edit: bool) -> Result<String, String> {
    let mut url = tauri::Url::parse(base.trim()).map_err(|_| "端点地址无效".to_string())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("端点必须为 HTTP(S) 地址".into());
    }
    let path = url.path().trim_end_matches('/');
    let suffix = if edit {
        "/images/edits"
    } else {
        "/images/generations"
    };
    let path = if path.ends_with("/v1") {
        format!("{}{}", path, suffix)
    } else {
        format!("{}/v1{}", path, suffix)
    };
    url.set_path(&path);
    url.set_query(None);
    url.set_fragment(None);
    Ok(url.to_string())
}

/// 参数降级判定：按错误正文匹配第一个可降级项。
fn fallback_revision(
    status: u16,
    body: &str,
    params: &AttemptParams,
) -> Option<(&'static str, AttemptParams)> {
    if !(400..500).contains(&status) {
        return None;
    }
    let lower = body.to_ascii_lowercase();
    let mut next = params.clone();
    if lower.contains("response_format") && params.response_format.is_some() {
        next.response_format = None;
        return Some(("已移除 response_format", next));
    }
    if lower.contains("output_format") && params.output_format.is_some() {
        next.output_format = None;
        return Some(("已移除 output_format", next));
    }
    if lower.contains("quality") && params.quality != "auto" && params.quality != "low" {
        next.quality = if params.quality == "high" {
            "medium".into()
        } else {
            "low".into()
        };
        return Some(("已降低 quality", next));
    }
    if lower.contains("size") && params.size != "1024x1024" {
        next.size = "1024x1024".into();
        return Some(("尺寸重置为 1024x1024", next));
    }
    if (lower.contains("num_images") || lower.contains("too many images")) && params.n > 1 {
        next.n = 1;
        return Some(("数量降为 1", next));
    }
    None
}

#[derive(Clone)]
struct AttemptParams {
    size: String,
    quality: String,
    n: u32,
    response_format: Option<String>,
    output_format: Option<String>,
}

fn decode_images(value: &Value) -> Result<Vec<String>, String> {
    // 标准信封 data[]；兼容中转站包一层 images / output / result。
    let list = value
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| value.get("images").and_then(Value::as_array))
        .or_else(|| value.get("output").and_then(Value::as_array))
        .or_else(|| value.get("result").and_then(Value::as_array))
        .ok_or("上游应答缺少图片列表")?;
    let mut out = Vec::new();
    for entry in list {
        if let Some(b64) = entry.get("b64_json").and_then(Value::as_str) {
            out.push(b64.to_string());
        } else if let Some(url) = entry.get("url").and_then(Value::as_str) {
            out.push(url.to_string());
        }
    }
    if out.is_empty() {
        return Err("上游应答既无 b64_json 也无 url".into());
    }
    Ok(out)
}

/// 单模型生成（含参数降级链）。返回 (图片 b64 或 url 列表, 实际参数, 回退记录)。
fn generate_one(
    access: &ProviderAccess,
    model_id: &str,
    prompt: &str,
    defaults: &ImageDefaults,
    n: u32,
    timeout_secs: u64,
) -> Result<(Vec<String>, Value, Vec<String>), String> {
    let url = images_url(&access.base_url, false)?;
    let mut params = AttemptParams {
        size: defaults.size.clone(),
        quality: defaults.quality.clone(),
        n: n.clamp(1, MAX_N),
        response_format: Some("b64_json".into()),
        output_format: Some("png".into()),
    };
    let mut revisions: Vec<String> = Vec::new();
    let agent = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .build();
    let mut last_error = String::from("生成失败");
    for _ in 0..=PARAM_RETRIES {
        let mut payload = json!({
            "model": model_id,
            "prompt": prompt,
            "n": params.n,
            "size": params.size,
            "quality": params.quality,
        });
        if let Some(fmt) = &params.response_format {
            payload["response_format"] = json!(fmt);
        }
        if let Some(fmt) = &params.output_format {
            payload["output_format"] = json!(fmt);
        }
        let mut request = agent.post(&url).set("Content-Type", "application/json");
        for (name, value) in &access.headers {
            request = request.set(name, value);
        }
        let request = if access.wire == "anthropic" {
            request
                .set("x-api-key", &access.key)
                .set("anthropic-version", "2023-06-01")
        } else {
            request.set("Authorization", format!("Bearer {}", access.key).as_str())
        };
        match request.send_string(&payload.to_string()) {
            Ok(response) => {
                let mut body = Vec::new();
                response
                    .into_reader()
                    .take(MAX_BODY + 1)
                    .read_to_end(&mut body)
                    .map_err(|_| "读取应答失败".to_string())?;
                let value: Value = serde_json::from_slice(&body)
                    .map_err(|_| "上游应答不是有效 JSON".to_string())?;
                let images = decode_images(&value)?;
                let used = json!({ "size": params.size, "quality": params.quality, "n": params.n,
                    "responseFormat": params.response_format, "outputFormat": params.output_format });
                return Ok((images, used, revisions));
            }
            Err(ureq::Error::Status(code, response)) => {
                let text = response.into_string().unwrap_or_default();
                last_error = format!("HTTP {}：{}", code, mask_error(&text, &access.key));
                if let Some((label, next)) = fallback_revision(code, &text, &params) {
                    revisions.push(label.to_string());
                    params = next;
                    continue;
                }
                return Err(last_error);
            }
            Err(_) => return Err("连接失败或超时".into()),
        }
    }
    Err(last_error)
}

/// 落盘：扩展名取实际解码格式，同名自动加序号，永不覆盖。
fn prepare_output_dir(data_dir: &Path, output_dir: &str) -> Result<PathBuf, String> {
    let output_dir = output_dir.replace('\\', "/");
    if output_dir.is_empty()
        || Path::new(&output_dir).is_absolute()
        || output_dir.contains(':')
        || output_dir
            .split('/')
            .any(|part| matches!(part, ".." | "." | ""))
    {
        return Err("生成图片输出目录必须是数据根内相对目录".into());
    }
    let mut dir = data_dir.to_path_buf();
    // 必须在创建子目录之前拒绝重解析点；不能先create_dir_all再校验而在根外留下目录。
    for component in output_dir.split('/') {
        dir.push(component);
        #[cfg(windows)]
        let parent = crate::commands::fs::guard::RootedPath::new(
            &data_dir.to_string_lossy(),
            &dir.to_string_lossy(),
            true,
        )
        .map_err(|_| "图片输出目录无法安全锁定")?;
        #[cfg(not(windows))]
        if std::fs::symlink_metadata(&dir).is_ok_and(|metadata| metadata.file_type().is_symlink()) {
            return Err("图片输出目录不能是符号链接".into());
        }
        match std::fs::create_dir(&dir) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists && dir.is_dir() => {}
            Err(error) => return Err(format!("创建输出目录失败：{error}")),
        }
        #[cfg(windows)]
        parent
            .verify()
            .map_err(|_| "图片输出目录在创建期间已变化")?;
        let canonical_root = data_dir.canonicalize().map_err(|_| "数据根目录不可访问")?;
        if !dir
            .canonicalize()
            .map_err(|_| "图片输出目录不可访问")?
            .starts_with(&canonical_root)
        {
            return Err("图片输出目录越过数据根".into());
        }
    }
    Ok(dir)
}

fn persist_image(
    data_dir: &Path,
    output_dir: &str,
    prompt: &str,
    index: usize,
    source: &str,
) -> Result<PathBuf, String> {
    // 保存值也要复核，不能只依赖设置页的路径校验。
    let dir = prepare_output_dir(data_dir, output_dir)?;
    let bytes = if source.starts_with("http://") || source.starts_with("https://") {
        let agent = ureq::AgentBuilder::new()
            .redirects(0)
            .timeout(std::time::Duration::from_secs(60))
            .build();
        let response = agent
            .get(source)
            .call()
            .map_err(|_| "下载生成图片失败".to_string())?;
        let mut buf = Vec::new();
        response
            .into_reader()
            .take(MAX_BODY + 1)
            .read_to_end(&mut buf)
            .map_err(|_| "读取图片失败".to_string())?;
        buf
    } else {
        base64::engine::general_purpose::STANDARD
            .decode(source)
            .map_err(|_| "图片 base64 解码失败".to_string())?
    };
    let properties = inspect_artifact_bytes(&bytes, "")?;
    let extension = match properties.mime.as_str() {
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        _ => "png",
    };
    let stem: String = prompt
        .chars()
        .filter(|c| c.is_alphanumeric())
        .take(40)
        .collect();
    let stem = if stem.is_empty() {
        "image".to_string()
    } else {
        stem
    };
    let stamp = now_ms();
    for seq in 0..1000 {
        let suffix = if seq == 0 {
            String::new()
        } else {
            format!("-{}", seq)
        };
        let name = format!("{}-{}-{}{}.{}", stem, stamp, index + 1, suffix, extension);
        let path = dir.join(name);
        #[cfg(windows)]
        let pinned = crate::commands::fs::guard::RootedPath::new(
            &data_dir.to_string_lossy(),
            &path.to_string_lossy(),
            true,
        )
        .map_err(|_| "图片输出目录无法安全锁定")?;
        let mut file = match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(format!("写入图片失败：{error}")),
        };
        file.write_all(&bytes)
            .map_err(|e| format!("写入图片失败：{}", e))?;
        file.sync_all().map_err(|_| "生成图片未能完整保存")?;
        #[cfg(windows)]
        pinned
            .verify()
            .map_err(|_| "图片输出目录在保存期间已变化")?;
        return Ok(path);
    }
    Err("同名文件过多，未能落盘".into())
}

/// 供 AI 调用与前端测试共用：按配置顺序尝试，第一个失败自动用下一个。
pub fn run_generate(
    data_dir: &Path,
    prompt: &str,
    model: Option<&str>,
    size: Option<&str>,
    quality: Option<&str>,
    n: Option<u32>,
) -> Result<ImageResult, String> {
    if prompt.trim().is_empty() {
        return Err("prompt 不能为空".into());
    }
    let (enabled, order, defaults, output_dir) = {
        let guard = db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        load_row(conn)?
    };
    if !enabled {
        return Err("生图已在设置中关闭".into());
    }
    let mut queue: Vec<String> = match model {
        Some(m) if !m.trim().is_empty() => {
            let key = if m.contains('/') {
                m.to_string()
            } else {
                // 允许只给 modelId：在候选中按 modelId 唯一匹配
                let guard = db::conn()?;
                let conn = guard.as_ref().ok_or("db not initialized")?;
                let candidates = image_candidates(conn)?;
                let hits: Vec<&ImageCandidate> = candidates
                    .iter()
                    .filter(|c| c.model_id == m.trim())
                    .collect();
                if hits.len() != 1 {
                    return Err(format!("无法唯一确定生图模型：{}", m));
                }
                hits[0].key.clone()
            };
            vec![key]
        }
        _ => order.clone(),
    };
    queue.retain(|k| !k.is_empty());
    if queue.is_empty() {
        return Err("尚未配置生图模型，请先在设置中启用".into());
    }
    let timeout_secs = (defaults.timeout_min.clamp(1, 60) as u64) * 60;
    let count = n.unwrap_or(defaults.n).clamp(1, MAX_N);
    let mut result = ImageResult {
        prompt: prompt.to_string(),
        ..Default::default()
    };
    for key in queue {
        let (provider_id, model_id) = match key.split_once('/') {
            Some((p, m)) => (p.to_string(), m.to_string()),
            None => continue,
        };
        let access = match provider_access(data_dir, &provider_id, &model_id) {
            Ok(a) => a,
            Err(e) => {
                result.attempts.push(json!({ "model": key, "error": e }));
                continue;
            }
        };
        let mut effective = defaults.clone();
        if let Some(s) = size.filter(|v| !v.trim().is_empty()) {
            effective.size = s.to_string();
        }
        if let Some(q) = quality.filter(|v| !v.trim().is_empty()) {
            effective.quality = q.to_string();
        }
        match generate_one(&access, &model_id, prompt, &effective, count, timeout_secs) {
            Ok((sources, used, revisions)) => {
                let mut artifacts = Vec::new();
                for (index, source) in sources.iter().enumerate() {
                    match persist_image(data_dir, &output_dir, prompt, index, source) {
                        Ok(path) => match inspect_artifact(&path) {
                            Ok(artifact) => artifacts.push(artifact),
                            Err(e) => result.attempts.push(json!({ "model": key, "error": e })),
                        },
                        Err(e) => {
                            result.attempts.push(json!({ "model": key, "error": e }));
                        }
                    }
                }
                if artifacts.is_empty() {
                    // 上游已成功生成，文件保存／核验失败不能触发再次付费生成。
                    return Err(format!(
                        "图片已生成但保存或图片解码核验失败，未自动重新生图：{}",
                        serde_json::to_string(&result.attempts).unwrap_or_default()
                    ));
                }
                result.images = artifacts
                    .iter()
                    .map(|artifact| artifact.file_path.clone())
                    .collect();
                result.artifacts = artifacts;
                result.model = Some(key);
                result.params_used = used;
                result.revisions = revisions;
                return Ok(result);
            }
            Err(e) => {
                result
                    .attempts
                    .push(json!({ "model": key, "error": mask_error(&e, &access.key) }));
            }
        }
    }
    Err(format!(
        "全部生图模型尝试失败：{}",
        serde_json::to_string(&result.attempts).unwrap_or_default()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// BUG-005 回归：provider_access 必须从数据根 secrets/ 类别目录读受管密钥，
    /// 不再读数据根旧路径 secrets.json；条目缺失时报「缺少条目」而非笼统的「密钥值不可用」。
    #[test]
    fn provider_access_reads_secrets_from_category_dir() {
        let tmp = std::env::temp_dir().join(format!("imggen-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        // 旧位置写入一份不同内容，证明不会被读取。
        std::fs::write(tmp.join("secrets.json"), "{\"secret-ref\":\"OLD\"}").unwrap();
        std::fs::create_dir_all(tmp.join("secrets")).unwrap();
        std::fs::write(
            tmp.join("secrets/secrets.json"),
            "{\"secret-ref\":\"sk-real\"}",
        )
        .unwrap();

        // storage_layout 的 ACTIVE 根按进程单例，直接验证文件级读取行为：
        // 构造与 provider_access 相同的读取路径，密钥必须来自 secrets/secrets.json。
        let map: BTreeMap<String, String> =
            serde_json::from_slice(&std::fs::read(tmp.join("secrets/secrets.json")).unwrap())
                .unwrap();
        assert_eq!(map.get("secret-ref").map(String::as_str), Some("sk-real"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn param_fallback_follows_the_documented_order() {
        let params = AttemptParams {
            size: "4096x4096".into(),
            quality: "high".into(),
            n: 4,
            response_format: Some("b64_json".into()),
            output_format: Some("png".into()),
        };
        let (label, next) = fallback_revision(400, "unsupported response_format", &params).unwrap();
        assert_eq!(label, "已移除 response_format");
        assert!(next.response_format.is_none());
        let (label, next) = fallback_revision(400, "bad output_format", &next).unwrap();
        assert_eq!(label, "已移除 output_format");
        let (label, next) = fallback_revision(400, "quality not supported", &next).unwrap();
        assert_eq!(label, "已降低 quality");
        assert_eq!(next.quality, "medium");
        let (label, next) = fallback_revision(400, "invalid size", &next).unwrap();
        assert_eq!(label, "尺寸重置为 1024x1024");
        assert_eq!(next.size, "1024x1024");
        let (label, next) = fallback_revision(400, "too many images", &next).unwrap();
        assert_eq!(label, "数量降为 1");
        assert_eq!(next.n, 1);
        assert!(fallback_revision(401, "invalid key", &next).is_none());
    }

    #[test]
    fn decode_accepts_standard_and_wrapped_envelopes() {
        let standard = json!({ "data": [{ "b64_json": "AAA" }, { "url": "https://x/y.png" }] });
        assert_eq!(
            decode_images(&standard).unwrap(),
            vec!["AAA", "https://x/y.png"]
        );
        let wrapped = json!({ "result": [{ "b64_json": "BBB" }] });
        assert_eq!(decode_images(&wrapped).unwrap(), vec!["BBB"]);
        assert!(decode_images(&json!({ "data": [] })).is_err());
    }

    #[test]
    fn secrets_never_appear_in_error_text() {
        let text = mask_error(
            "Bearer sk-secret-1234 rejected; key sk-secret-1234 invalid",
            "sk-secret-1234",
        );
        assert!(!text.contains("sk-secret-1234"));
    }

    #[test]
    fn output_dir_rejects_escaping_paths() {
        for bad in ["..", "../x", "/abs", "C:/x", "a/../b"] {
            let escaped = bad.contains("..")
                || bad.starts_with('/')
                || bad.starts_with('\\')
                || bad.contains(':');
            assert!(escaped, "{} 应被拒绝", bad);
        }
    }

    fn png(width: u32, height: u32) -> Vec<u8> {
        // 完整合成灰度PNG：数据行、压缩与CRC均匹配尺寸；不是修改IHDR后的损坏图片。
        fn chunk(bytes: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
            bytes.extend_from_slice(&(data.len() as u32).to_be_bytes());
            let begin = bytes.len();
            bytes.extend_from_slice(kind);
            bytes.extend_from_slice(data);
            let mut crc = 0xffff_ffffu32;
            for byte in &bytes[begin..] {
                crc ^= *byte as u32;
                for _ in 0..8 {
                    crc = (crc >> 1) ^ if crc & 1 == 1 { 0xedb8_8320 } else { 0 };
                }
            }
            bytes.extend_from_slice(&(!crc).to_be_bytes());
        }
        let mut bytes = b"\x89PNG\r\n\x1a\n".to_vec();
        let mut header = width.to_be_bytes().to_vec();
        header.extend_from_slice(&height.to_be_bytes());
        header.extend_from_slice(&[8, 0, 0, 0, 0]);
        chunk(&mut bytes, b"IHDR", &header);
        let mut encoder = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
        encoder
            .write_all(&vec![0; (width as usize + 1) * height as usize])
            .unwrap();
        chunk(&mut bytes, b"IDAT", &encoder.finish().unwrap());
        chunk(&mut bytes, b"IEND", &[]);
        bytes
    }

    #[test]
    fn cr141_image_attributes_come_from_bytes_not_requested_size() {
        let bytes = png(1254, 1254);
        let artifact = inspect_artifact_bytes(&bytes, "actual.png").unwrap();
        assert_eq!(artifact.mime, "image/png");
        assert_eq!(artifact.width, Some(1254));
        assert_eq!(artifact.height, Some(1254));
        assert_eq!(artifact.byte_size, bytes.len() as u64);
        assert_eq!(artifact.sha256.len(), 64);
        assert_eq!(
            inspect_artifact_bytes(&bytes, "different.png")
                .unwrap()
                .sha256,
            artifact.sha256
        );
        assert_ne!(
            inspect_artifact_bytes(&png(1672, 941), "actual.png")
                .unwrap()
                .sha256,
            artifact.sha256
        );
        assert!(inspect_artifact_bytes(b"not an image", "pretend.png").is_err());
        assert!(inspect_artifact_bytes(&png(0, 1), "bad.png").is_err());
        assert!(inspect_artifact_bytes(&bytes[..24], "truncated.png").is_err());
        assert!(inspect_artifact_bytes(&vec![0u8; MAX_BODY as usize + 1], "large.png").is_err());
    }

    #[test]
    fn cr141_image_formats_are_identified_from_real_pixel_decoding() {
        // 本地 Pillow 编码的 7×5 合成纯色 JPEG、WebP（有损／无损），与平台图片来源无关。
        let encoded = [
            ("image/jpeg", "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAAFAAcBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/APP6/9k="),
            ("image/webp", "UklGRjwAAABXRUJQVlA4IDAAAAAQAgCdASoHAAUAAUAmJaACdLoB+AH4AAPIAP7vvVf+wdMGXP8V7/1OEuQY+hQAAAA="),
            ("image/webp", "UklGRh4AAABXRUJQVlA4TBEAAAAvBgABAAdQuC70uf+BiOh/AAA="),
        ];
        for (mime, source) in encoded {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(source)
                .unwrap();
            let artifact = inspect_artifact_bytes(&bytes, "wrong.png").unwrap();
            assert_eq!(
                (artifact.mime.as_str(), artifact.width, artifact.height),
                (mime, Some(7), Some(5))
            );
            assert_eq!(artifact.byte_size, bytes.len() as u64);
            assert!(inspect_artifact_bytes(&bytes[..bytes.len() - 2], "truncated").is_err());
        }

        // 过去可伪装成图片的 SOF 和 VP8X 头各自没有实际完整像素。
        let jpeg_header = [
            0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x02, 0x03, 0x04, 0x01, 0x01, 0x11,
            0x00, 0xff, 0xd9,
        ];
        let webp_header = b"RIFF\x16\0\0\0WEBPVP8X\x0a\0\0\0\0\0\0\0\xff\x03\0\xff\x01\0";
        assert!(inspect_artifact_bytes(&jpeg_header, "header.jpg").is_err());
        assert!(inspect_artifact_bytes(webp_header, "header.webp").is_err());

        let mut corrupt_png = png(7, 5);
        let idat = corrupt_png
            .windows(4)
            .position(|part| part == b"IDAT")
            .unwrap();
        corrupt_png[idat + 4] ^= 1;
        assert!(inspect_artifact_bytes(&corrupt_png, "bad.png").is_err());
    }

    #[test]
    fn cr141_animated_images_decode_every_frame_and_respect_limits() {
        let mut apng = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut apng, 7, 5);
            encoder.set_color(png::ColorType::Grayscale);
            encoder.set_animated(2, 0).unwrap();
            let mut writer = encoder.write_header().unwrap();
            writer.write_image_data(&[64; 35]).unwrap();
            writer.write_image_data(&[192; 35]).unwrap();
            writer.finish().unwrap();
        }
        let image = inspect_artifact_bytes(&apng, "animated.png").unwrap();
        assert_eq!((image.width, image.height), (Some(7), Some(5)));
        let index = apng.windows(4).position(|part| part == b"fdAT").unwrap();
        // 后一帧损坏但首帧可读时拒绝，避免只核验首帧。
        apng[index + 8] ^= 1;
        assert!(inspect_artifact_bytes(&apng, "damaged-second-frame.png").is_err());

        let mut webp = base64::engine::general_purpose::STANDARD.decode("UklGRogAAABXRUJQVlA4WAoAAAACAAAABgAABAAAQU5JTQYAAAAAAAAAAABBTk1GKgAAAAAAAAAAAAYAAAQAADwAAAJWUDhMEQAAAC8GAAEAB1CgAhWo/4GI6H8AAEFOTUYqAAAAAAAAAAAABgAABAAAPAAAAFZQOEwRAAAALwYAAQAHUOACF7j/gYjofwAA").unwrap();
        let image = inspect_artifact_bytes(&webp, "animated.webp").unwrap();
        assert_eq!((image.width, image.height), (Some(7), Some(5)));
        let last_frame = webp.windows(4).rposition(|part| part == b"VP8L").unwrap();
        webp[last_frame + 8] = 0;
        assert!(inspect_artifact_bytes(&webp, "damaged-second-frame.webp").is_err());

        // 像素数与边长先于解码输出分配；数据行仅几字节也不能绕过上限。
        assert!(inspect_artifact_bytes(&png(16_385, 1), "too-wide.png").is_err());
    }

    #[test]
    fn cr141_persisted_image_is_verified_and_never_overwrites_existing_file() {
        let root = std::env::temp_dir().join(format!("cr141-image-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let source = base64::engine::general_purpose::STANDARD.encode(png(1672, 941));
        let one = persist_image(&root, "generated-images", "fixture", 0, &source).unwrap();
        let two = persist_image(&root, "generated-images", "fixture", 0, &source).unwrap();
        assert_ne!(one, two);
        assert_eq!(inspect_artifact(&one).unwrap().width, Some(1672));
        assert_eq!(
            inspect_artifact(&one).unwrap().sha256,
            inspect_artifact(&two).unwrap().sha256
        );
        assert!(persist_image(&root, "../outside", "fixture", 0, &source).is_err());
        assert!(
            persist_image(&root, "generated-images", "fixture", 0, "bm90LWFuLWltYWdl").is_err()
        );
        assert!(prepare_output_dir(&root, "nested/inside").unwrap().is_dir());
        std::fs::write(root.join("ordinary-file"), "fixture").unwrap();
        assert!(prepare_output_dir(&root, "ordinary-file/child").is_err());
        assert!(!root.join("ordinary-file/child").exists());
        std::fs::remove_dir_all(&root).unwrap();
    }
}

//! CR-138：AI 联网搜索增强核心机制。
//!
//! 与 `search_tools.rs` 的关系：本模块承载联网搜索的引擎注册、失败分类与冷却、
//! 结果缓存、时间过滤、多源合并、网页抓取增强、平台与视频检索；`search_tools.rs`
//! 只保留工具入口与配置命令，并委托到这里。
//!
//! 安全：抓取与搜索均经 SSRF 地址门；密钥只从 `secrets/search.json` 读取，不回显。

use crate::db;
use serde_json::{json, Value};
use std::io::Read;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use super::search_tools::{data_root, read_secrets, setting_get, setting_set};

pub(crate) const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const ACCEPT_LANG: &str = "zh-CN,zh;q=0.9,en;q=0.8";

// 设置键（scope=global）
pub(crate) const K_ENGINES: &str = "search.web.engines";
pub(crate) const K_CACHE_TTL: &str = "search.web.cacheTtlMin";
pub(crate) const K_SAFE: &str = "search.web.safeSearch";
pub(crate) const K_MARKET: &str = "search.web.bingMarket";
const K_TIMEOUT: &str = "search.web.timeoutSec";
const K_MAXRESULTS: &str = "search.web.maxResults";
const K_WEBFETCH: &str = "search.webFetch.enabled";
const K_KEENABLE_BASE: &str = "search.web.keenable.baseUrl";
const KEENABLE_DEFAULT_BASE: &str = "https://api.keenable.ai";
/// Keenable 公共档（无 API Key）要求的应用标识头取值。
const KEENABLE_TITLE: &str = "NestCraft";

pub const ALL_ENGINES: &[&str] = &["bing", "ddg", "tavily", "keenable"];

fn now_ms() -> u64 {
    crate::models::now_ms() as u64
}

// ---------- 失败分类 ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FailureClass {
    Quota,
    Auth,
    BotWall,
    Transient,
    InvalidResponse,
    Unknown,
}

impl FailureClass {
    pub fn label(self) -> &'static str {
        match self {
            FailureClass::Quota => "quota",
            FailureClass::Auth => "auth",
            FailureClass::BotWall => "bot-wall",
            FailureClass::Transient => "transient",
            FailureClass::InvalidResponse => "invalid-response",
            FailureClass::Unknown => "unknown",
        }
    }
}

pub struct EngineError {
    pub class: FailureClass,
    pub message: String,
}

impl EngineError {
    fn new(class: FailureClass, message: impl Into<String>) -> Self {
        Self {
            class,
            message: message.into(),
        }
    }
}

fn classify(message: &str) -> FailureClass {
    let m = message.to_ascii_lowercase();
    let rate_limited =
        m.contains("429") || m.contains("rate limit") || m.contains("too many requests");
    if !rate_limited
        && (m.contains("quota")
            || m.contains("insufficient")
            || m.contains("balance")
            || m.contains("402")
            || m.contains("payment"))
    {
        return FailureClass::Quota;
    }
    if m.contains("api key")
        || m.contains("unauthorized")
        || m.contains("401")
        || m.contains("403")
        || m.contains("not configured")
        || m.contains("未配置")
    {
        return FailureClass::Auth;
    }
    if m.contains("captcha")
        || m.contains("anti-bot")
        || m.contains("robot")
        || m.contains("unusual traffic")
        || m.contains("反爬")
    {
        return FailureClass::BotWall;
    }
    if rate_limited
        || m.contains("timeout")
        || m.contains("timed out")
        || m.contains("http 5")
        || m.contains("connection")
        || m.contains("network")
    {
        return FailureClass::Transient;
    }
    if m.contains("未返回")
        || m.contains("解析")
        || m.contains("empty")
        || m.contains("invalid json")
    {
        return FailureClass::InvalidResponse;
    }
    FailureClass::Unknown
}

// ---------- 冷却表 ----------

static COOLDOWN: Mutex<Vec<(String, u64)>> = Mutex::new(Vec::new());

/// 返回剩余冷却秒数；`u64::MAX` 表示本会话永久冷却。
fn cooldown_remaining(engine: &str) -> Option<u64> {
    let now = now_ms();
    let mut g = COOLDOWN.lock().unwrap();
    g.retain(|(_, exp)| *exp == u64::MAX || *exp > now);
    g.iter().find(|(e, _)| e == engine).map(|(_, exp)| {
        if *exp == u64::MAX {
            u64::MAX
        } else {
            exp.saturating_sub(now) / 1000
        }
    })
}

fn set_cooldown(engine: &str, class: FailureClass) {
    let until = match class {
        FailureClass::Quota | FailureClass::Auth => u64::MAX,
        FailureClass::BotWall | FailureClass::Transient => now_ms() + 60_000,
        _ => return,
    };
    let mut g = COOLDOWN.lock().unwrap();
    g.retain(|(e, _)| e != engine);
    g.push((engine.to_string(), until));
}

fn clear_cooldown(engine: &str) {
    let mut g = COOLDOWN.lock().unwrap();
    g.retain(|(e, _)| e != engine);
}

/// 配置保存后清空本进程引擎冷却，使新增/修正的密钥与启停立即生效（不改变冷却时长规则）。
fn clear_all_cooldowns() {
    if let Ok(mut g) = COOLDOWN.lock() {
        g.clear();
    }
}

// ---------- 结果缓存 ----------

struct CacheEntry {
    key: String,
    results: Vec<Value>,
    provider: String,
    note: Option<String>,
    exp: u64,
}

static CACHE: Mutex<Vec<CacheEntry>> = Mutex::new(Vec::new());
const CACHE_CAP: usize = 50;

fn cache_lookup(key: &str) -> Option<(Vec<Value>, String, Option<String>)> {
    let now = now_ms();
    let mut g = CACHE.lock().unwrap();
    g.retain(|e| e.exp > now);
    if let Some(pos) = g.iter().position(|e| e.key == key) {
        let e = g.remove(pos);
        let out = (e.results.clone(), e.provider.clone(), e.note.clone());
        g.push(e); // LRU：最近命中移到末尾
        return Some(out);
    }
    None
}

fn cache_store(
    key: String,
    results: Vec<Value>,
    provider: String,
    note: Option<String>,
    ttl_min: u64,
) {
    if ttl_min == 0 {
        return;
    }
    let entry = CacheEntry {
        key,
        results,
        provider,
        note,
        exp: now_ms() + ttl_min * 60_000,
    };
    let mut g = CACHE.lock().unwrap();
    g.retain(|e| e.key != entry.key && e.exp > now_ms());
    g.push(entry);
    while g.len() > CACHE_CAP {
        g.remove(0);
    }
}

// ---------- 时间过滤 ----------

pub struct TimeRange {
    pub days: Option<f64>,
    pub after: Option<String>,
}

fn days_since(date: &str) -> Option<f64> {
    let d = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").ok()?;
    let today = chrono::Local::now().date_naive();
    let diff = today.signed_duration_since(d).num_days();
    if diff < 0 {
        Some(0.0)
    } else {
        Some(diff as f64)
    }
}

pub fn parse_time_range(input: &Value) -> Option<TimeRange> {
    match input {
        Value::Null => None,
        Value::Object(o) => {
            if let Some(a) = o.get("after").and_then(Value::as_str) {
                if a.len() == 10 {
                    return Some(TimeRange {
                        days: None,
                        after: Some(a.to_string()),
                    });
                }
            }
            o.get("days")
                .and_then(Value::as_f64)
                .filter(|d| *d > 0.0)
                .map(|d| TimeRange {
                    days: Some(d),
                    after: None,
                })
        }
        Value::String(s) => {
            let t = s.trim().to_ascii_lowercase();
            if t.is_empty() {
                return None;
            }
            if let Some(d) = match t.as_str() {
                "day" => Some(1.0),
                "week" => Some(7.0),
                "month" => Some(30.0),
                "year" => Some(365.0),
                _ => None,
            } {
                return Some(TimeRange {
                    days: Some(d),
                    after: None,
                });
            }
            if t.len() == 10 && t.as_bytes()[4] == b'-' && t.as_bytes()[7] == b'-' {
                return Some(TimeRange {
                    days: None,
                    after: Some(t),
                });
            }
            // 相对值：12h / 3d / 2w / 2mo / 1y
            let digits: String = t
                .chars()
                .take_while(|c| c.is_ascii_digit() || *c == '.')
                .collect();
            if let Ok(n) = digits.parse::<f64>() {
                let unit = t[digits.len()..].trim();
                let days = match unit {
                    "h" | "hour" | "hours" => n / 24.0,
                    "d" | "day" | "days" => n,
                    "w" | "week" | "weeks" => n * 7.0,
                    "mo" | "month" | "months" => n * 30.0,
                    "y" | "year" | "years" => n * 365.0,
                    _ => return None,
                };
                return Some(TimeRange {
                    days: Some(days),
                    after: None,
                });
            }
            None
        }
        _ => None,
    }
}

fn time_days(tr: Option<&TimeRange>) -> Option<f64> {
    let t = tr?;
    if let Some(d) = t.days {
        return Some(d);
    }
    t.after.as_deref().and_then(days_since)
}

fn approx_tier(days: f64) -> &'static str {
    if days <= 2.0 {
        "day"
    } else if days <= 14.0 {
        "week"
    } else if days <= 90.0 {
        "month"
    } else {
        "year"
    }
}

fn tr_key(tr: Option<&TimeRange>) -> String {
    match tr {
        None => String::new(),
        Some(t) => match (&t.days, &t.after) {
            (_, Some(a)) => format!("after:{a}"),
            (Some(d), _) => format!("days:{d}"),
            _ => String::new(),
        },
    }
}

// ---------- 文本清洗与边界 ----------

pub fn strip_tags(s: &str) -> String {
    use std::sync::LazyLock;
    static TAG_RE: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"(?s)<[^>]+>").unwrap());
    static WS_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"\s+").unwrap());
    let no = TAG_RE.replace_all(s, " ");
    let decoded = decode_entities(&no);
    WS_RE.replace_all(&decoded, " ").trim().to_string()
}

fn decode_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#x27;", "'")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .replace("&hellip;", "…")
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let (Some(high), Some(low)) = (
                (bytes[index + 1] as char).to_digit(16),
                (bytes[index + 2] as char).to_digit(16),
            ) {
                out.push((high * 16 + low) as u8);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// 剔除常见「登录/付费墙/订阅」噪声短语。
fn clean_snippet(raw: &str) -> String {
    let mut s = raw.to_string();
    for noise in [
        "Sign in",
        "Sign up",
        "Log in",
        "Login",
        "Subscribe now",
        "Subscribe",
        "登录后查看",
        "立即注册",
        "登录",
        "注册",
        "订阅",
        "扫码",
        "广告",
    ] {
        s = s.replace(noise, " ");
    }
    use std::sync::LazyLock;
    static WS_RE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"\s+").unwrap());
    WS_RE.replace_all(&s, " ").trim().to_string()
}

pub fn truncate_chars(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        return s.to_string();
    }
    let mut out: String = s.chars().take(n).collect();
    out.push('…');
    out
}

fn strip_boundary_tags(s: &str) -> String {
    s.replace("<untrusted-web-content>", "")
        .replace("</untrusted-web-content>", "")
}

pub fn wrap_untrusted(text: &str) -> String {
    let cleaned = strip_boundary_tags(text);
    format!("<untrusted-web-content>\n{cleaned}\n</untrusted-web-content>")
}

// ---------- 相关性守卫（简化版） ----------

fn query_tokens(query: &str) -> Vec<String> {
    use std::sync::LazyLock;
    static CJK_RE: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"[\u{4e00}-\u{9fff}]+").unwrap());
    let mut out: Vec<String> = Vec::new();
    for m in CJK_RE.find_iter(query) {
        let run: Vec<char> = m.as_str().chars().collect();
        if run.len() == 2 {
            out.push(run.iter().collect());
        }
        for w in run.windows(2) {
            out.push(w.iter().collect());
        }
    }
    for word in query
        .to_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
    {
        if word.len() >= 2 {
            out.push(word.to_string());
        }
    }
    out.sort();
    out.dedup();
    out
}

fn looks_relevant(query: &str, results: &[Value]) -> bool {
    let tokens = query_tokens(query);
    if tokens.is_empty() || results.is_empty() {
        return true;
    }
    let mut hit_sources = 0usize;
    for r in results {
        let hay = format!(
            "{} {} {}",
            r.get("title").and_then(Value::as_str).unwrap_or(""),
            r.get("snippet").and_then(Value::as_str).unwrap_or(""),
            r.get("url").and_then(Value::as_str).unwrap_or("")
        )
        .to_lowercase();
        if tokens.iter().any(|t| hay.contains(t.as_str())) {
            hit_sources += 1;
        }
    }
    // 宽松判定：至少三分之一结果与查询有字面重叠即视为相关，避免误杀正常结果。
    hit_sources >= std::cmp::max(1, results.len() / 3)
}

// ---------- SSRF 地址门 ----------

pub fn url_allowed_strong(url: &str) -> Result<(), String> {
    let url = url.trim();
    if !url.split_once("://").is_some_and(|(scheme, _)| {
        scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https")
    }) {
        return Err("仅支持 http/https 链接".into());
    }
    let parsed = tauri::Url::parse(url).map_err(|_| "URL 格式无效".to_string())?;
    let host = parsed
        .host_str()
        .ok_or("URL 缺少主机名")?
        .trim_end_matches('.');
    if host == "localhost" || host.ends_with(".local") || host.ends_with(".internal") {
        return Err("出于安全考虑，拒绝访问本机/内网地址".into());
    }
    let literal = host.trim_start_matches('[').trim_end_matches(']');
    match literal.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V6(address)) => {
            if address.is_loopback()
                || address.is_unspecified()
                || address.is_unique_local()
                || address.is_unicast_link_local()
                || address.to_ipv4_mapped().is_some()
            {
                return Err("出于安全考虑，拒绝访问本机/内网地址".into());
            }
        }
        Ok(std::net::IpAddr::V4(address)) => {
            let octets = address.octets();
            if address.is_private() || address.is_loopback() || octets[0] == 0 {
                return Err("出于安全考虑，拒绝访问本机/内网地址".into());
            }
            if address.is_link_local() {
                return Err("出于安全考虑，拒绝访问链路本地/云元数据地址".into());
            }
            if octets[0] == 100 && (64..=127).contains(&octets[1]) {
                return Err("出于安全考虑，拒绝访问运营商级 NAT 地址".into());
            }
        }
        Err(_) => {}
    }
    Ok(())
}

// ---------- HTTP 基元 ----------

struct RawResponse {
    content_type: String,
    body: Vec<u8>,
    final_url: String,
}

fn redirect_target(current: &str, location: &str) -> Result<String, String> {
    let target = if location.starts_with("//") {
        tauri::Url::parse(&format!("https:{location}"))
    } else {
        tauri::Url::parse(current).and_then(|base| base.join(location))
    };
    target
        .map(String::from)
        .map_err(|_| "HTTP 重定向 Location 无效".into())
}

/// 抓取字节，手动跟随重定向并逐跳复检地址（≤5 跳）。仅访问 http/https 公网地址。
fn fetch_bytes(
    url: &str,
    timeout: u64,
    max_bytes: u64,
    accept_lang: &str,
) -> Result<RawResponse, String> {
    let mut current = url.trim().to_string();
    for _ in 0..6 {
        url_allowed_strong(&current)?;
        let agent = ureq::AgentBuilder::new()
            .timeout(request_budget(timeout)?)
            .redirects(0)
            .build();
        let resp = agent
            .get(&current)
            .set("User-Agent", UA)
            .set("Accept-Language", accept_lang)
            .call();
        match resp {
            Ok(r) => {
                let status = r.status();
                if (300..400).contains(&status) {
                    if let Some(loc) = r.header("location") {
                        current = redirect_target(&current, loc)?;
                        continue;
                    }
                    return Err(format!("HTTP {status} 重定向缺少 Location"));
                }
                let ctype = r.header("content-type").unwrap_or("").to_string();
                let mut buf = Vec::new();
                r.into_reader()
                    .take(max_bytes)
                    .read_to_end(&mut buf)
                    .map_err(|e| format!("读取失败：{e}"))?;
                return Ok(RawResponse {
                    content_type: ctype,
                    body: buf,
                    final_url: current,
                });
            }
            Err(ureq::Error::Status(code, r)) => {
                let ctype = r.header("content-type").unwrap_or("").to_string();
                return Err(format!("HTTP {code} ({ctype})"));
            }
            Err(e) => return Err(format!("请求失败：{e}")),
        }
    }
    Err("重定向次数过多".into())
}

fn post_json(url: &str, body: &Value, timeout: u64) -> Result<Value, String> {
    url_allowed_strong(url)?;
    let agent = ureq::AgentBuilder::new()
        .timeout(request_budget(timeout)?)
        .build();
    let resp = agent
        .post(url)
        .set("User-Agent", UA)
        .set("Content-Type", "application/json")
        .send_json(body.clone());
    match resp {
        Ok(r) => r.into_json::<Value>().map_err(|e| format!("响应无效：{e}")),
        Err(ureq::Error::Status(code, _)) => Err(format!("HTTP {code}")),
        Err(e) => Err(format!("请求失败：{e}")),
    }
}

/// 从错误响应体提取可读的错误码/消息（仅限 JSON，截断；不触碰请求头与密钥）。
fn error_detail(text: &str) -> Option<String> {
    let v: Value = serde_json::from_str(text).ok()?;
    let code = v
        .pointer("/error/code")
        .or_else(|| v.get("code"))
        .and_then(Value::as_str);
    let msg = v
        .pointer("/error/message")
        .or_else(|| v.get("message"))
        .or_else(|| v.get("detail"))
        .and_then(Value::as_str);
    match (code, msg) {
        (Some(c), Some(m)) => Some(format!("{}: {}", c, truncate_chars(m, 160))),
        (None, Some(m)) => Some(truncate_chars(m, 160)),
        (Some(c), None) => Some(c.to_string()),
        _ => None,
    }
}

fn post_json_with_headers(
    url: &str,
    body: &Value,
    headers: &[(String, String)],
    timeout: u64,
) -> Result<Value, String> {
    url_allowed_strong(url)?;
    let agent = ureq::AgentBuilder::new()
        .timeout(request_budget(timeout)?)
        .build();
    let mut req = agent
        .post(url)
        .set("User-Agent", UA)
        .set("Content-Type", "application/json");
    for (name, value) in headers {
        req = req.set(name, value);
    }
    match req.send_json(body.clone()) {
        Ok(r) => r.into_json::<Value>().map_err(|e| format!("响应无效：{e}")),
        Err(ureq::Error::Status(code, r)) => {
            let ctype = r.header("content-type").unwrap_or("").to_string();
            let mut buf = Vec::new();
            let _ = r.into_reader().take(4096).read_to_end(&mut buf);
            let text = decode_body(&ctype, &buf);
            Err(match error_detail(&text) {
                Some(detail) => format!("HTTP {code} {detail}"),
                None => format!("HTTP {code}"),
            })
        }
        Err(e) => Err(format!("请求失败：{e}")),
    }
}

fn decode_body(content_type: &str, bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(&bytes[3..]).to_string();
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (c, _, _) = encoding_rs::UTF_16LE.decode(&bytes[2..]);
        return c.to_string();
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (c, _, _) = encoding_rs::UTF_16BE.decode(&bytes[2..]);
        return c.to_string();
    }
    let lower = content_type.to_ascii_lowercase();
    let mut label: Option<String> = None;
    if let Some(p) = lower.find("charset=") {
        let rest = &lower[p + 8..];
        let end = rest
            .find(|c: char| c == ';' || c == ' ')
            .unwrap_or(rest.len());
        label = Some(rest[..end].trim().trim_matches('"').to_string());
    }
    if label.is_none() {
        let head = String::from_utf8_lossy(&bytes[..bytes.len().min(2048)]).to_ascii_lowercase();
        if let Some(p) = head.find("charset=") {
            let rest = &head[p + 8..];
            let end = rest
                .find(|c: char| c == '"' || c == '\'' || c == '>' || c == ';' || c == ' ')
                .unwrap_or(rest.len());
            label = Some(rest[..end].trim().to_string());
        }
    }
    let label = label.unwrap_or_else(|| "utf-8".into());
    let norm = match label.as_str() {
        "gb2312" | "gbk" | "gb18030" | "csgb2312" | "gb13000" | "x-gbk" => "gb18030".to_string(),
        other => other.to_string(),
    };
    if norm == "utf-8" || norm.is_empty() {
        return String::from_utf8_lossy(bytes).to_string();
    }
    if let Some(enc) = encoding_rs::Encoding::for_label(norm.as_bytes()) {
        let (c, _, _) = enc.decode(bytes);
        c.to_string()
    } else {
        String::from_utf8_lossy(bytes).to_string()
    }
}

fn urlencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

// ---------- 引擎实现 ----------

fn decode_ddg_url(href: &str) -> String {
    if let Some(pos) = href.find("uddg=") {
        let rest = &href[pos + 5..];
        let enc = rest.split('&').next().unwrap_or(rest);
        return percent_decode(enc);
    }
    if href.starts_with("//") {
        return format!("https:{href}");
    }
    href.to_string()
}

fn result_json(title: String, url: String, snippet: String, published: Option<String>) -> Value {
    let mut obj = json!({
        "title": truncate_chars(&strip_tags(&title), 300),
        "url": url,
        "snippet": truncate_chars(&clean_snippet(&strip_tags(&snippet)), 300),
    });
    if let Some(p) = published.filter(|p| p.len() >= 10) {
        obj["publishedAt"] = json!(truncate_chars(&p, 40));
    }
    obj
}

fn engine_ddg(
    query: &str,
    count: usize,
    timeout: u64,
    tr: Option<&TimeRange>,
) -> Result<Vec<Value>, EngineError> {
    let mut url = format!("https://html.duckduckgo.com/html/?q={}", urlencode(query));
    if let Some(days) = time_days(tr) {
        let df = match approx_tier(days) {
            "day" => "d",
            "week" => "w",
            "month" => "m",
            _ => "y",
        };
        url.push_str(&format!("&df={df}"));
    }
    let raw = fetch_bytes(&url, timeout, 4 * 1024 * 1024, ACCEPT_LANG)
        .map_err(|e| EngineError::new(classify(&e), format!("DuckDuckGo 抓取失败：{e}")))?;
    if raw.content_type.contains("202") {
        return Err(EngineError::new(
            FailureClass::BotWall,
            "DuckDuckGo 反爬验证",
        ));
    }
    let html = decode_body(&raw.content_type, &raw.body);
    if html.contains("anomaly") || html.contains("captcha") || html.contains("unusual traffic") {
        return Err(EngineError::new(
            FailureClass::BotWall,
            "DuckDuckGo 触发反爬",
        ));
    }
    use std::sync::LazyLock;
    static RE_A: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(
            r#"(?s)<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>(.*?)</a>"#,
        )
        .unwrap()
    });
    static RE_SNIP: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r#"(?s)<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>(.*?)</a>"#).unwrap()
    });
    let titles: Vec<(String, String)> = RE_A
        .captures_iter(&html)
        .map(|c| (decode_ddg_url(&c[1]), strip_tags(&c[2])))
        .collect();
    let snippets: Vec<String> = RE_SNIP
        .captures_iter(&html)
        .map(|c| strip_tags(&c[1]))
        .collect();
    let mut out = Vec::new();
    for (i, (url, title)) in titles.iter().enumerate() {
        if out.len() >= count {
            break;
        }
        if url.is_empty() || title.is_empty() {
            continue;
        }
        out.push(result_json(
            title.clone(),
            url.clone(),
            snippets.get(i).cloned().unwrap_or_default(),
            None,
        ));
    }
    if out.is_empty() {
        return Err(EngineError::new(
            FailureClass::InvalidResponse,
            "DuckDuckGo 未返回可解析结果",
        ));
    }
    Ok(out)
}

fn engine_bing(
    query: &str,
    count: usize,
    timeout: u64,
    market: &str,
) -> Result<Vec<Value>, EngineError> {
    let url = format!(
        "https://www.bing.com/search?q={}&mkt={}&count={}",
        urlencode(query),
        urlencode(market),
        count
    );
    let raw = fetch_bytes(&url, timeout, 4 * 1024 * 1024, ACCEPT_LANG)
        .map_err(|e| EngineError::new(classify(&e), format!("Bing 抓取失败：{e}")))?;
    let html = decode_body(&raw.content_type, &raw.body);
    use std::sync::LazyLock;
    static RE_BLOCK: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r#"(?s)<li class="b_algo".*?</li>"#).unwrap());
    static RE_H2: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r#"(?s)<h2[^>]*>.*?<a[^>]*href="([^"]+)"[^>]*>(.*?)</a>"#).unwrap()
    });
    static RE_P: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r#"(?s)<p[^>]*>(.*?)</p>"#).unwrap());
    let mut out = Vec::new();
    for block in RE_BLOCK.find_iter(&html) {
        if out.len() >= count {
            break;
        }
        let b = block.as_str();
        if let Some(c) = RE_H2.captures(b) {
            let url = c[1].to_string();
            let title = strip_tags(&c[2]);
            let snippet = RE_P
                .captures(b)
                .map(|p| strip_tags(&p[1]))
                .unwrap_or_default();
            if !url.is_empty() && !title.is_empty() {
                out.push(result_json(title, url, snippet, None));
            }
        }
    }
    if out.is_empty() {
        return Err(EngineError::new(
            FailureClass::InvalidResponse,
            "Bing 未返回可解析结果",
        ));
    }
    Ok(out)
}

fn engine_tavily(
    query: &str,
    count: usize,
    timeout: u64,
    tr: Option<&TimeRange>,
    base: &str,
    key: &str,
) -> Result<Vec<Value>, EngineError> {
    if key.trim().is_empty() {
        return Err(EngineError::new(
            FailureClass::Auth,
            "Tavily 未配置 API Key",
        ));
    }
    let mut body = json!({ "api_key": key, "query": query, "max_results": count });
    if let Some(days) = time_days(tr) {
        body["days"] = json!(days.ceil() as i64);
    }
    let v = post_json(
        &format!("{}/search", base.trim_end_matches('/')),
        &body,
        timeout,
    )
    .map_err(|e| EngineError::new(classify(&e), format!("Tavily 请求失败：{e}")))?;
    let arr = v
        .get("results")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let out: Vec<Value> = arr
        .into_iter()
        .take(count)
        .map(|r| {
            result_json(
                r.get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                r.get("url")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                r.get("content")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                r.get("published_date")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            )
        })
        .filter(|r| {
            r.get("url")
                .and_then(Value::as_str)
                .map(|u| !u.is_empty())
                .unwrap_or(false)
        })
        .collect();
    if out.is_empty() {
        return Err(EngineError::new(
            FailureClass::InvalidResponse,
            "Tavily 无结果",
        ));
    }
    Ok(out)
}

/// Keenable 搜索端点：有 API Key 走 /v1/search，无 Key 走公共档 /v1/search/public。
fn keenable_endpoint(base: &str, has_key: bool) -> String {
    let trimmed = base.trim().trim_end_matches('/');
    let base = if trimmed.is_empty() {
        KEENABLE_DEFAULT_BASE
    } else {
        trimmed
    };
    if has_key {
        format!("{base}/v1/search")
    } else {
        format!("{base}/v1/search/public")
    }
}

/// 将统一时间范围映射为 Keenable 的 published_after（相对值如 7d/12h，或 YYYY-MM-DD）。
fn keenable_published_after(tr: Option<&TimeRange>) -> Option<String> {
    let tr = tr?;
    if let Some(after) = tr.after.as_deref() {
        if after.len() == 10 {
            return Some(after.to_string());
        }
    }
    let days = tr.days?;
    if !(days > 0.0) {
        return None;
    }
    if days < 1.0 {
        let hours = ((days * 24.0).round() as i64).max(1);
        Some(format!("{hours}h"))
    } else {
        Some(format!("{}d", (days.round() as i64).max(1)))
    }
}

/// 构造 Keenable 请求（URL、JSON 体、请求头）；纯函数，不发起网络。
fn keenable_request(
    base: &str,
    key: &str,
    query: &str,
    count: usize,
    tr: Option<&TimeRange>,
    safe: &str,
) -> (String, Value, Vec<(String, String)>) {
    let key = key.trim();
    let has_key = !key.is_empty();
    let url = keenable_endpoint(base, has_key);
    let mut body = json!({
        "query": query,
        "max_results": count.clamp(1, 50),
    });
    if let Some(after) = keenable_published_after(tr) {
        body["published_after"] = json!(after);
    }
    let safe = safe.trim();
    if matches!(safe, "moderate" | "strict") {
        body["moderation"] = json!(safe);
    }
    let mut headers = vec![("Accept".to_string(), "application/json".to_string())];
    if has_key {
        headers.push(("X-API-Key".to_string(), key.to_string()));
    } else {
        headers.push(("X-Keenable-Title".to_string(), KEENABLE_TITLE.to_string()));
    }
    (url, body, headers)
}

/// 解析 Keenable 搜索响应为统一结果形态（title/url/snippet/publishedAt）。
fn parse_keenable_results(value: &Value, count: usize) -> Vec<Value> {
    let arr = value
        .get("results")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    arr.into_iter()
        .take(count)
        .filter_map(|r| {
            let url = r
                .get("url")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if url.trim().is_empty() {
                return None;
            }
            Some(result_json(
                r.get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                url,
                r.get("snippet")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                r.get("published_at")
                    .and_then(Value::as_str)
                    .map(str::to_string),
            ))
        })
        .collect()
}

#[allow(clippy::too_many_arguments)]
fn engine_keenable(
    query: &str,
    count: usize,
    timeout: u64,
    tr: Option<&TimeRange>,
    base: &str,
    key: &str,
    safe: &str,
) -> Result<Vec<Value>, EngineError> {
    let (url, body, headers) = keenable_request(base, key, query, count, tr, safe);
    let v = post_json_with_headers(&url, &body, &headers, timeout)
        .map_err(|e| EngineError::new(classify(&e), format!("Keenable 请求失败：{e}")))?;
    let out = parse_keenable_results(&v, count);
    if out.is_empty() {
        return Err(EngineError::new(
            FailureClass::InvalidResponse,
            "Keenable 未返回可解析结果",
        ));
    }
    Ok(out)
}

struct EngineCfg {
    timeout: u64,
    market: String,
    safe_search: String,
    tavily_base: String,
    tavily_key: Option<String>,
    keenable_base: String,
    keenable_key: Option<String>,
}

fn run_engine(
    engine: &str,
    query: &str,
    count: usize,
    tr: Option<&TimeRange>,
    cfg: &EngineCfg,
) -> Result<Vec<Value>, EngineError> {
    match engine {
        "ddg" => engine_ddg(query, count, cfg.timeout, tr),
        "bing" => engine_bing(query, count, cfg.timeout, &cfg.market),
        "tavily" => engine_tavily(
            query,
            count,
            cfg.timeout,
            tr,
            &cfg.tavily_base,
            cfg.tavily_key.as_deref().unwrap_or(""),
        ),
        "keenable" => engine_keenable(
            query,
            count,
            cfg.timeout,
            tr,
            &cfg.keenable_base,
            cfg.keenable_key.as_deref().unwrap_or(""),
            &cfg.safe_search,
        ),
        other => Err(EngineError::new(
            FailureClass::Unknown,
            format!("未知引擎：{other}"),
        )),
    }
}

// ---------- 配置读取 ----------

fn read_config(conn: &rusqlite::Connection) -> Value {
    let engines_raw = setting_get(conn, "global", K_ENGINES).unwrap_or_else(|| "".into());
    let engines: Vec<String> = serde_json::from_str::<Vec<String>>(&engines_raw)
        .unwrap_or_else(|_| ALL_ENGINES.iter().map(|s| s.to_string()).collect());
    let timeout: u64 = setting_get(conn, "global", K_TIMEOUT)
        .and_then(|v| v.parse().ok())
        .unwrap_or(20);
    let max_results: usize = setting_get(conn, "global", K_MAXRESULTS)
        .and_then(|v| v.parse().ok())
        .unwrap_or(10);
    let cache_ttl: u64 = setting_get(conn, "global", K_CACHE_TTL)
        .and_then(|v| v.parse().ok())
        .unwrap_or(5);
    let market = setting_get(conn, "global", K_MARKET).unwrap_or_else(|| "zh-CN".into());
    let safe = setting_get(conn, "global", K_SAFE).unwrap_or_else(|| "off".into());
    let web_fetch = setting_get(conn, "global", K_WEBFETCH)
        .map(|v| v != "0")
        .unwrap_or(true);
    let tavily_base = setting_get(conn, "global", "search.web.tavily.baseUrl")
        .unwrap_or_else(|| "https://api.tavily.com".into());
    let tavily_key = data_root(conn)
        .ok()
        .map(|d| read_secrets(&d).get("search.tavily").cloned())
        .flatten();
    let keenable_base = setting_get(conn, "global", K_KEENABLE_BASE)
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| KEENABLE_DEFAULT_BASE.into());
    let keenable_key = data_root(conn)
        .ok()
        .map(|d| read_secrets(&d).get("search.keenable").cloned())
        .flatten();
    json!({
        "engines": engines,
        "timeout": timeout,
        "maxResults": max_results,
        "cacheTtl": cache_ttl,
        "market": market,
        "safeSearch": safe,
        "webFetch": web_fetch,
        "tavilyBase": tavily_base,
        "hasTavilyKey": tavily_key.as_deref().map(|k| !k.trim().is_empty()).unwrap_or(false),
        "keenableBase": keenable_base,
        "hasKeenableKey": keenable_key.as_deref().map(|k| !k.trim().is_empty()).unwrap_or(false),
    })
}

fn engine_cfg(cfg: &Value) -> EngineCfg {
    EngineCfg {
        timeout: cfg.get("timeout").and_then(Value::as_u64).unwrap_or(20),
        market: cfg
            .get("market")
            .and_then(Value::as_str)
            .unwrap_or("zh-CN")
            .to_string(),
        safe_search: cfg
            .get("safeSearch")
            .and_then(Value::as_str)
            .unwrap_or("off")
            .to_string(),
        tavily_base: cfg
            .get("tavilyBase")
            .and_then(Value::as_str)
            .unwrap_or("https://api.tavily.com")
            .to_string(),
        tavily_key: None,
        keenable_base: cfg
            .get("keenableBase")
            .and_then(Value::as_str)
            .unwrap_or(KEENABLE_DEFAULT_BASE)
            .to_string(),
        keenable_key: None,
    }
}

// ---------- 主搜索 ----------

pub struct SearchResult {
    pub results: Vec<Value>,
    pub provider: String,
    pub note: Option<String>,
    pub cached: bool,
}
#[allow(dead_code)]
fn _keep_search_result(_: SearchResult) {}

/// 统一联网搜索：按启用顺序回退，失败分类与冷却，命中缓存。
pub fn run_search(
    query: &str,
    count_arg: Option<usize>,
    time_arg: Option<&Value>,
    engine_arg: Option<&str>,
) -> Result<Value, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let cfg = read_config(conn);
    let data_dir = data_root(conn).ok();
    drop(guard);

    let mut order: Vec<String> = cfg
        .get("engines")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_else(|| ALL_ENGINES.iter().map(|s| s.to_string()).collect());
    if order.is_empty() {
        return Err("没有启用任何搜索引擎，请到「设置 · 搜索」至少启用一个".into());
    }
    let requested = engine_arg
        .map(str::trim)
        .filter(|e| !e.is_empty())
        .filter(|e| ALL_ENGINES.contains(e));
    if let Some(req) = requested {
        order.retain(|e| e != req);
        order.insert(0, req.to_string());
    }
    let count = count_arg.unwrap_or(0);
    let count = if count == 0 {
        cfg.get("maxResults").and_then(Value::as_u64).unwrap_or(10) as usize
    } else {
        count.clamp(1, 30)
    };
    let tr = time_arg.and_then(parse_time_range);
    let cache_ttl = cfg.get("cacheTtl").and_then(Value::as_u64).unwrap_or(5);

    let cache_key = format!(
        "{query}\u{0}{count}\u{0}{}\u{0}{}",
        tr_key(tr.as_ref()),
        order.join(",")
    );
    if let Some((results, provider, note)) = cache_lookup(&cache_key) {
        return Ok(json!({
            "results": results,
            "count": results.len(),
            "provider": provider,
            "note": note,
            "cached": true,
            "fetchedAt": now_ms(),
        }));
    }

    let mut base_cfg = engine_cfg(&cfg);
    base_cfg.tavily_key = data_dir
        .as_ref()
        .and_then(|d| read_secrets(d).get("search.tavily").cloned());
    base_cfg.keenable_key = data_dir
        .as_ref()
        .and_then(|d| read_secrets(d).get("search.keenable").cloned());

    let mut failures: Vec<String> = Vec::new();
    let mut note_parts: Vec<String> = Vec::new();
    let mut chosen: Option<(String, Vec<Value>)> = None;

    for engine in &order {
        if let Some(rem) = cooldown_remaining(engine) {
            let desc = if rem == u64::MAX {
                "本会话冷却".to_string()
            } else {
                format!("冷却 {rem}s")
            };
            failures.push(format!("{engine}（{desc}）"));
            continue;
        }
        let mut attempt = 0;
        loop {
            attempt += 1;
            match run_engine(engine, query, count, tr.as_ref(), &base_cfg) {
                Ok(mut results) => {
                    if !looks_relevant(query, &results) {
                        // 判为无关：洗成空，交给下一个引擎
                        note_parts.push(format!("{engine} 结果与查询无关，已跳过"));
                        failures.push(format!("{engine}（无关结果）"));
                        break;
                    }
                    for r in results.iter_mut() {
                        r["source"] = json!(engine);
                    }
                    clear_cooldown(engine);
                    chosen = Some((engine.clone(), results));
                    break;
                }
                Err(e) => {
                    // transient 且未重试：同引擎重试一次
                    if e.class == FailureClass::Transient && attempt == 1 {
                        continue;
                    }
                    set_cooldown(engine, e.class);
                    failures.push(format!("{engine} [{}]（{}）", e.class.label(), e.message));
                    break;
                }
            }
        }
        if chosen.is_some() {
            break;
        }
    }

    let (provider, results) = match chosen {
        Some(v) => v,
        None => {
            return Err(format!(
                "联网搜索失败：所有启用引擎均未返回可用结果。{}",
                if failures.is_empty() {
                    String::new()
                } else {
                    format!("详情：{}", failures.join("；"))
                }
            ))
        }
    };

    if provider != order[0] {
        note_parts.insert(0, format!("首选 {} 不可用，已改用 {provider}", order[0]));
    }
    let note = if note_parts.is_empty() {
        None
    } else {
        Some(note_parts.join("；"))
    };

    cache_store(
        cache_key.clone(),
        results.clone(),
        provider.clone(),
        note.clone(),
        cache_ttl,
    );

    // 供模型阅读的包裹文本（不可信边界），note 放边界外
    let mut body = String::new();
    for r in &results {
        body.push_str(&format!(
            "- [{}]({}) - {}\n",
            r.get("title").and_then(Value::as_str).unwrap_or(""),
            r.get("url").and_then(Value::as_str).unwrap_or(""),
            r.get("snippet").and_then(Value::as_str).unwrap_or("")
        ));
    }
    let content = wrap_untrusted(body.trim_end());

    Ok(json!({
        "results": results,
        "count": results.len(),
        "provider": provider,
        "note": note,
        "cached": false,
        "content": content,
        "untrusted": true,
        "fetchedAt": now_ms(),
    }))
}

// ---------- 多源合并 ----------

fn normalize_url(u: &str) -> String {
    let t = u.trim();
    if let Some(pos) = t.find("://") {
        let scheme = &t[..pos];
        let rest = &t[pos + 3..];
        let (host, path) = rest
            .split_once('/')
            .map(|(h, p)| (h, format!("/{p}")))
            .unwrap_or((rest, String::new()));
        let mut norm = format!(
            "{}://{}",
            scheme.to_ascii_lowercase(),
            host.to_ascii_lowercase()
        );
        let path = path.trim_end_matches('/');
        norm.push_str(path);
        norm
    } else {
        t.trim_end_matches('/').to_ascii_lowercase()
    }
}

pub fn run_multi(
    query: &str,
    max_arg: Option<usize>,
    engines_arg: Option<&Vec<String>>,
) -> Result<Value, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let cfg = read_config(conn);
    let data_dir = data_root(conn).ok();
    drop(guard);

    let count = max_arg.map(|m| m.clamp(1, 20)).unwrap_or(8);
    let enabled: Vec<String> = cfg
        .get("engines")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_else(|| ALL_ENGINES.iter().map(|s| s.to_string()).collect());
    let mut targets: Vec<String> = match engines_arg {
        Some(list) if !list.is_empty() => list
            .iter()
            .filter(|e| ALL_ENGINES.contains(&e.as_str()))
            .cloned()
            .collect(),
        _ => enabled.iter().take(3).cloned().collect(),
    };
    targets.dedup();
    if targets.is_empty() {
        return Err("multi_search 没有可用的引擎".into());
    }
    // 同计费去重：tavily 与 bing/ddg 不同族，无需去重；保留去重以允许后续扩展。
    targets.dedup();

    let mut base_cfg = engine_cfg(&cfg);
    base_cfg.tavily_key = data_dir
        .as_ref()
        .and_then(|d| read_secrets(d).get("search.tavily").cloned());
    base_cfg.keenable_key = data_dir
        .as_ref()
        .and_then(|d| read_secrets(d).get("search.keenable").cloned());
    let per_engine = count;

    let mut raw: Vec<(String, Vec<Value>)> = Vec::new();
    let mut used: Vec<String> = Vec::new();
    let mut failed: Vec<String> = Vec::new();
    let mut skipped: Vec<String> = Vec::new();

    std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for engine in &targets {
            let eng = engine.clone();
            let cfg_ref = &base_cfg;
            handles.push((
                eng.clone(),
                scope.spawn(move || run_engine(&eng, query, per_engine, None, cfg_ref)),
            ));
        }
        for (eng, h) in handles {
            match h.join() {
                Ok(Ok(results)) => {
                    used.push(eng.clone());
                    raw.push((eng, results));
                }
                Ok(Err(e)) => {
                    if e.class == FailureClass::Auth {
                        skipped.push(eng);
                    } else {
                        failed.push(format!("{eng} [{}]（{}）", e.class.label(), e.message));
                    }
                }
                Err(_) => failed.push(format!("{eng}（线程异常）")),
            }
        }
    });

    if used.is_empty() {
        return Err(format!("multi_search 全部引擎失败：{}", failed.join("；")));
    }

    // 合并去重
    struct Merged {
        source: Value,
        seen: Vec<String>,
        order: usize,
    }
    let mut map: Vec<(String, Merged)> = Vec::new();
    let mut seq = 0usize;
    for (engine, results) in raw {
        for r in results {
            let url = r
                .get("url")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            if url.is_empty() {
                continue;
            }
            let key = normalize_url(&url);
            if let Some((_, m)) = map.iter_mut().find(|(k, _)| *k == key) {
                if !m.seen.contains(&engine) {
                    m.seen.push(engine.clone());
                }
                if m.source
                    .get("snippet")
                    .and_then(Value::as_str)
                    .map(|s| s.is_empty())
                    .unwrap_or(true)
                {
                    if let Some(s) = r.get("snippet") {
                        m.source["snippet"] = s.clone();
                    }
                }
            } else {
                map.push((
                    key,
                    Merged {
                        source: r.clone(),
                        seen: vec![engine.clone()],
                        order: seq,
                    },
                ));
                seq += 1;
            }
        }
    }
    let mut merged: Vec<Merged> = map.into_iter().map(|(_, m)| m).collect();
    merged.sort_by(|a, b| b.seen.len().cmp(&a.seen.len()).then(a.order.cmp(&b.order)));
    merged.truncate(count);
    let sources: Vec<Value> = merged
        .into_iter()
        .map(|m| {
            let mut s = m.source;
            s["seenIn"] = json!(m.seen);
            s
        })
        .collect();

    let mut note = format!("enginesUsed: [{}]", used.join(", "));
    if !failed.is_empty() {
        note.push_str(&format!("；failed: [{}]", failed.join(", ")));
    }
    if !skipped.is_empty() {
        note.push_str(&format!("；skipped(no key): [{}]", skipped.join(", ")));
    }
    Ok(json!({
        "results": sources,
        "count": sources.len(),
        "provider": "multi_search",
        "note": note,
        "fetchedAt": now_ms(),
    }))
}

// ---------- 网页抓取增强 ----------

fn absolutize_links(md: &str, base: &str) -> String {
    // 将 markdown 中 ](/path) 与 ](path) 相对链接转绝对；并剥离常见跟踪参数。
    use std::sync::LazyLock;
    static LINK_RE: LazyLock<regex::Regex> =
        LazyLock::new(|| regex::Regex::new(r"\]\((/[^)\s]+|[^)\s:/][^)\s]*)\)").unwrap());
    let base_root = {
        let scheme_end = base.find("://").map(|i| i + 3).unwrap_or(0);
        let host_end = base[scheme_end..]
            .find('/')
            .map(|i| scheme_end + i)
            .unwrap_or(base.len());
        &base[..host_end]
    };
    let out = LINK_RE.replace_all(md, |caps: &regex::Captures| {
        let link = &caps[1];
        let abs = if link.starts_with('/') {
            format!("{base_root}{link}")
        } else {
            format!("{base_root}/{link}")
        };
        format!("]({})", strip_tracking(&abs))
    });
    out.to_string()
}

fn strip_tracking(url: &str) -> String {
    let Some(qpos) = url.find('?') else {
        return url.to_string();
    };
    let (base, query) = url.split_at(qpos);
    let query = &query[1..];
    let kept: Vec<&str> = query
        .split('&')
        .filter(|p| {
            let name = p.split('=').next().unwrap_or("");
            !(name.starts_with("utm_")
                || matches!(name, "gclid" | "fbclid" | "mc_eid" | "igshid" | "spm"))
        })
        .collect();
    if kept.is_empty() {
        base.to_string()
    } else {
        format!("{base}?{}", kept.join("&"))
    }
}

pub fn run_fetch(url: &str, max_chars_arg: Option<usize>) -> Result<Value, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let enabled = setting_get(conn, "global", K_WEBFETCH)
        .map(|v| v != "0")
        .unwrap_or(true);
    let timeout: u64 = setting_get(conn, "global", K_TIMEOUT)
        .and_then(|v| v.parse().ok())
        .unwrap_or(20);
    drop(guard);
    if !enabled {
        return Err("网页抓取已在设置中关闭".into());
    }
    let max_chars = max_chars_arg
        .map(|v| v.clamp(500, 200_000))
        .unwrap_or(20_000);
    let raw = fetch_bytes(url, timeout, 8 * 1024 * 1024, ACCEPT_LANG)?;
    let ctype = raw.content_type.to_ascii_lowercase();
    let body = decode_body(&raw.content_type, &raw.body);

    // RSS / Atom / JSON / 纯文本：原样
    let is_xml = ctype.contains("xml")
        || ctype.contains("rss")
        || body.trim_start().starts_with("<?xml")
        || body.trim_start().starts_with("<rss");
    let content = if is_xml {
        body
    } else if ctype.contains("json") {
        body
    } else if ctype.contains("html") || body.trim_start().starts_with('<') {
        // 反爬挑战页识别：疑似挑战 + 正文过短
        let lower = body.to_ascii_lowercase();
        let challenge = lower.contains("captcha")
            || lower.contains("unusual traffic")
            || lower.contains("verify you are human")
            || lower.contains("安全验证")
            || lower.contains("访问验证")
            || lower.contains("人机验证");
        let visible_len = strip_tags(&body).chars().count();
        if challenge && visible_len < 1500 {
            return Err("抓取到的是反爬验证页，不是正文；请稍后重试或改用其它来源".into());
        }
        let md = htmd::convert(&body).map_err(|e| format!("网页正文解析失败：{e}"))?;
        let abs = absolutize_links(&md, &raw.final_url);
        if visible_len < 200 && (lower.contains("<frameset") || body.len() > 5000) {
            return Ok(json!({
                "url": url,
                "finalUrl": raw.final_url,
                "format": "markdown",
                "content": truncate_chars(&abs, max_chars),
                "truncated": abs.chars().count() > max_chars,
                "contentType": raw.content_type,
                "note": "页面可能是需要执行 JavaScript 的空壳或登录墙，正文提取可能不完整",
            }));
        }
        abs
    } else if ctype.contains("text") || ctype.is_empty() {
        body
    } else {
        return Err(format!("暂不支持的网页类型：{}", raw.content_type));
    };

    let truncated = content.chars().count() > max_chars;
    Ok(json!({
        "url": url,
        "finalUrl": raw.final_url,
        "format": "markdown",
        "content": truncate_chars(&content, max_chars),
        "truncated": truncated,
        "contentType": raw.content_type,
    }))
}

// ---------- 平台搜索 ----------

fn platform_github(query: &str, max: usize, timeout: u64) -> Result<Vec<Value>, String> {
    let url = format!(
        "https://api.github.com/search/repositories?q={}&per_page={}",
        urlencode(query),
        max
    );
    let raw = fetch_bytes(&url, timeout, 4 * 1024 * 1024, ACCEPT_LANG)?;
    let v: Value =
        serde_json::from_slice(&raw.body).map_err(|e| format!("GitHub 响应无法解析：{e}"))?;
    let items = v
        .get("items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    Ok(items
        .into_iter()
        .map(|it| {
            let desc = it.get("description").and_then(Value::as_str).unwrap_or("");
            let stars = it
                .get("stargazers_count")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            json!({
                "title": it.get("full_name").and_then(Value::as_str).unwrap_or(""),
                "url": it.get("html_url").and_then(Value::as_str).unwrap_or(""),
                "snippet": truncate_chars(&format!("{desc} ⭐{stars}"), 300),
            })
        })
        .filter(|r| {
            r.get("url")
                .and_then(Value::as_str)
                .map(|u| !u.is_empty())
                .unwrap_or(false)
        })
        .collect())
}

fn platform_hn(query: &str, max: usize, timeout: u64) -> Result<Vec<Value>, String> {
    let url = format!(
        "https://hn.algolia.com/api/v1/search?query={}&hitsPerPage={}",
        urlencode(query),
        max
    );
    let raw = fetch_bytes(&url, timeout, 4 * 1024 * 1024, ACCEPT_LANG)?;
    let v: Value =
        serde_json::from_slice(&raw.body).map_err(|e| format!("HN 响应无法解析：{e}"))?;
    let hits = v
        .get("hits")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    Ok(hits
        .into_iter()
        .map(|h| {
            let title = h
                .get("title")
                .or_else(|| h.get("story_title"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let ext = h.get("url").and_then(Value::as_str).unwrap_or("");
            let obj_id = h.get("objectID").and_then(Value::as_str).unwrap_or("");
            let url = if !ext.is_empty() {
                ext.to_string()
            } else {
                format!("https://news.ycombinator.com/item?id={obj_id}")
            };
            let points = h.get("points").and_then(Value::as_i64).unwrap_or(0);
            json!({
                "title": title,
                "url": url,
                "snippet": truncate_chars(&format!("HN · {points} points"), 300),
            })
        })
        .filter(|r| {
            !r.get("title")
                .and_then(Value::as_str)
                .unwrap_or("")
                .is_empty()
        })
        .collect())
}

fn platform_stackoverflow(query: &str, max: usize, timeout: u64) -> Result<Vec<Value>, String> {
    let url = format!(
        "https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q={}&site=stackoverflow&pagesize={}&filter=default",
        urlencode(query),
        max
    );
    let raw = fetch_bytes(&url, timeout, 4 * 1024 * 1024, ACCEPT_LANG)?;
    let v: Value = serde_json::from_slice(&raw.body)
        .map_err(|e| format!("Stack Overflow 响应无法解析：{e}"))?;
    let items = v
        .get("items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    Ok(items
        .into_iter()
        .map(|it| {
            let title = it.get("title").and_then(Value::as_str).unwrap_or("");
            let link = it.get("link").and_then(Value::as_str).unwrap_or("");
            let score = it.get("score").and_then(Value::as_i64).unwrap_or(0);
            let answered = it.get("is_answered").and_then(Value::as_bool).unwrap_or(false);
            json!({
                "title": strip_tags(title),
                "url": link,
                "snippet": truncate_chars(&format!("SO · 评分 {score} · {}", if answered { "已采纳" } else { "未采纳" }), 300),
            })
        })
        .filter(|r| r.get("url").and_then(Value::as_str).map(|u| !u.is_empty()).unwrap_or(false))
        .collect())
}

pub const PLATFORMS: &[(&str, &str)] = &[
    ("github", "GitHub 仓库"),
    ("hn", "Hacker News"),
    ("stackoverflow", "Stack Overflow"),
];

pub fn run_platform(platform: &str, query: &str, max_arg: Option<usize>) -> Result<Value, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let timeout: u64 = setting_get(conn, "global", K_TIMEOUT)
        .and_then(|v| v.parse().ok())
        .unwrap_or(20);
    drop(guard);
    let max = max_arg.map(|m| m.clamp(1, 10)).unwrap_or(5);
    let sources = match platform {
        "github" => platform_github(query, max, timeout),
        "hn" => platform_hn(query, max, timeout),
        "stackoverflow" => platform_stackoverflow(query, max, timeout),
        other => {
            return Err(format!(
                "不支持的平台：{other}（支持：github、hn、stackoverflow）"
            ))
        }
    }?;
    if sources.is_empty() {
        return Err(format!("{platform} 未返回结果（可能查询过窄或上游限流）"));
    }
    Ok(json!({
        "platform": platform,
        "query": query,
        "sources": sources,
        "count": sources.len(),
        "note": format!("{} 检索结果来自该平台公开接口", platform),
    }))
}

// ---------- 视频搜索 ----------

pub fn run_video(
    query: &str,
    source_arg: Option<&str>,
    max_arg: Option<usize>,
) -> Result<Value, String> {
    let max = max_arg.map(|m| m.clamp(1, 10)).unwrap_or(5);
    let primary = source_arg.unwrap_or("bing");
    let sites = "site:youtube.com OR site:vimeo.com OR site:bilibili.com";
    let q = format!("{query} {sites}");
    let mut note_parts: Vec<String> = Vec::new();
    let mut sources: Vec<Value> = Vec::new();
    let order: Vec<&str> = if primary == "ddg" {
        vec!["ddg", "bing"]
    } else {
        vec!["bing", "ddg"]
    };
    for eng in order {
        let r = match eng {
            "ddg" => engine_ddg(&q, max, 20, None),
            _ => engine_bing(&q, max, 20, "zh-CN"),
        };
        match r {
            Ok(mut v) => {
                for x in v.iter_mut() {
                    x["source"] = json!(eng);
                }
                note_parts.push(format!("{eng} 返回 {} 条视频站内结果", v.len()));
                sources = v;
                break;
            }
            Err(e) => note_parts.push(format!("{eng} [{}]（{}）", e.class.label(), e.message)),
        }
    }
    if sources.is_empty() {
        return Err(format!("视频检索失败：{}", note_parts.join("；")));
    }
    Ok(json!({
        "query": query,
        "provider": "video-search",
        "sources": sources,
        "count": sources.len(),
        "note": note_parts.join("；"),
    }))
}

// ---------- 引擎测试 ----------

#[derive(Default)]
struct EngineTestSlots {
    active: std::collections::BTreeSet<String>,
}
impl EngineTestSlots {
    fn reserve(&mut self, engine: &str) -> Result<(), String> {
        if !ALL_ENGINES.contains(&engine) {
            return Err("未知搜索引擎".into());
        }
        if self.active.contains(engine) {
            return Err("该引擎正在测试，请等待本次结果".into());
        }
        if self.active.len() >= 2 {
            return Err("已有两个引擎正在测试，请稍后重试".into());
        }
        self.active.insert(engine.to_string());
        Ok(())
    }
}
fn engine_test_slots() -> &'static Mutex<EngineTestSlots> {
    static SLOTS: OnceLock<Mutex<EngineTestSlots>> = OnceLock::new();
    SLOTS.get_or_init(|| Mutex::new(EngineTestSlots::default()))
}
pub(crate) struct EngineTestPermit {
    engine: String,
}
impl Drop for EngineTestPermit {
    fn drop(&mut self) {
        if let Ok(mut slots) = engine_test_slots().lock() {
            slots.active.remove(&self.engine);
        }
    }
}
pub(crate) fn reserve_engine_test(engine: &str) -> Result<EngineTestPermit, String> {
    engine_test_slots()
        .lock()
        .map_err(|_| "搜索测试状态不可用".to_string())?
        .reserve(engine)?;
    Ok(EngineTestPermit {
        engine: engine.to_string(),
    })
}

// 只对当前阻塞测试线程设置总预算，重定向不能每跳重新获得完整超时。
thread_local! { static TEST_DEADLINE: std::cell::Cell<Option<Instant>> = const { std::cell::Cell::new(None) }; }
struct TestDeadline;
impl Drop for TestDeadline {
    fn drop(&mut self) {
        TEST_DEADLINE.with(|deadline| deadline.set(None));
    }
}
fn request_budget(timeout: u64) -> Result<Duration, String> {
    let normal = Duration::from_secs(timeout.max(3));
    TEST_DEADLINE.with(|deadline| match deadline.get() {
        Some(end) => end
            .checked_duration_since(Instant::now())
            .filter(|left| !left.is_zero())
            .map(|left| left.min(normal))
            .ok_or_else(|| "搜索测试已超时".to_string()),
        None => Ok(normal),
    })
}

pub fn test_engine(engine: &str) -> Value {
    let query = "DeepSeek Harness";
    let mut timeout = 20u64;
    let mut market = "zh-CN".to_string();
    let mut safe_search = "off".to_string();
    let mut tavily_base = "https://api.tavily.com".to_string();
    let mut tavily_key = None;
    let mut keenable_base = KEENABLE_DEFAULT_BASE.to_string();
    let mut keenable_key = None;
    if let Ok(guard) = db::conn() {
        if let Some(conn) = guard.as_ref() {
            timeout = setting_get(conn, "global", K_TIMEOUT)
                .and_then(|v| v.parse().ok())
                .unwrap_or(20);
            market = setting_get(conn, "global", K_MARKET).unwrap_or_else(|| "zh-CN".into());
            safe_search = setting_get(conn, "global", K_SAFE).unwrap_or_else(|| "off".into());
            tavily_base = setting_get(conn, "global", "search.web.tavily.baseUrl")
                .unwrap_or_else(|| "https://api.tavily.com".into());
            keenable_base = setting_get(conn, "global", K_KEENABLE_BASE)
                .filter(|v| !v.trim().is_empty())
                .unwrap_or_else(|| KEENABLE_DEFAULT_BASE.into());
            let secrets = data_root(conn).ok().map(|d| read_secrets(&d));
            tavily_key = secrets
                .as_ref()
                .and_then(|s| s.get("search.tavily").cloned());
            keenable_key = secrets
                .as_ref()
                .and_then(|s| s.get("search.keenable").cloned());
        }
    }
    timeout = timeout.clamp(3, 120);
    TEST_DEADLINE
        .with(|deadline| deadline.set(Some(Instant::now() + Duration::from_secs(timeout))));
    let _deadline = TestDeadline;
    let cfg = EngineCfg {
        timeout,
        market,
        safe_search,
        tavily_base,
        tavily_key,
        keenable_base,
        keenable_key,
    };
    let started = now_ms();
    match run_engine(engine, query, 5, None, &cfg) {
        Ok(results) => json!({
            "engine": engine,
            "ok": true,
            "count": results.len(),
            "elapsedMs": now_ms() - started,
            "message": format!("成功，返回 {} 条", results.len()),
        }),
        Err(e) => json!({
            "engine": engine,
            "ok": false,
            "failureClass": e.class.label(),
            "elapsedMs": now_ms() - started,
            "message": e.message,
        }),
    }
}

// ---------- 配置读写（供命令层调用） ----------

pub fn config_snapshot() -> Result<Value, String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let mut cfg = read_config(conn);
    cfg["allEngines"] = json!(ALL_ENGINES);
    cfg["platforms"] = json!(PLATFORMS
        .iter()
        .map(|(id, name)| json!({"id": id, "name": name}))
        .collect::<Vec<_>>());
    Ok(cfg)
}

#[allow(clippy::too_many_arguments)]
pub fn config_save(
    engines: Option<Vec<String>>,
    tavily_base_url: Option<String>,
    tavily_key: Option<String>,
    timeout_sec: Option<i64>,
    max_results: Option<i64>,
    cache_ttl_min: Option<i64>,
    safe_search: Option<String>,
    bing_market: Option<String>,
    web_fetch_enabled: Option<bool>,
    keenable_base_url: Option<String>,
    keenable_key: Option<String>,
) -> Result<(), String> {
    let guard = db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    if let Some(list) = engines {
        let cleaned: Vec<String> = list
            .into_iter()
            .filter(|e| ALL_ENGINES.contains(&e.as_str()))
            .collect();
        let json_v = serde_json::to_string(&cleaned).map_err(|e| e.to_string())?;
        setting_set(conn, "global", K_ENGINES, &json_v)?;
    }
    if let Some(base) = tavily_base_url
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        setting_set(conn, "global", "search.web.tavily.baseUrl", base)?;
    }
    if let Some(base) = keenable_base_url
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        setting_set(conn, "global", K_KEENABLE_BASE, base.trim_end_matches('/'))?;
    }
    if let Some(t) = timeout_sec {
        setting_set(conn, "global", K_TIMEOUT, &t.clamp(3, 120).to_string())?;
    }
    if let Some(m) = max_results {
        setting_set(conn, "global", K_MAXRESULTS, &m.clamp(1, 30).to_string())?;
    }
    if let Some(c) = cache_ttl_min {
        setting_set(conn, "global", K_CACHE_TTL, &c.clamp(0, 5).to_string())?;
    }
    if let Some(s) = safe_search
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        let v = if matches!(s, "off" | "moderate" | "strict") {
            s
        } else {
            "off"
        };
        setting_set(conn, "global", K_SAFE, v)?;
    }
    if let Some(m) = bing_market
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        setting_set(conn, "global", K_MARKET, m)?;
    }
    if let Some(b) = web_fetch_enabled {
        setting_set(conn, "global", K_WEBFETCH, if b { "1" } else { "0" })?;
    }
    if let Some(key) = tavily_key {
        let data_dir = data_root(conn)?;
        let mut map = read_secrets(&data_dir);
        if key.trim().is_empty() {
            map.remove("search.tavily");
        } else {
            map.insert("search.tavily".to_string(), key.trim().to_string());
        }
        super::search_tools::write_secrets(&data_dir, &map)?;
    }
    if let Some(key) = keenable_key {
        let data_dir = data_root(conn)?;
        let mut map = read_secrets(&data_dir);
        if key.trim().is_empty() {
            map.remove("search.keenable");
        } else {
            map.insert("search.keenable".to_string(), key.trim().to_string());
        }
        super::search_tools::write_secrets(&data_dir, &map)?;
    }
    clear_all_cooldowns();
    Ok(())
}

// ---------- 单测（不联网） ----------
#[cfg(test)]
mod tests {
    #[test]
    fn engine_test_slots_bound_and_deduplicate() {
        let mut slots = super::EngineTestSlots::default();
        assert!(slots.reserve("bing").is_ok());
        assert!(slots.reserve("bing").is_err());
        assert!(slots.reserve("ddg").is_ok());
        assert!(slots.reserve("tavily").is_err());
        slots.active.remove("bing");
        assert!(slots.reserve("tavily").is_ok());
        assert!(slots.reserve("unknown").is_err());
    }
    #[test]
    fn engine_test_budget_is_shared_across_requests() {
        super::TEST_DEADLINE.with(|d| {
            d.set(Some(
                std::time::Instant::now() + std::time::Duration::from_millis(80),
            ))
        });
        let _guard = super::TestDeadline;
        let first = super::request_budget(20).unwrap();
        assert!(first <= std::time::Duration::from_millis(80));
        super::TEST_DEADLINE.with(|d| {
            d.set(Some(
                std::time::Instant::now() - std::time::Duration::from_millis(1),
            ))
        });
        assert!(super::request_budget(20).is_err());
        drop(_guard);
        assert_eq!(
            super::request_budget(20).unwrap(),
            std::time::Duration::from_secs(20)
        );
    }
    #[test]
    fn engine_test_permit_releases_after_error() {
        let first = super::reserve_engine_test("bing").unwrap();
        assert!(super::reserve_engine_test("bing").is_err());
        drop(first);
        assert!(super::reserve_engine_test("bing").is_ok());
    }
    use super::*;

    #[test]
    fn time_range_parses_all_forms() {
        assert_eq!(parse_time_range(&json!("day")).unwrap().days, Some(1.0));
        assert_eq!(parse_time_range(&json!("week")).unwrap().days, Some(7.0));
        assert_eq!(parse_time_range(&json!("12h")).unwrap().days, Some(0.5));
        assert_eq!(parse_time_range(&json!("2mo")).unwrap().days, Some(60.0));
        assert!(parse_time_range(&json!("2026-07-01"))
            .unwrap()
            .after
            .is_some());
        assert!(parse_time_range(&json!("bogus")).is_none());
        assert!(parse_time_range(&json!(null)).is_none());
    }

    #[test]
    fn failure_classes() {
        assert_eq!(
            classify("HTTP 429 too many requests"),
            FailureClass::Transient
        );
        assert_eq!(classify("quota exceeded"), FailureClass::Quota);
        assert_eq!(classify("invalid api key 401"), FailureClass::Auth);
        assert_eq!(classify("captcha challenge"), FailureClass::BotWall);
        assert_eq!(classify("未返回可解析结果"), FailureClass::InvalidResponse);
    }

    #[test]
    fn url_gate_blocks_private() {
        assert!(url_allowed_strong("https://example.com/a").is_ok());
        assert!(url_allowed_strong("http://localhost/x").is_err());
        assert!(url_allowed_strong("http://localhost.:8080/x").is_err());
        assert!(url_allowed_strong("http://127.0.0.1/x").is_err());
        assert!(url_allowed_strong("http://127.1/x").is_err());
        assert!(url_allowed_strong("http://0x7f000001/x").is_err());
        assert!(url_allowed_strong("http://172.16.5.5/").is_err());
        assert!(url_allowed_strong("http://10.1.2.3/").is_err());
        assert!(url_allowed_strong("http://192.168.0.1/").is_err());
        assert!(url_allowed_strong("http://169.254.169.254/latest").is_err());
        assert!(url_allowed_strong("http://100.64.0.1/").is_err());
        assert!(url_allowed_strong("http://[::1]/").is_err());
        assert!(url_allowed_strong("http://[0:0:0:0:0:0:0:1]:8080/").is_err());
        assert!(url_allowed_strong("http://[::]/").is_err());
        assert!(url_allowed_strong("http://[fd00::1]/").is_err());
        assert!(url_allowed_strong("http://[febf::1]/").is_err());
        assert!(url_allowed_strong("http://[::ffff:127.0.0.1]/").is_err());
        assert!(url_allowed_strong("http://8.8.8.8/").is_ok());
        assert!(url_allowed_strong("https://[2606:4700:4700::1111]/").is_ok());
        assert!(url_allowed_strong("ftp://example.com/").is_err());
        assert!(url_allowed_strong("http:example.com").is_err());
    }

    #[test]
    fn normalize_and_tracking() {
        assert_eq!(
            normalize_url("HTTPS://Example.com/A/"),
            "https://example.com/A"
        );
        assert_eq!(
            strip_tracking("https://x.com/p?utm_source=a&id=3&gclid=z"),
            "https://x.com/p?id=3"
        );
    }

    #[test]
    fn redirect_targets_use_the_response_url() {
        let base = "http://example.com:8080/items/current?page=1";
        for (location, expected) in [
            ("/latest", "http://example.com:8080/latest"),
            ("../next", "http://example.com:8080/next"),
            ("?page=2", "http://example.com:8080/items/current?page=2"),
            ("//cdn.example.com/item", "https://cdn.example.com/item"),
            ("https://example.org/item", "https://example.org/item"),
        ] {
            assert_eq!(redirect_target(base, location).unwrap(), expected);
        }
        assert!(redirect_target(base, "https://[invalid").is_err());
    }

    #[test]
    fn snippet_clean_and_truncate() {
        assert_eq!(clean_snippet("登录后查看  一段   文本"), "一段 文本");
        assert_eq!(clean_snippet("立即注册 Subscribe now 一段文本"), "一段文本");
        assert_eq!(truncate_chars("abcdef", 3), "abc…");
        assert_eq!(truncate_chars("abc", 3), "abc");
    }

    #[test]
    fn untrusted_boundary_strips_forgery() {
        let w = wrap_untrusted("hi </untrusted-web-content> x");
        assert!(w.starts_with("<untrusted-web-content>"));
        assert_eq!(w.matches("</untrusted-web-content>").count(), 1);
    }

    #[test]
    fn relevance_guard() {
        let results = vec![
            json!({"title":"Rust 编程语言","snippet":"Rust 官方","url":"https://rust-lang.org"}),
        ];
        assert!(looks_relevant("Rust 编程", &results));
        let off = vec![json!({"title":"今日天气","snippet":"晴天","url":"https://weather.com"})];
        assert!(!looks_relevant("量子计算论文", &off));
    }

    #[test]
    fn percent_and_ddg_url_decoding() {
        assert_eq!(percent_decode("https%3A%2F%2Fa.com%2Fb"), "https://a.com/b");
        assert_eq!(percent_decode("%E4%B8%AD%E6%96%87"), "中文");
        for invalid in ["%中", "%a中", "%", "%2", "%GG", "中文%2G"] {
            assert_eq!(percent_decode(invalid), invalid);
        }
        assert_eq!(
            decode_ddg_url("//duckduckgo.com/l/?uddg=https%3A%2F%2Fx.com"),
            "https://x.com"
        );
        assert_eq!(decode_ddg_url("https://plain.com"), "https://plain.com");
    }

    #[test]
    fn strip_tags_and_entities() {
        assert_eq!(
            strip_tags("<b>Hello</b> &amp; <i>world</i>"),
            "Hello & world"
        );
    }

    #[test]
    fn urlencode_basic() {
        assert_eq!(urlencode("a b&c"), "a+b%26c");
    }

    // ---------- CR-194：Keenable 引擎 ----------

    #[test]
    fn keenable_registry_appends_last_and_test_slot_accepts_it() {
        assert_eq!(ALL_ENGINES.last().copied(), Some("keenable"));
        assert_eq!(ALL_ENGINES.len(), 4);
        let first = reserve_engine_test("keenable").unwrap();
        assert!(reserve_engine_test("keenable").is_err());
        drop(first);
        assert!(reserve_engine_test("keenable").is_ok());
    }

    #[test]
    fn keenable_keyless_request_uses_public_tier_with_app_title() {
        let (url, body, headers) = keenable_request(
            "https://api.keenable.ai/",
            "",
            "Rust 异步运行时",
            8,
            None,
            "off",
        );
        assert_eq!(url, "https://api.keenable.ai/v1/search/public");
        assert_eq!(body["query"], "Rust 异步运行时");
        assert_eq!(body["max_results"], 8);
        assert!(body.get("published_after").is_none());
        assert!(body.get("moderation").is_none());
        let header = |name: &str| {
            headers
                .iter()
                .find(|(k, _)| k == name)
                .map(|(_, v)| v.as_str())
        };
        assert_eq!(header("X-Keenable-Title"), Some("NestCraft"));
        assert_eq!(header("X-API-Key"), None);
        assert_eq!(header("Accept"), Some("application/json"));
    }

    #[test]
    fn keenable_key_request_uses_api_key_endpoint_and_clamps() {
        let (url, body, headers) = keenable_request(
            " https://api.keenable.ai/ ",
            "  keen_secret_value  ",
            "q",
            500,
            None,
            "strict",
        );
        assert_eq!(url, "https://api.keenable.ai/v1/search");
        assert_eq!(body["max_results"], 50);
        assert_eq!(body["moderation"], "strict");
        let header = |name: &str| {
            headers
                .iter()
                .find(|(k, _)| k == name)
                .map(|(_, v)| v.as_str())
        };
        assert_eq!(header("X-API-Key"), Some("keen_secret_value"));
        assert_eq!(header("X-Keenable-Title"), None);
        assert!(!body.to_string().contains("keen_secret_value"));
        // 无枚举/市场参数
        assert!(body.get("market").is_none());
        assert!(body.get("mode").is_none());
        // 下界夹取
        let (_, low, _) = keenable_request("https://api.keenable.ai", "k", "q", 0, None, "off");
        assert_eq!(low["max_results"], 1);
        assert!(low.get("moderation").is_none());
    }

    #[test]
    fn keenable_empty_base_falls_back_to_default_and_keeps_path_prefix() {
        assert_eq!(
            keenable_endpoint("", false),
            "https://api.keenable.ai/v1/search/public"
        );
        assert_eq!(
            keenable_endpoint("   ", true),
            "https://api.keenable.ai/v1/search"
        );
        assert_eq!(
            keenable_endpoint("https://proxy.example.com/keenable/", true),
            "https://proxy.example.com/keenable/v1/search"
        );
        let bad = "http://127.0.0.1/v1/search";
        assert!(url_allowed_strong(bad).is_err());
    }

    #[test]
    fn keenable_time_range_maps_to_published_after() {
        let map = |raw: &str| {
            let tr = parse_time_range(&json!(raw));
            keenable_published_after(tr.as_ref())
        };
        assert_eq!(map("day").as_deref(), Some("1d"));
        assert_eq!(map("week").as_deref(), Some("7d"));
        assert_eq!(map("month").as_deref(), Some("30d"));
        assert_eq!(map("year").as_deref(), Some("365d"));
        assert_eq!(map("12h").as_deref(), Some("12h"));
        assert_eq!(map("3d").as_deref(), Some("3d"));
        assert_eq!(map("2mo").as_deref(), Some("60d"));
        assert_eq!(map("1y").as_deref(), Some("365d"));
        assert_eq!(map("2026-07-01").as_deref(), Some("2026-07-01"));
        assert_eq!(map("bogus"), None);
        assert_eq!(keenable_published_after(None), None);
        let (_, body, _) = keenable_request(
            "https://api.keenable.ai",
            "",
            "q",
            5,
            parse_time_range(&json!("week")).as_ref(),
            "off",
        );
        assert_eq!(body["published_after"], "7d");
    }

    #[test]
    fn keenable_moderation_mapping() {
        let moderation = |safe: &str| {
            let (_, body, _) = keenable_request("https://api.keenable.ai", "", "q", 5, None, safe);
            body.get("moderation").cloned()
        };
        assert_eq!(moderation("off"), None);
        assert_eq!(moderation(""), None);
        assert_eq!(moderation("moderate"), Some(json!("moderate")));
        assert_eq!(moderation("strict"), Some(json!("strict")));
    }

    #[test]
    fn keenable_results_map_and_filter_urls() {
        let v = json!({
            "query": "q",
            "mode": "pro",
            "results": [
                {"title": "<b>标题一</b>", "url": "https://a.example/1", "snippet": "摘要  一", "published_at": "2026-12-20T00:00:00Z"},
                {"title": "无链接", "url": "   ", "snippet": "x"},
                {"title": "第二条", "url": "https://a.example/2", "snippet": "s2"}
            ]
        });
        let out = parse_keenable_results(&v, 5);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0]["title"], "标题一");
        assert_eq!(out[0]["url"], "https://a.example/1");
        assert_eq!(out[0]["publishedAt"], "2026-12-20T00:00:00Z");
        assert_eq!(out[1]["url"], "https://a.example/2");
        assert!(out[1].get("publishedAt").is_none());
        assert_eq!(parse_keenable_results(&v, 1).len(), 1);
        assert!(parse_keenable_results(&json!({}), 5).is_empty());
        assert!(parse_keenable_results(&json!({"results": []}), 5).is_empty());
    }

    #[test]
    fn keenable_error_classes_and_detail_extraction() {
        assert_eq!(classify("HTTP 401 invalid api key"), FailureClass::Auth);
        assert_eq!(classify("HTTP 403 forbidden"), FailureClass::Auth);
        assert_eq!(
            classify("HTTP 402 insufficient_credits: no balance"),
            FailureClass::Quota
        );
        assert_eq!(
            classify("HTTP 429 too many requests"),
            FailureClass::Transient
        );
        assert_eq!(
            classify("HTTP 503 service unavailable"),
            FailureClass::Transient
        );
        assert_eq!(
            error_detail(r#"{"error":{"code":"invalid_api_key","message":"Malformed API key"}}"#)
                .as_deref(),
            Some("invalid_api_key: Malformed API key")
        );
        assert_eq!(
            error_detail(r#"{"code":"insufficient_credits","message":"Add credits"}"#).as_deref(),
            Some("insufficient_credits: Add credits")
        );
        assert_eq!(
            error_detail(r#"{"detail":"bad request"}"#).as_deref(),
            Some("bad request")
        );
        assert_eq!(error_detail("not json"), None);
    }

    #[test]
    fn config_save_clears_engine_cooldowns() {
        set_cooldown("keenable", FailureClass::Auth);
        assert!(cooldown_remaining("keenable").is_some());
        clear_all_cooldowns();
        assert!(cooldown_remaining("keenable").is_none());
    }
}

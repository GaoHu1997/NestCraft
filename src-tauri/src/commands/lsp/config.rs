//! CR-170：代码语言分析插件显式参数配置、路径/版本校验、桥接 Maven settings.xml 生成与持久化。
//! 核心规则（响应用户「不要默认，比如我的 maven 就不在 .m2」）：
//! 1. 需要外部环境或依赖仓库参数的插件提供显式「配置」操作，配置独立持久化于 `<data_root>/plugins/lsp-configs.json`
//!    （卸载/重装插件不丢失用户配置）；
//! 2. `lsp-java` 强制要求用户显式保存配置（`requires_config = true`），绝不静默使用 `~/.m2` 或未知默认 JDK；
//! 3. 提供按需的「本机候选扫描」（仅在用户在配置表单主动点击时填入草稿供核对修改，绝不自动生效）。

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspConfigFieldSpec {
    pub key: &'static str,
    pub label: &'static str,
    pub kind: &'static str, // "directory" | "file" | "number" | "text"
    pub required: bool,
    pub placeholder: &'static str,
    pub help: &'static str,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StoredPluginConfig {
    pub configured: bool,
    pub updated_at: i64,
    pub values: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspPluginConfigState {
    pub plugin_id: String,
    pub configurable: bool,
    pub requires_config: bool,
    pub configured: bool,
    pub valid: bool,
    pub summary: String,
    pub warnings: Vec<String>,
    pub errors: HashMap<String, String>,
    pub fields: Vec<LspConfigFieldSpec>,
    pub values: HashMap<String, String>,
    pub resolved_maven_repo: Option<String>,
    pub detected_jdk_version: Option<String>,
}

const JAVA_FIELDS: &[LspConfigFieldSpec] = &[
    LspConfigFieldSpec {
        key: "jdkHome",
        label: "JDK 主目录（JDK 17+，驱动分析引擎与标准库源码）",
        kind: "directory",
        required: true,
        placeholder: "例如 D:\\Java\\jdk-21（含 bin\\java.exe 与 lib\\src.zip）",
        help: "Eclipse JDT.LS 1.43 静态分析进程自身需 JDK 17+ 驱动；用 JDK 17+ 驱动同样可完整静态分析 Java 8 / 11 / 17 / 21 项目源码与注解，绝不编译运行用户项目。",
    },
    LspConfigFieldSpec {
        key: "mavenLocalRepo",
        label: "Maven 本地仓库目录（自定义 jar 缓存位置）",
        kind: "directory",
        required: false,
        placeholder: "例如 D:\\maven\\repository（不默认使用 C:\\Users\\...\\.m2）",
        help: "高级覆盖：通常留空，从 settings.xml 自动读取。填写后优先于 settings.xml；如需跟随主配置，请清除此项。",
    },
    LspConfigFieldSpec {
        key: "mavenSettingsPath",
        label: "Maven settings.xml（主配置）",
        kind: "file",
        required: false,
        placeholder: "例如 D:\\apache-maven-3.9.9\\conf\\settings.xml",
        help: "通常只需指定此文件，自动读取 localRepository，无需重复填写仓库或 Maven 安装目录。强制离线，不联网拉包。",
    },
    LspConfigFieldSpec {
        key: "mavenHome",
        label: "Maven 安装主目录（可选）",
        kind: "directory",
        required: false,
        placeholder: "例如 D:\\apache-maven-3.9.9",
        help: "可选指定 MAVEN_HOME；填写后可自动关联其 conf/settings.xml 作为全局配置。",
    },
    LspConfigFieldSpec {
        key: "gradleUserHome",
        label: "Gradle 本地缓存目录（Gradle 项目可选）",
        kind: "directory",
        required: false,
        placeholder: "例如 D:\\gradle\\caches-home（不默认使用 ~/.gradle）",
        help: "若使用 Gradle 项目且缓存不在默认目录，可指定 GRADLE_USER_HOME；严格禁用 gradlew 脚本执行。",
    },
    LspConfigFieldSpec {
        key: "jvmMaxHeapMb",
        label: "分析进程最大内存 (MB，可选)",
        kind: "number",
        required: false,
        placeholder: "例如 1536（范围 512 ~ 8192，留空采用 1536）",
        help: "多模块大型 Java 仓库建议设为 2048 ~ 4096 MB，提升跨模块注解与依赖类索引速度。",
    },
];

const DOTNET_FIELDS: &[LspConfigFieldSpec] = &[
    LspConfigFieldSpec {
        key: "dotnetRoot",
        label: ".NET SDK 安装主目录（可选）",
        kind: "directory",
        required: false,
        placeholder: "例如 D:\\Program Files\\dotnet",
        help: "当本机 .NET SDK 安装在非默认目录时显式指定 DOTNET_ROOT（仅用于静态元数据读取，不执行 dotnet run）。",
    },
    LspConfigFieldSpec {
        key: "nugetPackagesDir",
        label: "NuGet 本地包缓存目录（可选）",
        kind: "directory",
        required: false,
        placeholder: "例如 D:\\nuget\\packages（自定义 NuGet 缓存位置）",
        help: "当 NuGet 包不在默认目录时指定 NUGET_PACKAGES，以便精准定位并反编译外部程序集中的类型与特性注解。",
    },
];

const PYTHON_FIELDS: &[LspConfigFieldSpec] = &[
    LspConfigFieldSpec {
        key: "pythonPath",
        label: "Python 解释器或虚拟环境目录（可选）",
        kind: "file",
        required: false,
        placeholder: "例如 D:\\miniconda3\\envs\\app\\python.exe 或虚拟环境目录",
        help: "当项目虚拟环境不在项目根 .venv 时指定，使静态分析器能定位对应环境的 site-packages 第三方库源码（纯静态读取，绝不执行 Python）。",
    },
    LspConfigFieldSpec {
        key: "extraPaths",
        label: "附加源码 / 第三方包搜索目录（可选）",
        kind: "directory",
        required: false,
        placeholder: "例如 D:\\python-libs\\site-packages（多个目录可用分号 ; 分隔）",
        help: "作为 basedpyright.analysis.extraPaths 传入，支持自定义共享工具包跳转。",
    },
];

const CLANGD_FIELDS: &[LspConfigFieldSpec] = &[
    LspConfigFieldSpec {
        key: "compileCommandsDir",
        label: "compile_commands.json 所在目录（可选）",
        kind: "directory",
        required: false,
        placeholder: "例如 D:\\proj\\build 或 out\\Release",
        help: "当编译数据库不在项目根目录时指定 --compile-commands-dir，精准解析宏与包含路径。",
    },
    LspConfigFieldSpec {
        key: "queryDriver",
        label: "编译器路径（用于提取标准库头文件目录，可选）",
        kind: "file",
        required: false,
        placeholder: "例如 D:\\mingw64\\bin\\g++.exe",
        help:
            "传给 clangd --query-driver，仅用于查询自定义工具链的系统 include 路径，绝不触发编译。",
    },
];

pub fn fields_for_plugin(plugin_id: &str) -> &'static [LspConfigFieldSpec] {
    match plugin_id {
        "lsp-java" => JAVA_FIELDS,
        "lsp-dotnet" => DOTNET_FIELDS,
        "lsp-python" => PYTHON_FIELDS,
        "lsp-clangd" => CLANGD_FIELDS,
        _ => &[],
    }
}

pub fn is_configurable_plugin(plugin_id: &str) -> bool {
    !fields_for_plugin(plugin_id).is_empty()
}

pub fn requires_explicit_config(plugin_id: &str) -> bool {
    plugin_id == "lsp-java"
}

pub fn configs_file_path() -> Result<PathBuf, String> {
    let dir = crate::storage_layout::root()?.join("plugins");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建插件配置目录失败：{e}"))?;
    Ok(dir.join("lsp-configs.json"))
}

pub fn load_all_stored_from(file_path: &Path) -> HashMap<String, StoredPluginConfig> {
    let Ok(raw) = std::fs::read_to_string(file_path) else {
        return HashMap::new();
    };
    serde_json::from_str::<HashMap<String, StoredPluginConfig>>(&raw).unwrap_or_default()
}

pub fn load_stored_config(plugin_id: &str) -> StoredPluginConfig {
    let Ok(path) = configs_file_path() else {
        return StoredPluginConfig::default();
    };
    let mut stored = load_all_stored_from(&path)
        .remove(plugin_id)
        .unwrap_or_default();
    stored.values = clean_config_values(plugin_id, &stored.values);
    stored
}

pub fn save_stored_config_to(
    file_path: &Path,
    plugin_id: &str,
    values: HashMap<String, String>,
) -> Result<StoredPluginConfig, String> {
    if let Some(parent) = file_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建配置目录失败：{e}"))?;
    }
    let mut all = load_all_stored_from(file_path);
    let allowed_keys: Vec<&str> = fields_for_plugin(plugin_id).iter().map(|f| f.key).collect();
    let mut cleaned = HashMap::new();
    for (k, v) in values {
        if allowed_keys.contains(&k.as_str()) {
            let trimmed = strip_wrapping_quotes(v.trim());
            if !trimmed.is_empty() {
                cleaned.insert(k, trimmed);
            }
        }
    }
    let cleaned = clean_config_values(plugin_id, &cleaned);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let entry = StoredPluginConfig {
        configured: !cleaned.is_empty() || !requires_explicit_config(plugin_id),
        updated_at: now,
        values: cleaned,
    };
    all.insert(plugin_id.to_string(), entry.clone());
    let json =
        serde_json::to_string_pretty(&all).map_err(|e| format!("序列化插件配置失败：{e}"))?;
    std::fs::write(file_path, json).map_err(|e| format!("写入插件配置失败：{e}"))?;
    Ok(entry)
}

fn strip_wrapping_quotes(s: &str) -> String {
    if s.len() >= 2
        && ((s.starts_with('"') && s.ends_with('"')) || (s.starts_with('\'') && s.ends_with('\'')))
    {
        s[1..s.len() - 1].trim().to_string()
    } else {
        s.to_string()
    }
}

pub fn normalize_clean_path_str(p: &Path) -> String {
    let raw = p.to_string_lossy().to_string();
    if !cfg!(windows) {
        return raw;
    }
    let slash = raw.replace('\\', "/");
    if slash
        .get(..8)
        .is_some_and(|s| s.eq_ignore_ascii_case("//?/UNC/"))
    {
        return format!(r"\\{}", slash[8..].replace('/', r"\"));
    }
    if let Some(rest) = slash.strip_prefix("//?/") {
        return rest.replace('/', r"\");
    }
    raw
}

fn clean_config_values(
    plugin_id: &str,
    values: &HashMap<String, String>,
) -> HashMap<String, String> {
    values
        .iter()
        .map(|(key, value)| {
            let is_path = fields_for_plugin(plugin_id)
                .iter()
                .any(|f| f.key == key && matches!(f.kind, "file" | "directory"));
            let cleaned = if key == "extraPaths" {
                value
                    .split([';', '\n'])
                    .map(|p| normalize_clean_path_str(Path::new(&strip_wrapping_quotes(p.trim()))))
                    .collect::<Vec<_>>()
                    .join(";")
            } else if is_path {
                normalize_clean_path_str(Path::new(&strip_wrapping_quotes(value.trim())))
            } else {
                value.clone()
            };
            (key.clone(), cleaned)
        })
        .collect()
}

/// 从 JDK 目录（或用户误选到 `bin` / `bin/java.exe` 的路径）归一化定位 `(jdk_home, java_exe)`。
pub fn resolve_jdk_paths(raw_input: &str) -> Option<(PathBuf, PathBuf)> {
    let trimmed = strip_wrapping_quotes(raw_input.trim());
    if trimmed.is_empty() {
        return None;
    }
    let p = PathBuf::from(&trimmed);
    let exe_name = if cfg!(windows) { "java.exe" } else { "java" };
    // 情况 1：直接填了 java.exe
    if p.is_file() {
        let name = p.file_name()?.to_string_lossy().to_ascii_lowercase();
        if name == "java.exe" || name == "java" {
            let bin = p.parent()?;
            let home = bin.parent()?;
            return Some((home.to_path_buf(), p));
        }
        return None;
    }
    if !p.is_dir() {
        return None;
    }
    // 情况 2：标准 JDK 主目录 <home>/bin/java(.exe)
    let cand = p.join("bin").join(exe_name);
    if cand.is_file() {
        return Some((p, cand));
    }
    // 情况 3：用户选到了 <home>/bin 目录
    let cand_in_bin = p.join(exe_name);
    if cand_in_bin.is_file() {
        if let Some(home) = p.parent() {
            return Some((home.to_path_buf(), cand_in_bin));
        }
    }
    // 情况 4：macOS Contents/Home
    let mac_home = p.join("Contents").join("Home");
    let mac_java = mac_home.join("bin").join(exe_name);
    if mac_java.is_file() {
        return Some((mac_home, mac_java));
    }
    None
}

/// 解析 `java -version` 输出文本中的主版本号和可读版本串（例如 `(21, "21.0.4")` 或 `(8, "1.8.0_402")`）。
pub fn parse_java_version_output(output: &str) -> Option<(u32, String)> {
    for line in output.lines() {
        let lower = line.to_ascii_lowercase();
        if !lower.contains("version") && !lower.contains("openjdk") && !lower.contains("java") {
            continue;
        }
        // 优先匹配引号内版本号，如 openjdk version "21.0.4" 或 java version "1.8.0_391"
        if let Some(q1) = line.find('"') {
            if let Some(q2) = line[q1 + 1..].find('"') {
                let ver = line[q1 + 1..q1 + 1 + q2].trim();
                if let Some(major) = parse_java_major(ver) {
                    return Some((major, ver.to_string()));
                }
            }
        }
        for tok in line.split_whitespace() {
            let clean =
                tok.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '.' && c != '_');
            if let Some(major) = parse_java_major(clean) {
                return Some((major, clean.to_string()));
            }
        }
    }
    None
}

pub fn parse_java_major(ver: &str) -> Option<u32> {
    if ver.is_empty() || !ver.as_bytes()[0].is_ascii_digit() {
        return None;
    }
    let mut parts = ver.split(['.', '_', '-', '+']);
    let first = parts.next()?.parse::<u32>().ok()?;
    if first == 1 {
        let second = parts.next()?.parse::<u32>().ok()?;
        Some(second)
    } else if first >= 5 && first <= 99 {
        Some(first)
    } else {
        None
    }
}

pub fn probe_java_binary_version(java_exe: &Path) -> Result<(u32, String), String> {
    let mut cmd = std::process::Command::new(java_exe);
    cmd.arg("-version");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd
        .output()
        .map_err(|e| format!("无法执行 {}：{e}", java_exe.display()))?;
    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stderr),
        String::from_utf8_lossy(&out.stdout)
    );
    parse_java_version_output(&combined)
        .ok_or_else(|| format!("未能从 java -version 识别版本号（{}）", combined.trim()))
}

/// 剥离 XML 注释后提取顶层 `<localRepository>...</localRepository>`，并展开 `${user.home}` / `${env.*}`。
pub fn extract_local_repository_from_settings_xml(xml: &str) -> Option<String> {
    let stripped = strip_xml_comments(xml);
    let open_tag = "<localRepository>";
    let close_tag = "</localRepository>";
    let start = stripped.find(open_tag)? + open_tag.len();
    let end = stripped[start..].find(close_tag)? + start;
    let raw = stripped[start..end].trim();
    if raw.is_empty() {
        return None;
    }
    Some(normalize_clean_path_str(Path::new(
        &expand_maven_path_vars(raw),
    )))
}

fn strip_xml_comments(xml: &str) -> String {
    let mut out = String::with_capacity(xml.len());
    let mut rest = xml;
    while let Some(idx) = rest.find("<!--") {
        out.push_str(&rest[..idx]);
        if let Some(end) = rest[idx + 4..].find("-->") {
            rest = &rest[idx + 4 + end + 3..];
        } else {
            return out;
        }
    }
    out.push_str(rest);
    out
}

fn expand_maven_path_vars(raw: &str) -> String {
    let mut s = raw.to_string();
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_default();
    if !home.is_empty() {
        s = s.replace("${user.home}", &home);
    }
    // 展开 ${env.VAR}
    while let Some(start) = s.find("${env.") {
        if let Some(end_rel) = s[start + 6..].find('}') {
            let var_name = &s[start + 6..start + 6 + end_rel];
            let Ok(val) = std::env::var(var_name) else {
                break;
            };
            if val.contains("${") {
                break;
            }
            s.replace_range(start..start + 6 + end_rel + 1, &val);
        } else {
            break;
        }
    }
    if cfg!(windows) {
        s.replace('/', "\\")
    } else {
        s
    }
}

fn xml_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// 在 JDT.LS 私有缓存目录生成桥接 `nestcraft-maven-settings.xml`，确保自定义 `mavenLocalRepo` 100% 被 M2E 识别。
pub fn prepare_effective_maven_settings(
    values: &HashMap<String, String>,
    workspace_cache: &Path,
) -> Result<(Option<PathBuf>, Option<PathBuf>, Option<PathBuf>), String> {
    let values = clean_config_values("lsp-java", values);
    let maven_home = values
        .get("mavenHome")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let global_settings = maven_home
        .as_ref()
        .map(|h| h.join("conf").join("settings.xml"))
        .filter(|p| p.is_file());
    let explicit_settings = values
        .get("mavenSettingsPath")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_file());
    let explicit_repo = values
        .get("mavenLocalRepo")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);

    // 解析最终生效的本地仓库路径（显式 mavenLocalRepo > explicit_settings > global_settings；绝不默认拼 ~/.m2）
    let resolved_repo = resolve_maven_repository(&values)?;

    // 如果显式指定了 mavenLocalRepo，合成一份桥接 userSettings，确保 M2E 必定使用该仓库路径
    let effective_user_settings = if let Some(ref repo) = explicit_repo {
        std::fs::create_dir_all(workspace_cache)
            .map_err(|e| format!("创建 Maven 桥接缓存目录失败：{e}"))?;
        let bridge_path = workspace_cache.join("nestcraft-maven-settings.xml");
        let repo_escaped = xml_escape(&normalize_clean_path_str(repo));
        let base_source = explicit_settings.as_ref().or(global_settings.as_ref());
        let bridge_xml = if let Some(src_xml_path) = base_source {
            if let Ok(orig) = std::fs::read_to_string(src_xml_path) {
                inject_or_replace_local_repo(&orig, &repo_escaped)
            } else {
                minimal_settings_xml(&repo_escaped)
            }
        } else {
            minimal_settings_xml(&repo_escaped)
        };
        std::fs::write(&bridge_path, bridge_xml)
            .map_err(|e| format!("写入桥接 Maven settings.xml 失败：{e}"))?;
        Some(bridge_path)
    } else {
        explicit_settings
    };

    Ok((effective_user_settings, global_settings, resolved_repo))
}

/// One resolver for both validation and launch. Missing user localRepository inherits global.
pub(crate) fn resolve_maven_repository(
    values: &HashMap<String, String>,
) -> Result<Option<PathBuf>, String> {
    if let Some(repo) = values
        .get("mavenLocalRepo")
        .filter(|s| !s.trim().is_empty())
    {
        return Ok(Some(PathBuf::from(repo)));
    }
    let user = values
        .get("mavenSettingsPath")
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from);
    let global = values
        .get("mavenHome")
        .filter(|s| !s.trim().is_empty())
        .map(|s| Path::new(s).join("conf/settings.xml"))
        .filter(|p| p.is_file());
    for file in user.into_iter().chain(global) {
        let xml = std::fs::read_to_string(&file).map_err(|e| {
            format!(
                "无法读取 Maven settings.xml（{}）：{e}",
                normalize_clean_path_str(&file)
            )
        })?;
        if let Some(repo) = extract_local_repository_from_settings_xml(&xml) {
            if repo.contains("${") {
                return Err("Maven 仓库路径包含无法解析的变量，请检查 settings.xml".into());
            }
            let path = PathBuf::from(repo);
            if !path.is_absolute() {
                return Err("Maven 本地仓库必须为绝对路径，请检查 settings.xml".into());
            }
            return Ok(Some(path));
        }
    }
    Ok(None)
}

fn minimal_settings_xml(escaped_repo: &str) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<settings xmlns=\"http://maven.apache.org/SETTINGS/1.0.0\">\n  <localRepository>{escaped_repo}</localRepository>\n  <offline>true</offline>\n</settings>\n"
    )
}

fn inject_or_replace_local_repo(orig_xml: &str, escaped_repo: &str) -> String {
    // 若原文存在非注释 <localRepository>...</localRepository>，直接替换；否则插在 <settings...> 之后
    let stripped = strip_xml_comments(orig_xml);
    if stripped.contains("<localRepository>") && stripped.contains("</localRepository>") {
        // 在原文上定位非注释标签；简单安全起见，对去注释文本替换以防注释内伪标签干扰
        if let (Some(s), Some(e)) = (
            stripped.find("<localRepository>"),
            stripped.find("</localRepository>"),
        ) {
            if s < e {
                let mut out = String::with_capacity(stripped.len() + 128);
                out.push_str(&stripped[..s]);
                out.push_str("<localRepository>");
                out.push_str(escaped_repo);
                out.push_str(&stripped[e..]);
                return out;
            }
        }
    }
    if let Some(settings_open) = stripped.find("<settings") {
        if let Some(gt_rel) = stripped[settings_open..].find('>') {
            let insert_at = settings_open + gt_rel + 1;
            let mut out = String::with_capacity(stripped.len() + 128);
            out.push_str(&stripped[..insert_at]);
            out.push_str(&format!(
                "\n  <localRepository>{escaped_repo}</localRepository>"
            ));
            out.push_str(&stripped[insert_at..]);
            return out;
        }
    }
    minimal_settings_xml(escaped_repo)
}

/// 评估并校验指定插件的配置状态（不修改磁盘）。
pub fn evaluate_plugin_config(
    plugin_id: &str,
    stored: &StoredPluginConfig,
) -> LspPluginConfigState {
    let fields = fields_for_plugin(plugin_id).to_vec();
    let configurable = !fields.is_empty();
    let _requires_config = requires_explicit_config(plugin_id);
    if !configurable {
        return LspPluginConfigState {
            plugin_id: plugin_id.to_string(),
            configurable: false,
            requires_config: false,
            configured: true,
            valid: true,
            summary: "内置运行参数，无需外部路径配置".into(),
            warnings: vec![],
            errors: HashMap::new(),
            fields,
            values: HashMap::new(),
            resolved_maven_repo: None,
            detected_jdk_version: None,
        };
    }

    let values = clean_config_values(plugin_id, &stored.values);
    let mut errors = HashMap::new();
    let mut warnings = Vec::new();
    let mut resolved_maven_repo: Option<String> = None;
    let mut detected_jdk_version: Option<String> = None;

    match plugin_id {
        "lsp-java" => {
            if !stored.configured {
                return LspPluginConfigState {
                    plugin_id: plugin_id.to_string(),
                    configurable: true,
                    requires_config: true,
                    configured: false,
                    valid: false,
                    summary: "待配置：请指定 JDK 17+ 与 Maven 本地仓库 / settings.xml（不使用默认 .m2）".into(),
                    warnings: vec![
                        "当前尚未配置 JDK 与 Maven 仓库路径；为避免误用默认 ~/.m2 导致找不到依赖注解与工具类，请完成配置后保存。".into(),
                    ],
                    errors,
                    fields,
                    values,
                    resolved_maven_repo: None,
                    detected_jdk_version: None,
                };
            }

            // 1. 校验 JDK 17+
            let jdk_raw = values.get("jdkHome").map(|s| s.as_str()).unwrap_or("");
            if jdk_raw.trim().is_empty() {
                errors.insert("jdkHome".into(), "请指定 JDK 17+ 主目录".into());
            } else if let Some((jdk_home, java_exe)) = resolve_jdk_paths(jdk_raw) {
                match probe_java_binary_version(&java_exe) {
                    Ok((major, ver_str)) => {
                        let has_src = jdk_home.join("lib").join("src.zip").is_file();
                        detected_jdk_version = Some(format!(
                            "JDK {ver_str}{}",
                            if has_src {
                                "（含 src.zip 标准库源码）"
                            } else {
                                "（无 src.zip，标准库走反编译）"
                            }
                        ));
                        if major < 17 {
                            errors.insert(
                                "jdkHome".into(),
                                format!(
                                    "当前所选为 Java {ver_str}（主版本 {major}）；JDT.LS 1.43 静态分析引擎自身运行需要 JDK 17+（用 JDK 17+ 驱动同样可完整分析 Java 8/11 项目源码）"
                                ),
                            );
                        }
                    }
                    Err(e) => {
                        errors.insert("jdkHome".into(), e);
                    }
                }
            } else {
                errors.insert(
                    "jdkHome".into(),
                    "未在该目录下找到 bin/java(.exe)，请选择有效的 JDK 17+ 主目录".into(),
                );
            }

            // 2. 校验 Maven 本地仓库 / settings.xml / mavenHome
            if let Some(mh) = values
                .get("mavenHome")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                let p = Path::new(mh);
                if !p.is_dir() {
                    errors.insert("mavenHome".into(), format!("Maven 安装目录不存在：{mh}"));
                } else {
                    let gs = p.join("conf").join("settings.xml");
                    if gs.is_file() {
                        if let Ok(xml) = std::fs::read_to_string(&gs) {
                            if let Some(repo) = extract_local_repository_from_settings_xml(&xml) {
                                resolved_maven_repo = Some(repo);
                            }
                        }
                    }
                }
            }

            if let Some(ms) = values
                .get("mavenSettingsPath")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                let p = Path::new(ms);
                if !p.is_file() {
                    errors.insert(
                        "mavenSettingsPath".into(),
                        format!("settings.xml 文件不存在：{ms}"),
                    );
                } else if let Ok(xml) = std::fs::read_to_string(p) {
                    if let Some(repo) = extract_local_repository_from_settings_xml(&xml) {
                        resolved_maven_repo = Some(repo);
                    }
                }
            }

            if let Some(mr) = values
                .get("mavenLocalRepo")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                let p = Path::new(mr);
                if !p.is_dir() {
                    errors.insert(
                        "mavenLocalRepo".into(),
                        format!("Maven 本地仓库目录不存在：{mr}"),
                    );
                } else {
                    resolved_maven_repo = Some(mr.to_string());
                }
            }

            match resolve_maven_repository(&values) {
                Ok(repo) => resolved_maven_repo = repo.as_deref().map(normalize_clean_path_str),
                Err(e) => {
                    errors.insert("mavenSettingsPath".into(), e);
                }
            }
            if values
                .get("mavenLocalRepo")
                .is_some_and(|s| !s.trim().is_empty())
                && values
                    .get("mavenSettingsPath")
                    .is_some_and(|s| !s.trim().is_empty())
            {
                warnings.push("高级 Maven 仓库覆盖优先于 settings.xml；如需跟随 settings.xml，请清空高级仓库覆盖后保存。".into());
            }
            if let Some(ref repo_str) = resolved_maven_repo {
                if !errors.contains_key("mavenLocalRepo") && !Path::new(repo_str).is_dir() {
                    warnings.push(format!(
                        "settings.xml 中声明的本地仓库目录尚不存在：{repo_str}，请检查或在「Maven 本地仓库目录」显式修正"
                    ));
                }
            }

            // 3. 校验 Gradle 缓存目录
            let gradle_configured = if let Some(gh) = values
                .get("gradleUserHome")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                if !Path::new(gh).is_dir() {
                    errors.insert(
                        "gradleUserHome".into(),
                        format!("Gradle 缓存目录不存在：{gh}"),
                    );
                }
                true
            } else {
                false
            };

            if resolved_maven_repo.is_none() && !gradle_configured {
                warnings.push(
                    "尚未指定 Maven 本地仓库 / settings.xml（或 Gradle 缓存目录）：仅能跳转项目内与 JDK 标准库源码，Maven 第三方注解与工具类 JAR 将无法定位。".into(),
                );
            }

            // 4. 校验内存上限
            if let Some(heap_str) = values
                .get("jvmMaxHeapMb")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                match heap_str.parse::<u32>() {
                    Ok(mb) if (512..=8192).contains(&mb) => {}
                    _ => {
                        errors.insert(
                            "jvmMaxHeapMb".into(),
                            "请输入 512 ~ 8192 之间的整数（单位 MB）".into(),
                        );
                    }
                }
            }

            let valid = errors.is_empty();
            let summary = if !valid {
                format!("配置有误（{} 项待修正）", errors.len())
            } else {
                let jdk_part = detected_jdk_version
                    .clone()
                    .unwrap_or_else(|| "JDK 已配置".into());
                let repo_part = match (&resolved_maven_repo, gradle_configured) {
                    (Some(r), _) => format!("Maven 仓库：{r}"),
                    (None, true) => "已配置 Gradle 本地缓存".into(),
                    (None, false) => "未配置 Maven 仓库（仅项目内与 JDK 类可跳转）".into(),
                };
                format!("{jdk_part} · {repo_part}")
            };

            LspPluginConfigState {
                plugin_id: plugin_id.to_string(),
                configurable: true,
                requires_config: true,
                configured: true,
                valid,
                summary,
                warnings,
                errors,
                fields,
                values,
                resolved_maven_repo,
                detected_jdk_version,
            }
        }
        "lsp-dotnet" => {
            if let Some(dr) = values
                .get("dotnetRoot")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                if !Path::new(dr).is_dir() {
                    errors.insert("dotnetRoot".into(), format!(".NET SDK 目录不存在：{dr}"));
                }
            }
            if let Some(np) = values
                .get("nugetPackagesDir")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                if !Path::new(np).is_dir() {
                    errors.insert(
                        "nugetPackagesDir".into(),
                        format!("NuGet 缓存目录不存在：{np}"),
                    );
                }
            }
            let valid = errors.is_empty();
            let summary = if !valid {
                format!("配置有误（{} 项待修正）", errors.len())
            } else if values.is_empty() {
                "可选配置 .NET SDK 与自定义 NuGet 包缓存目录".into()
            } else {
                let mut parts = Vec::new();
                if let Some(dr) = values.get("dotnetRoot") {
                    parts.push(format!("SDK: {dr}"));
                }
                if let Some(np) = values.get("nugetPackagesDir") {
                    parts.push(format!("NuGet: {np}"));
                }
                parts.join(" · ")
            };
            LspPluginConfigState {
                plugin_id: plugin_id.to_string(),
                configurable: true,
                requires_config: false,
                configured: stored.configured && !values.is_empty(),
                valid,
                summary,
                warnings,
                errors,
                fields,
                values,
                resolved_maven_repo: None,
                detected_jdk_version: None,
            }
        }
        "lsp-python" => {
            if let Some(pp) = values
                .get("pythonPath")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                if !Path::new(pp).exists() {
                    errors.insert(
                        "pythonPath".into(),
                        format!("指定的 Python / 虚拟环境路径不存在：{pp}"),
                    );
                }
            }
            if let Some(ep) = values
                .get("extraPaths")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                for seg in ep
                    .split([';', '\n'])
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                {
                    if !Path::new(seg).is_dir() {
                        errors.insert("extraPaths".into(), format!("附加包搜索目录不存在：{seg}"));
                        break;
                    }
                }
            }
            let valid = errors.is_empty();
            let summary = if !valid {
                format!("配置有误（{} 项待修正）", errors.len())
            } else if values.is_empty() {
                "可选指定外部虚拟环境或自定义 site-packages 目录".into()
            } else {
                "已应用自定义 Python 环境 / 包搜索路径".into()
            };
            LspPluginConfigState {
                plugin_id: plugin_id.to_string(),
                configurable: true,
                requires_config: false,
                configured: stored.configured && !values.is_empty(),
                valid,
                summary,
                warnings,
                errors,
                fields,
                values,
                resolved_maven_repo: None,
                detected_jdk_version: None,
            }
        }
        "lsp-clangd" => {
            if let Some(cd) = values
                .get("compileCommandsDir")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                if !Path::new(cd).is_dir() {
                    errors.insert(
                        "compileCommandsDir".into(),
                        format!("compile_commands.json 目录不存在：{cd}"),
                    );
                }
            }
            if let Some(qd) = values
                .get("queryDriver")
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
            {
                if !Path::new(qd).is_file() {
                    errors.insert("queryDriver".into(), format!("编译器文件不存在：{qd}"));
                }
            }
            let valid = errors.is_empty();
            let summary = if !valid {
                format!("配置有误（{} 项待修正）", errors.len())
            } else if values.is_empty() {
                "可选指定 compile_commands.json 目录与自定义编译器头文件驱动".into()
            } else {
                "已应用自定义 C/C++ 编译数据库 / 头文件驱动配置".into()
            };
            LspPluginConfigState {
                plugin_id: plugin_id.to_string(),
                configurable: true,
                requires_config: false,
                configured: stored.configured && !values.is_empty(),
                valid,
                summary,
                warnings,
                errors,
                fields,
                values,
                resolved_maven_repo: None,
                detected_jdk_version: None,
            }
        }
        _ => LspPluginConfigState {
            plugin_id: plugin_id.to_string(),
            configurable: false,
            requires_config: false,
            configured: true,
            valid: true,
            summary: String::new(),
            warnings,
            errors,
            fields,
            values,
            resolved_maven_repo: None,
            detected_jdk_version: None,
        },
    }
}

pub fn inspect_plugin_config(plugin_id: &str) -> LspPluginConfigState {
    let stored = load_stored_config(plugin_id);
    evaluate_plugin_config(plugin_id, &stored)
}

/// 仅当用户在配置界面主动点击「扫描本机候选填入草稿」时调用；只返回候选表单值，绝不自动落盘或静默生效。
pub fn detect_draft_candidates(plugin_id: &str) -> HashMap<String, String> {
    let mut draft = HashMap::new();
    match plugin_id {
        "lsp-java" => {
            // 扫描候选 JDK 17+（优先高版本 >= 17）
            let mut jdk_candidates: Vec<PathBuf> = Vec::new();
            for env_key in ["JDK_HOME", "JAVA_HOME"] {
                if let Ok(v) = std::env::var(env_key) {
                    if !v.trim().is_empty() {
                        jdk_candidates.push(PathBuf::from(v.trim()));
                    }
                }
            }
            if let Some(java_on_path) =
                super::installer::find_on_path(if cfg!(windows) { "java.exe" } else { "java" })
            {
                if let Ok(canon) = std::fs::canonicalize(&java_on_path) {
                    jdk_candidates.push(canon);
                } else {
                    jdk_candidates.push(java_on_path);
                }
            }
            #[cfg(windows)]
            {
                for root in [
                    r"C:\Program Files\Java",
                    r"C:\Program Files\Eclipse Adoptium",
                    r"C:\Program Files\Microsoft",
                    r"C:\Program Files\BellSoft",
                    r"C:\Program Files\Zulu",
                    r"D:\Java",
                    r"D:\devlop\Java",
                    r"D:\develop\Java",
                ] {
                    if let Ok(entries) = std::fs::read_dir(root) {
                        for ent in entries.flatten() {
                            if ent.path().is_dir() {
                                jdk_candidates.push(ent.path());
                            }
                        }
                    }
                }
            }
            let mut best_jdk: Option<(u32, PathBuf)> = None;
            for cand in jdk_candidates {
                if let Some((home, exe)) = resolve_jdk_paths(&cand.to_string_lossy()) {
                    if let Ok((major, _)) = probe_java_binary_version(&exe) {
                        let clean_home = PathBuf::from(normalize_clean_path_str(&home));
                        match &best_jdk {
                            None => best_jdk = Some((major, clean_home)),
                            Some((prev_major, _))
                                if major >= 17 && (*prev_major < 17 || major > *prev_major) =>
                            {
                                best_jdk = Some((major, clean_home));
                            }
                            _ => {}
                        }
                    }
                }
            }
            if let Some((_, home)) = best_jdk {
                draft.insert("jdkHome".into(), normalize_clean_path_str(&home));
            }

            // 扫描候选 Maven 安装目录与 settings.xml（不盲填不存在的 ~/.m2）
            let mut mvn_homes: Vec<PathBuf> = Vec::new();
            for env_key in ["MAVEN_HOME", "M2_HOME"] {
                if let Ok(v) = std::env::var(env_key) {
                    if !v.trim().is_empty() {
                        mvn_homes.push(PathBuf::from(v.trim()));
                    }
                }
            }
            if let Some(mvn_bin) =
                super::installer::find_on_path(if cfg!(windows) { "mvn.cmd" } else { "mvn" })
            {
                let resolved = std::fs::canonicalize(&mvn_bin).unwrap_or(mvn_bin);
                if let Some(home) = resolved.parent().and_then(|b| b.parent()) {
                    mvn_homes.push(home.to_path_buf());
                }
            }
            for mh in mvn_homes {
                if mh.is_dir() {
                    let clean_mh = normalize_clean_path_str(&mh);
                    let conf_settings = mh.join("conf").join("settings.xml");
                    if conf_settings.is_file() {
                        draft.insert(
                            "mavenSettingsPath".into(),
                            normalize_clean_path_str(&conf_settings),
                        );
                    } else {
                        draft.insert("mavenHome".into(), clean_mh);
                    }
                    break;
                }
            }
            if let Ok(gh) = std::env::var("GRADLE_USER_HOME") {
                if !gh.trim().is_empty() && Path::new(gh.trim()).is_dir() {
                    draft.insert("gradleUserHome".into(), gh.trim().to_string());
                }
            }
        }
        "lsp-dotnet" => {
            if let Ok(dr) = std::env::var("DOTNET_ROOT") {
                if Path::new(dr.trim()).is_dir() {
                    draft.insert("dotnetRoot".into(), dr.trim().to_string());
                }
            } else if let Some(bin) = super::installer::find_on_path(if cfg!(windows) {
                "dotnet.exe"
            } else {
                "dotnet"
            }) {
                if let Some(parent) = bin.parent() {
                    draft.insert("dotnetRoot".into(), normalize_clean_path_str(parent));
                }
            }
            if let Ok(np) = std::env::var("NUGET_PACKAGES") {
                if Path::new(np.trim()).is_dir() {
                    draft.insert("nugetPackagesDir".into(), np.trim().to_string());
                }
            }
        }
        "lsp-python" => {
            if let Some(py) = super::installer::find_on_path(if cfg!(windows) {
                "python.exe"
            } else {
                "python3"
            }) {
                draft.insert("pythonPath".into(), normalize_clean_path_str(&py));
            }
        }
        "lsp-clangd" => {
            for comp in ["g++.exe", "clang++.exe", "gcc.exe", "g++", "clang++"] {
                if let Some(bin) = super::installer::find_on_path(comp) {
                    draft.insert("queryDriver".into(), normalize_clean_path_str(&bin));
                    break;
                }
            }
        }
        _ => {}
    }
    clean_config_values(plugin_id, &draft)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_java_versions_across_legacy_and_modern_formats() {
        assert_eq!(
            parse_java_version_output("java version \"1.8.0_402\"\nJava(TM) SE Runtime"),
            Some((8, "1.8.0_402".into()))
        );
        assert_eq!(
            parse_java_version_output("openjdk version \"17.0.11\" 2024-04-16"),
            Some((17, "17.0.11".into()))
        );
        assert_eq!(
            parse_java_version_output("openjdk version \"21.0.4\" 2024-07-16 LTS"),
            Some((21, "21.0.4".into()))
        );
    }

    #[test]
    fn extracts_local_repository_ignoring_commented_out_default() {
        let xml = r#"
        <settings>
          <!-- localRepository
           | The path to the local repository maven will use to store artifacts.
           | Default: ${user.home}/.m2/repository
          <localRepository>/path/to/commented/repo</localRepository>
          -->
          <localRepository>D:/custom-maven/repo</localRepository>
        </settings>
        "#;
        let repo = extract_local_repository_from_settings_xml(xml).unwrap();
        if cfg!(windows) {
            assert_eq!(repo, r"D:\custom-maven\repo");
        } else {
            assert_eq!(repo, "D:/custom-maven/repo");
        }
    }

    #[test]
    fn java_requires_explicit_config_and_never_defaults_silently() {
        let unconfigured = StoredPluginConfig::default();
        let state = evaluate_plugin_config("lsp-java", &unconfigured);
        assert!(state.configurable);
        assert!(state.requires_config);
        assert!(!state.configured);
        assert!(!state.valid);
        assert!(state.summary.contains("待配置"));
    }

    #[test]
    fn config_paths_clean_verbatim_and_preserve_other_values() {
        for (raw, expected) in [
            (r"\\?\D:\Java\jdk", r"D:\Java\jdk"),
            ("//?/D:/Java/jdk", r"D:\Java\jdk"),
            ("//?/unc/server/share", r"\\server\share"),
            (r"\\?\UNC\server\share", r"\\server\share"),
            (r"\\server\share", r"\\server\share"),
            ("/usr/lib/java", "/usr/lib/java"),
        ] {
            assert_eq!(normalize_clean_path_str(Path::new(raw)), expected);
        }
        let values = HashMap::from([("extraPaths".into(), "//?/D:/one; //?/D:/two".into())]);
        assert_eq!(
            clean_config_values("lsp-python", &values)["extraPaths"],
            r"D:\one;D:\two"
        );
        for (id, key) in [
            ("lsp-java", "jdkHome"),
            ("lsp-dotnet", "dotnetRoot"),
            ("lsp-python", "pythonPath"),
            ("lsp-clangd", "queryDriver"),
        ] {
            let values = HashMap::from([(key.into(), "//?/D:/tools/bin".into())]);
            assert_eq!(clean_config_values(id, &values)[key], r"D:\tools\bin");
        }
    }

    #[test]
    fn settings_only_resolves_repo_and_inherits_global_without_stale_override() {
        let dir = std::env::temp_dir().join(format!("plugin-config-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("conf")).unwrap();
        let user = dir.join("user.xml");
        let repo = dir.join("repo");
        let repo_xml = xml_escape(&repo.to_string_lossy());
        std::fs::write(
            &user,
            format!("<settings><localRepository>{repo_xml}</localRepository></settings>"),
        )
        .unwrap();
        let mut values = HashMap::from([(
            "mavenSettingsPath".into(),
            user.to_string_lossy().into_owned(),
        )]);
        let (effective, _, resolved) =
            prepare_effective_maven_settings(&values, &dir.join("cache")).unwrap();
        assert_eq!(effective, Some(user.clone()));
        assert_eq!(resolved, Some(repo.clone()));
        assert!(!dir.join("cache").exists());
        std::fs::write(
            dir.join("conf/settings.xml"),
            format!("<settings><localRepository>{repo_xml}</localRepository></settings>"),
        )
        .unwrap();
        std::fs::write(&user, "<settings/>").unwrap();
        values.insert("mavenHome".into(), dir.to_string_lossy().into_owned());
        assert_eq!(resolve_maven_repository(&values).unwrap(), Some(repo));
        let (_, _, launch_repo) =
            prepare_effective_maven_settings(&values, &dir.join("cache")).unwrap();
        assert_eq!(launch_repo, resolve_maven_repository(&values).unwrap());
        values.insert(
            "mavenSettingsPath".into(),
            dir.join("missing.xml").to_string_lossy().into_owned(),
        );
        assert!(resolve_maven_repository(&values).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn generates_bridge_maven_settings_overriding_custom_local_repo() {
        let dir = std::env::temp_dir().join(format!("cr170-mvn-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let orig_settings = dir.join("orig-settings.xml");
        std::fs::write(
            &orig_settings,
            r#"<?xml version="1.0" encoding="UTF-8"?>
<settings>
  <!-- <localRepository>C:/Users/demo/.m2/repository</localRepository> -->
  <mirrors><mirror><id>aliyun</id><url>https://maven.aliyun.com/repository/public</url><mirrorOf>central</mirrorOf></mirror></mirrors>
</settings>"#,
        )
        .unwrap();
        let custom_repo = dir.join("my_custom_repo");
        std::fs::create_dir_all(&custom_repo).unwrap();

        let mut vals = HashMap::new();
        vals.insert(
            "mavenSettingsPath".into(),
            orig_settings.to_string_lossy().to_string(),
        );
        vals.insert(
            "mavenLocalRepo".into(),
            custom_repo.to_string_lossy().to_string(),
        );

        let cache = dir.join("lsp-cache");
        let (effective, _, resolved) = prepare_effective_maven_settings(&vals, &cache).unwrap();
        assert_eq!(resolved.unwrap(), custom_repo);
        let bridge_xml = std::fs::read_to_string(effective.unwrap()).unwrap();
        assert!(bridge_xml.contains("my_custom_repo"));
        assert!(bridge_xml.contains("<id>aliyun</id>"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

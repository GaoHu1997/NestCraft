//! CR-160：六大静态只读代码语言分析插件描述符（覆盖 Java / .NET / Python / TS-JS / Vue / HTML-CSS / C-C++）。
//! 强约束：纯静态分析、绝不自动执行用户项目构建脚本或启动用户项目运行时。

use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default)]
pub struct LspLaunchSettingsContext {
    pub jdk_home: Option<PathBuf>,
    pub jdk_major: Option<u32>,
    pub maven_user_settings: Option<PathBuf>,
    pub maven_global_settings: Option<PathBuf>,
    pub gradle_user_home: Option<PathBuf>,
    pub python_path: Option<String>,
    pub python_extra_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LspPluginSpec {
    pub id: &'static str,
    pub name: &'static str,
    pub short_name: &'static str,
    pub version: &'static str,
    pub extensions: &'static [&'static str],
    pub root_markers: &'static [&'static str],
    pub language_id_default: &'static str,
    pub supports_implementation: bool,
    pub supports_decompile: bool,
    pub size_short: &'static str,
    pub license: &'static str,
    pub github_accel: bool,
}

pub const LSP_PLUGINS: &[LspPluginSpec] = &[
    LspPluginSpec {
        id: "lsp-java",
        name: "Java 语言分析 (Eclipse JDT.LS)",
        short_name: "Java (JDT.LS)",
        version: "1.43.0",
        extensions: &["java"],
        root_markers: &[
            "pom.xml",
            "build.gradle",
            "build.gradle.kts",
            "settings.gradle",
            ".git",
        ],
        language_id_default: "java",
        supports_implementation: true,
        supports_decompile: true,
        size_short: "约 58 MB",
        license: "Eclipse Public License 2.0",
        github_accel: true,
    },
    LspPluginSpec {
        id: "lsp-dotnet",
        name: ".NET / C# 语言分析 (csharp-ls / Roslyn 静态)",
        short_name: ".NET / C#",
        version: "0.16.0",
        extensions: &["cs", "razor", "cshtml"],
        root_markers: &[".sln", ".csproj", "global.json", ".git"],
        language_id_default: "csharp",
        supports_implementation: true,
        supports_decompile: true,
        size_short: "约 54 MB",
        license: "MIT",
        github_accel: true,
    },
    LspPluginSpec {
        id: "lsp-web-ts",
        name: "TS / JS / Vue 语言分析 (vtsls + Volar)",
        short_name: "TS / JS / Vue",
        version: "0.2.9",
        extensions: &["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts", "vue"],
        root_markers: &["tsconfig.json", "jsconfig.json", "package.json", ".git"],
        language_id_default: "typescript",
        supports_implementation: true,
        supports_decompile: false,
        size_short: "约 18 MB",
        license: "MIT",
        github_accel: true,
    },
    LspPluginSpec {
        id: "lsp-python",
        name: "Python 语言分析 (basedpyright)",
        short_name: "Python (basedpyright)",
        version: "1.23.1",
        extensions: &["py", "pyi"],
        root_markers: &[
            "pyproject.toml",
            "pyrightconfig.json",
            "setup.cfg",
            "requirements.txt",
            ".git",
        ],
        language_id_default: "python",
        supports_implementation: true,
        supports_decompile: false,
        size_short: "约 12 MB",
        license: "MIT",
        github_accel: true,
    },
    LspPluginSpec {
        id: "lsp-web-markup",
        name: "HTML / CSS 语言分析",
        short_name: "HTML / CSS",
        version: "4.10.0",
        extensions: &["html", "htm", "css", "scss", "less"],
        root_markers: &["package.json", ".git"],
        language_id_default: "html",
        supports_implementation: false,
        supports_decompile: false,
        size_short: "约 6 MB",
        license: "MIT",
        github_accel: true,
    },
    LspPluginSpec {
        id: "lsp-clangd",
        name: "C / C++ 语言分析 (LLVM clangd)",
        short_name: "C / C++ (clangd)",
        version: "19.1.6",
        extensions: &["c", "h", "cpp", "cc", "cxx", "hpp", "hh", "hxx"],
        root_markers: &[
            "compile_commands.json",
            "CMakeLists.txt",
            "Makefile",
            ".git",
        ],
        language_id_default: "c",
        supports_implementation: true,
        supports_decompile: false,
        size_short: "约 35 MB",
        license: "Apache-2.0 WITH LLVM-exception",
        github_accel: true,
    },
];

pub fn spec_by_id(id: &str) -> Option<&'static LspPluginSpec> {
    LSP_PLUGINS.iter().find(|s| s.id == id)
}

pub fn extension_of(path_or_uri: &str) -> String {
    // 兼容虚拟 URI（如 jdt://.../RestTemplate.class、jar!/.../Foo.java）的 ? 查询串；
    // Windows verbatim 路径（\\?\D:\...、//?/D:/...）里的 ? 是路径语法本身，不能按 URI 查询截断，
    // 否则如 \\?\D:\work\Foo.java 会被截成 "\\"，导致扩展名为空、语言插件被误判为不支持。
    let verbatim = path_or_uri.starts_with(r"\\?\") || path_or_uri.starts_with("//?/");
    let clean = if verbatim {
        path_or_uri
    } else {
        path_or_uri.split('?').next().unwrap_or(path_or_uri)
    };
    let base = clean.rsplit(['/', '\\', '!']).next().unwrap_or(clean);
    match base.rfind('.') {
        Some(idx) if idx > 0 => base[idx + 1..].to_ascii_lowercase(),
        _ => String::new(),
    }
}

pub fn spec_for_path(path_or_uri: &str) -> Option<&'static LspPluginSpec> {
    if path_or_uri.starts_with("jdt://") {
        return spec_by_id("lsp-java");
    }
    if path_or_uri.starts_with("csharp-meta://") || path_or_uri.starts_with("csharp:/") {
        return spec_by_id("lsp-dotnet");
    }
    let ext = extension_of(path_or_uri);
    if ext == "class" {
        return spec_by_id("lsp-java");
    }
    if ext.is_empty() {
        return None;
    }
    LSP_PLUGINS
        .iter()
        .find(|s| s.extensions.iter().any(|e| *e == ext))
}

pub fn language_id_for_path(path_or_uri: &str) -> &'static str {
    if path_or_uri.starts_with("jdt://") {
        return "java";
    }
    if path_or_uri.starts_with("csharp-meta://") || path_or_uri.starts_with("csharp:/") {
        return "csharp";
    }
    match extension_of(path_or_uri).as_str() {
        "java" | "class" => "java",
        "cs" | "razor" | "cshtml" => "csharp",
        "py" | "pyi" => "python",
        "ts" | "mts" | "cts" => "typescript",
        "tsx" => "typescriptreact",
        "js" | "mjs" | "cjs" => "javascript",
        "jsx" => "javascriptreact",
        "vue" => "vue",
        "html" | "htm" => "html",
        "css" => "css",
        "scss" => "scss",
        "less" => "less",
        "c" => "c",
        "h" | "cpp" | "cc" | "cxx" | "hpp" | "hh" | "hxx" => "cpp",
        _ => "plaintext",
    }
}

/// 静态只读初始化选项：强制禁止自动构建脚本执行，仅读取离线依赖缓存与元数据。
pub fn workspace_settings(
    plugin_id: &str,
    managed_dir: &Path,
    ctx: &LspLaunchSettingsContext,
) -> serde_json::Value {
    match plugin_id {
        "lsp-java" => {
            let user_settings = ctx.maven_user_settings.as_ref().map(|p| {
                super::external::strip_windows_verbatim(p)
                    .to_string_lossy()
                    .to_string()
            });
            let global_settings = ctx.maven_global_settings.as_ref().map(|p| {
                super::external::strip_windows_verbatim(p)
                    .to_string_lossy()
                    .to_string()
            });
            let gradle_home = ctx.gradle_user_home.as_ref().map(|p| {
                super::external::strip_windows_verbatim(p)
                    .to_string_lossy()
                    .to_string()
            });

            let mut maven_cfg = serde_json::Map::new();
            if let Some(us) = user_settings {
                maven_cfg.insert("userSettings".into(), serde_json::Value::String(us));
            }
            if let Some(gs) = global_settings {
                maven_cfg.insert("globalSettings".into(), serde_json::Value::String(gs));
            }

            let mut config_obj = serde_json::Map::new();
            config_obj.insert("maven".into(), serde_json::Value::Object(maven_cfg));
            config_obj.insert(
                "updateBuildConfiguration".into(),
                serde_json::Value::String("automatic".into()),
            );
            if let Some(ref jh) = ctx.jdk_home {
                let clean_jh = super::external::strip_windows_verbatim(jh)
                    .to_string_lossy()
                    .to_string();
                let se_ver = match ctx.jdk_major.unwrap_or(21) {
                    m if m >= 21 => "JavaSE-21".to_string(),
                    17..=20 => format!("JavaSE-{}", ctx.jdk_major.unwrap_or(17)),
                    _ => "JavaSE-17".to_string(),
                };
                config_obj.insert(
                    "runtimes".into(),
                    serde_json::json!([{
                        "name": se_ver,
                        "path": clean_jh,
                        "default": true
                    }]),
                );
            }

            let mut gradle_obj = serde_json::json!({
                "enabled": gradle_home.is_some(),
                "offline": { "enabled": true },
                "wrapper": { "enabled": false }
            });
            if let Some(gh) = gradle_home {
                gradle_obj["user"] = serde_json::json!({ "home": gh });
            }

            let mut java_obj = serde_json::json!({
                // JDT 内部内存静态 AST / Classpath 索引模型必须开启以解析跨模块与本地仓库 JAR 注解/工具类；
                // 下方强制 maven/gradle 全离线且禁用 wrapper，绝不调用外部构建脚本或运行任何用户代码。
                "autobuild": { "enabled": true },
                "import": {
                    "gradle": gradle_obj,
                    "maven": {
                        "enabled": true,
                        "offline": { "enabled": true }
                    },
                    "generatesMetadataFilesAtProjectRoot": false
                },
                "configuration": serde_json::Value::Object(config_obj),
                "maven": { "downloadSources": false },
                "project": { "referencedLibraries": ["lib/**/*.jar"] },
                "references": { "includeDecompiledSources": true },
                "contentProvider": { "preferred": "fernflower" },
                "eclipse": { "downloadSources": false }
            });
            if let Some(ref jh) = ctx.jdk_home {
                let clean_jh = super::external::strip_windows_verbatim(jh)
                    .to_string_lossy()
                    .to_string();
                java_obj["jdt"] = serde_json::json!({ "ls": { "java": { "home": clean_jh } } });
            }
            serde_json::json!({ "java": java_obj })
        }
        "lsp-web-ts" => {
            let vue_plugin_dir = managed_dir.join("node_modules/@vue/language-server");
            let mut global_plugins = Vec::new();
            if vue_plugin_dir.exists() {
                global_plugins.push(serde_json::json!({
                    "name": "@vue/typescript-plugin",
                    "location": vue_plugin_dir.to_string_lossy(),
                    "languages": ["vue"],
                    "configNamespace": "typescript"
                }));
            }
            serde_json::json!({
                "vtsls": {
                    "tsserver": {
                        "globalPlugins": global_plugins
                    }
                },
                "typescript": {
                    "preferences": { "includePackageJsonAutoImports": "off" }
                }
            })
        }
        "lsp-python" => {
            let mut analysis = serde_json::json!({
                "autoSearchPaths": true,
                "useLibraryCodeForTypes": true,
                "diagnosticMode": "openFilesOnly"
            });
            if !ctx.python_extra_paths.is_empty() {
                analysis["extraPaths"] = serde_json::json!(ctx.python_extra_paths);
            }
            let mut root = serde_json::json!({
                "basedpyright": { "analysis": analysis }
            });
            if let Some(ref pp) = ctx.python_path {
                root["python"] = serde_json::json!({ "pythonPath": pp });
            }
            root
        }
        "lsp-dotnet" => serde_json::json!({
            "csharp": {
                "metadata": { "decompile": true }
            }
        }),
        _ => serde_json::json!({}),
    }
}

pub fn initialization_options(
    plugin_id: &str,
    managed_dir: &Path,
    ctx: &LspLaunchSettingsContext,
) -> serde_json::Value {
    let ws = workspace_settings(plugin_id, managed_dir, ctx);
    match plugin_id {
        "lsp-java" => serde_json::json!({
            "bundles": [],
            "settings": ws,
            "extendedClientCapabilities": {
                "classFileContentsSupport": true,
                "progressReportProvider": true,
                "resolveAdditionalTextEditsSupport": true
            }
        }),
        _ => ws,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_all_required_common_languages() {
        assert_eq!(spec_for_path("src/Pay.java").unwrap().id, "lsp-java");
        assert_eq!(
            spec_for_path("jdt://contents/a.jar/Foo.class").unwrap().id,
            "lsp-java"
        );
        assert_eq!(spec_for_path("Order.cs").unwrap().id, "lsp-dotnet");
        assert_eq!(
            spec_for_path("csharp-meta://System.String").unwrap().id,
            "lsp-dotnet"
        );
        assert_eq!(spec_for_path("worker.py").unwrap().id, "lsp-python");
        assert_eq!(spec_for_path("app.ts").unwrap().id, "lsp-web-ts");
        assert_eq!(spec_for_path("app.js").unwrap().id, "lsp-web-ts");
        assert_eq!(spec_for_path("View.vue").unwrap().id, "lsp-web-ts");
        assert_eq!(spec_for_path("index.html").unwrap().id, "lsp-web-markup");
        assert_eq!(spec_for_path("theme.css").unwrap().id, "lsp-web-markup");
        assert_eq!(spec_for_path("buf.c").unwrap().id, "lsp-clangd");
        assert_eq!(spec_for_path("buf.hpp").unwrap().id, "lsp-clangd");
        assert!(spec_for_path("notes.txt").is_none());
    }

    #[test]
    fn windows_verbatim_paths_are_not_truncated_at_question_mark() {
        let java = r"\\?\D:\work\Trust.Service.Benefit\src\main\java\com\cofcotrust\trust\benefit\BenefitApplication.java";
        assert_eq!(extension_of(java), "java");
        assert_eq!(spec_for_path(java).unwrap().id, "lsp-java");
        assert_eq!(language_id_for_path(java), "java");
        let slash_verbatim = r"//?/D:/work/demo/Worker.PY";
        assert_eq!(extension_of(slash_verbatim), "py");
        assert_eq!(spec_for_path(slash_verbatim).unwrap().id, "lsp-python");
        // URI 查询串仍需处理（jdt:// 虚拟文档与 file:// 查询参数）。
        assert_eq!(
            extension_of("jdt://contents/a.jar/Foo.class?=project=/D:/repo/x.jar"),
            "class"
        );
        assert_eq!(extension_of("file:///D:/work/demo/Main.java?rev=1"), "java");
    }

    #[test]
    fn java_init_options_inject_custom_maven_and_keep_strict_offline() {
        let ctx = LspLaunchSettingsContext {
            jdk_home: Some(PathBuf::from("D:/Java/jdk-21")),
            jdk_major: Some(21),
            maven_user_settings: Some(PathBuf::from("D:/maven/nestcraft-maven-settings.xml")),
            maven_global_settings: Some(PathBuf::from("D:/apache-maven/conf/settings.xml")),
            gradle_user_home: None,
            ..Default::default()
        };
        let opts = initialization_options("lsp-java", Path::new("."), &ctx);
        assert_eq!(opts["settings"]["java"]["autobuild"]["enabled"], true);
        assert_eq!(
            opts["settings"]["java"]["import"]["maven"]["offline"]["enabled"],
            true
        );
        assert_eq!(
            opts["settings"]["java"]["import"]["gradle"]["wrapper"]["enabled"],
            false
        );
        assert_eq!(opts["settings"]["java"]["maven"]["downloadSources"], false);
        assert_eq!(
            opts["settings"]["java"]["configuration"]["maven"]["userSettings"],
            "D:/maven/nestcraft-maven-settings.xml"
        );
        assert_eq!(
            opts["settings"]["java"]["configuration"]["runtimes"][0]["name"],
            "JavaSE-21"
        );
        assert_eq!(
            opts["settings"]["java"]["configuration"]["updateBuildConfiguration"],
            "automatic"
        );
        assert_eq!(
            opts["settings"]["java"]["import"]["generatesMetadataFilesAtProjectRoot"],
            false
        );
        assert_eq!(
            opts["settings"]["java"]["project"]["referencedLibraries"][0],
            "lib/**/*.jar"
        );
        assert_eq!(
            opts["settings"]["java"]["references"]["includeDecompiledSources"],
            true
        );
    }
}

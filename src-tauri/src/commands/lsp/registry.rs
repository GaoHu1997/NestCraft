//! CR-160：六大静态只读代码语言分析插件描述符（覆盖 Java / .NET / Python / TS-JS / Vue / HTML-CSS / C-C++）。
//! 强约束：纯静态分析、绝不自动执行用户项目构建脚本或启动用户项目运行时。

use serde::Serialize;
use std::path::Path;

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
        root_markers: &["pom.xml", "build.gradle", "build.gradle.kts", "settings.gradle", ".git"],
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
        root_markers: &["pyproject.toml", "pyrightconfig.json", "setup.cfg", "requirements.txt", ".git"],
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
        root_markers: &["compile_commands.json", "CMakeLists.txt", "Makefile", ".git"],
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
    // 兼容虚拟 URI（如 jdt://.../RestTemplate.class、jar!/.../Foo.java）
    let clean = path_or_uri.split('?').next().unwrap_or(path_or_uri);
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
pub fn initialization_options(plugin_id: &str, managed_dir: &Path) -> serde_json::Value {
    match plugin_id {
        "lsp-java" => serde_json::json!({
            "bundles": [],
            "settings": {
                "java": {
                    "autobuild": { "enabled": false },
                    "import": {
                        "gradle": {
                            "enabled": true,
                            "offline": { "enabled": true },
                            "wrapper": { "enabled": false }
                        },
                        "maven": {
                            "enabled": true,
                            "offline": { "enabled": true }
                        }
                    },
                    "maven": { "downloadSources": false },
                    "contentProvider": { "preferred": "fernflower" },
                    "eclipse": { "downloadSources": false }
                }
            }
        }),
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
        "lsp-python" => serde_json::json!({
            "basedpyright": {
                "analysis": {
                    "autoSearchPaths": true,
                    "useLibraryCodeForTypes": true,
                    "diagnosticMode": "openFilesOnly"
                }
            }
        }),
        "lsp-dotnet" => serde_json::json!({
            "csharp": {
                "metadata": { "decompile": true }
            }
        }),
        _ => serde_json::json!({}),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_all_required_common_languages() {
        assert_eq!(spec_for_path("src/Pay.java").unwrap().id, "lsp-java");
        assert_eq!(spec_for_path("jdt://contents/a.jar/Foo.class").unwrap().id, "lsp-java");
        assert_eq!(spec_for_path("Order.cs").unwrap().id, "lsp-dotnet");
        assert_eq!(spec_for_path("csharp-meta://System.String").unwrap().id, "lsp-dotnet");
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
    fn java_init_options_disable_autobuild_and_online_fetch() {
        let opts = initialization_options("lsp-java", Path::new("."));
        assert_eq!(opts["settings"]["java"]["autobuild"]["enabled"], false);
        assert_eq!(opts["settings"]["java"]["import"]["maven"]["offline"]["enabled"], true);
        assert_eq!(opts["settings"]["java"]["import"]["gradle"]["wrapper"]["enabled"], false);
        assert_eq!(opts["settings"]["java"]["maven"]["downloadSources"], false);
    }
}

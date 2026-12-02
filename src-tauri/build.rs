fn main() {
    tauri_build::build();
    embed_test_common_controls_manifest();
}

/// Tauri 依赖链（muda / rfd）会静态链接 `comctl32!TaskDialogIndirect`。
/// 该符号仅存在于 common-controls v6（需 SxS 清单激活）。`cargo test` 生成的测试
/// 二进制默认不带该清单，启动时会加载 System32 的 v5 comctl32，触发
/// `STATUS_ENTRYPOINT_NOT_FOUND (0xc0000139)`，导致 `cargo test --lib` 直接失败。
///
/// 正式 bin 的清单由 tauri-build 的 resource.lib 提供；若对 bin 再加 /MANIFEST:EMBED
/// 会与其 RT_MANIFEST 资源重复。因此这里用环境变量 `NESTCRAFT_TEST_MANIFEST=1`
/// 门控，只在测试构建（CI 的 Rust unit tests 步骤 / 本地跑测试）时注入清单，
/// 不影响 `npx tauri build` 产出的正式二进制。
///
/// 本地运行 Rust 单元测试：先设置 `NESTCRAFT_TEST_MANIFEST=1` 再 `cargo test --lib`。
fn embed_test_common_controls_manifest() {
    println!("cargo:rerun-if-env-changed=NESTCRAFT_TEST_MANIFEST");
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os == "windows" && std::env::var_os("NESTCRAFT_TEST_MANIFEST").is_some() {
        // /MANIFESTDEPENDENCY 的内嵌引号会被 link.exe 拆参（LNK1181），改用清单文件 + /MANIFESTINPUT。
        let manifest = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <assemblyIdentity type="win32" name="NestCraft.TestHost" version="1.0.0.0" processorArchitecture="amd64" />
  <dependency>
    <dependentAssembly>
      <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*" />
    </dependentAssembly>
  </dependency>
</assembly>
"#;
        let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR not set");
        let manifest_path = std::path::Path::new(&out_dir).join("test-common-controls.manifest");
        std::fs::write(&manifest_path, manifest).expect("write test manifest");
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest_path.display());
    }
}

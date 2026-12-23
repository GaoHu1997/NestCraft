#[path = "src/commands/server_deployment_release_validation.rs"]
mod runner;

fn main() {
    let read = |path: &str, limit: usize| {
        use std::io::Read;
        println!("cargo:rerun-if-changed={path}");
        let source = std::fs::File::open(path).expect("missing fixed managed runner build input");
        let mut bytes = Vec::new();
        source
            .take(limit as u64 + 1)
            .read_to_end(&mut bytes)
            .expect("read managed runner build input");
        bytes
    };
    let manifest = read(
        "managed-runner-release/manifest.json",
        runner::MANIFEST_LIMIT,
    );
    let binary = read(
        "managed-runner-release/nestcraft-deployment-runner",
        runner::BINARY_LIMIT,
    );
    if let Err(code) = runner::validate_release(&manifest, &binary) {
        panic!("invalid managed runner build input: {code}");
    }
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").expect("Cargo OUT_DIR"));
    std::fs::write(out.join("managed-runner-manifest.json"), manifest)
        .expect("write verified runner manifest snapshot");
    std::fs::write(out.join("managed-runner.elf"), binary).expect("write verified runner snapshot");

    // Keep the original notices inside the distributed single Windows PE.
    let windows = tauri_build::WindowsAttributes::new()
        .append_rc_content("341 RCDATA \"managed-runner-release/licenses/Rust-Apache-2.0.txt\"\n")
        .append_rc_content("342 RCDATA \"managed-runner-release/licenses/Rust-MIT.txt\"\n")
        .append_rc_content(
            "343 RCDATA \"managed-runner-release/licenses/Rust-COPYRIGHT-library.html\"\n",
        );
    for file in [
        "Rust-Apache-2.0.txt",
        "Rust-MIT.txt",
        "Rust-COPYRIGHT-library.html",
    ] {
        println!("cargo:rerun-if-changed=managed-runner-release/licenses/{file}");
    }
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
        .expect("failed to run Tauri build script");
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
        println!(
            "cargo:rustc-link-arg=/MANIFESTINPUT:{}",
            manifest_path.display()
        );
        // 正式 bin 目标已由 tauri-build 的 cargo:rustc-link-arg-bins=.../resource.lib 提供 RT_MANIFEST；
        // 对 bins 追加 /MANIFEST:NO 可避免 cargo test --all-targets 时触发 CVT1100/LNK1123 重复清单冲突，
        // 同时保留 --lib 单测与 --tests 集成测试二进制的 common-controls v6 清单嵌入。
        println!("cargo:rustc-link-arg-bins=/MANIFEST:NO");
    }
}

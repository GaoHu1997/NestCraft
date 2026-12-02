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
}

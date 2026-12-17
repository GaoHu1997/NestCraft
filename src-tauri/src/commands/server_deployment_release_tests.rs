use super::*;
use validation::MANIFEST_SHA256;
fn elf() -> &'static [u8] {
    EMBEDDED_BINARY
}
fn release_json() -> Vec<u8> {
    EMBEDDED_MANIFEST.to_vec()
}
struct Install {
    root: PathBuf,
    previous: std::collections::BTreeMap<String, RunnerRelease>,
}
impl Install {
    fn new() -> Self {
        let root = std::env::temp_dir().join(crate::models::new_id("runner-release"));
        std::fs::create_dir_all(root.join(DIRECTORY)).unwrap();
        let previous = std::mem::take(&mut *RUNNERS.get_or_init(Default::default).lock().unwrap());
        let s = Self { root, previous };
        s.binary(elf());
        std::fs::write(s.root.join(DIRECTORY).join(MANIFEST), release_json()).unwrap();
        s
    }
    fn binary(&self, b: &[u8]) {
        std::fs::write(self.root.join(DIRECTORY).join(BINARY), b).unwrap();
    }
    fn manifest(&self, mutator: impl FnOnce(&mut Value)) -> String {
        let mut m: Value = serde_json::from_slice(&release_json()).unwrap();
        mutator(&mut m);
        let bytes = serde_json::to_vec(&m).unwrap();
        std::fs::write(self.root.join(DIRECTORY).join(MANIFEST), &bytes).unwrap();
        sha(&bytes)
    }
    fn load(&self) -> R<()> {
        load_installation(&self.root, MANIFEST_SHA256)
    }
}
impl Drop for Install {
    fn drop(&mut self) {
        *RUNNERS.get_or_init(Default::default).lock().unwrap() = std::mem::take(&mut self.previous);
    }
}

#[test]
fn actual_built_elf_registers_and_keeps_immutable_bytes() {
    let f = Install::new();
    f.load().unwrap();
    let hash = sha(elf());
    assert_eq!(runner_for(&hash).unwrap().bytes, elf());
    f.binary(b"tamper after registration");
    assert_eq!(runner_for(&hash).unwrap().bytes, elf());
    assert_eq!(RUNNERS.get().unwrap().lock().unwrap().len(), 1);
}
#[test]
fn missing_release_is_diagnostic_and_registry_stays_empty() {
    let f = Install::new();
    std::fs::remove_file(f.root.join(DIRECTORY).join(MANIFEST)).unwrap();
    assert_eq!(f.load().unwrap_err(), "manifest_missing_unsafe_or_budget");
    assert!(RUNNERS.get().unwrap().lock().unwrap().is_empty());
}
#[test]
fn missing_binary_is_diagnostic_without_registration() {
    let f = Install::new();
    std::fs::remove_file(f.root.join(DIRECTORY).join(BINARY)).unwrap();
    assert_eq!(f.load().unwrap_err(), "binary_missing");
    assert!(RUNNERS.get().unwrap().lock().unwrap().is_empty());
}
#[test]
fn manifest_cannot_self_authorize_a_replaced_hash() {
    let f = Install::new();
    f.manifest(|m| m["binarySha256"] = Value::String("a".repeat(64)));
    assert_eq!(f.load().unwrap_err(), "manifest_hash_mismatch");
    assert!(RUNNERS.get().unwrap().lock().unwrap().is_empty());
}
#[test]
fn same_size_binary_tamper_is_rejected() {
    let f = Install::new();
    let mut bytes = elf().to_vec();
    *bytes.last_mut().unwrap() ^= 1;
    f.binary(&bytes);
    assert_eq!(f.load().unwrap_err(), "runner_release_hash_or_format");
    assert!(RUNNERS.get().unwrap().lock().unwrap().is_empty());
}
#[test]
fn manifest_protocol_architecture_filename_mode_and_unknown_field_rejected() {
    let f = Install::new();
    for (field, value) in [
        ("architecture", json!("aarch64")),
        ("target", json!("other")),
        ("filename", json!("../runner")),
        ("mode", json!("0600")),
        ("releaseId", json!("other")),
        ("schemaVersion", json!(2)),
    ] {
        let expected = f.manifest(|m| m[field] = value);
        assert_eq!(
            load_installation(&f.root, &expected).unwrap_err(),
            "manifest_contract_or_budget"
        );
    }
    let expected = f.manifest(|m| m["protocol"]["deployment"] = json!(3));
    assert_eq!(
        load_installation(&f.root, &expected).unwrap_err(),
        "manifest_contract_or_budget"
    );
    let expected = f.manifest(|m| m["approved"] = json!(true));
    assert_eq!(
        load_installation(&f.root, &expected).unwrap_err(),
        "manifest_schema"
    );
    assert!(RUNNERS.get().unwrap().lock().unwrap().is_empty());
}
#[test]
fn actual_machine_mismatch_even_with_test_authorized_sha_is_rejected() {
    let f = Install::new();
    let mut bytes = elf().to_vec();
    bytes[18..20].copy_from_slice(&183u16.to_le_bytes());
    f.binary(&bytes);
    let expected = f.manifest(|m| m["binarySha256"] = json!(sha(&bytes)));
    assert_eq!(
        load_installation(&f.root, &expected).unwrap_err(),
        "runner_release_architecture"
    );
}
#[test]
fn executable_load_and_entry_are_required() {
    let mut bytes = elf().to_vec();
    let ph = u64::from_le_bytes(bytes[32..40].try_into().unwrap()) as usize;
    let count = u16::from_le_bytes(bytes[56..58].try_into().unwrap()) as usize;
    for i in 0..count {
        let p = ph + i * 56;
        bytes[p + 4] &= !1;
    }
    assert_eq!(
        validate_elf(&bytes, "x86_64").unwrap_err(),
        "runner_release_not_executable"
    );
    let mut bytes = elf().to_vec();
    bytes[24..32].fill(0);
    assert_eq!(
        validate_elf(&bytes, "x86_64").unwrap_err(),
        "runner_release_not_executable"
    );
}
#[test]
fn dynamic_loader_and_truncated_segment_headers_rejected() {
    let mut bytes = elf().to_vec();
    let ph = u64::from_le_bytes(bytes[32..40].try_into().unwrap()) as usize;
    bytes[ph..ph + 4].copy_from_slice(&3u32.to_le_bytes());
    assert_eq!(
        validate_elf(&bytes, "x86_64").unwrap_err(),
        "runner_release_requires_dynamic_loader"
    );
    assert_eq!(
        validate_elf(&elf()[..64], "x86_64").unwrap_err(),
        "runner_release_elf_segments"
    );
}
#[test]
fn manifest_and_binary_budgets_are_enforced_before_registration() {
    let f = Install::new();
    std::fs::write(
        f.root.join(DIRECTORY).join(MANIFEST),
        vec![b' '; MANIFEST_LIMIT + 1],
    )
    .unwrap();
    assert_eq!(f.load().unwrap_err(), "manifest_missing_unsafe_or_budget");
    let expected = f.manifest(|m| m["sizeBytes"] = json!(MAX_PAYLOAD + 1));
    assert_eq!(
        load_installation(&f.root, &expected).unwrap_err(),
        "manifest_contract_or_budget"
    );
    let binary = f.root.join(DIRECTORY).join(BINARY);
    std::fs::OpenOptions::new()
        .write(true)
        .open(&binary)
        .unwrap()
        .set_len(MAX_PAYLOAD as u64 + 1)
        .unwrap();
    assert_eq!(
        RunnerRelease::from_trusted_release(&binary, &sha(elf()), "x86_64")
            .err()
            .unwrap(),
        "runner_release_invalid"
    );
}
#[test]
fn smoke_never_resolves_installation_or_reads_user_configuration() {
    let result = initialize(
        crate::storage_layout::StartupMode::Smoke { keep_db: false },
        || panic!("smoke must not access embedded input or register"),
    );
    assert_eq!(result.unwrap_err(), "smoke_isolated");
}
#[test]
fn binary_reparse_cannot_register_an_external_runner() {
    let f = Install::new();
    let binary = f.root.join(DIRECTORY).join(BINARY);
    let outside = f.root.join("outside-runner");
    #[cfg(windows)]
    std::fs::create_dir(&outside).unwrap();
    #[cfg(unix)]
    std::fs::write(&outside, elf()).unwrap();
    std::fs::remove_file(&binary).unwrap();
    #[cfg(windows)]
    junction(&outside, &binary);
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, &binary).unwrap();
    assert!(f.load().is_err());
    assert!(RUNNERS.get().unwrap().lock().unwrap().is_empty());
}
#[test]
fn ancestor_symlink_cannot_redirect_installation_resources() {
    let f = Install::new();
    let alias = f.root.with_extension("alias");
    #[cfg(windows)]
    junction(&f.root, &alias);
    #[cfg(unix)]
    std::os::unix::fs::symlink(&f.root, &alias).unwrap();
    assert_eq!(
        load_installation(&alias, MANIFEST_SHA256).unwrap_err(),
        "installation_resource_missing_or_unsafe"
    );
    assert!(RUNNERS.get().unwrap().lock().unwrap().is_empty());
}

#[cfg(windows)]
fn junction(target: &Path, link: &Path) {
    let status = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", "New-Item -ItemType Junction -Path $env:NESTCRAFT_TEST_LINK -Value $env:NESTCRAFT_TEST_TARGET | Out-Null"])
        .env("NESTCRAFT_TEST_LINK", link)
        .env("NESTCRAFT_TEST_TARGET", target)
        .status().unwrap();
    assert!(
        status.success(),
        "isolated NTFS junction fixture creation failed"
    );
}

// OnceLock and the runner registry are process-wide. Each matrix row starts a
// new test subprocess, so these assertions cannot race other registry fixtures.
#[test]
fn stdio_registration_matrix_isolated() {
    let module = module_path!().split_once("::").unwrap().1;
    let child = format!("{module}::stdio_registration_matrix_child");
    for case in [
        "product-ordinary",
        "product-managed",
        "smoke-ordinary",
        "smoke-managed",
        "smoke-keep-ordinary",
        "smoke-keep-managed",
        "product-public",
        "invalid-release",
    ] {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", &child, "--nocapture"])
            .env("NESTCRAFT_TEST_STDIO_RUNNER_CASE", case)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "stdio runner case {case}:\nstdout={}\nstderr={}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(
            String::from_utf8_lossy(&output.stdout).contains("1 passed"),
            "child filter did not execute exactly the matrix child: {child}"
        );
    }
}

#[test]
fn stdio_registration_matrix_child() {
    use crate::storage_layout::StartupMode::{Product, Smoke};
    let Ok(case) = std::env::var("NESTCRAFT_TEST_STDIO_RUNNER_CASE") else {
        return;
    };
    assert!(RUNNERS.get().is_none());
    assert!(DIAGNOSTIC.get().is_none());
    if case == "invalid-release" {
        initialize_once(Product, false, || (b"{}", b""));
        assert_eq!(
            DIAGNOSTIC.get().unwrap().as_deref(),
            Some("manifest_hash_mismatch")
        );
        assert!(RUNNERS.get().is_none());
        initialize_once(Product, false, || panic!("failed release must not retry"));
        return;
    }
    let (mode, managed) = match case.as_str() {
        "product-ordinary" | "product-public" => (Product, false),
        "product-managed" => (Product, true),
        "smoke-ordinary" => (Smoke { keep_db: false }, false),
        "smoke-managed" => (Smoke { keep_db: false }, true),
        "smoke-keep-ordinary" => (Smoke { keep_db: true }, false),
        "smoke-keep-managed" => (Smoke { keep_db: true }, true),
        other => panic!("unknown stdio runner test case: {other}"),
    };
    let blocked = mode.is_smoke() || managed;
    if case == "product-public" {
        initialize_stdio(mode, managed);
    } else {
        let mut provider_calls = 0;
        initialize_once(mode, managed, || {
            provider_calls += 1;
            assert!(!blocked, "isolated stdio entered the embedded provider");
            (EMBEDDED_MANIFEST, EMBEDDED_BINARY)
        });
        assert_eq!(provider_calls, usize::from(!blocked));
        initialize_stdio(mode, managed);
        if blocked {
            assert!(DIAGNOSTIC.get().is_none());
            assert!(RUNNERS.get().is_none());
            // A skipped call must not consume the once-only initialization.
            initialize_stdio(Product, false);
        }
    }
    assert!(DIAGNOSTIC.get().unwrap().is_none());
    let hash = sha(EMBEDDED_BINARY);
    let runner = runner_for(&hash).unwrap();
    assert_eq!(runner.bytes, EMBEDDED_BINARY);
    assert_eq!(runner.hash, hash);
    assert_eq!(runner.architecture, "x86_64");
    assert_eq!(RUNNERS.get().unwrap().lock().unwrap().len(), 1);
    initialize_once(Product, false, || {
        panic!("registered release must be idempotent")
    });
    initialize_host(Product);
    initialize_stdio(Product, false);
    assert_eq!(RUNNERS.get().unwrap().lock().unwrap().len(), 1);
}

//! Registers only the pinned runner compiled into this product executable.
use super::*;

#[path = "server_deployment_release_validation.rs"]
mod validation;
const EMBEDDED_MANIFEST: &[u8] =
    include_bytes!(concat!(env!("OUT_DIR"), "/managed-runner-manifest.json"));
const EMBEDDED_BINARY: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/managed-runner.elf"));
static DIAGNOSTIC: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();

pub(crate) fn unavailable_reason() -> String {
    DIAGNOSTIC
        .get()
        .and_then(Option::as_ref)
        .map(|code| format!("runner_release_unavailable: {code}"))
        .unwrap_or_else(|| "runner_release_unavailable_or_ambiguous".into())
}

/// Called by product setup before other startup I/O. Stdio never enters setup.
pub(crate) fn initialize_host(mode: crate::storage_layout::StartupMode) {
    initialize_once(mode, false, || (EMBEDDED_MANIFEST, EMBEDDED_BINARY));
}

/// Ordinary product stdio needs the same pinned runner as GUI setup.
/// Managed read-only consumers and smoke must not enter the bytes provider.
pub(crate) fn initialize_stdio(mode: crate::storage_layout::StartupMode, managed_scope: bool) {
    initialize_once(mode, managed_scope, || (EMBEDDED_MANIFEST, EMBEDDED_BINARY));
}

fn initialize_once<'a>(
    mode: crate::storage_layout::StartupMode,
    managed_scope: bool,
    embedded: impl FnOnce() -> (&'a [u8], &'a [u8]),
) {
    if mode.is_smoke() || managed_scope {
        return;
    }
    DIAGNOSTIC.get_or_init(|| {
        let error = initialize(mode, embedded).err();
        if let Some(code) = &error {
            eprintln!("[FEAT016] managed runner release unavailable: {code}");
        }
        error
    });
}

fn initialize<'a>(
    mode: crate::storage_layout::StartupMode,
    embedded: impl FnOnce() -> (&'a [u8], &'a [u8]),
) -> R<()> {
    if mode.is_smoke() {
        return Err("smoke_isolated".into());
    }
    let (manifest, binary) = embedded();
    let m = validation::validate_release(manifest, binary)?;
    register_trusted_runner(RunnerRelease {
        bytes: binary.to_vec(),
        hash: m.binary_sha256,
        architecture: m.architecture,
    })
}

#[cfg(test)]
pub(super) fn validate_elf(bytes: &[u8], architecture: &str) -> R<()> {
    validation::validate_elf(bytes, architecture).map_err(String::from)
}
#[cfg(test)]
use validation::{BINARY, MANIFEST_LIMIT};
#[cfg(test)]
const DIRECTORY: &str = "managed-runner-release";
#[cfg(test)]
const MANIFEST: &str = "manifest.json";

// Preserve v1 path/metadata regression fixtures. None of this is compiled into the product.
#[cfg(test)]
fn load_installation(install: &Path, expected_manifest: &str) -> R<()> {
    let manifest_parent = local::ScopedParent::open(install, &format!("{DIRECTORY}/{MANIFEST}"))
        .map_err(|_| "installation_resource_missing_or_unsafe")?;
    let bytes = manifest_parent
        .read(MANIFEST_LIMIT)
        .map_err(|_| "manifest_missing_unsafe_or_budget")?;
    let m = validation::validate_manifest(&bytes, expected_manifest)?;
    let binary = install.join(DIRECTORY).join(BINARY);
    let metadata = std::fs::symlink_metadata(&binary).map_err(|_| "binary_missing")?;
    if metadata.len() != m.size_bytes {
        return Err("binary_size_mismatch".into());
    }
    drop(manifest_parent);
    register_trusted_runner(RunnerRelease::from_trusted_release(
        &binary,
        &m.binary_sha256,
        &m.architecture,
    )?)
}

#[cfg(test)]
#[path = "server_deployment_release_tests.rs"]
mod tests;

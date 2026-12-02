//! Shared by the host build and the product startup. No filesystem or registry access.
use serde::Deserialize;
use sha2::{Digest, Sha256};

#[path = "server_deployment_release_pin.rs"]
mod pin;
pub(super) const MANIFEST_LIMIT: usize = 8192;
pub(super) const BINARY_LIMIT: usize = 32 * 1024 * 1024;
pub(super) const BINARY: &str = "nestcraft-deployment-runner";
pub(super) const MANIFEST_SHA256: &str = pin::MANIFEST_SHA256;
type R<T> = Result<T, &'static str>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ReleaseManifest {
    schema_version: u32,
    release_id: String,
    pub(super) architecture: String,
    target: String,
    protocol: Protocol,
    pub(super) binary_sha256: String,
    pub(super) size_bytes: u64,
    filename: String,
    mode: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Protocol {
    deployment: u32,
    receipt: u32,
    health: String,
}

fn hex(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn sha(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub(super) fn validate_release(manifest: &[u8], binary: &[u8]) -> R<ReleaseManifest> {
    let m = validate_manifest(manifest, MANIFEST_SHA256)?;
    validate_binary(binary, &m)?;
    Ok(m)
}

pub(super) fn validate_manifest(bytes: &[u8], expected_manifest: &str) -> R<ReleaseManifest> {
    if !hex(expected_manifest) {
        return Err("release_pin_invalid");
    }
    if bytes.is_empty() || bytes.len() > MANIFEST_LIMIT {
        return Err("manifest_missing_unsafe_or_budget");
    }
    if sha(bytes) != expected_manifest {
        return Err("manifest_hash_mismatch");
    }
    let m: ReleaseManifest = serde_json::from_slice(bytes).map_err(|_| "manifest_schema")?;
    if m.schema_version != 1
        || m.release_id != pin::RELEASE_ID
        || m.architecture != "x86_64"
        || m.target != "x86_64-unknown-linux-musl"
        || m.filename != BINARY
        || m.mode != "0700"
        || m.protocol.deployment != 2
        || m.protocol.receipt != 1
        || m.protocol.health != "service-identity-json-v1"
        || !hex(&m.binary_sha256)
        || m.size_bytes == 0
        || m.size_bytes > BINARY_LIMIT as u64
    {
        return Err("manifest_contract_or_budget");
    }
    Ok(m)
}

pub(super) fn validate_binary(bytes: &[u8], m: &ReleaseManifest) -> R<()> {
    if bytes.len() as u64 != m.size_bytes || bytes.len() > BINARY_LIMIT {
        return Err("binary_size_mismatch");
    }
    if sha(bytes) != m.binary_sha256 {
        return Err("runner_release_hash_or_format");
    }
    validate_elf(bytes, &m.architecture)
}

pub(super) fn validate_elf(bytes: &[u8], architecture: &str) -> R<()> {
    if bytes.len() < 64
        || bytes.len() > BINARY_LIMIT
        || &bytes[..4] != b"\x7fELF"
        || bytes[4] != 2
        || bytes[5] != 1
        || bytes[6] != 1
        || !matches!(bytes[7], 0 | 3)
    {
        return Err("runner_release_elf_header");
    }
    let u16_at = |i| u16::from_le_bytes(bytes[i..i + 2].try_into().unwrap());
    let u32_at = |i| u32::from_le_bytes(bytes[i..i + 4].try_into().unwrap());
    let u64_at = |i| u64::from_le_bytes(bytes[i..i + 8].try_into().unwrap());
    let machine = match architecture {
        "x86_64" => 62,
        "aarch64" => 183,
        _ => return Err("runner_release_architecture"),
    };
    if u16_at(18) != machine {
        return Err("runner_release_architecture");
    }
    if !matches!(u16_at(16), 2 | 3) || u32_at(20) != 1 || u16_at(52) != 64 || u16_at(54) != 56 {
        return Err("runner_release_elf_header");
    }
    let entry = u64_at(24);
    let offset = usize::try_from(u64_at(32)).map_err(|_| "runner_release_elf_segments")?;
    let count = usize::from(u16_at(56));
    if count == 0
        || count > 128
        || offset < 64
        || offset
            .checked_add(count * 56)
            .is_none_or(|n| n > bytes.len())
    {
        return Err("runner_release_elf_segments");
    }
    let mut executable = false;
    for i in 0..count {
        let p = offset + i * 56;
        let kind = u32_at(p);
        if kind == 3 {
            return Err("runner_release_requires_dynamic_loader");
        }
        if kind != 1 {
            continue;
        }
        let start = u64_at(p + 8);
        let vaddr = u64_at(p + 16);
        let file_size = u64_at(p + 32);
        let memory_size = u64_at(p + 40);
        if file_size > memory_size
            || start
                .checked_add(file_size)
                .is_none_or(|n| n > bytes.len() as u64)
            || vaddr.checked_add(memory_size).is_none()
        {
            return Err("runner_release_elf_segments");
        }
        if u32_at(p + 4) & 1 != 0 && file_size > 0 && entry >= vaddr && entry < vaddr + file_size {
            executable = true;
        }
    }
    if entry == 0 || !executable {
        return Err("runner_release_not_executable");
    }
    Ok(())
}

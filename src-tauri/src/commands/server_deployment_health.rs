//! FEAT016 service-identity-json-v1. Pure validation, no network or process control.
//! Prepared proposal only; not mounted or compiled in the production tree.
use serde::{Deserialize, Serialize};

pub(crate) const MAX_HEALTH_IDENTITY_BYTES: usize = 8 * 1024;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ServiceIdentity {
    pub(crate) schema_version: u8,
    pub(crate) healthy: bool,
    pub(crate) release_id: String,
    pub(crate) remote_run_id: String,
    pub(crate) manifest_hash: String,
    pub(crate) instance_nonce: String,
    pub(crate) service_pid: u32,
    pub(crate) service_start_ticks: String,
    pub(crate) boot_id: String,
}

/// Created from the persisted job and actual supervisor/proc observation, never
/// from an AI request, service response or runner's unverified result string.
pub(crate) struct ExpectedServiceIdentity {
    pub(crate) release_id: String,
    pub(crate) remote_run_id: String,
    pub(crate) manifest_hash: String,
    pub(crate) instance_nonce: String,
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct ProcessObservation {
    pub(crate) pid: u32,
    pub(crate) start_ticks: String,
    pub(crate) boot_id: String,
    pub(crate) instance_owned: bool,
}

pub(crate) enum HealthEnvelope<'a> {
    Http {
        status: u16,
        expected_status: u16,
        content_type: &'a str,
        followed_redirect: bool,
        proxy_used: bool,
    },
    Script {
        exit_code: i32,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HealthIdentityError {
    TooLarge,
    InvalidJson,
    InvalidShape,
    InvalidEnvelope,
    ProcessUnverified,
    ProcessChanged,
    ReleaseMismatch,
    RunMismatch,
    ManifestMismatch,
    NonceMismatch,
    ProcessMismatch,
    Unhealthy,
}

fn lower_hex(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn safe_id(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && !value.contains("..")
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}
fn positive_decimal(value: &str) -> bool {
    !value.is_empty()
        && !value.starts_with('0')
        && value.bytes().all(|b| b.is_ascii_digit())
        && value.parse::<u64>().is_ok()
}
fn boot_id(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(i, b)| {
            if [8, 13, 18, 23].contains(&i) {
                b == b'-'
            } else {
                b.is_ascii_digit() || (b'a'..=b'f').contains(&b)
            }
        })
}

pub(crate) fn verify_health_identity(
    body: &[u8],
    envelope: HealthEnvelope<'_>,
    expected: &ExpectedServiceIdentity,
    before: &ProcessObservation,
    after: &ProcessObservation,
) -> Result<ServiceIdentity, HealthIdentityError> {
    use HealthIdentityError as E;
    if body.len() > MAX_HEALTH_IDENTITY_BYTES {
        return Err(E::TooLarge);
    }
    match envelope {
        HealthEnvelope::Http {
            status,
            expected_status,
            content_type,
            followed_redirect,
            proxy_used,
        } if status == expected_status
            && !followed_redirect
            && !proxy_used
            && content_type
                .split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("application/json") => {}
        HealthEnvelope::Script { exit_code: 0 } => {}
        _ => return Err(E::InvalidEnvelope),
    }
    // Typed serde rejects duplicates, unknown/missing fields, type coercion,
    // BOM, invalid UTF-8, trailing logs and multiple JSON objects.
    let value: ServiceIdentity = serde_json::from_slice(body).map_err(|_| E::InvalidJson)?;
    if value.schema_version != 1
        || !safe_id(&value.release_id, 64)
        || !safe_id(&value.remote_run_id, 128)
        || !lower_hex(&value.manifest_hash, 64)
        || !lower_hex(&value.instance_nonce, 64)
        || value.service_pid == 0
        || !positive_decimal(&value.service_start_ticks)
        || !boot_id(&value.boot_id)
    {
        return Err(E::InvalidShape);
    }
    if !before.instance_owned
        || !after.instance_owned
        || before.pid == 0
        || !positive_decimal(&before.start_ticks)
        || !boot_id(&before.boot_id)
    {
        return Err(E::ProcessUnverified);
    }
    if before != after {
        return Err(E::ProcessChanged);
    }
    if value.release_id != expected.release_id {
        return Err(E::ReleaseMismatch);
    }
    if value.remote_run_id != expected.remote_run_id {
        return Err(E::RunMismatch);
    }
    if value.manifest_hash != expected.manifest_hash {
        return Err(E::ManifestMismatch);
    }
    if value.instance_nonce != expected.instance_nonce {
        return Err(E::NonceMismatch);
    }
    if value.service_pid != before.pid
        || value.service_start_ticks != before.start_ticks
        || value.boot_id != before.boot_id
    {
        return Err(E::ProcessMismatch);
    }
    if !value.healthy {
        return Err(E::Unhealthy);
    }
    Ok(value)
}

/// Linux comm may itself contain ')' or spaces; split after its final ')'.
/// The following token starts field 3; field 22 is therefore token index 19.
pub(crate) fn proc_start_ticks(stat: &str, expected_pid: u32) -> Option<String> {
    let open = stat.find(" (")?;
    if stat[..open].parse::<u32>().ok()? != expected_pid {
        return None;
    }
    let close = stat.rfind(") ")?;
    if close <= open {
        return None;
    }
    let ticks = stat[close + 2..].split_whitespace().nth(19)?;
    positive_decimal(ticks).then(|| ticks.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (ServiceIdentity, ExpectedServiceIdentity, ProcessObservation) {
        let value = ServiceIdentity {
            schema_version: 1,
            healthy: true,
            release_id: "2026.11.29-rc1".into(),
            remote_run_id: "dep-test-01".into(),
            manifest_hash: "a".repeat(64),
            instance_nonce: "b".repeat(64),
            service_pid: 2107,
            service_start_ticks: "512340".into(),
            boot_id: "12345678-1234-1234-1234-123456789abc".into(),
        };
        let expected = ExpectedServiceIdentity {
            release_id: value.release_id.clone(),
            remote_run_id: value.remote_run_id.clone(),
            manifest_hash: value.manifest_hash.clone(),
            instance_nonce: value.instance_nonce.clone(),
        };
        let process = ProcessObservation {
            pid: value.service_pid,
            start_ticks: value.service_start_ticks.clone(),
            boot_id: value.boot_id.clone(),
            instance_owned: true,
        };
        (value, expected, process)
    }
    fn http() -> HealthEnvelope<'static> {
        HealthEnvelope::Http {
            status: 200,
            expected_status: 200,
            content_type: "application/json; charset=utf-8",
            followed_redirect: false,
            proxy_used: false,
        }
    }
    #[test]
    fn accepts_only_full_instance_identity() {
        let (value, expected, process) = fixture();
        let body = serde_json::to_vec(&value).unwrap();
        assert!(verify_health_identity(&body, http(), &expected, &process, &process).is_ok());
        assert!(verify_health_identity(
            &body,
            HealthEnvelope::Script { exit_code: 0 },
            &expected,
            &process,
            &process
        )
        .is_ok());
    }
    #[test]
    fn old_listener_and_each_identity_mismatch_fail() {
        let (value, expected, process) = fixture();
        for (key, bad) in [
            ("releaseId", serde_json::json!("old")),
            ("remoteRunId", serde_json::json!("old-run")),
            ("manifestHash", serde_json::json!("c".repeat(64))),
            ("instanceNonce", serde_json::json!("c".repeat(64))),
            ("servicePid", serde_json::json!(77)),
            ("serviceStartTicks", serde_json::json!("512341")),
            (
                "bootId",
                serde_json::json!("12345678-1234-1234-1234-123456789abd"),
            ),
            ("healthy", serde_json::json!(false)),
        ] {
            let mut changed = serde_json::to_value(&value).unwrap();
            changed[key] = bad;
            assert!(
                verify_health_identity(
                    &serde_json::to_vec(&changed).unwrap(),
                    http(),
                    &expected,
                    &process,
                    &process
                )
                .is_err(),
                "{key}"
            );
        }
    }
    #[test]
    fn malformed_payloads_are_not_health() {
        let (value, expected, process) = fixture();
        let valid = serde_json::to_string(&value).unwrap();
        for body in [
            format!("\u{feff}{valid}"),
            format!("log\n{valid}"),
            format!("{valid}\nlog"),
            valid.replacen("{", "{\"healthy\":true,", 1),
            valid.replace("\"servicePid\":2107", "\"servicePid\":\"2107\""),
            valid.replacen("{", "{\"unexpected\":1,", 1),
            "x".repeat(8193),
        ] {
            assert!(
                verify_health_identity(body.as_bytes(), http(), &expected, &process, &process)
                    .is_err()
            );
        }
    }
    #[test]
    fn transport_and_process_changes_cannot_be_hidden() {
        let (value, expected, process) = fixture();
        let body = serde_json::to_vec(&value).unwrap();
        let mut after = process.clone();
        after.start_ticks = "512341".into();
        assert_eq!(
            verify_health_identity(&body, http(), &expected, &process, &after).err(),
            Some(HealthIdentityError::ProcessChanged)
        );
        after = process.clone();
        after.instance_owned = false;
        assert_eq!(
            verify_health_identity(&body, http(), &expected, &process, &after).err(),
            Some(HealthIdentityError::ProcessUnverified)
        );
        for envelope in [
            HealthEnvelope::Script { exit_code: 17 },
            HealthEnvelope::Http {
                status: 200,
                expected_status: 200,
                content_type: "text/plain",
                followed_redirect: false,
                proxy_used: false,
            },
            HealthEnvelope::Http {
                status: 200,
                expected_status: 200,
                content_type: "application/json",
                followed_redirect: true,
                proxy_used: false,
            },
        ] {
            assert!(
                verify_health_identity(&body, envelope, &expected, &process, &process).is_err()
            );
        }
    }
    #[test]
    fn proc_stat_comm_is_not_split_on_its_first_close() {
        let fields = (3..=30)
            .map(|n| {
                if n == 22 {
                    "512340".into()
                } else {
                    n.to_string()
                }
            })
            .collect::<Vec<_>>()
            .join(" ");
        assert_eq!(
            proc_start_ticks(&format!("2107 (docs ) service) {fields}"), 2107),
            Some("512340".into())
        );
        assert_eq!(proc_start_ticks(&format!("2107 (docs) {fields}"), 77), None);
    }
}

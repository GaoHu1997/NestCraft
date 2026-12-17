//! Managed-worker launch restrictions. Authority and ticket issuance stay in
//! the execution scope and installed-run ledger.
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
};

pub(super) const TOOLS: [&str; 3] = [
    "artifact_publication_list",
    "artifact_publication_detail",
    "artifact_publication_read",
];
pub(super) const POLICY: &str = "cr111-consumer-transport-v1:codex:workspace-write:network-false:approval-never:private-profile:app-mcp-frozen-publication-three-read:no-external-mcp:no-other-app-tools:no-plugins:elevated-sandbox:job-tree:timeout-30m";
pub(super) const SYSTEM_ENV: [&str; 7] = [
    "SystemRoot",
    "WINDIR",
    "PATH",
    "PATHEXT",
    "TEMP",
    "TMP",
    "COMSPEC",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum LaunchMode {
    LegacyNoMcp,
    FrozenPublicationRead,
}

pub(super) fn frozen_mode(
    policy: &str,
    legacy: &str,
    consumer: &str,
) -> Result<LaunchMode, &'static str> {
    if policy == legacy {
        Ok(LaunchMode::LegacyNoMcp)
    } else if policy == consumer {
        Ok(LaunchMode::FrozenPublicationRead)
    } else {
        Err("RUNTIME_POLICY_UNSUPPORTED")
    }
}

pub(super) fn confirm_installed_mode(
    mode: LaunchMode,
    installed: bool,
    lease: bool,
) -> Result<(), &'static str> {
    match (mode, installed, lease) {
        (LaunchMode::LegacyNoMcp, _, _) | (LaunchMode::FrozenPublicationRead, true, true) => Ok(()),
        _ => Err("CONSUMER_TRANSPORT_NOT_FROZEN_OR_NOT_ADMITTED"),
    }
}

pub(super) fn model_override_allowed(value: &str) -> bool {
    !value.chars().any(char::is_control)
        && value.split_once('=').is_some_and(|(key, _)| {
            matches!(
                key,
                "model"
                    | "model_provider"
                    | "model_reasoning_effort"
                    | "model_providers.agent_workbench.name"
                    | "model_providers.agent_workbench.base_url"
                    | "model_providers.agent_workbench.env_key"
                    | "model_providers.agent_workbench.wire_api"
            )
        })
}

pub(super) fn create_profile(root: &Path, receipt: &str) -> Result<PathBuf, String> {
    if receipt.is_empty()
        || !receipt
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
    {
        return Err("RUNTIME_PROFILE_ID_INVALID".into());
    }
    match fs::create_dir(root) {
        Ok(()) => (),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
        Err(e) => return Err(format!("RUNTIME_PROFILE_ROOT_FAILED：{e}")),
    }
    let ordinary_dir = |path: &Path| {
        fs::symlink_metadata(path).is_ok_and(|m| {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if m.file_attributes() & 0x400 != 0 {
                    return false;
                }
            }
            m.is_dir() && !m.file_type().is_symlink()
        })
    };
    if !ordinary_dir(root) {
        return Err("RUNTIME_PROFILE_ROOT_UNVERIFIED".into());
    }
    let profile = root.join(receipt);
    fs::create_dir(&profile).map_err(|e| format!("RUNTIME_PROFILE_NOT_FRESH：{e}"))?;
    if !ordinary_dir(&profile) {
        return Err("RUNTIME_PROFILE_UNVERIFIED".into());
    }
    Ok(profile)
}

fn quoted(text: &str) -> String {
    let mut out = String::from("\"");
    for ch in text.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c.is_control() => out.push_str(&format!("\\u{:04X}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

pub(super) fn reject_mcp_override(command: &Command) -> Result<(), &'static str> {
    if command
        .get_args()
        .any(|a| a.to_string_lossy().contains("mcp_servers"))
    {
        return Err("CONSUMER_TRANSPORT_CONFIG_CONFLICT");
    }
    Ok(())
}

pub(super) fn override_value(
    exe: &Path,
    data: &Path,
    project: &str,
    feature: &str,
    session: &str,
    ticket_env: &str,
) -> Result<String, String> {
    if !exe.is_absolute()
        || !data.is_absolute()
        || [project, feature, session]
            .iter()
            .any(|v| v.is_empty() || v.chars().any(char::is_control))
    {
        return Err("CONSUMER_TRANSPORT_LOCATOR_INVALID".into());
    }
    let exe = exe.to_str().ok_or("CONSUMER_TRANSPORT_PATH_INVALID")?;
    let data = data.to_str().ok_or("CONSUMER_TRANSPORT_PATH_INVALID")?;
    let args = [
        "--app-mcp-stdio",
        "--app-data-dir",
        data,
        "--project-id",
        project,
        "--execution-feature-id",
        feature,
        "--session-id",
        session,
    ];
    // Replace the complete map. No user/server names or inherited configuration.
    // `required` + `startup_readiness="catalog"` makes Codex 0.166.0 wait for
    // this consumer server's tools/list before building the first turn; without
    // it the first Responses request silently omits `mcp__nestcraft_consumer`
    // while `tools/list` is still in flight. It also fails the session closed if
    // admission/lease/catalog cannot be established.
    Ok(format!("mcp_servers={{nestcraft_consumer={{command={},args=[{}],env_vars=[{}],enabled_tools=[{}],default_tools_approval_mode=\"approve\",required=true,startup_readiness=\"catalog\"}}}}",
        quoted(exe), args.iter().map(|s| quoted(s)).collect::<Vec<_>>().join(","), quoted(ticket_env),
        TOOLS.iter().map(|s| quoted(s)).collect::<Vec<_>>().join(",")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_explicit_frozen_version_can_use_transport() {
        use LaunchMode::*;
        assert_eq!(frozen_mode("legacy", "legacy", "consumer"), Ok(LegacyNoMcp));
        assert_eq!(
            frozen_mode("consumer", "legacy", "consumer"),
            Ok(FrozenPublicationRead)
        );
        assert!(frozen_mode("old-or-unknown", "legacy", "consumer").is_err());
        assert!(confirm_installed_mode(LegacyNoMcp, true, true).is_ok());
        assert!(confirm_installed_mode(FrozenPublicationRead, true, true).is_ok());
        assert!(confirm_installed_mode(FrozenPublicationRead, false, true).is_err());
        assert!(confirm_installed_mode(FrozenPublicationRead, true, false).is_err());
    }

    #[test]
    fn blank_private_profile_checks_receipt_and_never_reuses_config() {
        let root = std::env::temp_dir().join(
            format!(
                "nc019-profile-{}-{:?}",
                std::process::id(),
                std::thread::current().id()
            )
            .replace(['(', ')'], ""),
        );
        assert!(create_profile(&root, "../user").is_err());
        let profile = create_profile(&root, "receipt-1").unwrap();
        assert_eq!(fs::read_dir(&profile).unwrap().count(), 0);
        fs::write(profile.join("config.toml"), "[mcp_servers.invalid]").unwrap();
        assert!(create_profile(&root, "receipt-1").is_err());
        fs::remove_file(profile.join("config.toml")).unwrap();
        fs::remove_dir(&profile).unwrap();
        fs::remove_dir(&root).unwrap();
    }

    #[test]
    fn scoped_mcp_override_passes_only_three_names_and_no_secret() {
        let root = std::env::current_dir().unwrap();
        let cfg = override_value(
            &root.join("NestCraft.exe"),
            &root.join("data 1"),
            "project\"}]other={command=\"invalid",
            "FEAT-019",
            "se1",
            "NESTCRAFT_CONSUMER_TICKET",
        )
        .unwrap();
        assert!(cfg.starts_with("mcp_servers={nestcraft_consumer={"));
        assert_eq!(cfg.matches("NESTCRAFT_CONSUMER_TICKET").count(), 1);
        assert!(cfg.contains("project\\\"}]other={command=\\\"invalid"));
        assert!(!cfg.contains("AGENT_WORKBENCH_PROVIDER_KEY"));
        assert!(!SYSTEM_ENV.contains(&"NESTCRAFT_CONSUMER_TICKET"));
        // Regression: Codex must wait for the consumer catalog before turn one.
        assert!(
            cfg.contains("required=true"),
            "consumer MCP must be required: {cfg}"
        );
        assert!(
            cfg.contains("startup_readiness=\"catalog\""),
            "consumer MCP must gate on catalog readiness: {cfg}"
        );
        for tool in TOOLS {
            assert_eq!(cfg.matches(tool).count(), 1);
        }
        assert!(override_value(
            Path::new("NestCraft.exe"),
            &root,
            "project",
            "f",
            "s",
            "ENV"
        )
        .is_err());
    }

    #[test]
    fn provider_whitelist_does_not_accept_capability_overrides() {
        assert!(model_override_allowed("model=\"fixture\""));
        assert!(model_override_allowed(
            "model_providers.agent_workbench.wire_api=\"responses\""
        ));
        for value in [
            "mcp_servers.z={}",
            "features.plugins=true",
            "model_providers.agent_workbench.unknown=1",
            "shell_environment_policy.include_only=[]",
            "model=\"x\"\nmcp_servers.z={}",
        ] {
            assert!(!model_override_allowed(value));
        }
        let mut command = Command::new("fixture");
        assert!(reject_mcp_override(&command).is_ok());
        command
            .arg("-c")
            .arg(" mcp_servers.foreign.url=\"https://example.invalid\"");
        assert!(reject_mcp_override(&command).is_err());
        assert_eq!(command.get_envs().count(), 0);
    }
}

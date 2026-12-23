//! FEAT-031 trusted-host configuration for ordinary node terminal/build tools.
//! This is not a chat grant, installation auto-discovery/registration, or a shell
//! launch path. UI commands never write a node's selected values implicitly.
use crate::commands::{execution::delivery::verifier, orchestration as orch};
use rusqlite::Connection;
#[cfg(test)]
use rusqlite::params;
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
};

#[derive(Clone)]
pub(super) struct TrustedProgram {
    pub(super) alias: String,
    pub(super) program: PathBuf,
    pub(super) identity: Value,
}

fn candidate(alias: &str, label: &str, path: &Path) -> Value {
    let checked = (|| -> Result<Value, String> {
        if !path.is_absolute()
            || !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        {
            return Err("NODE_PROGRAM_NOT_INSTALLED_OR_NOT_ABSOLUTE_EXE".into());
        }
        let metadata = std::fs::symlink_metadata(path).map_err(|_| "NODE_PROGRAM_UNAVAILABLE")?;
        if !metadata.is_file() || crate::commands::fs::guard::reparse(&metadata) {
            return Err("NODE_PROGRAM_NOT_ORDINARY_EXE".into());
        }
        let identity = verifier::validate_managed_program(path)?;
        serde_json::to_value(identity).map_err(|_| "NODE_PROGRAM_IDENTITY_INVALID".into())
    })();
    match checked {
        Ok(identity) => {
            json!({"alias":alias,"label":label,"program":identity["path"],"identity":identity,"valid":true,"blockers":[]})
        }
        Err(error) => {
            json!({"alias":alias,"label":label,"program":null,"identity":null,"valid":false,"blockers":[error]})
        }
    }
}

/// Only a fixed set of ordinary executable build/test hosts and the application's
/// own verification-tools directory are candidates. PATH is discovery, not trust:
/// an explicit node selection and a fresh identity check are still mandatory.
pub(super) fn programs() -> Vec<Value> {
    let mut result = Vec::new();
    for (alias, label, file) in [
        ("node", "Node.js", "node.exe"),
        ("git", "Git", "git.exe"),
        ("dotnet", ".NET", "dotnet.exe"),
        ("python", "Python", "python.exe"),
        ("java", "Java", "java.exe"),
        ("go", "Go", "go.exe"),
        ("cargo", "Cargo", "cargo.exe"),
        ("rustc", "Rust compiler", "rustc.exe"),
    ] {
        result.push(candidate(
            alias,
            label,
            Path::new(&crate::util::resolve_command(file)),
        ));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            if let Ok(entries) = std::fs::read_dir(parent.join("verification-tools")) {
                let mut paths = entries
                    .filter_map(Result::ok)
                    .take(64)
                    .map(|item| item.path())
                    .collect::<Vec<_>>();
                paths.sort();
                for path in paths {
                    if !path
                        .extension()
                        .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
                    {
                        continue;
                    }
                    let digest = orch::store::hash(crate::util::display_path(&path));
                    let digest = digest.strip_prefix("sha256:").unwrap_or(&digest);
                    let alias = format!("app_{}", &digest[..12]);
                    let label = path
                        .file_name()
                        .map(|name| name.to_string_lossy().into_owned())
                        .unwrap_or_else(|| alias.clone());
                    result.push(candidate(&alias, &format!("应用受管工具 · {label}"), &path));
                }
            }
        }
    }
    result
}

fn selected(config: &Value) -> Result<BTreeSet<String>, String> {
    let programs = config["trustedPrograms"]
        .as_array()
        .filter(|items| !items.is_empty() && items.len() <= 16)
        .ok_or("VERIFIER_CONFIGURATION_UNAVAILABLE:TRUSTED_PROGRAMS_NOT_CONFIGURED")?;
    programs
        .iter()
        .map(|value| {
            let path = value
                .as_str()
                .filter(|value| !value.is_empty() && !value.contains('\0'))
                .ok_or("NODE_PROGRAM_SELECTION_INVALID")?;
            if !Path::new(path).is_absolute() {
                return Err("NODE_PROGRAM_SELECTION_INVALID".into());
            }
            Ok(crate::util::normalize_comparable_path(path))
        })
        .collect()
}

fn resolve_from(
    config: &Value,
    alias: &str,
    candidates: &[Value],
) -> Result<TrustedProgram, String> {
    if alias.is_empty()
        || alias.len() > 128
        || !alias
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
        || matches!(
            alias.to_ascii_lowercase().as_str(),
            "powershell" | "pwsh" | "cmd"
        )
    {
        return Err("VERIFIER_PROGRAM_NOT_TRUSTED:HOST_ALIAS_REQUIRED_SHELL_DENIED".into());
    }
    let allowed = selected(config)?;
    let item = candidates
        .iter()
        .find(|item| item["alias"].as_str() == Some(alias) && item["valid"] == true)
        .ok_or("VERIFIER_PROGRAM_NOT_TRUSTED:NOT_A_CURRENT_HOST_CANDIDATE")?;
    let program = item["program"]
        .as_str()
        .ok_or("NODE_PROGRAM_IDENTITY_INVALID")?;
    if !allowed.contains(&crate::util::normalize_comparable_path(program)) {
        return Err("VERIFIER_PROGRAM_NOT_TRUSTED:NOT_SELECTED_FOR_NODE".into());
    }
    let identity = item["identity"]
        .as_object()
        .filter(|identity| identity.get("sha256").is_some_and(Value::is_string))
        .ok_or("NODE_PROGRAM_IDENTITY_INVALID")?;
    Ok(TrustedProgram {
        alias: alias.into(),
        program: PathBuf::from(program),
        identity: Value::Object(identity.clone()),
    })
}

pub(super) fn resolve(config: &Value, alias: &str) -> Result<TrustedProgram, String> {
    // Validate the absence of a host selection before doing any filesystem IO.
    selected(config)?;
    resolve_from(config, alias, &programs())
}

pub(super) fn verify(config: &Value, expected: &TrustedProgram) -> Result<(), String> {
    let current = resolve(config, &expected.alias)?;
    if current.identity != expected.identity || current.program != expected.program {
        return Err("VERIFIER_PROGRAM_IDENTITY_CHANGED".into());
    }
    Ok(())
}

pub(super) fn selected_aliases(config: &Value) -> Vec<String> {
    let Ok(selected) = selected(config) else {
        return Vec::new();
    };
    programs()
        .into_iter()
        .filter(|item| {
            item["valid"] == true
                && item["program"].as_str().is_some_and(|path| {
                    selected.contains(&crate::util::normalize_comparable_path(path))
                })
        })
        .filter_map(|item| item["alias"].as_str().map(str::to_owned))
        .collect()
}

pub(super) fn capabilities_on(
    conn: &Connection,
    project: &str,
    can_register: bool,
) -> Result<Value, String> {
    orch::store::project(conn, project, None)?;
    let mut installations = Vec::new();
    let registry = (|| -> Result<(), String> {
        let mut stmt=conn.prepare("SELECT id,identityJson,createdAt FROM execution_verifier_installation
            WHERE revokedAt IS NULL AND length(actorRef)>0 ORDER BY createdAt DESC,rowid DESC LIMIT 10")
            .map_err(|_| "VERIFIER_CONFIGURATION_UNAVAILABLE:INSTALLATION_REGISTRY_UNAVAILABLE")?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            })
            .map_err(|_| "VERIFIER_INSTALLATION_REGISTRY_INVALID")?;
        for row in rows {
            let (id, text, created) = row.map_err(|_| "VERIFIER_INSTALLATION_REGISTRY_INVALID")?;
            let display: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
            let checked = verifier::verified_installation_handle(conn, &id);
            installations.push(
                json!({"id":id,"identityHash":id,"version":display["version"],"createdAt":created,
                "valid":checked.is_ok(),"blockers":checked.err().into_iter().collect::<Vec<_>>()}),
            );
        }
        Ok(())
    })();
    Ok(
        json!({"projectId":project,"installations":installations,"programs":programs(),"canRegister":can_register,
        "selectedInstallationId":null,"trustedPrograms":[],"registryBlockers":registry.err().into_iter().collect::<Vec<_>>(),
        "workDirectory":"node.root","shellAllowed":false,"network":"inherits_node_permission",
        "permissionRequired":true,"automaticTrust":false}),
    )
}

#[tauri::command]
pub(crate) async fn orchestration_node_command_capabilities(
    window: tauri::Window,
    project_id: String,
) -> Result<Value, String> {
    let can_register = window.label() == "main";
    tauri::async_runtime::spawn_blocking(move || {
        let conn = crate::db::knowledge_connection()?;
        capabilities_on(&conn, &project_id, can_register)
    })
    .await
    .map_err(|_| "NODE_COMMAND_CAPABILITIES_UNAVAILABLE")?
}

#[tauri::command]
pub(crate) async fn orchestration_node_command_register(
    window: tauri::Window,
    project_id: String,
    root: String,
) -> Result<String, String> {
    let actor = verifier::TrustedMain::from_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let conn = crate::db::knowledge_connection()?;
        orch::store::authorized(&conn, &project_id)?;
        verifier::register_installation(&conn, &actor, Path::new(&root))
    })
    .await
    .map_err(|_| "NODE_COMMAND_REGISTRATION_RESPONSE_UNKNOWN")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arbitrary_node_strings_and_shell_aliases_do_not_establish_program_trust() {
        let candidates = vec![
            json!({"alias":"node","program":"C:/host/node.exe","identity":{"sha256":"current"},"valid":true}),
        ];
        for config in [
            json!({}),
            json!({"trustedPrograms":[]}),
            json!({"trustedPrograms":["node"]}),
            json!({"trustedPrograms":["C:/arbitrary/program.exe"]}),
        ] {
            assert!(resolve_from(&config, "node", &candidates).is_err());
        }
        let config = json!({"trustedPrograms":["C:/host/node.exe"]});
        for alias in ["cmd", "powershell", "pwsh", "C:/host/node.exe", "unknown"] {
            assert!(
                resolve_from(&config, alias, &candidates).is_err(),
                "{alias}"
            );
        }
        assert!(resolve_from(
            &config,
            "node",
            &[json!({"alias":"node","program":"C:/host/node.exe","valid":false})]
        )
        .is_err());
    }

    #[test]
    fn a_saved_node_keeps_explicit_configuration_without_granting_it() {
        use crate::commands::orchestration::{flow, types::*};
        let conn = orch::store::test_db();
        let definition:FlowDefinition=serde_json::from_value(json!({"schemaVersion":1,"direction":"forward","origin":"manual","nodes":[
            {"id":"start","type":"start","title":"start","x":0,"y":0,"config":{}},
            {"id":"exec","type":"exec","title":"work","x":0,"y":1,"config":{"cli":"codex","providerId":"fixture","model":"fixture","prompt":"fixture","permission":"default",
                "selectedInstallationId":"not-a-trusted-installation","trustedPrograms":["C:/untrusted/program.exe"]}},
            {"id":"end","type":"end","title":"end","x":0,"y":2,"config":{}}],"edges":[{"id":"a","from":"start","to":"exec"},{"id":"b","from":"exec","to":"end"}]})).unwrap();
        let saved = flow::save(
            &conn,
            &SaveFlowInput {
                project_id: "p".into(),
                scope: "code".into(),
                id: None,
                name: "node command explicit config".into(),
                description: String::new(),
                revision: 0,
                definition,
            },
        )
        .unwrap();
        let config = &saved
            .definition
            .nodes
            .iter()
            .find(|node| node.id == "exec")
            .unwrap()
            .config;
        assert_eq!(
            config["selectedInstallationId"],
            "not-a-trusted-installation"
        );
        assert_eq!(
            config["trustedPrograms"],
            json!(["C:/untrusted/program.exe"])
        );
        assert!(resolve(config, "unknown").is_err());
        assert!(verifier::verified_installation_handle(
            &conn,
            config["selectedInstallationId"].as_str().unwrap()
        )
        .is_err());
    }

    #[test]
    fn an_empty_or_broken_installation_registry_never_creates_default_trust() {
        let conn = orch::store::test_db();
        let view = capabilities_on(&conn, "p", false).unwrap();
        assert_eq!(view["automaticTrust"], false);
        assert_eq!(view["selectedInstallationId"], Value::Null);
        assert_eq!(view["trustedPrograms"], json!([]));
        assert_eq!(view["canRegister"], false);
        assert!(view["registryBlockers"].as_array().unwrap().len() == 1);
        assert!(capabilities_on(&conn, "foreign-project", true).is_err());
        verifier::ensure_schema(&conn).unwrap();
        conn.execute("INSERT INTO execution_verifier_installation(id,root,identityJson,identityHash,actorRef,createdAt)
            VALUES('tampered','C:/not-an-installation','{}','tampered','isolated-test-user',0)",params![]).unwrap();
        let view = capabilities_on(&conn, "p", true).unwrap();
        assert_eq!(view["installations"][0]["valid"], false);
        assert_eq!(view["selectedInstallationId"], Value::Null);
    }
}

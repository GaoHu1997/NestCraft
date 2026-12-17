//! IPC 冒烟测试支撑（TAURI_SMOKE=1 时启用）：
//! - smoke_prepare_fixtures：在 app_data_dir/smoke 下准备隔离夹具（项目文档树 / 知识库目录 / git 仓库）
//! - smoke_report_write：冒烟报告落盘并打印到 stdout
//! 仅测试工具，不参与业务逻辑。

use crate::models::now_ms;
use std::path::Path;
use std::process::Command;

fn git(dir: &Path, args: &[&str]) {
    let mut cmd = Command::new("git");
    cmd.current_dir(dir).args(args);
    let _ = cmd.output();
}

fn write(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, content).map_err(|e| e.to_string())
}

/// 冒烟用：套件是否应自动启动（`SMOKE_AUTORUN=1`）。
/// 仍需前端 `?smoke=legacy` 双重确认，本标志只免除手工输入 URL 这一操作步骤。
#[tauri::command]
pub fn smoke_autorun_flag() -> bool {
    std::env::var("SMOKE_AUTORUN")
        .map(|v| v == "1")
        .unwrap_or(false)
}

#[tauri::command]
pub fn smoke_should_run() -> bool {
    std::env::var("TAURI_SMOKE").is_ok()
}

fn reverse_coverage_enabled(smoke: Option<&str>, suite: Option<&str>) -> bool {
    smoke == Some("1") && suite == Some("1")
}

/// Dedicated native fixture suite: unlike historical smoke flags, both values must be exactly 1.
#[tauri::command]
pub fn smoke_reverse_coverage_flag() -> bool {
    reverse_coverage_enabled(
        std::env::var("TAURI_SMOKE").ok().as_deref(),
        std::env::var("SMOKE_REVERSE_COVERAGE_SUITE")
            .ok()
            .as_deref(),
    )
}

fn reverse_coverage_loopback(value: &str) -> bool {
    value.strip_prefix("http://127.0.0.1:").is_some_and(|port| {
        !port.is_empty()
            && port.bytes().all(|b| b.is_ascii_digit())
            && port.parse::<u16>().is_ok_and(|port| port > 0)
    })
}

/// No caller paths, scripts, credentials or arbitrary commands. Only fixed owned synthetic projects.
#[tauri::command]
pub fn smoke_reverse_coverage_config() -> Result<serde_json::Value, String> {
    if !smoke_reverse_coverage_flag() {
        return Err("REVERSE_NATIVE_SUITE_DISABLED".into());
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let root = std::fs::canonicalize(exe.parent().ok_or("REVERSE_NATIVE_ROOT_MISSING")?)
        .map_err(|e| e.to_string())?;
    if exe.file_name().and_then(|n| n.to_str()) != Some("NativeReverseCandidate.exe") {
        return Err("REVERSE_NATIVE_CANDIDATE_NAME_REQUIRED".into());
    }
    let data = crate::storage_layout::root()?;
    if std::fs::canonicalize(&data).map_err(|e| e.to_string())? != root.join("data")
        || root.join("storage-root.txt").exists()
        || data.join("db/workbench.db").exists()
    {
        return Err("REVERSE_NATIVE_ISOLATION_REQUIRED".into());
    }
    let marker: serde_json::Value = serde_json::from_slice(
        &std::fs::read(root.join(".reverse-native-fixture-owned.json"))
            .map_err(|_| "REVERSE_NATIVE_OWNED_MARKER_REQUIRED")?,
    )
    .map_err(|_| "REVERSE_NATIVE_OWNED_MARKER_INVALID")?;
    if marker["suite"] != "reverse-coverage-native-20261211"
        || std::fs::canonicalize(
            marker["root"]
                .as_str()
                .ok_or("REVERSE_NATIVE_OWNED_ROOT_REQUIRED")?,
        )
        .map_err(|e| e.to_string())?
            != root
    {
        return Err("REVERSE_NATIVE_OWNED_ROOT_MISMATCH".into());
    }
    match std::env::var("REVERSE_NATIVE_MODE").ok().as_deref() {
        Some("real-model-experiment") => return reverse_full_config(&root, &exe),
        None | Some("fixture") | Some("deterministic-protocol-host-fixture") => {}
        _ => return Err("REVERSE_NATIVE_MODE_INVALID".into()),
    }
    let base_url = std::env::var("REVERSE_NATIVE_FIXTURE_SERVICE")
        .map_err(|_| "REVERSE_NATIVE_LOOPBACK_REQUIRED")?;
    if !reverse_coverage_loopback(&base_url) {
        return Err("REVERSE_NATIVE_LOOPBACK_REQUIRED".into());
    }
    let mut cases = Vec::new();
    for (id, stories) in [("frontend-only", 2), ("backend-only", 2), ("mixed", 6)] {
        let project = root.join("projects").join(id);
        if std::fs::canonicalize(&project).map_err(|e| e.to_string())? != project {
            return Err("REVERSE_NATIVE_PROJECT_ROOT_CHANGED".into());
        }
        cases.push(serde_json::json!({"id":id,"projectRoot":project,"expected":{"epics":1,"features":1,"stories":stories,"acceptanceCriteria":stories}}));
    }
    Ok(
        serde_json::json!({"suite":"reverse-coverage-native-20261211","mode":"deterministic-protocol-host-fixture","baseUrl":base_url,"cases":cases,"timeoutMs":300000,"note":"Host plumbing only, not installed CLI/model quality or user acceptance"}),
    )
}

const REVERSE_FULL_CONTRACT_HASH: &str =
    "360eb0917b77036f94cd021edb7d13053114229f4dbf4fea5b387e913b44b5a3";
fn reverse_full_hash(bytes: impl AsRef<[u8]>) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes.as_ref()))
}
fn reverse_full_evidence_root() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("repository root")
        .join("docs/Test/reverse-coverage-20261211")
}
fn reverse_full_read(path: &Path) -> Result<serde_json::Value, String> {
    serde_json::from_slice(&std::fs::read(path).map_err(|_| "REVERSE_FULL_RECEIPT_MISSING")?)
        .map_err(|_| "REVERSE_FULL_RECEIPT_INVALID".into())
}
fn reverse_full_slot_valid(slot: u32) -> bool {
    (1..=3).contains(&slot)
}
// Fixed test ledger amendment; never a general provider/model or budget override.
fn reverse_full_model_amendment(
    ledger: &Path,
    origin: &serde_json::Value,
    origin_bytes: &[u8],
    receipt: &serde_json::Value,
    model: &str,
    slot: u32,
) -> Result<(), String> {
    let id = std::env::var("REVERSE_NATIVE_MODEL_AMENDMENT_ID").ok();
    let sha = std::env::var("REVERSE_NATIVE_MODEL_AMENDMENT_SHA256").ok();
    if id.is_none()
        && sha.is_none()
        && receipt.get("amendmentId").is_none()
        && receipt.get("amendmentSha256").is_none()
    {
        return if model == "group/free-model" {
            Ok(())
        } else {
            Err("REVERSE_MODEL_AMENDMENT_REQUIRED".into())
        };
    }
    let file = ledger.join("model-amendment.json");
    if std::fs::canonicalize(&file).map_err(|_| "REVERSE_MODEL_AMENDMENT_MISSING")?
        != std::fs::canonicalize(ledger)
            .map_err(|_| "REVERSE_MODEL_AMENDMENT_MISSING")?
            .join("model-amendment.json")
    {
        return Err("REVERSE_MODEL_AMENDMENT_PATH_DENIED".into());
    }
    let bytes = std::fs::read(file).map_err(|_| "REVERSE_MODEL_AMENDMENT_MISSING")?;
    let value: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|_| "REVERSE_MODEL_AMENDMENT_INVALID")?;
    let quotes = value["authorizationQuotes"]
        .as_array()
        .ok_or("REVERSE_MODEL_AMENDMENT_AUTH_REQUIRED")?;
    if id.as_deref() != Some("gpt-6_1-sol-20261212")
        || sha.as_deref() != Some(reverse_full_hash(&bytes).as_str())
        || receipt["amendmentId"] != "gpt-6_1-sol-20261212"
        || receipt["amendmentSha256"].as_str() != sha.as_deref()
        || receipt["model"] != model
        || receipt["endpoint"] != "http://127.0.0.1:3425"
        || value["schemaVersion"] != 1
        || value["kind"] != "authorized-model-amendment"
        || value["amendmentId"] != "gpt-6_1-sol-20261212"
        || value["experimentId"] != origin["experimentId"]
        || value["originSha256"] != reverse_full_hash(origin_bytes)
        || value["model"] != "group/gpt-6.1-sol"
        || model != "group/gpt-6.1-sol"
        || value["endpoint"] != "http://127.0.0.1:3425"
        || value["budget"] != origin["budget"]
        || value["appliesFromSlot"] != 2
        || value["appliesThroughSlot"] != 3
        || !(2..=3).contains(&slot)
        || quotes.len() != 2
        || quotes[0] != "group/gpt-6.1-sol"
        || quotes[1] != "直接跟换模型，不要哔哔赖赖，让你换就换"
    {
        return Err("REVERSE_MODEL_AMENDMENT_MISMATCH".into());
    }
    Ok(())
}
fn reverse_full_config(root: &Path, exe: &Path) -> Result<serde_json::Value, String> {
    let endpoint = std::env::var("REVERSE_NATIVE_FULL_ENDPOINT")
        .map_err(|_| "REVERSE_FULL_ENDPOINT_REQUIRED")?;
    let model =
        std::env::var("REVERSE_NATIVE_FULL_MODEL").map_err(|_| "REVERSE_FULL_MODEL_REQUIRED")?;
    if endpoint != "http://127.0.0.1:3425"
        || !matches!(model.as_str(), "group/free-model" | "group/gpt-6.1-sol")
    {
        return Err("REVERSE_FULL_ROUTE_DENIED".into());
    }
    let slot: u32 = std::env::var("REVERSE_NATIVE_FULL_SLOT")
        .ok()
        .and_then(|v| v.parse().ok())
        .filter(|v| reverse_full_slot_valid(*v))
        .ok_or("REVERSE_FULL_SLOT_REQUIRED")?;
    let request_id = std::env::var("REVERSE_NATIVE_FULL_REQUEST_ID")
        .map_err(|_| "REVERSE_FULL_REQUEST_REQUIRED")?;
    let experiment = std::env::var("REVERSE_NATIVE_EXPERIMENT_ID").ok();
    if experiment
        .as_deref()
        .is_some_and(|id| id != "reverse-augmentation-20261212")
    {
        return Err("REVERSE_FULL_EXPERIMENT_DENIED".into());
    }
    if experiment.is_none()
        && (model != "group/free-model"
            || std::env::var_os("REVERSE_NATIVE_MODEL_AMENDMENT_ID").is_some()
            || std::env::var_os("REVERSE_NATIVE_MODEL_AMENDMENT_SHA256").is_some())
    {
        return Err("REVERSE_MODEL_AMENDMENT_EXPERIMENT_REQUIRED".into());
    }
    let ledger = reverse_full_evidence_root().join(if experiment.is_some() {
        "reverse-augmentation-20261212/generation-slots"
    } else {
        "full-experiment-slots"
    });
    let receipt = reverse_full_read(&ledger.join(format!("slot-{slot:03}-reserved.json")))?;
    let mut reverse_mode = "source-only".to_string();
    let mut candidate_version: Option<serde_json::Value> = None;
    if experiment.is_some() {
        let origin_bytes = std::fs::read(ledger.join("budget-origin.json"))
            .map_err(|_| "REVERSE_AUGMENTATION_ORIGIN_REQUIRED")?;
        let origin: serde_json::Value = serde_json::from_slice(&origin_bytes)
            .map_err(|_| "REVERSE_AUGMENTATION_ORIGIN_INVALID")?;
        reverse_mode = std::env::var("REVERSE_NATIVE_GENERATION_MODE")
            .map_err(|_| "REVERSE_AUGMENTATION_MODE_REQUIRED")?;
        if !matches!(reverse_mode.as_str(), "source-only" | "augment-existing")
            || receipt["generationMode"] != reverse_mode
            || origin["experimentId"] != "reverse-augmentation-20261212"
            || receipt["experimentId"] != origin["experimentId"]
            || receipt["originSha256"] != reverse_full_hash(&origin_bytes)
            || origin["budget"]["maxSlots"] != 3
            || origin["budget"]["maxRunMinutes"] != 120
            || origin["budget"]["cumulativeGenerationMs"] != 21600000u64
            || origin["budget"]["parallelism"] != 2
            || origin["budget"]["endpoint"] != endpoint
            || origin["budget"]["model"] != "group/free-model"
            || receipt["budget"] != origin["budget"]
        {
            return Err("REVERSE_AUGMENTATION_ORIGIN_MISMATCH".into());
        }
        reverse_full_model_amendment(&ledger, &origin, &origin_bytes, &receipt, &model, slot)?;
        for key in [
            "sourceContractSha256",
            "sourceFilesHash",
            "aSha256",
            "t0Sha256",
        ] {
            if origin[key] != receipt[key] {
                return Err("REVERSE_AUGMENTATION_IDENTITY_MISMATCH".into());
            }
        }
        if receipt.get("versionId").is_some() || receipt.get("versionSha256").is_some() {
            let version_id = receipt["versionId"]
                .as_str()
                .filter(|id| {
                    !id.is_empty()
                        && id.len() <= 80
                        && id
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                })
                .ok_or("REVERSE_AUGMENTATION_VERSION_ID_INVALID")?;
            // Fixed ledger only. No environment/caller-supplied record path or budget authority.
            let versions = ledger.join("versions");
            if std::fs::canonicalize(&versions)
                .map_err(|_| "REVERSE_AUGMENTATION_VERSION_MISSING")?
                != std::fs::canonicalize(&ledger)
                    .map_err(|_| "REVERSE_AUGMENTATION_ORIGIN_REQUIRED")?
                    .join("versions")
            {
                return Err("REVERSE_AUGMENTATION_VERSION_PATH_DENIED".into());
            }
            let path = versions.join(format!("{version_id}.json"));
            if std::fs::canonicalize(&path).map_err(|_| "REVERSE_AUGMENTATION_VERSION_MISSING")?
                != std::fs::canonicalize(&versions)
                    .map_err(|_| "REVERSE_AUGMENTATION_VERSION_MISSING")?
                    .join(format!("{version_id}.json"))
            {
                return Err("REVERSE_AUGMENTATION_VERSION_PATH_DENIED".into());
            }
            let bytes = std::fs::read(&path).map_err(|_| "REVERSE_AUGMENTATION_VERSION_MISSING")?;
            if receipt["versionSha256"] != reverse_full_hash(&bytes) {
                return Err("REVERSE_AUGMENTATION_VERSION_CHANGED".into());
            }
            let version: serde_json::Value = serde_json::from_slice(&bytes)
                .map_err(|_| "REVERSE_AUGMENTATION_VERSION_INVALID")?;
            if version["schemaVersion"] != 1
                || version["kind"] != "reviewed-augmentation-candidate"
                || version["versionId"] != version_id
                || version["experimentId"] != origin["experimentId"]
                || version["originSha256"] != receipt["originSha256"]
                || version["candidateSha256"] != receipt["candidateSha256"]
                || version["candidateSha256"] == origin["candidateSha256"]
                || version["budget"] != origin["budget"]
            {
                return Err("REVERSE_AUGMENTATION_VERSION_MISMATCH".into());
            }
            for key in [
                "sourceContractSha256",
                "sourceFilesHash",
                "aSha256",
                "t0Sha256",
            ] {
                if version[key] != origin[key] {
                    return Err("REVERSE_AUGMENTATION_VERSION_IDENTITY_MISMATCH".into());
                }
            }
            candidate_version = Some(version);
        } else if receipt["candidateSha256"] != origin["candidateSha256"] {
            return Err("REVERSE_AUGMENTATION_CANDIDATE_VERSION_REQUIRED".into());
        }
        let seed_hash = if reverse_mode == "augment-existing" {
            reverse_full_hash(
                std::fs::read(root.join(".reverse-t0-seed.json"))
                    .map_err(|_| "REVERSE_AUGMENTATION_SEED_MISSING")?,
            )
        } else {
            reverse_full_hash(b"[]")
        };
        if receipt["seedSha256"] != seed_hash
            || (reverse_mode == "augment-existing" && origin["t0Sha256"] != seed_hash)
        {
            return Err("REVERSE_AUGMENTATION_SEED_CHANGED".into());
        }
    }
    let candidate_hash =
        reverse_full_hash(std::fs::read(exe).map_err(|_| "REVERSE_FULL_EXE_UNAVAILABLE")?);
    if receipt["suite"] != "reverse-coverage-native-20261211"
        || receipt["slot"] != slot
        || receipt["requestId"] != request_id
        || receipt["candidateSha256"] != candidate_hash
        || receipt["sourceViewAdmitted"] != true
        || receipt["sourceContractSha256"] == REVERSE_FULL_CONTRACT_HASH
        || std::fs::canonicalize(
            receipt["ownedRoot"]
                .as_str()
                .ok_or("REVERSE_FULL_RESERVED_ROOT_REQUIRED")?,
        )
        .map_err(|_| "REVERSE_FULL_RESERVED_ROOT_INVALID")?
            != root
    {
        return Err("REVERSE_FULL_RESERVATION_MISMATCH".into());
    }
    // Same-candidate fixture success is mandatory before reserving or executing a real experiment.
    let fixture_path = std::fs::canonicalize(
        receipt["fixtureReceipt"]
            .as_str()
            .ok_or("REVERSE_FULL_FIXTURE_RECEIPT_REQUIRED")?,
    )
    .map_err(|_| "REVERSE_FULL_FIXTURE_RECEIPT_MISSING")?;
    let fixture_base = std::fs::canonicalize(reverse_full_evidence_root().join("native-fixtures"))
        .map_err(|_| "REVERSE_FULL_FIXTURE_ROOT_MISSING")?;
    if !fixture_path.starts_with(&fixture_base) {
        return Err("REVERSE_FULL_FIXTURE_PATH_DENIED".into());
    }
    let fixture = reverse_full_read(&fixture_path)?;
    let reports = fixture["reports"]
        .as_array()
        .ok_or("REVERSE_FULL_FIXTURE_NOT_PASSED")?;
    if fixture["status"] != "host-fixture-checks-passed-not-semantic-acceptance"
        || fixture["stage"]["candidateSha256"] != candidate_hash
        || reports.len() != 1
        || reports[0]["records"].as_array().is_none_or(|r| {
            r.len() != 3
                || r.iter()
                    .any(|v| v["status"] != "host-fixture-checks-passed-not-semantic-acceptance")
        })
    {
        return Err("REVERSE_FULL_FIXTURE_NOT_PASSED".into());
    }
    if let Some(version) = candidate_version {
        let bound_fixture = std::fs::canonicalize(
            version["fixtureReceipt"]
                .as_str()
                .ok_or("REVERSE_AUGMENTATION_VERSION_FIXTURE_REQUIRED")?,
        )
        .map_err(|_| "REVERSE_AUGMENTATION_VERSION_FIXTURE_MISSING")?;
        let mut case_ids: Vec<&str> = reports[0]["records"]
            .as_array()
            .ok_or("REVERSE_AUGMENTATION_VERSION_FIXTURE_INVALID")?
            .iter()
            .filter_map(|row| row["caseId"].as_str())
            .collect();
        case_ids.sort_unstable();
        if bound_fixture != fixture_path
            || !bound_fixture.starts_with(&fixture_base)
            || version["fixtureReceiptSha256"]
                != reverse_full_hash(
                    std::fs::read(&fixture_path)
                        .map_err(|_| "REVERSE_AUGMENTATION_VERSION_FIXTURE_MISSING")?,
                )
            || fixture["stage"]["protocolVersion"] != "v4-augmentation"
            || case_ids != vec!["backend-only", "frontend-only", "mixed"]
        {
            return Err("REVERSE_AUGMENTATION_VERSION_FIXTURE_CHANGED".into());
        }
    }
    let project = root.join("projects/mixed");
    if std::fs::canonicalize(&project).map_err(|_| "REVERSE_FULL_PROJECT_MISSING")? != project {
        return Err("REVERSE_FULL_PROJECT_CHANGED".into());
    }
    let source = reverse_full_read(&root.join(".reverse-full-source-manifest.json"))?;
    let files = source["files"]
        .as_array()
        .ok_or("REVERSE_FULL_SOURCE_INVALID")?;
    if source["sourceContractSha256"] != receipt["sourceContractSha256"]
        || source["sourceFilesHash"] != receipt["sourceFilesHash"]
        || source["sourceViewAdmitted"] != true
        || files.is_empty()
        || (experiment.is_none() && files.len() != 595)
    {
        return Err("REVERSE_FULL_SOURCE_INVALID".into());
    }
    let mut identities = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    for row in files {
        let relative = row["path"].as_str().ok_or("REVERSE_FULL_PATH_INVALID")?;
        if !seen.insert(relative) {
            return Err("REVERSE_FULL_DUPLICATE_PATH".into());
        }
        identities.push(serde_json::json!({"path":relative,"sha256":row["sha256"]}));
        if relative.is_empty()
            || relative.contains(['\\', ':'])
            || relative.starts_with('/')
            || relative
                .split('/')
                .any(|p| p.is_empty() || p == "." || p == "..")
        {
            return Err("REVERSE_FULL_PATH_INVALID".into());
        }
        let path = project.join(relative);
        if std::fs::canonicalize(&path).map_err(|_| "REVERSE_FULL_SOURCE_MISSING")? != path {
            return Err("REVERSE_FULL_SOURCE_CHANGED".into());
        }
        let bytes = std::fs::read(path).map_err(|_| "REVERSE_FULL_SOURCE_UNAVAILABLE")?;
        if row["sha256"] != format!("sha256:{}", reverse_full_hash(&bytes))
            || row["bytes"].as_u64() != Some(bytes.len() as u64)
        {
            return Err("REVERSE_FULL_SOURCE_CHANGED".into());
        }
    }
    if reverse_full_hash(
        serde_json::to_vec(&identities).map_err(|_| "REVERSE_FULL_SOURCE_INVALID")?,
    ) != source["sourceFilesHash"]
        .as_str()
        .ok_or("REVERSE_FULL_SOURCE_INVALID")?
    {
        return Err("REVERSE_FULL_SOURCE_IDENTITY_MISMATCH".into());
    }
    let mut reservation = serde_json::json!({"slot":slot,"requestId":request_id,"candidateSha256":candidate_hash,"sourceContractSha256":source["sourceContractSha256"],"sourceFilesHash":source["sourceFilesHash"]});
    for key in ["amendmentId", "amendmentSha256", "model", "endpoint"] {
        if let Some(value) = receipt.get(key) {
            reservation[key] = value.clone();
        }
    }
    if experiment.is_some() && receipt.get("versionId").is_some() {
        reservation["versionId"] = receipt["versionId"].clone();
        reservation["versionSha256"] = receipt["versionSha256"].clone();
    }
    Ok(
        serde_json::json!({"suite":"reverse-coverage-native-20261211","mode":"real-model-experiment","baseUrl":endpoint,"model":model,
        "cases":[{"id":"mixed","projectRoot":project}],"timeoutMs":7200000,"parallelism":2,"experimentId":experiment,"reverseMode":reverse_mode,
        "reservation":reservation,
        "sourcePolicy":if experiment.is_some() { format!("Current v4 complete production whitelist: {} paths; sourceContractSha256={}; sourceFilesHash={}; explicit coordinator-admitted view; no A input", files.len(), source["sourceContractSha256"].as_str().unwrap_or(""), source["sourceFilesHash"].as_str().unwrap_or("")) } else { "Historical 595-path denominator, explicit coordinator-admitted line-preserving source view; original inline test policy182 UNKNOWN; no A input".to_string() },"note":"Collect actual run candidates, hashes, receipts and review states; no fixed counts or pass guarantee"}),
    )
}

/// One immutable run claim per reserved global slot; a new host/data root cannot reset it.
#[tauri::command]
pub fn smoke_reverse_coverage_claim() -> Result<serde_json::Value, String> {
    use std::io::Write;
    let config = smoke_reverse_coverage_config()?;
    if config["mode"] != "real-model-experiment" {
        return Err("REVERSE_FULL_CLAIM_MODE_REQUIRED".into());
    }
    let slot = config["reservation"]["slot"]
        .as_u64()
        .ok_or("REVERSE_FULL_SLOT_REQUIRED")?;
    let experiment = std::env::var("REVERSE_NATIVE_EXPERIMENT_ID").ok();
    if experiment
        .as_deref()
        .is_some_and(|id| id != "reverse-augmentation-20261212")
    {
        return Err("REVERSE_FULL_EXPERIMENT_DENIED".into());
    }
    let ledger = reverse_full_evidence_root().join(if experiment.is_some() {
        "reverse-augmentation-20261212/generation-slots"
    } else {
        "full-experiment-slots"
    });
    if experiment.is_some() {
        let t0_file = ledger.join(format!("slot-{slot:03}-t0-readback.json"));
        let bytes =
            std::fs::read(&t0_file).map_err(|_| "REVERSE_AUGMENTATION_T0_REQUIRED_BEFORE_CLAIM")?;
        let t0 = reverse_full_read(&t0_file)?;
        if t0["phase"] != "t0" || t0["rootUri"] != config["cases"][0]["projectRoot"] {
            return Err("REVERSE_AUGMENTATION_T0_BINDING_MISMATCH".into());
        }
        let mut binding = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(ledger.join(format!("slot-{slot:03}-t0-binding.json")))
            .map_err(|_| "REVERSE_AUGMENTATION_T0_ALREADY_BOUND")?;
        binding.write_all(serde_json::json!({"requestId":config["reservation"]["requestId"],"projectId":t0["projectId"],"rootUri":t0["rootUri"],"t0ReadbackFileSha256":reverse_full_hash(bytes)}).to_string().as_bytes()).and_then(|_|binding.sync_all()).map_err(|_|"REVERSE_AUGMENTATION_T0_BIND_FAILED")?;
    }
    let started = reverse_full_read(&ledger.join(format!("slot-{slot:03}-started.json")))?;
    if started["requestId"] != config["reservation"]["requestId"] {
        return Err("REVERSE_FULL_STARTED_MISMATCH".into());
    }
    let mut file = std::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(ledger.join(format!("slot-{slot:03}-run-claimed.json")))
        .map_err(|_| "REVERSE_FULL_SLOT_ALREADY_CLAIMED")?;
    file.write_all(config["reservation"].to_string().as_bytes())
        .and_then(|_| file.sync_all())
        .map_err(|_| "REVERSE_FULL_CLAIM_WRITE_FAILED")?;
    Ok(config["reservation"].clone())
}

/// Owned full-experiment T0 import/readback only. Never accepts caller content, paths or tools.
#[tauri::command]
pub fn smoke_reverse_coverage_tree(
    project_id: String,
    phase: String,
    run_id: Option<String>,
) -> Result<serde_json::Value, String> {
    let config = smoke_reverse_coverage_config()?;
    if config["experimentId"] != "reverse-augmentation-20261212"
        || !matches!(phase.as_str(), "t0" | "t1")
    {
        return Err("REVERSE_AUGMENTATION_TREE_MODE_REQUIRED".into());
    }
    let project_root = config["cases"][0]["projectRoot"]
        .as_str()
        .ok_or("REVERSE_FULL_PROJECT_MISSING")?;
    let (actual_root, snapshots) = {
        let guard = crate::db::conn()?;
        let conn = guard.as_ref().ok_or("db not initialized")?;
        let actual: String = conn
            .query_row(
                "SELECT rootUri FROM project WHERE id=?1",
                [&project_id],
                |row| row.get(0),
            )
            .map_err(|_| "REVERSE_AUGMENTATION_PROJECT_MISSING")?;
        let snapshots = if let Some(run) = run_id.as_deref() {
            let raw: String = conn
                .query_row(
                    "SELECT inputSnapshotsJson FROM orchestration_run WHERE id=?1 AND projectId=?2",
                    rusqlite::params![run, project_id],
                    |row| row.get(0),
                )
                .map_err(|_| "REVERSE_AUGMENTATION_RUN_MISSING")?;
            Some(
                serde_json::from_str::<serde_json::Value>(&raw)
                    .map_err(|_| "REVERSE_AUGMENTATION_SNAPSHOTS_INVALID")?,
            )
        } else {
            None
        };
        (actual, snapshots)
    };
    if std::fs::canonicalize(actual_root).map_err(|_| "REVERSE_AUGMENTATION_PROJECT_INVALID")?
        != std::fs::canonicalize(project_root).map_err(|_| "REVERSE_FULL_PROJECT_MISSING")?
    {
        return Err("REVERSE_AUGMENTATION_PROJECT_DENIED".into());
    }
    let context = super::ai_tools::ToolContext {
        project_id: Some(project_id.clone()),
        data_dir: crate::storage_layout::root()?,
        execution_feature_id: None,
        session_id: None,
    };
    let root = Path::new(project_root)
        .parent()
        .and_then(Path::parent)
        .ok_or("REVERSE_NATIVE_ROOT_MISSING")?;
    let mut import_receipts = Vec::new();
    let before = super::projects::read_requirements(project_id.clone())?;
    if phase == "t0" {
        if !before.is_empty() {
            return Err("REVERSE_AUGMENTATION_T0_MUST_START_EMPTY".into());
        }
        let once = root.join(".reverse-t0-import-started");
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(once)
            .map_err(|_| "REVERSE_AUGMENTATION_SEED_ALREADY_ATTEMPTED")?;
        if config["reverseMode"] == "augment-existing" {
            let seed = reverse_full_read(&root.join(".reverse-t0-seed.json"))?;
            if seed["kind"] != "historical-platform-requirements-seed"
                || seed["provenance"]["runId"] != "flowrun-ce6849888e46461b860016c4ce50da14"
            {
                return Err("REVERSE_AUGMENTATION_SEED_INVALID".into());
            }
            let documents = seed["documents"]
                .as_array()
                .filter(|rows| rows.len() == 60)
                .ok_or("REVERSE_AUGMENTATION_SEED_INCOMPLETE")?;
            let mut identities = std::collections::BTreeMap::<String, String>::new();
            for row in documents {
                let content = row["content"]
                    .as_str()
                    .ok_or("REVERSE_AUGMENTATION_SEED_BODY_REQUIRED")?;
                if row["documentHash"]
                    != format!("sha256:{}", reverse_full_hash(content.as_bytes()))
                {
                    return Err("REVERSE_AUGMENTATION_SEED_BODY_CHANGED".into());
                }
                let kind = row["kind"]
                    .as_str()
                    .filter(|v| matches!(*v, "epic" | "feature" | "story"))
                    .ok_or("REVERSE_AUGMENTATION_SEED_KIND_INVALID")?;
                let front = content
                    .strip_prefix("---\n")
                    .ok_or("REVERSE_AUGMENTATION_SEED_FRONTMATTER_REQUIRED")?;
                let (metadata, body) = front
                    .split_once("\n---\n")
                    .ok_or("REVERSE_AUGMENTATION_SEED_FRONTMATTER_INVALID")?;
                let title = metadata
                    .lines()
                    .find_map(|line| line.strip_prefix("title: "))
                    .ok_or("REVERSE_AUGMENTATION_SEED_TITLE_REQUIRED")?;
                let mut args =
                    serde_json::json!({"kind":kind,"title":title,"content":body,"status":"待确认"});
                if let Some(parent) = row["parentEntityId"].as_str() {
                    args["parentEntityId"] = serde_json::json!(identities
                        .get(parent)
                        .ok_or("REVERSE_AUGMENTATION_SEED_PARENT_MISSING")?);
                }
                let written = super::ai_tools::run_tool(&context, "write_requirement_doc", &args)?;
                identities.insert(
                    row["entityId"]
                        .as_str()
                        .ok_or("REVERSE_AUGMENTATION_SEED_ID_REQUIRED")?
                        .into(),
                    written["entityId"]
                        .as_str()
                        .ok_or("REVERSE_AUGMENTATION_WRITE_ID_MISSING")?
                        .into(),
                );
                import_receipts.push(written);
            }
        }
    }
    let tree = super::projects::read_requirements(project_id.clone())?;
    let sources = serde_json::to_value(super::projects::read_requirement_sources(
        project_id.clone(),
    )?)
    .map_err(|e| e.to_string())?;
    fn rows(
        nodes: &[crate::models::RequirementNode],
        out: &mut Vec<serde_json::Value>,
    ) -> Result<(), String> {
        for node in nodes {
            out.push(serde_json::to_value(node).map_err(|e| e.to_string())?);
            rows(&node.children, out)?;
        }
        Ok(())
    }
    let mut nodes = Vec::new();
    rows(&tree, &mut nodes)?;
    let mut documents = Vec::new();
    for node in nodes {
        documents.push(super::ai_tools::run_tool(
            &context,
            "read_requirement_doc",
            &serde_json::json!({"sourceUri":node["sourceUri"]}),
        )?);
    }
    let snapshot = serde_json::json!({"kind":"native-requirements-tree-readback","schemaVersion":1,"phase":phase,"projectId":project_id,"rootUri":project_root,"tree":tree,"sources":sources,"documents":documents,"importReceipts":import_receipts,"runId":run_id,"inputSnapshots":snapshots});
    let slot = config["reservation"]["slot"]
        .as_u64()
        .ok_or("REVERSE_FULL_SLOT_REQUIRED")?;
    let ledger =
        reverse_full_evidence_root().join("reverse-augmentation-20261212/generation-slots");
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(ledger.join(format!("slot-{slot:03}-{phase}-readback.json")))
        .map_err(|_| "REVERSE_AUGMENTATION_TREE_ALREADY_FROZEN")?;
    file.write_all(snapshot.to_string().as_bytes())
        .and_then(|_| file.sync_all())
        .map_err(|_| "REVERSE_AUGMENTATION_TREE_FREEZE_FAILED")?;
    Ok(snapshot)
}

// Only the test relay capability may reach provider_save; a real API credential never may.
fn reverse_coverage_relay_valid(url: &str, placeholder: &str) -> bool {
    let port = url.strip_prefix("http://127.0.0.1:").unwrap_or("");
    reverse_coverage_loopback(url)
        && port
            .parse::<u16>()
            .is_ok_and(|p| p != 3425 && port == p.to_string())
        && placeholder
            .strip_prefix("reverse-relay-placeholder-")
            .is_some_and(|value| {
                value.len() == 64
                    && value
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            })
}

/// Real credentials live only in the external test relay, never in native provider storage.
#[tauri::command]
pub fn smoke_reverse_coverage_provider(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let config = smoke_reverse_coverage_config()?;
    if config["mode"] != "real-model-experiment" {
        return Err("REVERSE_FULL_PROVIDER_MODE_REQUIRED".into());
    }
    let key = std::env::var("REVERSE_NATIVE_FULL_KEY").ok();
    let relay = std::env::var("REVERSE_NATIVE_KEY_RELAY_URL").ok();
    // Remove even rejected input; do not propagate it to ordinary CLI children or diagnostics.
    std::env::remove_var("REVERSE_NATIVE_FULL_KEY");
    std::env::remove_var("REVERSE_NATIVE_KEY_RELAY_URL");
    let (Some(key), Some(relay)) = (key, relay) else {
        return Err("REVERSE_FULL_EPHEMERAL_RELAY_REQUIRED".into());
    };
    if !reverse_coverage_relay_valid(&relay, &key) {
        return Err("REVERSE_FULL_EPHEMERAL_RELAY_INVALID".into());
    }
    let draft = serde_json::from_value::<super::providers::ProviderDraft>(serde_json::json!({
        "id":null,"name":format!("Reverse full experiment slot {}",config["reservation"]["slot"]),"protocol":"anthropic","apiMode":"Anthropic","disabled":false,"headersJson":null,
        "keys":[{"id":null,"alias":"explicit isolated full experiment","secret":key,"enabled":true,"protocol":"","models":[]}],
        "endpoints":[{"id":null,"protocol":"anthropic","baseUrl":relay,"enabled":true}],
        "models":[{"id":null,"modelId":config["model"],"displayName":config["model"],"text":true,"vision":false,"imageGen":false,"efforts":{},"defaultEffort":null,"contextWindow":128000,"maxTokens":8192}]
    })).map_err(|_|"REVERSE_FULL_PROVIDER_CONTRACT_INVALID")?;
    let provider_id = super::providers::provider_save(app, draft)
        .map_err(|_| "REVERSE_FULL_PROVIDER_CREATE_FAILED")?;
    Ok(serde_json::json!({"providerId":provider_id,"model":config["model"],"relayActive":true}))
}

#[cfg(test)]
mod reverse_coverage_native_tests {
    use super::*;
    #[test]
    fn full_slots_never_accept_fourth_host() {
        for slot in [0, 4, 5, u32::MAX] {
            assert!(!reverse_full_slot_valid(slot));
        }
        for slot in [1, 2, 3] {
            assert!(reverse_full_slot_valid(slot));
        }
        assert_eq!(
            reverse_full_hash(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
    #[test]
    fn ephemeral_provider_never_accepts_real_credentials_or_upstream_route() {
        let placeholder = format!("reverse-relay-placeholder-{}", "a".repeat(64));
        assert!(reverse_coverage_relay_valid(
            "http://127.0.0.1:49152",
            &placeholder
        ));
        for url in [
            "http://127.0.0.1:3425",
            "http://127.0.0.1:03425",
            "http://127.0.0.1:049152",
            "http://127.0.0.1:0",
            "http://127.0.0.1:65536",
            "http://localhost:49152",
            "https://127.0.0.1:49152",
            "http://127.0.0.1:49152/path",
            "http://127.0.0.1:49152@remote.invalid",
            "",
        ] {
            assert!(!reverse_coverage_relay_valid(url, &placeholder), "{url}");
        }
        for key in [
            "",
            "sk-offline-not-a-real-key",
            "reverse-relay-placeholder-",
            &format!("{placeholder}0"),
            &format!("reverse-relay-placeholder-{}", "G".repeat(64)),
        ] {
            assert!(!reverse_coverage_relay_valid("http://127.0.0.1:49152", key));
        }
    }
    #[test]
    fn exact_double_gate_and_loopback_only() {
        for smoke in [None, Some(""), Some("0"), Some("1"), Some("true")] {
            for suite in [None, Some(""), Some("0"), Some("1"), Some("true")] {
                assert_eq!(
                    reverse_coverage_enabled(smoke, suite),
                    smoke == Some("1") && suite == Some("1")
                );
            }
        }
        assert!(reverse_coverage_loopback("http://127.0.0.1:1234"));
        for url in [
            "http://127.0.0.1:0",
            "http://127.0.0.1:65536",
            "http://localhost:1234",
            "https://127.0.0.1:1234",
            "http://127.0.0.1:1234/path",
            "http://127.0.0.1:1234@remote.invalid",
        ] {
            assert!(!reverse_coverage_loopback(url), "{url}");
        }
    }
}

#[tauri::command]
pub fn smoke_prepare_fixtures(_app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let base = crate::storage_layout::category("logs")?.join("smoke");
    std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;

    // ---------- 项目夹具：docs/Plan 需求树 + docs/UI + docs/DB ----------
    let proj = base.join("proj-demo");
    let vision = r#"---
id: VISION-DEMO
type: vision
title: 演示项目愿景
status: 设计评审
---

# 演示项目愿景

让个人 Agent 工作台可追踪、可实现、可验证。
"#;
    let epic = r#"---
id: EPIC-001-DEMO
type: epic
parent: VISION-DEMO
title: 工作台导航与体验
status: 设计中
---

# EPIC-001-DEMO：工作台导航与体验

提供一致的全局导航与视觉。
"#;
    let feature = r#"---
id: FEAT-001-DEMO
type: feature
parent: EPIC-001-DEMO
title: 项目工作区
status: 设计中
---

# FEAT-001-DEMO：项目工作区

需求、设计、编码三页签。
"#;
    let story = r#"---
id: STORY-001-DEMO
type: story
parent: FEAT-001-DEMO
title: 需求树展示
status: 开发中
owner: owner
---

# STORY-001-DEMO：需求树展示

给定项目文档，当进入需求页签，则展示带编号的层级树。

- AC-STORY-001-DEMO-01：树按 Epic/Feature/Story 层级展开。
"#;
    write(&proj.join("docs/Plan/Vision/VISION-DEMO.md"), vision)?;
    write(&proj.join("docs/Plan/Epic/EPIC-001-DEMO.md"), epic)?;
    write(&proj.join("docs/Plan/Feature/FEAT-001-DEMO.md"), feature)?;
    write(&proj.join("docs/Plan/Story/STORY-001-DEMO.md"), story)?;
    write(
        &proj.join("docs/UI/UI设计.md"),
        "# UI 设计\n\n白蓝简洁风。\n",
    )?;
    write(
        &proj.join("docs/DB/数据模型.md"),
        "# 数据模型\n\nproject / session / grant。\n",
    )?;
    write(&proj.join("README.md"), "# proj-demo\n\n冒烟夹具项目。\n")?;

    // ---------- 知识库夹具：两个 md 笔记 ----------
    let kb = base.join("kb-demo");
    write(
        &kb.join("指南/入门.md"),
        "# 入门指南\n\n关键词 alpha：知识检索应命中本行。\n",
    )?;
    write(&kb.join("参考/协议.md"), "# 协议参考\n\nbeta 协议说明。\n")?;

    // ---------- Git 仓库夹具 ----------
    let repo = base.join("repo-demo");
    // 每次冒烟重建，保证状态确定性
    let _ = std::fs::remove_dir_all(&repo);
    std::fs::create_dir_all(&repo).map_err(|e| e.to_string())?;
    {
        git(&repo, &["init", "-b", "main"]);
        git(&repo, &["config", "user.email", "smoke@example.com"]);
        git(&repo, &["config", "user.name", "smoke"]);
        write(&repo.join("a.txt"), "a 内容 v1\n")?;
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-m", "initial commit"]);
        git(&repo, &["branch", "feature/x"]);
        write(
            &repo.join("a.txt"),
            "a 内容 v1
a 追加修改行
",
        )?;
        write(&repo.join("b.txt"), "b 未暂存修改\n")?;
        write(&repo.join("c.txt"), "c 已暂存\n")?;
        git(&repo, &["add", "c.txt"]);
    }

    Ok(serde_json::json!({
        "projectDir": proj.to_string_lossy(),
        "kbDir": kb.to_string_lossy(),
        "repoDir": repo.to_string_lossy(),
        "preparedAt": now_ms(),
    }))
}

#[tauri::command]
pub fn smoke_report_write(_app: tauri::AppHandle, content: String) -> Result<String, String> {
    let path = crate::storage_layout::category("logs")?.join("smoke-report.md");
    std::fs::write(&path, &content).map_err(|e| e.to_string())?;
    println!("SMOKE-REPORT-BEGIN {}", path.to_string_lossy());
    println!("{}", content);
    println!("SMOKE-REPORT-END");
    Ok(path.to_string_lossy().to_string())
}

/// 聚焦套件报告（执行账本 + 双向同步）：单独落盘，不覆盖全量报告。
#[tauri::command]
pub fn smoke_report_write_execution(
    _app: tauri::AppHandle,
    content: String,
) -> Result<String, String> {
    let path = crate::storage_layout::category("logs")?.join("smoke-report-execution.md");
    std::fs::write(&path, &content).map_err(|e| e.to_string())?;
    println!("SMOKE-EXEC-REPORT-BEGIN {}", path.to_string_lossy());
    println!("{}", content);
    println!("SMOKE-EXEC-REPORT-END");
    Ok(path.to_string_lossy().to_string())
}

/// 聚焦套件是否应启动（与全量套件相同的双重授权：TAURI_SMOKE=1 且 SMOKE_EXEC_SUITE=1）。
#[tauri::command]
pub fn smoke_exec_suite_flag() -> bool {
    std::env::var("SMOKE_EXEC_SUITE")
        .map(|v| v == "1")
        .unwrap_or(false)
}

/// 死锁回归套件是否应启动（TAURI_SMOKE=1 且 SMOKE_PIN_SUITE=1）。
#[tauri::command]
pub fn smoke_pin_suite_flag() -> bool {
    std::env::var("SMOKE_PIN_SUITE")
        .map(|v| v == "1")
        .unwrap_or(false)
}

/// 死锁回归报告落盘（独立文件，不覆盖其它报告）。
#[tauri::command]
pub fn smoke_report_write_pin(app: tauri::AppHandle, content: String) -> Result<String, String> {
    let _ = app;
    let path = crate::storage_layout::category("logs")?.join("smoke-report-pin.md");
    std::fs::write(&path, &content).map_err(|e| e.to_string())?;
    println!("SMOKE-PIN-REPORT-BEGIN {}", path.to_string_lossy());
    println!("{}", content);
    println!("SMOKE-PIN-REPORT-END");
    Ok(path.to_string_lossy().to_string())
}

/// grok 真实链路套件是否应启动（TAURI_SMOKE=1 且 SMOKE_GROK_SUITE=1）。
#[tauri::command]
pub fn smoke_grok_suite_flag() -> bool {
    std::env::var("SMOKE_GROK_SUITE")
        .map(|v| v == "1")
        .unwrap_or(false)
}

/// 双协议单供应商专项是否应启动（TAURI_SMOKE=1 且 SMOKE_DUAL_SUITE=1）。
#[tauri::command]
pub fn smoke_dual_suite_flag() -> bool {
    std::env::var("SMOKE_DUAL_SUITE")
        .map(|v| v == "1")
        .unwrap_or(false)
}

/// 子 CLI token 消耗统计专项是否应启动（TAURI_SMOKE=1 且 SMOKE_TOKEN_SUITE=1）。
#[tauri::command]
pub fn smoke_token_suite_flag() -> bool {
    std::env::var("SMOKE_TOKEN_SUITE")
        .map(|v| v == "1")
        .unwrap_or(false)
}

/// grok 真实链路报告落盘（独立文件）。
#[tauri::command]
pub fn smoke_report_write_grok(_app: tauri::AppHandle, content: String) -> Result<String, String> {
    let path = crate::storage_layout::category("logs")?.join("smoke-report-grok.md");
    std::fs::write(&path, &content).map_err(|e| e.to_string())?;
    println!("SMOKE-GROK-REPORT-BEGIN {}", path.to_string_lossy());
    println!("{}", content);
    println!("SMOKE-GROK-REPORT-END");
    Ok(path.to_string_lossy().to_string())
}

/// 注入 JS 错误陷阱：捕获页面 error/unhandledrejection 并回传报告（诊断用）。
#[tauri::command]
pub fn smoke_instrument(window: tauri::WebviewWindow) -> Result<(), String> {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(2));
        let js = "window.addEventListener('error',function(e){try{window.__TAURI_INTERNALS__.invoke('smoke_report_write',{content:'JS ERROR: '+e.message+' @ '+e.filename+':'+e.lineno+':'+e.colno});}catch(err){}});window.addEventListener('unhandledrejection',function(e){try{window.__TAURI_INTERNALS__.invoke('smoke_report_write',{content:'REJECTION: '+String(e.reason)});}catch(err){}});setTimeout(function(){try{window.__TAURI_INTERNALS__.invoke('smoke_report_write',{content:'页面 JS 存活探针'});}catch(err){}},100);";
        let _ = window.eval(js);
    });
    Ok(())
}

/// 进程 spawn 诊断探针：直接测试 .cmd 批处理与 npm 的解析（冒烟用）。
#[tauri::command]
pub fn smoke_spawn_probe() -> Result<serde_json::Value, String> {
    let path_head = std::env::var("PATH")
        .unwrap_or_default()
        .chars()
        .take(400)
        .collect::<String>();
    let resolved = crate::util::resolve_command("claude");
    let resolved_npm = crate::util::resolve_command("npm");
    let claude = {
        let mut cmd = Command::new(&resolved);
        cmd.arg("--version");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        match cmd.output() {
            Ok(o) => format!(
                "status={:?} out={} err={}",
                o.status.code(),
                String::from_utf8_lossy(&o.stdout),
                String::from_utf8_lossy(&o.stderr)
            ),
            Err(e) => format!("spawn-err: {}", e),
        }
    };
    let npm = {
        let mut cmd = Command::new(&resolved_npm);
        cmd.args(["ls", "-g", "--depth=0", "--json"]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        match cmd.output() {
            Ok(o) => format!(
                "status={:?} out_head={}",
                o.status.code(),
                String::from_utf8_lossy(&o.stdout)
                    .chars()
                    .take(160)
                    .collect::<String>()
            ),
            Err(e) => format!("spawn-err: {}", e),
        }
    };
    Ok(serde_json::json!({
        "claude": claude,
        "npm": npm,
        "resolvedClaude": resolved,
        "resolvedNpm": resolved_npm,
        "pathHead": path_head,
    }))
}

/// 复刻 chat 后端的 spawn 时序（tokio + 管道 stdin + shutdown），验证 mock 全链路。
#[tauri::command]
pub async fn smoke_mock_full() -> Result<serde_json::Value, String> {
    use tokio::io::AsyncBufReadExt;
    let resolved = {
        let pinned = crate::db::conn().ok().and_then(|g| {
            let conn = g.as_ref()?;
            conn.query_row(
                "SELECT path FROM cli_sdk WHERE id='claude' AND enabled=1",
                [],
                |r| r.get::<_, Option<String>>(0),
            )
            .ok()
            .flatten()
            .filter(|p| !p.is_empty() && std::path::Path::new(p).is_file())
        });
        pinned.unwrap_or_else(|| crate::util::resolve_command("claude"))
    };
    let mut cmd = tokio::process::Command::new(&resolved);
    cmd.args([
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--permission-mode",
        "acceptEdits",
    ])
    .stdin(std::process::Stdio::piped())
    .stdout(std::process::Stdio::piped())
    .stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    {
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("spawn: {}", e))?;
    if let Some(mut stdin) = child.stdin.take() {
        use tokio::io::AsyncWriteExt;
        stdin
            .write_all(
                b"hello
",
            )
            .await
            .map_err(|e| e.to_string())?;
        stdin.flush().await.map_err(|e| e.to_string())?;
        drop(stdin);
    }
    let mut stdout = tokio::io::BufReader::new(child.stdout.take().unwrap());
    let mut lines = Vec::new();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(8);
    loop {
        let mut line = String::new();
        match tokio::time::timeout_at(deadline, stdout.read_line(&mut line)).await {
            Err(_) => {
                lines.push("<TIMEOUT>".into());
                break;
            }
            Ok(Err(e)) => {
                lines.push(format!("<ERR {}>", e));
                break;
            }
            Ok(Ok(0)) => break,
            Ok(Ok(_)) => lines.push(line.trim().chars().take(120).collect()),
        }
    }
    let status = child.try_wait().ok().flatten().map(|s| s.code()).flatten();
    Ok(serde_json::json!({ "resolved": resolved, "lines": lines, "exitCode": status }))
}

/// Channel 送达探针：立即 3 个 + 分离任务延迟 3 个（验证后台任务发送可达性）。
#[tauri::command]
pub async fn smoke_channel_probe(channel: tauri::ipc::Channel<i32>) -> Result<(), String> {
    for i in 0..3 {
        channel.send(i).map_err(|e| e.to_string())?;
    }
    let ch = channel.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        for i in 10..13 {
            let _ = ch.send(i);
        }
    });
    Ok(())
}

/// 启动本地测试 SSH 服务器（russh），返回端口。冒烟专用。
#[tauri::command]
pub async fn smoke_start_ssh() -> Result<u16, String> {
    crate::ssh::testserver::start().await
}

/// 冒烟用：设置 mock CLI 的 resume 场景（confirm/silent-new/stale/refuse）。
/// 通过进程环境变量传给子进程（mock-cli.cs / mock-*.mjs 读取 MOCK_RESUME）。
#[tauri::command]
pub fn smoke_mock_resume(mode: String) -> Result<(), String> {
    if !matches!(mode.as_str(), "confirm" | "silent-new" | "stale" | "refuse") {
        return Err(format!("未知 MOCK_RESUME 场景：{}", mode));
    }
    std::env::set_var("MOCK_RESUME", &mode);
    Ok(())
}

/// 冒烟用：当前是否处于保留库模式（SMOKE_KEEP_DB=1），供套件区分「首次建档」与「重启复验」。
#[tauri::command]
pub fn smoke_keep_db_flag() -> bool {
    std::env::var("SMOKE_KEEP_DB")
        .map(|v| v == "1")
        .unwrap_or(false)
}

/// 冒烟用：把 SDK 登记路径清空，让 claude 走 PATH 解析到真实 CLI。
#[tauri::command]
pub fn smoke_use_real_claude() -> Result<(), String> {
    smoke_use_real_cli("claude".to_string())
}

/// 冒烟用：把指定 CLI 的 SDK 登记路径改为 PATH 中的真实可执行文件。
///
/// 冒烟模式启动时会把 mockbin 钉进 cli_sdk，保证全量套件确定性；验证真实链路时
/// 必须显式改回真实 CLI，否则会静默跑 mock（mock 只回固定文案，正文断言会失败）。
#[tauri::command]
pub fn smoke_use_real_cli(cli_id: String) -> Result<(), String> {
    if !matches!(cli_id.as_str(), "claude" | "codex" | "grok") {
        return Err(format!("未知 CLI：{cli_id}"));
    }
    // 解析真实可执行文件（排除 mockbin，避免误用 mock）。
    // Git Bash 启动时 SMOKE_MOCKBIN 会带正斜杠（D:/…），PATH 目录是反斜杠，须归一化后比较。
    let mock_dir = std::env::var("SMOKE_MOCKBIN").unwrap_or_default();
    let mock_norm = mock_dir
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase();
    let mut real: Option<std::path::PathBuf> = None;
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            if !mock_norm.is_empty()
                && dir
                    .to_string_lossy()
                    .replace('/', "\\")
                    .to_lowercase()
                    .contains(&mock_norm)
            {
                continue;
            }
            for ext in ["cmd", "exe"] {
                let cand = dir.join(format!("{}.{}", cli_id, ext));
                if cand.is_file() {
                    real = Some(cand);
                    break;
                }
            }
            if real.is_some() {
                break;
            }
        }
    }
    let real =
        real.ok_or_else(|| format!("未找到真实 {cli_id} CLI（PATH 中除 mockbin 外无 {cli_id}）"))?;
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    conn.execute(
        "UPDATE cli_sdk SET path=?1, installState='installed' WHERE id=?2",
        rusqlite::params![real.to_string_lossy(), cli_id],
    )
    .map_err(|e| e.to_string())?;
    eprintln!("[smoke] 真实 {} = {}", cli_id, real.display());
    Ok(())
}

/// 冒烟用：读取本地 mock 网关的请求记录（验证注入是否真的到达网关）。
#[tauri::command]
pub fn smoke_gateway_record(url: String) -> Result<serde_json::Value, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout(std::time::Duration::from_secs(5))
        .build();
    let resp = agent
        .get(&url)
        .call()
        .map_err(|e| format!("读取网关记录失败：{}", e))?;
    let text = resp.into_string().map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| format!("解析网关记录失败：{}", e))
}

/// 启动时把环境变量里的真实密钥写入设置表，供套件执行真实供应商用例。
pub fn seed_live_key_from_env() -> Result<(), String> {
    let Ok(key) = std::env::var("TIERFLOW_SMOKE_KEY") else {
        return Ok(());
    };
    if key.trim().is_empty() {
        return Ok(());
    }
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    conn.execute(
        "INSERT INTO setting_default (scope, key, value, updatedAt) VALUES ('global','smoke.tierflowKey',?1,?2)
         ON CONFLICT(scope,key) DO UPDATE SET value=?1, updatedAt=?2",
        rusqlite::params![key, crate::models::now_ms()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// CR-061：冒烟专用供应商的固定 id（与用户数据、已移除的内置预置 id 均不同）。
pub(crate) const SMOKE_PROVIDER_ID: &str = "prov-smoke-tierflow";
/// CR-061：冒烟专用供应商的模型 id（真实网关验证用）。
pub(crate) const SMOKE_MODEL_ID: &str = "tierflow";

/// 冒烟用：自建冒烟供应商并写入测试密钥（值来自环境变量，不写死在代码里）。
/// CR-061：内置预置供应商已移除，冒烟链路改为在冒烟库中自建供应商，
/// 不再依赖任何预置行，也不触碰用户自己的供应商数据。
#[tauri::command]
pub fn smoke_set_tierflow_key(_app: tauri::AppHandle, key: String) -> Result<String, String> {
    let path = crate::storage_layout::category("secrets")?.join("secrets.json");
    let mut map: std::collections::BTreeMap<String, String> = std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let key_id = "key-tf-live";
    map.insert(key_id.to_string(), key);
    std::fs::write(
        &path,
        serde_json::to_vec_pretty(&map).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("db not initialized")?;
    let now = crate::models::now_ms();
    // 供应商本体（自建，不复用任何预置 id）
    conn.execute(
        "INSERT OR REPLACE INTO provider (id, name, protocol, disabled, headersJson, createdAt, updatedAt)
         VALUES (?1, '冒烟 · TierFlow', 'anthropic', 0, NULL, ?2, ?2)",
        rusqlite::params![SMOKE_PROVIDER_ID, now],
    )
    .map_err(|e| e.to_string())?;
    // 端点：claude 走 anthropic；codex/grok 用例走 openai（与旧预置同口径）
    for (eid, proto) in [
        ("ep-smoke-tf-anthropic", "anthropic"),
        ("ep-smoke-tf-openai", "openai"),
    ] {
        conn.execute(
            "INSERT OR REPLACE INTO provider_endpoint (id, providerId, protocol, baseUrl, enabled, createdAt)
             VALUES (?1, ?2, ?3, 'https://tierflow.cn', 1, ?4)",
            rusqlite::params![eid, SMOKE_PROVIDER_ID, proto, now],
        )
        .map_err(|e| e.to_string())?;
    }
    // 模型：与旧预置同口径（tierflow / tierflow_pro）
    for (mid, model_id, label, ctx, max) in [
        (
            "mdl-smoke-tf-1",
            SMOKE_MODEL_ID,
            "TierFlow 标准",
            128000i64,
            8192i64,
        ),
        (
            "mdl-smoke-tf-2",
            "tierflow_pro",
            "TierFlow Pro",
            128000i64,
            8192i64,
        ),
    ] {
        conn.execute(
            "INSERT OR REPLACE INTO model (id, providerId, modelId, displayName, text, vision, imageGen, effortsJson, defaultEffort, contextWindow, maxTokens, createdAt)
             VALUES (?1, ?2, ?3, ?4, 1, 0, 0, ?5, NULL, ?6, ?7, ?8)",
            rusqlite::params![mid, SMOKE_PROVIDER_ID, model_id, label, r#"{"low":"low","medium":"medium","high":"high"}"#, ctx, max, now],
        )
        .map_err(|e| e.to_string())?;
    }
    // 密钥：按协议各一把。provider.protocol 是 anthropic，空 protocol 的密钥会回退成
    // anthropic，因此 codex/grok（要求 openai 协议）拿不到密钥——必须显式给 openai 那把。
    // 实测背景：只插一把空 protocol 的密钥时，grok 派发报「没有启用的 openai 密钥覆盖模型」。
    for (kid, alias, proto, masked) in [
        ("key-tf-live", "live", "", "sk-8****BV8M"),
        ("key-tf-live-openai", "live-openai", "Chat", "sk-8****BV8M"),
    ] {
        conn.execute(
            "INSERT OR REPLACE INTO provider_key (id, providerId, alias, secretRef, masked, enabled, protocol, createdAt)
             VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?7)",
            rusqlite::params![kid, SMOKE_PROVIDER_ID, alias, kid, masked, proto, now],
        )
        .map_err(|e| e.to_string())?;
        // 两把密钥指向同一 secretRef（同一真实密钥），冒烟库内互不影响。
        map.insert(
            kid.to_string(),
            map.get(key_id).cloned().unwrap_or_default(),
        );
    }
    let _ = std::fs::write(
        &path,
        serde_json::to_vec_pretty(&map).map_err(|e| e.to_string())?,
    );
    Ok(key_id.to_string())
}

/// 冒烟进度标记：前端每完成一段就写一次，便于定位卡点。
#[tauri::command]
pub fn smoke_progress(_app: tauri::AppHandle, label: String) -> Result<(), String> {
    let p = crate::storage_layout::category("logs")?.join("smoke-progress.txt");
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(p)
        .map_err(|e| e.to_string())?;
    writeln!(f, "{}", label).map_err(|e| e.to_string())?;
    Ok(())
}

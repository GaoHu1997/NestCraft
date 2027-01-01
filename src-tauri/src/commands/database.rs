//! 数据库管理：数据源元数据与运行期 ODBC 连接。
//! 密码只以 AES-GCM 密文与数据源元数据一起存入本地工作台 SQLite。

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};

use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use odbc_api::{
    ColumnsRow, Connection, ConnectionOptions, Cursor, DriverInfo, Environment, IntoParameter,
    PrimaryKeysRow, ResultSetMetadata, TablesRow,
};
use rand::RngCore;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseSource {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub host: String,
    pub port: u16,
    pub user: String,
    pub database: String,
    #[serde(default)]
    pub driver: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredDatabaseSource {
    #[serde(flatten)]
    source: DatabaseSource,
    #[serde(default)]
    encrypted_password: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseTable {
    pub name: String,
    pub schema: String,
    pub kind: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseColumn {
    pub name: String,
    pub data_type: String,
    pub size: Option<i32>,
    pub nullable: bool,
    pub default_value: Option<String>,
    pub position: i32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseResultSet {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Option<String>>>,
    pub truncated: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseQueryResult {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Option<String>>>,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub extra_result_sets: Vec<DatabaseResultSet>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseDriverInfo {
    pub name: String,
    pub odbc_version: Option<String>,
    pub driver_version: Option<String>,
    pub api_level: Option<String>,
    pub sql_level: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseDriverInventory {
    pub process_bits: u32,
    pub driver_names: Vec<String>,
    pub drivers: Vec<DatabaseDriverInfo>,
}

fn normalize_driver_names(names: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut names: Vec<_> = names
        .into_iter()
        .filter(|name| !name.trim().is_empty())
        .collect();
    // Preserve the exact driver-manager name: it is the connection-string identifier.
    names.sort();
    names.dedup();
    names
}

fn driver_inventory() -> Result<DatabaseDriverInventory, String> {
    let drivers = environment()?
        .drivers()
        .map_err(|e| format!("读取本机 ODBC 驱动清单失败：{e}"))?;
    Ok(DatabaseDriverInventory {
        process_bits: usize::BITS,
        driver_names: normalize_driver_names(
            drivers.iter().map(|driver| driver.description.clone()),
        ),
        drivers: normalize_driver_infos(drivers),
    })
}

fn driver_attribute(attributes: &HashMap<String, String>, key: &str) -> Option<String> {
    attributes
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case(key))
        .map(|(_, value)| value.trim().to_string())
        .filter(|value| {
            !value.is_empty() && value.len() <= 64 && !value.chars().any(char::is_control)
        })
}

fn normalize_driver_infos(
    drivers: impl IntoIterator<Item = DriverInfo>,
) -> Vec<DatabaseDriverInfo> {
    let mut infos: Vec<DatabaseDriverInfo> = drivers
        .into_iter()
        .filter(|driver| !driver.description.trim().is_empty())
        .map(|driver| DatabaseDriverInfo {
            odbc_version: driver_attribute(&driver.attributes, "DriverODBCVer"),
            driver_version: driver_attribute(&driver.attributes, "DriverVer"),
            api_level: driver_attribute(&driver.attributes, "APILevel"),
            sql_level: driver_attribute(&driver.attributes, "SQLLevel"),
            name: driver.description,
        })
        .collect();
    infos.sort_by(|a, b| a.name.cmp(&b.name));
    infos.dedup_by(|a, b| a.name == b.name);
    infos
}

/// Read-only inventory for this process architecture; does not inspect DSNs or connect.
#[tauri::command]
pub async fn database_driver_inventory() -> Result<DatabaseDriverInventory, String> {
    tauri::async_runtime::spawn_blocking(driver_inventory)
        .await
        .map_err(|e| format!("读取 ODBC 驱动任务失败：{e}"))?
}

const ALLOWED_KINDS: [&str; 7] = [
    "mysql",
    "oracle",
    "sqlserver",
    "tidb",
    "postgresql",
    "dameng",
    "kingbase",
];
const SETTING_KEY: &str = "database.sources.v1";
const MAX_QUERY_BYTES: usize = 1_000_000;
const MAX_RESULT_ROWS: usize = 1_000;
const MAX_RESULT_COLUMNS: usize = 2_048;
const MAX_RESULT_BYTES: usize = 8 * 1024 * 1024;
static ENV: OnceLock<Result<Environment, String>> = OnceLock::new();
static SECRET_KEY_LOCK: Mutex<()> = Mutex::new(());

type SharedConnection = Arc<Mutex<Connection<'static>>>;
struct ConnectedSource {
    source: DatabaseSource,
    connection: SharedConnection,
    transaction_active: Arc<Mutex<bool>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TransactionAction {
    Begin,
    Commit,
    Rollback,
}

fn transaction_transition(active: bool, action: TransactionAction) -> Result<bool, String> {
    match (action, active) {
        (TransactionAction::Begin, true) => Err("该数据源已有进行中的事务".into()),
        (TransactionAction::Begin, false) => Ok(true),
        (_, false) => Err("没有进行中的事务".into()),
        (_, true) => Ok(false),
    }
}
#[derive(Default)]
pub struct DatabaseState {
    connections: Mutex<HashMap<String, ConnectedSource>>,
}

fn validate(source: &DatabaseSource) -> Result<(), String> {
    if !ALLOWED_KINDS.contains(&source.kind.as_str()) {
        return Err("不支持的数据源类型".into());
    }
    for (label, value, max) in [
        ("名称", source.name.as_str(), 128),
        ("主机", source.host.as_str(), 255),
        ("用户名", source.user.as_str(), 128),
        ("数据库", source.database.as_str(), 128),
    ] {
        if value.trim().is_empty() || value.len() > max || value.chars().any(char::is_control) {
            return Err(format!("{label}不能为空或格式无效"));
        }
    }
    if source.id.is_empty() || source.id.len() > 128 || source.port == 0 {
        return Err("数据源编号或端口无效".into());
    }
    if source.driver.len() > 256 || source.driver.chars().any(char::is_control) {
        return Err("ODBC 驱动名称无效".into());
    }
    Ok(())
}

fn default_driver(kind: &str) -> &'static str {
    match kind {
        "mysql" | "tidb" => "MySQL ODBC 8.0 Unicode Driver",
        "oracle" => "Oracle ODBC Driver",
        "sqlserver" => "ODBC Driver 18 for SQL Server",
        "postgresql" => "PostgreSQL Unicode",
        "dameng" => "DM8 ODBC DRIVER",
        "kingbase" => "KingbaseES ODBC Driver",
        _ => "",
    }
}

fn brace(value: &str) -> String {
    format!("{{{}}}", value.replace('}', "}}"))
}

fn connection_string(source: &DatabaseSource, password: &str) -> Result<String, String> {
    validate(source)?;
    if password.len() > 4096 {
        return Err("密码长度超出限制".into());
    }
    let driver = if source.driver.trim().is_empty() {
        default_driver(&source.kind)
    } else {
        source.driver.trim()
    };
    let driver_part = format!("DRIVER={};", brace(driver));
    let host = brace(source.host.trim());
    let database = brace(source.database.trim());
    let user = brace(source.user.trim());
    let password = brace(password);
    let common = format!(
        "{driver_part}SERVER={host};PORT={};DATABASE={database};UID={user};PWD={password};",
        source.port
    );
    Ok(match source.kind.as_str() {
        "oracle" => format!("{driver_part}DBQ={};UID={user};PWD={password};", brace(&format!("{}:{}/{}", source.host.trim(), source.port, source.database.trim()))),
        "sqlserver" => format!("{driver_part}SERVER={};DATABASE={database};UID={user};PWD={password};Encrypt=Optional;TrustServerCertificate=Yes;", brace(&format!("{},{}", source.host.trim(), source.port))),
        "dameng" => format!("{driver_part}SERVER={host};PORT={};UID={user};PWD={password};", source.port),
        "mysql" | "tidb" | "postgresql" | "kingbase" => common,
        _ => return Err("不支持的数据源类型".into()),
    })
}

fn environment() -> Result<&'static Environment, String> {
    ENV.get_or_init(|| Environment::new().map_err(|e| e.to_string()))
        .as_ref()
        .map_err(|e| format!("ODBC 初始化失败：{e}"))
}

fn open_connection(source: &DatabaseSource, password: &str) -> Result<Connection<'static>, String> {
    let raw = connection_string(source, password)?;
    environment()?
        .connect_with_connection_string(
            &raw,
            ConnectionOptions {
                login_timeout_sec: Some(8),
                packet_size: None,
            },
        )
        .map_err(|e| redact_error(&e.to_string(), password))
}

fn redact_error(raw: &str, password: &str) -> String {
    let message = if password.is_empty() {
        raw.to_string()
    } else {
        raw.replace(&password.replace('}', "}}"), "[已隐藏]")
            .replace(password, "[已隐藏]")
    };
    message.chars().take(300).collect()
}

fn add_result_bytes(total: &mut usize, amount: usize) -> Result<(), String> {
    *total = total
        .checked_add(amount)
        .filter(|sum| *sum <= MAX_RESULT_BYTES)
        .ok_or_else(|| "查询结果超出 8 MiB 传输限制".to_string())?;
    Ok(())
}

fn json_string_bytes(value: &str) -> usize {
    2 + value
        .chars()
        .map(|ch| match ch {
            '"' | '\\' | '\n' | '\r' | '\t' | '\u{08}' | '\u{0C}' => 2,
            ch if ch <= '\u{1F}' => 6,
            ch => ch.len_utf8(),
        })
        .sum::<usize>()
}

fn secret_key_path() -> Result<PathBuf, String> {
    let root = crate::storage_layout::root()?;
    let dir = root.join("secrets");
    fs::create_dir_all(&dir).map_err(|e| format!("無法建立資料庫密鑰目錄：{e}"))?;
    let metadata = fs::symlink_metadata(&dir).map_err(|e| e.to_string())?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err("資料庫密鑰目錄無法安全核驗".into());
    }
    Ok(dir.join("database-manager.key"))
}

fn secret_key(create: bool) -> Result<[u8; 32], String> {
    let _guard = SECRET_KEY_LOCK.lock().map_err(|_| "資料庫密鑰鎖不可用")?;
    let path = secret_key_path()?;
    match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => {
            return Err("資料庫密鑰檔案無法安全核驗".into())
        }
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("無法核驗資料庫密鑰：{error}")),
    }
    match fs::read(&path) {
        Ok(bytes) if bytes.len() == 32 => {
            let mut key = [0u8; 32];
            key.copy_from_slice(&bytes);
            Ok(key)
        }
        Ok(_) => Err("資料庫密鑰損壞，拒絕覆蓋".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound && create => {
            if read_stored_sources()?
                .iter()
                .any(|item| item.encrypted_password.is_some())
            {
                return Err("已有加密的数据源密码但本机密钥缺失，拒绝生成替代密钥".into());
            }
            let mut key = [0u8; 32];
            rand::rngs::OsRng.fill_bytes(&mut key);
            let mut options = fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut file = match options.open(&path) {
                Ok(file) => file,
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    let bytes = fs::read(&path)
                        .map_err(|read_error| format!("無法讀取資料庫密鑰：{read_error}"))?;
                    if bytes.len() != 32 {
                        return Err("資料庫密鑰損壞，拒絕覆蓋".into());
                    }
                    let mut existing = [0u8; 32];
                    existing.copy_from_slice(&bytes);
                    return Ok(existing);
                }
                Err(error) => return Err(format!("無法建立資料庫密鑰：{error}")),
            };
            file.write_all(&key)
                .map_err(|e| format!("無法寫入資料庫密鑰：{e}"))?;
            file.sync_all()
                .map_err(|e| format!("無法同步資料庫密鑰：{e}"))?;
            Ok(key)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Err("資料庫密鑰缺失，未嘗試建立替代密鑰".into())
        }
        Err(error) => Err(format!("無法讀取資料庫密鑰：{error}")),
    }
}

fn encrypt_password(source_id: &str, password: &str) -> Result<String, String> {
    let key = secret_key(true)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| "資料庫密鑰格式錯誤")?;
    let mut nonce = [0u8; 12];
    rand::rngs::OsRng.fill_bytes(&mut nonce);
    let encrypted = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: password.as_bytes(),
                aad: source_id.as_bytes(),
            },
        )
        .map_err(|_| "資料庫密碼加密失敗")?;
    let mut output = nonce.to_vec();
    output.extend(encrypted);
    Ok(format!("v1:{}", B64.encode(output)))
}

fn decrypt_password(source_id: &str, encrypted: &str) -> Result<String, String> {
    let encoded = encrypted
        .strip_prefix("v1:")
        .ok_or("資料庫密碼密文版本無效")?;
    let blob = B64.decode(encoded).map_err(|_| "資料庫密碼密文損壞")?;
    if blob.len() < 28 {
        return Err("資料庫密碼密文長度無效".into());
    }
    let key = secret_key(false)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| "資料庫密鑰格式錯誤")?;
    let plain = cipher
        .decrypt(
            Nonce::from_slice(&blob[..12]),
            Payload {
                msg: &blob[12..],
                aad: source_id.as_bytes(),
            },
        )
        .map_err(|_| "資料庫密碼無法解密，密鑰錯誤或密文損壞")?;
    String::from_utf8(plain).map_err(|_| "資料庫密碼內容編碼無效".into())
}

fn read_stored_sources() -> Result<Vec<StoredDatabaseSource>, String> {
    crate::db::with_read_conn(|conn| {
        let raw: Option<String> = conn
            .query_row(
                "SELECT value FROM setting_default WHERE scope='global' AND key=?1",
                [SETTING_KEY],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let mut items: Vec<StoredDatabaseSource> = raw
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(|e| format!("数据源配置损坏：{e}"))?
            .unwrap_or_default();
        let mut ids = std::collections::HashSet::with_capacity(items.len());
        for item in &items {
            validate(&item.source).map_err(|error| format!("数据源配置无效：{error}"))?;
            if !ids.insert(item.source.id.clone()) {
                return Err("数据源配置含重复编号，拒绝覆盖".into());
            }
        }
        items.sort_by(|a, b| {
            a.source
                .name
                .to_lowercase()
                .cmp(&b.source.name.to_lowercase())
        });
        Ok(items)
    })
}

fn write_stored_sources(items: &[StoredDatabaseSource]) -> Result<(), String> {
    let serialized = serde_json::to_string(items).map_err(|e| e.to_string())?;
    let guard = crate::db::conn()?;
    let conn = guard.as_ref().ok_or("本地数据存储尚未就绪")?;
    conn.execute("INSERT INTO setting_default(scope,key,value,updatedAt) VALUES('global',?1,?2,?3) ON CONFLICT(scope,key) DO UPDATE SET value=excluded.value,updatedAt=excluded.updatedAt",
        rusqlite::params![SETTING_KEY, serialized, crate::models::now_ms()]).map_err(|e| format!("保存数据源配置失败：{e}"))?;
    Ok(())
}

fn password_for(source: &DatabaseSource, provided: Option<String>) -> Result<String, String> {
    if let Some(password) = provided.filter(|value| !value.is_empty()) {
        if password.len() > 4096 {
            return Err("密码长度超出限制".into());
        }
        return Ok(password);
    }
    let record = read_stored_sources()?
        .into_iter()
        .find(|item| item.source.id == source.id);
    match record.and_then(|item| item.encrypted_password) {
        Some(encrypted) => decrypt_password(&source.id, &encrypted),
        None => Ok(String::new()),
    }
}

#[tauri::command]
pub fn database_source_list() -> Result<Vec<DatabaseSource>, String> {
    Ok(read_stored_sources()?
        .into_iter()
        .map(|item| item.source)
        .collect())
}

#[tauri::command]
pub fn database_source_save(
    source: DatabaseSource,
    password: Option<String>,
) -> Result<(), String> {
    validate(&source)?;
    let mut items = read_stored_sources()?;
    if items.len() >= 500 && !items.iter().any(|item| item.source.id == source.id) {
        return Err("数据源数量已达 500 个上限".into());
    }
    let password = password.filter(|value| !value.is_empty());
    if password.as_ref().is_some_and(|value| value.len() > 4096) {
        return Err("密码长度超出限制".into());
    }
    let encrypted_password = match password {
        Some(value) => Some(encrypt_password(&source.id, &value)?),
        None => items
            .iter()
            .find(|item| item.source.id == source.id)
            .and_then(|item| item.encrypted_password.clone()),
    };
    if let Some(item) = items.iter_mut().find(|item| item.source.id == source.id) {
        *item = StoredDatabaseSource {
            source,
            encrypted_password,
        };
    } else {
        items.push(StoredDatabaseSource {
            source,
            encrypted_password,
        });
    }
    write_stored_sources(&items)
}

#[tauri::command]
pub fn database_source_delete(id: String, state: State<'_, DatabaseState>) -> Result<(), String> {
    if let Ok(mut connections) = state.connections.lock() {
        connections.remove(&id);
    }
    let mut items = read_stored_sources()?;
    items.retain(|item| item.source.id != id);
    write_stored_sources(&items)
}

#[tauri::command]
pub async fn database_source_test(
    source: DatabaseSource,
    password: Option<String>,
) -> Result<(), String> {
    let password = password_for(&source, password)?;
    let conn = tauri::async_runtime::spawn_blocking(move || open_connection(&source, &password))
        .await
        .map_err(|e| e.to_string())??;
    drop(conn);
    Ok(())
}

#[tauri::command]
pub async fn database_source_connect(
    source: DatabaseSource,
    password: Option<String>,
    state: State<'_, DatabaseState>,
) -> Result<(), String> {
    let source_id = source.id.clone();
    let source_info = source.clone();
    let password = password_for(&source, password)?;
    let conn = tauri::async_runtime::spawn_blocking(move || open_connection(&source, &password))
        .await
        .map_err(|e| e.to_string())??;
    let previous = state
        .connections
        .lock()
        .map_err(|_| "数据库连接状态不可用")?
        .insert(
            source_id,
            ConnectedSource {
                source: source_info,
                connection: Arc::new(Mutex::new(conn)),
                transaction_active: Arc::new(Mutex::new(false)),
            },
        );
    drop(previous);
    Ok(())
}

#[tauri::command]
pub fn database_source_disconnect(
    id: String,
    state: State<'_, DatabaseState>,
) -> Result<(), String> {
    state
        .connections
        .lock()
        .map_err(|_| "数据库连接状态不可用")?
        .remove(&id);
    Ok(())
}

#[tauri::command]
pub async fn database_table_list(
    id: String,
    state: State<'_, DatabaseState>,
) -> Result<Vec<DatabaseTable>, String> {
    let connected = state
        .connections
        .lock()
        .map_err(|_| "数据库连接状态不可用")?
        .get(&id)
        .map(|item| (item.source.clone(), item.connection.clone()))
        .ok_or("数据源尚未连接")?;
    tauri::async_runtime::spawn_blocking(move || {
        let (source, connection) = connected;
        let conn = connection.lock().map_err(|_| "数据库连接不可用")?;
        let mut result = Vec::new();
        for row in conn
            .tables("", "", "", "")
            .map_err(|e| format!("读取表目录失败：{e}"))?
        {
            let row: TablesRow = row.map_err(|e| format!("读取表目录失败：{e}"))?;
            let catalog = row
                .catalog
                .as_str()
                .map_err(|e| e.to_string())?
                .unwrap_or("");
            if !catalog.is_empty() && !catalog.eq_ignore_ascii_case(&source.database) {
                continue;
            }
            let name = row
                .table
                .as_str()
                .map_err(|e| e.to_string())?
                .unwrap_or("")
                .to_string();
            if name.is_empty() {
                continue;
            }
            let schema = row
                .schema
                .as_str()
                .map_err(|e| e.to_string())?
                .unwrap_or("")
                .to_string();
            let kind = row
                .table_type
                .as_str()
                .map_err(|e| e.to_string())?
                .unwrap_or("TABLE")
                .to_string();
            if matches!(
                kind.to_ascii_uppercase().as_str(),
                "TABLE" | "VIEW" | "BASE TABLE"
            ) {
                result.push(DatabaseTable { name, schema, kind });
                if result.len() >= 20_000 {
                    break;
                }
            }
        }
        result.sort_by(|a, b| {
            a.schema
                .to_lowercase()
                .cmp(&b.schema.to_lowercase())
                .then(a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn database_table_columns(
    id: String,
    schema: String,
    table: String,
    state: State<'_, DatabaseState>,
) -> Result<Vec<DatabaseColumn>, String> {
    let connected = state
        .connections
        .lock()
        .map_err(|_| "数据库连接状态不可用")?
        .get(&id)
        .map(|item| (item.source.clone(), item.connection.clone()))
        .ok_or("数据源尚未连接")?;
    tauri::async_runtime::spawn_blocking(move || {
        let (source, connection) = connected;
        let conn = connection.lock().map_err(|_| "数据库连接不可用")?;
        let mut result = Vec::new();
        for item in conn
            .columns("", &schema, &table, "")
            .map_err(|e| format!("读取字段结构失败：{e}"))?
        {
            let item: ColumnsRow = item.map_err(|e| format!("读取字段结构失败：{e}"))?;
            let catalog = item
                .catalog
                .as_str()
                .map_err(|e| e.to_string())?
                .unwrap_or("");
            let item_schema = item
                .schema
                .as_str()
                .map_err(|e| e.to_string())?
                .unwrap_or("");
            let item_table = item
                .table
                .as_str()
                .map_err(|e| e.to_string())?
                .unwrap_or("");
            if (!catalog.is_empty() && !catalog.eq_ignore_ascii_case(&source.database))
                || item_table != table
                || item_schema != schema
            {
                continue;
            }
            let name = item
                .column_name
                .as_str()
                .map_err(|e| e.to_string())?
                .unwrap_or("")
                .to_string();
            let data_type = item
                .type_name
                .as_str()
                .map_err(|e| e.to_string())?
                .unwrap_or("未知")
                .to_string();
            let default_value = item
                .column_default
                .as_str()
                .map_err(|e| e.to_string())?
                .filter(|value| !value.is_empty())
                .map(str::to_string);
            result.push(DatabaseColumn {
                name,
                data_type,
                size: item.column_size.as_opt().copied(),
                nullable: item.nullable != 0,
                default_value,
                position: item.ordinal_position,
            });
            if result.len() > 2048 {
                return Err("字段数量超出 2,048 列限制".into());
            }
        }
        result.sort_by_key(|column| column.position);
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn primary_key_names(rows: impl IntoIterator<Item = (i16, String)>) -> Vec<String> {
    let mut entries: Vec<(i16, String)> = rows
        .into_iter()
        .filter_map(|(sequence, name)| {
            let name = name.trim().to_string();
            if name.is_empty() {
                None
            } else {
                Some((sequence, name))
            }
        })
        .collect();
    entries.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let mut seen = std::collections::HashSet::new();
    entries
        .into_iter()
        .filter(|(_, name)| seen.insert(name.clone()))
        .map(|(_, name)| name)
        .collect()
}

#[tauri::command]
pub async fn database_table_primary_keys(
    id: String,
    schema: String,
    table: String,
    state: State<'_, DatabaseState>,
) -> Result<Vec<String>, String> {
    let connected = state
        .connections
        .lock()
        .map_err(|_| "数据库连接状态不可用")?
        .get(&id)
        .map(|item| (item.source.clone(), item.connection.clone()))
        .ok_or("数据源尚未连接")?;
    tauri::async_runtime::spawn_blocking(move || {
        let (source, connection) = connected;
        let conn = connection.lock().map_err(|_| "数据库连接不可用")?;
        let mut keys = Vec::new();
        for item in conn
            .primary_keys(
                None,
                if schema.is_empty() {
                    None
                } else {
                    Some(schema.as_str())
                },
                &table,
            )
            .map_err(|e| format!("读取主键信息失败：{}", redact_error(&e.to_string(), "")))?
        {
            let item: PrimaryKeysRow = item.map_err(|e| format!("读取主键信息失败：{e}"))?;
            let catalog = item
                .catalog
                .as_str()
                .map_err(|e| e.to_string())?
                .unwrap_or("");
            let item_schema = item
                .schema
                .as_str()
                .map_err(|e| e.to_string())?
                .unwrap_or("");
            let item_table = item
                .table
                .as_str()
                .map_err(|e| e.to_string())?
                .unwrap_or("");
            if (!catalog.is_empty() && !catalog.eq_ignore_ascii_case(&source.database))
                || item_table != table
                || item_schema != schema
            {
                continue;
            }
            let column = item
                .column
                .as_str()
                .map_err(|e| e.to_string())?
                .unwrap_or("")
                .to_string();
            keys.push((item.key_seq, column));
            if keys.len() > MAX_RESULT_COLUMNS {
                return Err("主键列数量超出 2,048 列限制".into());
            }
        }
        Ok(primary_key_names(keys))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn quote_identifier(kind: &str, value: &str) -> String {
    if kind == "mysql" || kind == "tidb" {
        format!("`{}`", value.replace('`', "``"))
    } else if kind == "sqlserver" {
        format!("[{}]", value.replace(']', "]]"))
    } else {
        format!("\"{}\"", value.replace('"', "\"\""))
    }
}

fn qualified_table(kind: &str, schema: &str, table: &str) -> String {
    if schema.is_empty() {
        quote_identifier(kind, table)
    } else {
        format!(
            "{}.{}",
            quote_identifier(kind, schema),
            quote_identifier(kind, table)
        )
    }
}

fn build_update_sql(
    kind: &str,
    schema: &str,
    table: &str,
    key_columns: &[String],
    set_column: &str,
    set_null: bool,
) -> String {
    let table_name = qualified_table(kind, schema, table);
    let set_clause = if set_null {
        format!("{} = NULL", quote_identifier(kind, set_column))
    } else {
        format!("{} = ?", quote_identifier(kind, set_column))
    };
    let where_clause = key_columns
        .iter()
        .map(|column| format!("{} = ?", quote_identifier(kind, column)))
        .collect::<Vec<_>>()
        .join(" AND ");
    format!("UPDATE {table_name} SET {set_clause} WHERE {where_clause}")
}

fn build_delete_sql(kind: &str, schema: &str, table: &str, key_columns: &[String]) -> String {
    let table_name = qualified_table(kind, schema, table);
    let where_clause = key_columns
        .iter()
        .map(|column| format!("{} = ?", quote_identifier(kind, column)))
        .collect::<Vec<_>>()
        .join(" AND ");
    format!("DELETE FROM {table_name} WHERE {where_clause}")
}

#[tauri::command]
pub async fn database_update_row(
    id: String,
    schema: String,
    table: String,
    key_columns: Vec<String>,
    key_values: Vec<String>,
    set_column: String,
    set_value: Option<String>,
    state: State<'_, DatabaseState>,
) -> Result<Option<u32>, String> {
    if table.trim().is_empty()
        || set_column.trim().is_empty()
        || key_columns.is_empty()
        || key_columns.len() != key_values.len()
        || key_columns.len() > 64
    {
        return Err("更新参数无效：需要表名、主键列/值与要设置的列".into());
    }
    if set_value
        .as_ref()
        .is_some_and(|value| value.len() > MAX_QUERY_BYTES)
        || key_values.iter().any(|value| value.len() > MAX_QUERY_BYTES)
        || key_columns
            .iter()
            .chain(std::iter::once(&set_column))
            .any(|column| column.len() > 256 || column.chars().any(char::is_control))
        || table.chars().any(char::is_control)
        || schema.chars().any(char::is_control)
    {
        return Err("更新参数超出限制或包含无效字符".into());
    }
    let connected = state
        .connections
        .lock()
        .map_err(|_| "数据库连接状态不可用")?
        .get(&id)
        .map(|item| (item.source.clone(), item.connection.clone()))
        .ok_or("数据源尚未连接")?;
    tauri::async_runtime::spawn_blocking(move || {
        let (source, connection) = connected;
        let conn = connection.lock().map_err(|_| "数据库连接不可用")?;
        let sql = build_update_sql(
            &source.kind,
            &schema,
            &table,
            &key_columns,
            &set_column,
            set_value.is_none(),
        );
        let mut prepared = conn
            .prepare(&sql)
            .map_err(|e| format!("准备更新失败：{}", redact_error(&e.to_string(), "")))?;
        let mut values: Vec<&str> = Vec::with_capacity(1 + key_values.len());
        if let Some(ref value) = set_value {
            values.push(value.as_str());
        }
        values.extend(key_values.iter().map(String::as_str));
        let params: Vec<_> = values.iter().map(|value| value.into_parameter()).collect();
        prepared
            .execute(params.as_slice())
            .map_err(|e| format!("更新失败：{}", redact_error(&e.to_string(), "")))?;
        let affected = prepared
            .row_count()
            .map_err(|e| format!("读取更新结果失败：{}", redact_error(&e.to_string(), "")))?;
        Ok(affected.map(|count| count as u32))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn database_delete_row(
    id: String,
    schema: String,
    table: String,
    key_columns: Vec<String>,
    key_values: Vec<String>,
    state: State<'_, DatabaseState>,
) -> Result<Option<u32>, String> {
    if table.trim().is_empty()
        || key_columns.is_empty()
        || key_columns.len() != key_values.len()
        || key_columns.len() > 64
    {
        return Err("删除参数无效：需要表名与主键列/值".into());
    }
    if key_values.iter().any(|value| value.len() > MAX_QUERY_BYTES)
        || key_columns
            .iter()
            .any(|column| column.len() > 256 || column.chars().any(char::is_control))
        || table.chars().any(char::is_control)
        || schema.chars().any(char::is_control)
    {
        return Err("删除参数超出限制或包含无效字符".into());
    }
    let connected = state
        .connections
        .lock()
        .map_err(|_| "数据库连接状态不可用")?
        .get(&id)
        .map(|item| (item.source.clone(), item.connection.clone()))
        .ok_or("数据源尚未连接")?;
    tauri::async_runtime::spawn_blocking(move || {
        let (source, connection) = connected;
        let conn = connection.lock().map_err(|_| "数据库连接不可用")?;
        let sql = build_delete_sql(&source.kind, &schema, &table, &key_columns);
        let mut prepared = conn
            .prepare(&sql)
            .map_err(|e| format!("准备删除失败：{}", redact_error(&e.to_string(), "")))?;
        let values: Vec<&str> = key_values.iter().map(String::as_str).collect();
        let params: Vec<_> = values.iter().map(|value| value.into_parameter()).collect();
        prepared
            .execute(params.as_slice())
            .map_err(|e| format!("删除失败：{}", redact_error(&e.to_string(), "")))?;
        let affected = prepared
            .row_count()
            .map_err(|e| format!("读取删除结果失败：{}", redact_error(&e.to_string(), "")))?;
        Ok(affected.map(|count| count as u32))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseRowEdit {
    pub key_columns: Vec<String>,
    pub key_values: Vec<String>,
    pub set_column: String,
    pub set_value: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseTablePage {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Option<String>>>,
    pub has_more: bool,
}

const MAX_IMPORT_ROWS: usize = 5_000;
const MAX_IMPORT_CELLS: usize = 200_000;
const MAX_IMPORT_BYTES: usize = 16 * 1024 * 1024;
const MAX_TABLE_PAGE_LIMIT: u32 = 1_000;
const MAX_TABLE_PAGE_OFFSET: u32 = 100_000_000;

fn identifier_problem(value: &str) -> bool {
    value.trim().is_empty() || value.len() > 256 || value.chars().any(char::is_control)
}

fn validate_table_target(schema: &str, table: &str) -> Result<(), String> {
    if table.trim().is_empty() || table.len() > 256 || table.chars().any(char::is_control) {
        return Err("表名不能为空或格式无效".into());
    }
    if schema.len() > 256 || schema.chars().any(char::is_control) {
        return Err("模式名格式无效".into());
    }
    Ok(())
}

fn connected_source(
    state: &DatabaseState,
    id: &str,
) -> Result<(DatabaseSource, SharedConnection), String> {
    state
        .connections
        .lock()
        .map_err(|_| "数据库连接状态不可用")?
        .get(id)
        .map(|item| (item.source.clone(), item.connection.clone()))
        .ok_or_else(|| "数据源尚未连接".into())
}

fn connected_source_with_transaction(
    state: &DatabaseState,
    id: &str,
) -> Result<(DatabaseSource, SharedConnection, Arc<Mutex<bool>>), String> {
    state
        .connections
        .lock()
        .map_err(|_| "数据库连接状态不可用")?
        .get(id)
        .map(|item| {
            (
                item.source.clone(),
                item.connection.clone(),
                item.transaction_active.clone(),
            )
        })
        .ok_or_else(|| "数据源尚未连接".into())
}

/// 自带事务的写入：未开启手动事务时用 autocommit=false/commit 包裹，失败回滚；
/// 用户手动事务进行中时并入该事务，由用户决定提交或回滚。
fn run_in_connection_transaction<T>(
    conn: &Connection<'_>,
    active: &Mutex<bool>,
    work: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let mut active = active.lock().map_err(|_| "事务状态不可用")?;
    if *active {
        return work();
    }
    conn.set_autocommit(false)
        .map_err(|e| format!("开始事务失败：{}", redact_error(&e.to_string(), "")))?;
    match work() {
        Ok(value) => {
            if let Err(e) = conn.commit() {
                let _ = conn.rollback();
                let _ = conn.set_autocommit(true);
                return Err(format!(
                    "提交事务失败，更改已回滚：{}",
                    redact_error(&e.to_string(), "")
                ));
            }
            if let Err(e) = conn.set_autocommit(true) {
                return Err(format!(
                    "事务已提交，但恢复自动提交失败，请重新连接：{}",
                    redact_error(&e.to_string(), "")
                ));
            }
            Ok(value)
        }
        Err(error) => {
            let rolled_back = conn.rollback().is_ok();
            let _ = conn.set_autocommit(true);
            if rolled_back {
                Err(format!("{error}；本次更改已全部回滚"))
            } else {
                Err(format!("{error}；回滚失败，请重新连接后检查数据"))
            }
        }
    }
}

fn validate_row_edits(edits: &[DatabaseRowEdit]) -> Result<(), String> {
    if edits.len() > MAX_IMPORT_ROWS {
        return Err(format!("单次最多保存 {MAX_IMPORT_ROWS} 项更改"));
    }
    for (index, edit) in edits.iter().enumerate() {
        if edit.key_columns.is_empty()
            || edit.key_columns.len() != edit.key_values.len()
            || edit.key_columns.len() > 64
        {
            return Err(format!(
                "第 {} 项更新无效：需要主键列/值与要设置的列",
                index + 1
            ));
        }
        if identifier_problem(&edit.set_column)
            || edit
                .key_columns
                .iter()
                .any(|column| identifier_problem(column))
        {
            return Err(format!("第 {} 项更新的列名无效", index + 1));
        }
        if edit
            .set_value
            .as_ref()
            .is_some_and(|value| value.len() > MAX_QUERY_BYTES)
            || edit
                .key_values
                .iter()
                .any(|value| value.len() > MAX_QUERY_BYTES)
        {
            return Err(format!("第 {} 项更新的值超出 1 MB 限制", index + 1));
        }
    }
    Ok(())
}

fn execute_row_edit(
    conn: &Connection<'_>,
    kind: &str,
    schema: &str,
    table: &str,
    edit: &DatabaseRowEdit,
    index: usize,
) -> Result<(), String> {
    let sql = build_update_sql(
        kind,
        schema,
        table,
        &edit.key_columns,
        &edit.set_column,
        edit.set_value.is_none(),
    );
    let mut prepared = conn.prepare(&sql).map_err(|e| {
        format!(
            "第 {} 项准备更新失败：{}",
            index + 1,
            redact_error(&e.to_string(), "")
        )
    })?;
    let mut values: Vec<&str> = Vec::with_capacity(1 + edit.key_values.len());
    if let Some(ref value) = edit.set_value {
        values.push(value.as_str());
    }
    values.extend(edit.key_values.iter().map(String::as_str));
    let params: Vec<_> = values.iter().map(|value| value.into_parameter()).collect();
    prepared.execute(params.as_slice()).map_err(|e| {
        format!(
            "第 {} 项更新失败：{}",
            index + 1,
            redact_error(&e.to_string(), "")
        )
    })?;
    let affected = prepared.row_count().map_err(|e| {
        format!(
            "第 {} 项读取更新结果失败：{}",
            index + 1,
            redact_error(&e.to_string(), "")
        )
    })?;
    if affected == Some(0) {
        return Err(format!(
            "第 {} 项未匹配主键（该行可能已被修改或删除）",
            index + 1
        ));
    }
    Ok(())
}

fn build_insert_sql(
    kind: &str,
    schema: &str,
    table: &str,
    columns: &[String],
    values: &[Option<&str>],
) -> String {
    let names = columns
        .iter()
        .map(|column| quote_identifier(kind, column))
        .collect::<Vec<_>>()
        .join(", ");
    // NULL 以字面量编码，非 NULL 值全部走参数占位符，不把用户数据拼接进 SQL。
    let placeholders = values
        .iter()
        .map(|value| if value.is_some() { "?" } else { "NULL" })
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        "INSERT INTO {} ({names}) VALUES ({placeholders})",
        qualified_table(kind, schema, table)
    )
}

fn validate_insert_rows(columns: &[String], rows: &[Vec<Option<String>>]) -> Result<(), String> {
    if columns.is_empty() || columns.len() > MAX_RESULT_COLUMNS {
        return Err("插入列无效：需要至少一个列且不超过 2,048 列".into());
    }
    let mut seen = HashSet::new();
    for column in columns {
        if identifier_problem(column) {
            return Err(format!("列名「{column}」无效"));
        }
        if !seen.insert(column.as_str()) {
            return Err(format!("插入列「{column}」重复"));
        }
    }
    if rows.is_empty() {
        return Err("没有要写入的数据行".into());
    }
    if rows.len() > MAX_IMPORT_ROWS {
        return Err(format!("单次最多写入 {MAX_IMPORT_ROWS} 行"));
    }
    let mut cells = 0usize;
    let mut bytes = 0usize;
    for (index, row) in rows.iter().enumerate() {
        if row.len() != columns.len() {
            return Err(format!("第 {} 行的值数量与列数量不一致", index + 1));
        }
        for value in row {
            cells += 1;
            if cells > MAX_IMPORT_CELLS {
                return Err(format!("单次最多写入 {MAX_IMPORT_CELLS} 个单元格"));
            }
            if let Some(text) = value {
                if text.len() > MAX_QUERY_BYTES {
                    return Err(format!("第 {} 行存在超过 1 MB 的字段值", index + 1));
                }
                bytes += text.len();
                if bytes > MAX_IMPORT_BYTES {
                    return Err("单次写入的数据量超过 16 MiB 上限".into());
                }
            }
        }
    }
    Ok(())
}

fn execute_insert_rows(
    conn: &Connection<'_>,
    kind: &str,
    schema: &str,
    table: &str,
    columns: &[String],
    rows: &[Vec<Option<String>>],
) -> Result<u32, String> {
    for (index, row) in rows.iter().enumerate() {
        let cells: Vec<Option<&str>> = row.iter().map(|value| value.as_deref()).collect();
        let sql = build_insert_sql(kind, schema, table, columns, &cells);
        let mut prepared = conn.prepare(&sql).map_err(|e| {
            format!(
                "第 {} 行准备插入失败：{}",
                index + 1,
                redact_error(&e.to_string(), "")
            )
        })?;
        let values: Vec<&str> = cells.iter().filter_map(|value| *value).collect();
        let params: Vec<_> = values.iter().map(|value| value.into_parameter()).collect();
        prepared.execute(params.as_slice()).map_err(|e| {
            format!(
                "第 {} 行写入失败：{}",
                index + 1,
                redact_error(&e.to_string(), "")
            )
        })?;
    }
    Ok(rows.len() as u32)
}

#[tauri::command]
pub async fn database_apply_row_edits(
    id: String,
    schema: String,
    table: String,
    edits: Vec<DatabaseRowEdit>,
    state: State<'_, DatabaseState>,
) -> Result<u32, String> {
    validate_table_target(&schema, &table)?;
    validate_row_edits(&edits)?;
    if edits.is_empty() {
        return Ok(0);
    }
    let (source, connection, active) = connected_source_with_transaction(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let conn = connection.lock().map_err(|_| "数据库连接不可用")?;
        run_in_connection_transaction(&conn, &active, || {
            for (index, edit) in edits.iter().enumerate() {
                execute_row_edit(&conn, &source.kind, &schema, &table, edit, index)?;
            }
            Ok(edits.len() as u32)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn database_insert_rows(
    id: String,
    schema: String,
    table: String,
    columns: Vec<String>,
    rows: Vec<Vec<Option<String>>>,
    state: State<'_, DatabaseState>,
) -> Result<u32, String> {
    validate_table_target(&schema, &table)?;
    validate_insert_rows(&columns, &rows)?;
    let (source, connection, active) = connected_source_with_transaction(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let conn = connection.lock().map_err(|_| "数据库连接不可用")?;
        run_in_connection_transaction(&conn, &active, || {
            execute_insert_rows(&conn, &source.kind, &schema, &table, &columns, &rows)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn build_table_page_sql(
    kind: &str,
    schema: &str,
    table: &str,
    limit: u32,
    offset: u32,
) -> Result<String, String> {
    let target = qualified_table(kind, schema, table);
    // 多取一行只用于判断是否还有下一页，返回前会被截掉。
    let fetch = limit.saturating_add(1);
    Ok(match kind {
        "sqlserver" => format!(
            "SELECT * FROM {target} ORDER BY (SELECT NULL) OFFSET {offset} ROWS FETCH NEXT {fetch} ROWS ONLY"
        ),
        "oracle" => format!(
            "SELECT * FROM {target} OFFSET {offset} ROWS FETCH NEXT {fetch} ROWS ONLY"
        ),
        "mysql" | "tidb" | "postgresql" | "kingbase" | "dameng" => {
            format!("SELECT * FROM {target} LIMIT {fetch} OFFSET {offset}")
        }
        _ => return Err("不支持的数据源类型".into()),
    })
}

fn table_page_rows(
    conn: &Connection<'_>,
    sql: &str,
    limit: u32,
) -> Result<DatabaseTablePage, String> {
    let mut cursor = conn
        .execute(sql, (), Some(30))
        .map_err(|e| format!("读取表数据失败：{}", redact_error(&e.to_string(), "")))?
        .ok_or("读取表数据失败：语句没有返回结果集")?;
    let columns = cursor
        .column_names()
        .map_err(|e| format!("读取表字段失败：{}", redact_error(&e.to_string(), "")))?
        .take(MAX_RESULT_COLUMNS + 1)
        .map(|item| item.map(|s| s.to_string()).map_err(|e| e.to_string()))
        .collect::<Result<Vec<_>, _>>()?;
    if columns.len() > MAX_RESULT_COLUMNS {
        return Err("表列数超出 2,048 列限制".into());
    }
    let mut result_bytes = 64usize;
    for name in &columns {
        add_result_bytes(&mut result_bytes, json_string_bytes(name) + 8)?;
    }
    let mut buffer = Vec::<u8>::with_capacity(256);
    let mut rows = Vec::new();
    let mut has_more = false;
    while let Some(mut row) = cursor
        .next_row()
        .map_err(|e| format!("读取表数据失败：{}", redact_error(&e.to_string(), "")))?
    {
        if rows.len() >= limit as usize {
            has_more = true;
            break;
        }
        let mut values = Vec::with_capacity(columns.len());
        add_result_bytes(&mut result_bytes, 2 + if rows.is_empty() { 0 } else { 1 })?;
        for column in 1..=columns.len() as u16 {
            let present = row
                .get_text(column, &mut buffer)
                .map_err(|e| format!("读取字段失败：{}", redact_error(&e.to_string(), "")))?;
            if present {
                let text = String::from_utf8_lossy(&buffer)
                    .trim_end_matches('\0')
                    .to_string();
                add_result_bytes(
                    &mut result_bytes,
                    json_string_bytes(&text) + if column > 1 { 1 } else { 0 },
                )?;
                values.push(Some(text));
            } else {
                add_result_bytes(&mut result_bytes, 4 + if column > 1 { 1 } else { 0 })?;
                values.push(None);
            }
            buffer.clear();
        }
        rows.push(values);
    }
    Ok(DatabaseTablePage {
        columns,
        rows,
        has_more,
    })
}

#[tauri::command]
pub async fn database_table_page(
    id: String,
    schema: String,
    table: String,
    limit: Option<u32>,
    offset: Option<u32>,
    state: State<'_, DatabaseState>,
) -> Result<DatabaseTablePage, String> {
    validate_table_target(&schema, &table)?;
    let limit = limit.unwrap_or(100);
    let offset = offset.unwrap_or(0);
    if limit == 0 || limit > MAX_TABLE_PAGE_LIMIT {
        return Err(format!("每页行数必须是 1–{MAX_TABLE_PAGE_LIMIT} 的整数"));
    }
    if offset > MAX_TABLE_PAGE_OFFSET {
        return Err("分页偏移超出上限".into());
    }
    let (source, connection) = connected_source(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let conn = connection.lock().map_err(|_| "数据库连接不可用")?;
        let sql = build_table_page_sql(&source.kind, &schema, &table, limit, offset)?;
        table_page_rows(&conn, &sql, limit)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn database_query(
    id: String,
    sql: String,
    state: State<'_, DatabaseState>,
) -> Result<DatabaseQueryResult, String> {
    if sql.trim().is_empty() || sql.len() > MAX_QUERY_BYTES {
        return Err("SQL 为空或超出 1 MB 限制".into());
    }
    let connection = state
        .connections
        .lock()
        .map_err(|_| "数据库连接状态不可用")?
        .get(&id)
        .map(|item| item.connection.clone())
        .ok_or("数据源尚未连接")?;
    tauri::async_runtime::spawn_blocking(move || {
        let conn = connection.lock().map_err(|_| "数据库连接不可用")?;
        let mut current = conn
            .execute(&sql, (), Some(30))
            .map_err(|e| format!("SQL 执行失败：{}", redact_error(&e.to_string(), "")))?;
        let mut result_bytes = 64usize; // Conservative allowance for the JSON envelope and delimiters.
        let mut total_rows = 0usize;
        let mut total_columns = 0usize;
        let mut buffer = Vec::<u8>::with_capacity(256);
        let mut sets = Vec::<DatabaseResultSet>::new();
        while let Some(mut cursor) = current {
            let columns = cursor
                .column_names()
                .map_err(|e| e.to_string())?
                .take(MAX_RESULT_COLUMNS + 1)
                .map(|item| item.map(|s| s.to_string()).map_err(|e| e.to_string()))
                .collect::<Result<Vec<_>, _>>()?;
            total_columns += columns.len();
            if columns.len() > MAX_RESULT_COLUMNS || total_columns > MAX_RESULT_COLUMNS {
                return Err("查询结果列数超出 2,048 列限制".into());
            }
            for (index, name) in columns.iter().enumerate() {
                add_result_bytes(
                    &mut result_bytes,
                    json_string_bytes(name) + if index > 0 { 1 } else { 0 } + 8,
                )?;
            }
            let mut rows = Vec::new();
            let mut truncated = false;
            while let Some(mut row) = cursor.next_row().map_err(|e| e.to_string())? {
                if total_rows >= MAX_RESULT_ROWS {
                    truncated = true;
                    break;
                }
                let mut values = Vec::with_capacity(columns.len());
                add_result_bytes(&mut result_bytes, 2 + if rows.is_empty() { 0 } else { 1 })?; // Row brackets and separator.
                for column in 1..=columns.len() as u16 {
                    let present = row
                        .get_text(column, &mut buffer)
                        .map_err(|e| e.to_string())?;
                    if present {
                        let text = String::from_utf8_lossy(&buffer)
                            .trim_end_matches('\0')
                            .to_string();
                        add_result_bytes(
                            &mut result_bytes,
                            json_string_bytes(&text) + if column > 1 { 1 } else { 0 },
                        )?;
                        values.push(Some(text));
                    } else {
                        add_result_bytes(&mut result_bytes, 4 + if column > 1 { 1 } else { 0 })?;
                        values.push(None);
                    }
                    buffer.clear();
                }
                rows.push(values);
                total_rows += 1;
            }
            let next = if truncated {
                None
            } else {
                cursor.more_results().map_err(|e| {
                    format!("读取后续结果集失败：{}", redact_error(&e.to_string(), ""))
                })?
            };
            sets.push(DatabaseResultSet {
                columns,
                rows,
                truncated,
            });
            current = next;
        }
        let mut iter = sets.into_iter();
        let first = iter.next().unwrap_or(DatabaseResultSet {
            columns: Vec::new(),
            rows: Vec::new(),
            truncated: false,
        });
        Ok(DatabaseQueryResult {
            columns: first.columns,
            rows: first.rows,
            truncated: first.truncated,
            extra_result_sets: iter.collect(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn transaction_connection(
    state: &DatabaseState,
    id: &str,
) -> Result<(SharedConnection, Arc<Mutex<bool>>), String> {
    state
        .connections
        .lock()
        .map_err(|_| "数据库连接状态不可用")?
        .get(id)
        .map(|item| (item.connection.clone(), item.transaction_active.clone()))
        .ok_or_else(|| "数据源尚未连接".into())
}

#[tauri::command]
pub async fn database_transaction_begin(
    id: String,
    state: State<'_, DatabaseState>,
) -> Result<(), String> {
    let (connection, active) = transaction_connection(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let conn = connection.lock().map_err(|_| "数据库连接不可用")?;
        let mut active = active.lock().map_err(|_| "事务状态不可用")?;
        let next = transaction_transition(*active, TransactionAction::Begin)?;
        conn.set_autocommit(false)
            .map_err(|e| format!("开始事务失败：{}", redact_error(&e.to_string(), "")))?;
        *active = next;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn database_transaction_commit(
    id: String,
    state: State<'_, DatabaseState>,
) -> Result<(), String> {
    let (connection, active) = transaction_connection(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let conn = connection.lock().map_err(|_| "数据库连接不可用")?;
        let mut active = active.lock().map_err(|_| "事务状态不可用")?;
        let next = transaction_transition(*active, TransactionAction::Commit)?;
        conn.commit()
            .map_err(|e| format!("提交事务失败：{}", redact_error(&e.to_string(), "")))?;
        if let Err(e) = conn.set_autocommit(true) {
            *active = next;
            return Err(format!(
                "事务已提交，但恢复自动提交失败：{}",
                redact_error(&e.to_string(), "")
            ));
        }
        *active = next;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn database_transaction_rollback(
    id: String,
    state: State<'_, DatabaseState>,
) -> Result<(), String> {
    let (connection, active) = transaction_connection(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let conn = connection.lock().map_err(|_| "数据库连接不可用")?;
        let mut active = active.lock().map_err(|_| "事务状态不可用")?;
        let next = transaction_transition(*active, TransactionAction::Rollback)?;
        conn.rollback()
            .map_err(|e| format!("回滚事务失败：{}", redact_error(&e.to_string(), "")))?;
        if let Err(e) = conn.set_autocommit(true) {
            *active = next;
            return Err(format!(
                "事务已回滚，但恢复自动提交失败：{}",
                redact_error(&e.to_string(), "")
            ));
        }
        *active = next;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn driver_names_are_sorted_exact_deduplicated_and_empty_removed() {
        let names = normalize_driver_names(
            ["Z Driver", "", "  ", "A Driver", "Z Driver", " A Driver "].map(String::from),
        );
        assert_eq!(names, [" A Driver ", "A Driver", "Z Driver"]);
        assert!(normalize_driver_names(Vec::<String>::new()).is_empty());
    }

    #[test]
    fn driver_inventory_contract_exposes_names_and_process_bits_only() {
        let value = serde_json::to_value(DatabaseDriverInventory {
            process_bits: usize::BITS,
            driver_names: vec!["Example ODBC".into()],
            drivers: vec![DatabaseDriverInfo {
                name: "Example ODBC".into(),
                odbc_version: Some("03.80".into()),
                driver_version: None,
                api_level: None,
                sql_level: None,
            }],
        })
        .unwrap();
        assert_eq!(
            value,
            serde_json::json!({
                "processBits": usize::BITS,
                "driverNames": ["Example ODBC"],
                "drivers": [{
                    "name": "Example ODBC",
                    "odbcVersion": "03.80",
                    "driverVersion": null,
                    "apiLevel": null,
                    "sqlLevel": null
                }]
            })
        );
    }

    #[test]
    fn driver_diagnostics_expose_only_whitelisted_sanitized_attributes() {
        let mut attributes = HashMap::new();
        attributes.insert("driverodbcver".to_string(), " 03.80 ".to_string());
        attributes.insert("DriverVer".to_string(), "8.0.32".to_string());
        attributes.insert("SQLLevel".to_string(), "bad\nvalue".to_string());
        attributes.insert("InstallDir".to_string(), "C:\\secret\\driver".to_string());
        let infos = normalize_driver_infos(vec![DriverInfo {
            description: "Example ODBC".into(),
            attributes,
        }]);
        assert_eq!(infos.len(), 1);
        assert_eq!(infos[0].odbc_version.as_deref(), Some("03.80"));
        assert_eq!(infos[0].driver_version.as_deref(), Some("8.0.32"));
        assert_eq!(infos[0].api_level, None);
        assert_eq!(infos[0].sql_level, None);
        let serialized = serde_json::to_string(&infos).unwrap();
        assert!(!serialized.contains("InstallDir"));
        assert!(!serialized.contains("secret"));
        let mut long = HashMap::new();
        long.insert("DriverVer".to_string(), "x".repeat(65));
        assert_eq!(driver_attribute(&long, "DriverVer"), None);
    }

    #[test]
    #[ignore = "requires a working local ODBC driver manager; explicitly run for host evidence"]
    fn driver_inventory_reads_local_driver_manager() {
        let inventory = driver_inventory().expect("ODBC driver manager enumeration");
        assert_eq!(inventory.process_bits, usize::BITS);
        assert_eq!(
            inventory.driver_names,
            normalize_driver_names(inventory.driver_names.clone())
        );
        println!(
            "ODBC inventory: {}-bit, {} visible drivers",
            inventory.process_bits,
            inventory.driver_names.len()
        );
    }

    fn source(kind: &str) -> DatabaseSource {
        DatabaseSource {
            id: "db-test".into(),
            name: "测试连接".into(),
            kind: kind.into(),
            host: "127.0.0.1".into(),
            port: 3306,
            user: "tester".into(),
            database: "sample".into(),
            driver: String::new(),
        }
    }

    #[test]
    fn database_kind_allowlist_matches_product_choices() {
        for kind in ALLOWED_KINDS {
            assert!(validate(&source(kind)).is_ok(), "{kind}");
        }
        assert!(validate(&source("sqlite")).is_err());
        assert!(validate(&source("mongodb")).is_err());
    }

    #[test]
    fn database_query_result_bytes_are_bounded() {
        let mut total = 0;
        assert!(add_result_bytes(&mut total, MAX_RESULT_BYTES).is_ok());
        assert_eq!(total, MAX_RESULT_BYTES);
        assert!(add_result_bytes(&mut total, 1).is_err());
        assert_eq!(total, MAX_RESULT_BYTES);
    }

    #[test]
    fn database_query_json_size_counts_utf8_and_escaped_controls() {
        assert_eq!(json_string_bytes("中"), 5);
        assert_eq!(json_string_bytes("\"\\\n"), 8);
        assert_eq!(json_string_bytes("\u{01}"), 8);
    }

    #[test]
    fn database_query_result_column_limit_is_2048() {
        assert_eq!(MAX_RESULT_COLUMNS, 2_048);
    }

    #[test]
    fn odbc_connection_string_escapes_password_and_uses_selected_driver() {
        let mut config = source("mysql");
        config.driver = "Custom Unicode Driver".into();
        let text = connection_string(&config, "p}w;d").unwrap();
        assert!(text.starts_with("DRIVER={Custom Unicode Driver};"));
        assert!(text.contains("PWD={p}}w;d};"));
        assert!(!text.contains("p}w;d"));
    }

    #[test]
    fn driver_defaults_match_seven_database_types() {
        assert_eq!(default_driver("mysql"), default_driver("tidb"));
        for kind in ["oracle", "sqlserver", "postgresql", "dameng", "kingbase"] {
            assert!(!default_driver(kind).is_empty(), "{kind}");
        }
    }

    #[test]
    fn transaction_transitions_allow_only_valid_begin_commit_rollback() {
        assert_eq!(
            transaction_transition(false, TransactionAction::Begin),
            Ok(true)
        );
        assert!(transaction_transition(true, TransactionAction::Begin).is_err());
        assert_eq!(
            transaction_transition(true, TransactionAction::Commit),
            Ok(false)
        );
        assert_eq!(
            transaction_transition(true, TransactionAction::Rollback),
            Ok(false)
        );
        assert!(transaction_transition(false, TransactionAction::Commit).is_err());
        assert!(transaction_transition(false, TransactionAction::Rollback).is_err());
    }

    #[test]
    fn query_result_serialization_separates_extra_result_sets() {
        let result = DatabaseQueryResult {
            columns: vec!["id".into()],
            rows: vec![vec![Some("1".into())]],
            truncated: true,
            extra_result_sets: vec![DatabaseResultSet {
                columns: vec!["total".into()],
                rows: vec![vec![Some("2".into())], vec![None]],
                truncated: false,
            }],
        };
        let value = serde_json::to_value(result).unwrap();
        assert_eq!(value["columns"], serde_json::json!(["id"]));
        assert_eq!(value["truncated"], serde_json::json!(true));
        assert_eq!(
            value["extraResultSets"][0]["columns"],
            serde_json::json!(["total"])
        );
        assert_eq!(
            value["extraResultSets"][0]["rows"],
            serde_json::json!([["2"], [null]])
        );
        assert_eq!(
            value["extraResultSets"][0]["truncated"],
            serde_json::json!(false)
        );
        let single = DatabaseQueryResult {
            columns: Vec::new(),
            rows: Vec::new(),
            truncated: false,
            extra_result_sets: Vec::new(),
        };
        let value = serde_json::to_value(single).unwrap();
        assert!(value.get("extraResultSets").is_none());
    }

    #[test]
    fn primary_key_names_sort_by_sequence_deduplicate_and_skip_blank() {
        let names = primary_key_names([
            (2, "b".to_string()),
            (1, "a".to_string()),
            (1, "a".to_string()),
            (3, " ".to_string()),
            (2, "c".to_string()),
        ]);
        assert_eq!(names, ["a", "b", "c"]);
        assert!(primary_key_names(Vec::<(i16, String)>::new()).is_empty());
    }

    #[test]
    fn update_sql_quotes_identifiers_and_binds_every_value() {
        assert_eq!(
            build_update_sql(
                "mysql",
                "app",
                "projects",
                &["id".into(), "tenant".into()],
                "name",
                false
            ),
            "UPDATE `app`.`projects` SET `name` = ? WHERE `id` = ? AND `tenant` = ?"
        );
        assert_eq!(
            build_update_sql("sqlserver", "", "proj]ects", &["id".into()], "na]me", false),
            "UPDATE [proj]]ects] SET [na]]me] = ? WHERE [id] = ?"
        );
        assert_eq!(
            build_update_sql(
                "postgresql",
                "public",
                "projects",
                &["id".into()],
                "name",
                false
            ),
            "UPDATE \"public\".\"projects\" SET \"name\" = ? WHERE \"id\" = ?"
        );
        assert_eq!(
            build_update_sql("oracle", "", "t", &["a\"b".into()], "c", false),
            "UPDATE \"t\" SET \"c\" = ? WHERE \"a\"\"b\" = ?"
        );
        assert_eq!(
            build_update_sql("mysql", "app", "projects", &["id".into()], "note", true),
            "UPDATE `app`.`projects` SET `note` = NULL WHERE `id` = ?"
        );
    }

    #[test]
    fn delete_sql_quotes_identifiers_and_requires_every_key_placeholder() {
        assert_eq!(
            build_delete_sql("mysql", "app", "projects", &["id".into(), "tenant".into()]),
            "DELETE FROM `app`.`projects` WHERE `id` = ? AND `tenant` = ?"
        );
        assert_eq!(
            build_delete_sql("sqlserver", "", "proj]ects", &["id".into()]),
            "DELETE FROM [proj]]ects] WHERE [id] = ?"
        );
        assert_eq!(
            build_delete_sql("oracle", "hr", "emp", &["a\"b".into()]),
            "DELETE FROM \"hr\".\"emp\" WHERE \"a\"\"b\" = ?"
        );
    }

    #[test]
    fn insert_sql_quotes_identifiers_and_uses_null_literal_for_missing_values() {
        let columns = vec!["id".to_string(), "name".to_string(), "note".to_string()];
        assert_eq!(
            build_insert_sql(
                "mysql",
                "app",
                "projects",
                &columns,
                &[Some("1"), Some("a"), None]
            ),
            "INSERT INTO `app`.`projects` (`id`, `name`, `note`) VALUES (?, ?, NULL)"
        );
        assert_eq!(
            build_insert_sql("sqlserver", "", "t]x", &["a]b".into()], &[Some("v")]),
            "INSERT INTO [t]]x] ([a]]b]) VALUES (?)"
        );
        assert_eq!(
            build_insert_sql("postgresql", "public", "t", &["a".into()], &[None]),
            "INSERT INTO \"public\".\"t\" (\"a\") VALUES (NULL)"
        );
    }

    #[test]
    fn insert_validation_rejects_mismatched_rows_and_duplicate_columns() {
        let columns = vec!["id".to_string(), "name".to_string()];
        assert!(validate_insert_rows(&columns, &[vec![Some("1".into())]]).is_err());
        assert!(
            validate_insert_rows(&columns, &[vec![Some("1".into()), Some("x".into())]]).is_ok()
        );
        assert!(validate_insert_rows(&["id".into(), "id".into()], &[vec![None, None]]).is_err());
        assert!(validate_insert_rows(&[], &[vec![]]).is_err());
        assert!(validate_insert_rows(&columns, &[]).is_err());
        assert!(validate_insert_rows(&["bad\nname".into()], &[vec![None]]).is_err());
    }

    #[test]
    fn row_edit_validation_requires_matching_keys_and_identifiers() {
        let valid = DatabaseRowEdit {
            key_columns: vec!["id".into()],
            key_values: vec!["1".into()],
            set_column: "name".into(),
            set_value: Some("x".into()),
        };
        assert!(validate_row_edits(&[valid.clone()]).is_ok());
        let mut null_edit = valid.clone();
        null_edit.set_value = None;
        assert!(validate_row_edits(&[null_edit]).is_ok());
        let mut mismatched = valid.clone();
        mismatched.key_values.clear();
        assert!(validate_row_edits(&[mismatched]).is_err());
        let mut bad_column = valid.clone();
        bad_column.set_column = "na\nme".into();
        assert!(validate_row_edits(&[bad_column]).is_err());
        let mut bad_key = valid.clone();
        bad_key.key_columns = vec![" ".into()];
        assert!(validate_row_edits(&[bad_key]).is_err());
    }

    #[test]
    fn table_page_sql_uses_dialect_pagination_and_fetches_one_extra_row() {
        assert_eq!(
            build_table_page_sql("mysql", "app", "projects", 100, 200).unwrap(),
            "SELECT * FROM `app`.`projects` LIMIT 101 OFFSET 200"
        );
        assert_eq!(
            build_table_page_sql("tidb", "", "t", 50, 0).unwrap(),
            "SELECT * FROM `t` LIMIT 51 OFFSET 0"
        );
        assert_eq!(
            build_table_page_sql("postgresql", "public", "t", 100, 0).unwrap(),
            "SELECT * FROM \"public\".\"t\" LIMIT 101 OFFSET 0"
        );
        assert_eq!(
            build_table_page_sql("kingbase", "public", "t", 100, 0).unwrap(),
            "SELECT * FROM \"public\".\"t\" LIMIT 101 OFFSET 0"
        );
        assert_eq!(
            build_table_page_sql("dameng", "SYSDBA", "t", 100, 0).unwrap(),
            "SELECT * FROM \"SYSDBA\".\"t\" LIMIT 101 OFFSET 0"
        );
        assert_eq!(
            build_table_page_sql("oracle", "HR", "emp", 100, 0).unwrap(),
            "SELECT * FROM \"HR\".\"emp\" OFFSET 0 ROWS FETCH NEXT 101 ROWS ONLY"
        );
        assert_eq!(
            build_table_page_sql("sqlserver", "dbo", "emp", 100, 300).unwrap(),
            "SELECT * FROM [dbo].[emp] ORDER BY (SELECT NULL) OFFSET 300 ROWS FETCH NEXT 101 ROWS ONLY"
        );
        assert!(build_table_page_sql("sqlite", "", "t", 100, 0).is_err());
    }
}

//! Fail-closed startup preparation for the explicitly opted-in native acceptance build.
//!
//! This module is compiled only by the `native-acceptance` Cargo feature in the binary
//! crate. It does not add an IPC command or a production-side testing bridge.

use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};

const ROOT_PREFIX: &str = "nestcraft-native-verify-";
const MARKER_NAME: &str = "nestcraft-native-acceptance.marker";
const MARKER_BODY: &[u8] = b"isolated-native-release-acceptance-v1";
const DATA_NAME: &str = "data";
const WEBVIEW_NAME: &str = "webview2-user-data";
const PROFILE_NAME: &str = "profile";
const TEMP_NAME: &str = "temp";

const PRODUCT_DB: &str = "workbench.db";
const SMOKE_DB_FILES: &[&str] = &[
    "workbench-smoke.db",
    "workbench-smoke.db-wal",
    "workbench-smoke.db-shm",
    "workbench-smoke.db-journal",
];

const DATA_CATEGORIES: &[&str] = &[
    "db",
    "knowledge",
    "recycle",
    "index",
    "examples",
    "chat",
    "skills",
    "mcp",
    "secrets",
    "avatar",
    "logs",
    "editor",
    "git",
    "office",
    "semantic-model",
    "generated-images",
    "browser",
];

#[derive(Debug)]
struct Layout {
    root: PathBuf,
    data: PathBuf,
    profile: PathBuf,
    appdata: PathBuf,
    local_appdata: PathBuf,
    temp: PathBuf,
    webview: PathBuf,
}

/// Validates and confines the process before Tauri can resolve product storage or Known Folders.
pub(crate) fn prepare() -> Result<(), String> {
    validate_no_arguments(std::env::args_os().skip(1))?;
    let exe = std::env::current_exe().map_err(|_| "cannot locate current executable")?;
    let layout = validate_candidate(&exe)?;
    reject_external_suite_configuration(std::env::vars_os())?;

    for directory in [
        layout.data.as_path(),
        layout.profile.as_path(),
        layout.appdata.as_path(),
        layout.local_appdata.as_path(),
        layout.temp.as_path(),
        layout.webview.as_path(),
    ] {
        create_owned_directory(&layout.root, directory)?;
    }

    // Recheck after creation and before publishing any path to this process environment.
    validate_candidate(&exe)?;

    for (key, value) in [
        ("USERPROFILE", &layout.profile),
        ("HOME", &layout.profile),
        ("APPDATA", &layout.appdata),
        ("LOCALAPPDATA", &layout.local_appdata),
        ("TEMP", &layout.temp),
        ("TMP", &layout.temp),
        ("WEBVIEW2_USER_DATA_FOLDER", &layout.webview),
    ] {
        std::env::set_var(key, value);
    }
    std::env::set_var("TAURI_SMOKE", "1");
    std::env::set_var("SMOKE_KEEP_DB", "1");
    Ok(())
}

fn validate_candidate(exe: &Path) -> Result<Layout, String> {
    if !exe.is_absolute() {
        return Err("executable path must be absolute".into());
    }
    require_plain_existing_chain(exe, false)?;
    let exe_meta = fs::symlink_metadata(exe).map_err(|_| "executable is unavailable")?;
    if !exe_meta.is_file() || is_reparse_point(&exe_meta) {
        return Err("executable must be a plain file".into());
    }

    let root = exe.parent().ok_or("executable root is unavailable")?;
    require_plain_existing_chain(root, true)?;
    let root_name = root
        .file_name()
        .and_then(OsStr::to_str)
        .ok_or("verification root name is invalid")?;
    if !root_name
        .to_ascii_lowercase()
        .starts_with(&ROOT_PREFIX.to_ascii_lowercase())
    {
        return Err("executable is outside the named verification root".into());
    }
    let root = fs::canonicalize(root).map_err(|_| "verification root cannot be resolved")?;
    let exe = fs::canonicalize(exe).map_err(|_| "executable cannot be resolved")?;
    if !exe.starts_with(&root) {
        return Err("executable is outside the verification root".into());
    }

    let marker = root.join(MARKER_NAME);
    require_plain_file(&marker)?;
    let marker_meta = fs::symlink_metadata(&marker).map_err(|_| "acceptance marker is missing")?;
    let marker_body = fs::read(&marker).map_err(|_| "acceptance marker cannot be read")?;
    if marker_meta.len() != MARKER_BODY.len() as u64 || marker_body.as_slice() != MARKER_BODY {
        return Err("acceptance marker content is invalid".into());
    }

    let data = root.join(DATA_NAME);
    validate_storage_pointer(&root, &data, "storage-root.txt")?;
    validate_storage_pointer(&root, &data, "storage-root.pointer")?;
    validate_optional_directory(&data)?;
    validate_data_tree(&data)?;

    let profile = root.join(PROFILE_NAME);
    let appdata = profile.join("AppData").join("Roaming");
    let local_appdata = profile.join("AppData").join("Local");
    let temp = root.join(TEMP_NAME);
    let webview = root.join(WEBVIEW_NAME);
    for path in [&profile, &appdata, &local_appdata, &temp, &webview] {
        validate_optional_directory(path)?;
    }
    for path in [&profile, &temp, &webview] {
        validate_owned_tree(&root, path)?;
    }

    Ok(Layout {
        root,
        data,
        profile,
        appdata,
        local_appdata,
        temp,
        webview,
    })
}

fn validate_no_arguments(args: impl IntoIterator<Item = OsString>) -> Result<(), String> {
    if args.into_iter().next().is_some() {
        return Err("native acceptance startup does not accept arguments".into());
    }
    Ok(())
}

fn reject_external_suite_configuration(
    vars: impl IntoIterator<Item = (OsString, OsString)>,
) -> Result<(), String> {
    let vars = vars.into_iter().collect::<Vec<_>>();
    for (key, value) in &vars {
        let key = key.to_string_lossy().to_ascii_uppercase();
        if key == "TIERFLOW_SMOKE_KEY"
            || key.starts_with("REVERSE_NATIVE_")
            || (key == "CR151_NATIVE_VALIDATION" && value.as_os_str() == OsStr::new("1"))
            || (key.starts_with("SMOKE_") && (key == "SMOKE_AUTORUN" || key.ends_with("_SUITE")))
        {
            return Err("external or automatic smoke-suite configuration is not allowed".into());
        }
    }
    for (key, _) in vars {
        let name = key.to_string_lossy().to_ascii_uppercase();
        if name.starts_with("SMOKE_") && name != "SMOKE_KEEP_DB" {
            std::env::remove_var(&key);
        }
        if name == "CR151_NATIVE_VALIDATION" {
            std::env::remove_var(&key);
        }
    }
    Ok(())
}

fn validate_storage_pointer(root: &Path, data: &Path, name: &str) -> Result<(), String> {
    let pointer = root.join(name);
    let metadata = match fs::symlink_metadata(&pointer) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err("storage pointer cannot be inspected".into()),
    };
    if !metadata.is_file() || is_reparse_point(&metadata) {
        return Err("storage pointer must be a plain file".into());
    }
    if metadata.len() > 4096 {
        return Err("storage pointer is too large".into());
    }
    let body = fs::read_to_string(pointer).map_err(|_| "storage pointer cannot be read")?;
    let target = PathBuf::from(body.trim());
    let normalized_target = if target.is_absolute() {
        canonicalize_allow_missing(&target).ok()
    } else {
        None
    };
    if !normalized_target
        .as_deref()
        .is_some_and(|normalized| equivalent_path(normalized, data))
    {
        return Err("storage pointer must target this verification root's data directory".into());
    }
    Ok(())
}

/// Resolves an absolute path even when its final data directory has not been created yet.
/// Existing ancestors must be plain, so normalization never follows a link/reparse point.
fn canonicalize_allow_missing(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err("path must be absolute".into());
    }
    let mut ancestor = path.to_path_buf();
    let mut missing = Vec::<OsString>::new();
    loop {
        match fs::symlink_metadata(&ancestor) {
            Ok(metadata) => {
                if is_reparse_point(&metadata) || (!missing.is_empty() && !metadata.is_dir()) {
                    return Err("path chain cannot contain links or non-directory ancestors".into());
                }
                break;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let name = ancestor
                    .file_name()
                    .ok_or("path has no existing ancestor")?;
                missing.push(name.to_os_string());
                ancestor = ancestor
                    .parent()
                    .ok_or("path has no existing ancestor")?
                    .to_path_buf();
            }
            Err(_) => return Err("path ancestor cannot be inspected".into()),
        }
    }
    validate_existing_ancestors(&ancestor)?;
    let mut normalized = fs::canonicalize(&ancestor).map_err(|_| "path cannot be normalized")?;
    for component in missing.iter().rev() {
        normalized.push(component);
    }
    Ok(normalized)
}

fn equivalent_path(left: &Path, right: &Path) -> bool {
    #[cfg(windows)]
    {
        left.to_string_lossy()
            .eq_ignore_ascii_case(&right.to_string_lossy())
    }
    #[cfg(not(windows))]
    {
        left == right
    }
}

fn validate_optional_directory(path: &Path) -> Result<(), String> {
    validate_existing_ancestors(path)?;
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_dir() && !is_reparse_point(&metadata) => Ok(()),
        Ok(_) => Err("owned path must be a plain directory".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("owned directory cannot be inspected".into()),
    }
}

fn create_owned_directory(root: &Path, path: &Path) -> Result<(), String> {
    if !path.starts_with(root) {
        return Err("owned directory escaped the verification root".into());
    }
    validate_optional_directory(path)?;
    fs::create_dir_all(path).map_err(|_| "owned directory could not be created")?;
    validate_optional_directory(path)?;
    Ok(())
}

fn validate_data_tree(data: &Path) -> Result<(), String> {
    if !data.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(data).map_err(|_| "data directory cannot be inspected")? {
        let entry = entry.map_err(|_| "data directory entry cannot be inspected")?;
        let metadata = fs::symlink_metadata(entry.path())
            .map_err(|_| "data directory entry cannot be inspected")?;
        if !metadata.is_dir() || is_reparse_point(&metadata) {
            return Err("data root may contain only plain storage category directories".into());
        }
        let category = entry.file_name();
        if !DATA_CATEGORIES
            .iter()
            .any(|allowed| category == OsStr::new(allowed))
        {
            return Err("data root contains an unrecognized entry".into());
        }
    }
    validate_database_tree(data, data)
}

fn validate_database_tree(base: &Path, directory: &Path) -> Result<(), String> {
    for entry in fs::read_dir(directory).map_err(|_| "data directory cannot be inspected")? {
        let entry = entry.map_err(|_| "data directory entry cannot be inspected")?;
        let path = entry.path();
        let metadata =
            fs::symlink_metadata(&path).map_err(|_| "data directory entry cannot be inspected")?;
        if is_reparse_point(&metadata) {
            return Err("data tree cannot contain links or reparse points".into());
        }
        if metadata.is_dir() {
            let relative = path.strip_prefix(base).map_err(|_| "invalid data entry")?;
            if relative.components().next() == Some(std::path::Component::Normal(OsStr::new("db")))
                && relative.components().count() > 1
            {
                return Err(
                    "database directory may contain only isolated smoke database files".into(),
                );
            }
            validate_database_tree(base, &path)?;
            continue;
        }
        if !metadata.is_file() {
            return Err("data tree contains an unsupported file type".into());
        }
        let relative = path.strip_prefix(base).map_err(|_| "invalid data entry")?;
        let name = entry.file_name();
        if name == OsStr::new(PRODUCT_DB) {
            return Err("product database is forbidden in native acceptance data".into());
        }
        let smoke_database = relative.parent() == Some(Path::new("db"))
            && SMOKE_DB_FILES
                .iter()
                .any(|allowed| name == OsStr::new(allowed));
        if is_database_file_name(&name) && !smoke_database {
            return Err("data tree contains an unrecognized database file".into());
        }
        if relative.parent() == Some(Path::new("db")) && !smoke_database {
            return Err("database directory contains an unrecognized file".into());
        }
        if relative.components().next() == Some(std::path::Component::Normal(OsStr::new("db")))
            && relative.components().count() > 2
        {
            return Err("database directory may contain only isolated smoke database files".into());
        }
    }
    Ok(())
}

fn is_database_file_name(name: &OsStr) -> bool {
    let name = name.to_string_lossy().to_ascii_lowercase();
    [
        ".db",
        ".sqlite",
        ".sqlite3",
        ".db-wal",
        ".db-shm",
        ".db-journal",
    ]
    .iter()
    .any(|suffix| name.ends_with(suffix))
}

fn validate_owned_tree(root: &Path, path: &Path) -> Result<(), String> {
    if !path.starts_with(root) && path != root {
        return Err("owned path escaped the verification root".into());
    }
    validate_existing_ancestors(path)?;
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err("owned path cannot be inspected".into()),
    };
    if is_reparse_point(&metadata) || !(metadata.is_dir() || metadata.is_file()) {
        return Err("owned tree cannot contain links or special files".into());
    }
    if metadata.is_dir() {
        for entry in fs::read_dir(path).map_err(|_| "owned directory cannot be inspected")? {
            let entry = entry.map_err(|_| "owned directory entry cannot be inspected")?;
            validate_owned_tree(root, &entry.path())?;
        }
    }
    Ok(())
}

fn require_plain_file(path: &Path) -> Result<(), String> {
    validate_existing_ancestors(path)?;
    let metadata = fs::symlink_metadata(path).map_err(|_| "required file is missing")?;
    if !metadata.is_file() || is_reparse_point(&metadata) {
        return Err("required file must be plain".into());
    }
    Ok(())
}

fn require_plain_existing_chain(path: &Path, final_is_directory: bool) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("path must be absolute".into());
    }
    let final_metadata = fs::symlink_metadata(path).map_err(|_| "required path is missing")?;
    if is_reparse_point(&final_metadata)
        || (final_is_directory && !final_metadata.is_dir())
        || (!final_is_directory && !final_metadata.is_file())
    {
        return Err("path must be plain and have the expected type".into());
    }
    validate_existing_ancestors(path)
}

fn validate_existing_ancestors(path: &Path) -> Result<(), String> {
    let mut current = path.to_path_buf();
    loop {
        match fs::symlink_metadata(&current) {
            Ok(metadata) => {
                if is_reparse_point(&metadata) {
                    return Err("path chain cannot contain links or reparse points".into());
                }
                if current != path && !metadata.is_dir() {
                    return Err("path ancestor must be a directory".into());
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err("path ancestor cannot be inspected".into()),
        }
        let Some(parent) = current.parent() else {
            break;
        };
        if parent == current {
            break;
        }
        current = parent.to_path_buf();
    }
    Ok(())
}

fn is_reparse_point(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    metadata.file_type().is_symlink()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT: AtomicU64 = AtomicU64::new(1);

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let mut root = None;
            for _ in 0..100 {
                let id = NEXT.fetch_add(1, Ordering::Relaxed);
                let candidate = std::env::temp_dir()
                    .join(format!("{ROOT_PREFIX}test-{}-{id}", std::process::id()));
                match fs::create_dir(&candidate) {
                    Ok(()) => {
                        root = Some(candidate);
                        break;
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                    Err(error) => panic!("could not create isolated test fixture: {error}"),
                }
            }
            let root = root.expect("unique test fixture path available");
            fs::write(root.join("acceptance.exe"), b"synthetic executable").unwrap();
            fs::write(root.join(MARKER_NAME), MARKER_BODY).unwrap();
            Self(root)
        }

        fn exe(&self) -> PathBuf {
            self.0.join("acceptance.exe")
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn native_acceptance_accepts_only_fixed_marker_and_owned_root() {
        let fixture = Fixture::new();
        let layout = validate_candidate(&fixture.exe()).unwrap();
        assert_eq!(layout.root, fs::canonicalize(&fixture.0).unwrap());
        assert_eq!(layout.data, layout.root.join(DATA_NAME));
        assert_eq!(layout.webview, layout.root.join(WEBVIEW_NAME));
    }

    #[test]
    fn native_acceptance_rejects_bad_marker_and_product_database() {
        let fixture = Fixture::new();
        fs::remove_file(fixture.0.join(MARKER_NAME)).unwrap();
        assert!(validate_candidate(&fixture.exe()).is_err());

        fs::write(fixture.0.join(MARKER_NAME), b"wrong marker").unwrap();
        assert!(validate_candidate(&fixture.exe()).is_err());

        fs::write(fixture.0.join(MARKER_NAME), MARKER_BODY).unwrap();
        let product_db = fixture.0.join("data/db").join(PRODUCT_DB);
        fs::create_dir_all(product_db.parent().unwrap()).unwrap();
        fs::write(product_db, b"synthetic product database sentinel").unwrap();
        assert!(validate_candidate(&fixture.exe()).is_err());
    }

    #[test]
    fn native_acceptance_allows_only_smoke_database_and_known_categories() {
        let fixture = Fixture::new();
        let smoke_db = fixture.0.join("data/db/workbench-smoke.db");
        fs::create_dir_all(smoke_db.parent().unwrap()).unwrap();
        fs::write(&smoke_db, b"synthetic smoke database sentinel").unwrap();
        fs::create_dir_all(fixture.0.join("data/knowledge")).unwrap();
        assert!(validate_candidate(&fixture.exe()).is_ok());

        fs::write(
            smoke_db.parent().unwrap().join("unexpected.db"),
            b"sentinel",
        )
        .unwrap();
        assert!(validate_candidate(&fixture.exe()).is_err());
    }

    #[test]
    fn native_acceptance_rejects_external_suite_configuration() {
        let cases = [
            ("SMOKE_AUTORUN", "1"),
            ("SMOKE_GROK_SUITE", "0"),
            ("REVERSE_NATIVE_FULL_KEY", "not-a-secret-placeholder"),
            ("TIERFLOW_SMOKE_KEY", "not-a-secret-placeholder"),
            ("CR151_NATIVE_VALIDATION", "1"),
        ];
        for (key, value) in cases {
            assert!(reject_external_suite_configuration([(
                OsString::from(key),
                OsString::from(value)
            )])
            .is_err());
        }
    }

    #[test]
    fn native_acceptance_rejects_arguments_and_non_own_pointer() {
        assert!(validate_no_arguments([OsString::from("--app-mcp-stdio")]).is_err());
        assert!(validate_no_arguments(std::iter::empty()).is_ok());

        let fixture = Fixture::new();
        #[cfg(windows)]
        let own_data = fixture.0.join("DATA");
        #[cfg(not(windows))]
        let own_data = fixture.0.join(DATA_NAME);
        fs::write(
            fixture.0.join("storage-root.txt"),
            own_data.to_string_lossy().as_bytes(),
        )
        .unwrap();
        assert!(validate_candidate(&fixture.exe()).is_ok());

        fs::write(
            fixture.0.join("storage-root.txt"),
            std::env::temp_dir()
                .join("outside-data")
                .to_string_lossy()
                .as_bytes(),
        )
        .unwrap();
        assert!(validate_candidate(&fixture.exe()).is_err());
    }

    #[test]
    fn native_acceptance_rejects_database_files_outside_the_db_category() {
        let fixture = Fixture::new();
        let unrelated_db = fixture.0.join("data/knowledge/unexpected.sqlite");
        fs::create_dir_all(unrelated_db.parent().unwrap()).unwrap();
        fs::write(unrelated_db, b"synthetic database sentinel").unwrap();
        assert!(validate_candidate(&fixture.exe()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn native_acceptance_rejects_symlinked_owned_tree() {
        use std::os::unix::fs::symlink;
        let fixture = Fixture::new();
        let outside = fixture.0.join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::create_dir_all(fixture.0.join("data")).unwrap();
        symlink(&outside, fixture.0.join("data/knowledge-link")).unwrap();
        assert!(validate_candidate(&fixture.exe()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn native_acceptance_rejects_symlinked_executable_ancestor() {
        use std::os::unix::fs::symlink;
        let fixture = Fixture::new();
        let alias = fixture.0.join("alias");
        symlink(&fixture.0, &alias).unwrap();
        assert!(validate_candidate(&alias.join("acceptance.exe")).is_err());
    }

    #[cfg(windows)]
    fn create_test_junction(target: &Path, link: &Path) -> TestJunction {
        use std::ffi::c_void;
        use std::os::windows::ffi::OsStrExt;

        #[link(name = "kernel32")]
        extern "system" {
            fn CreateFileW(
                file_name: *const u16,
                desired_access: u32,
                share_mode: u32,
                security_attributes: *mut c_void,
                creation_disposition: u32,
                flags_and_attributes: u32,
                template_file: *mut c_void,
            ) -> *mut c_void;
            fn DeviceIoControl(
                device: *mut c_void,
                control_code: u32,
                input_buffer: *const c_void,
                input_buffer_size: u32,
                output_buffer: *mut c_void,
                output_buffer_size: u32,
                bytes_returned: *mut u32,
                overlapped: *mut c_void,
            ) -> i32;
            fn CloseHandle(object: *mut c_void) -> i32;
        }

        fs::create_dir(link).expect("create plain junction mount directory");
        let guard = TestJunction(link.to_path_buf());
        let canonical_target = fs::canonicalize(target).expect("canonicalize own test target");
        let display_target = canonical_target.to_string_lossy();
        let display_target = display_target
            .strip_prefix("\\\\?\\")
            .unwrap_or(display_target.as_ref());
        let substitute_target = format!("\\??\\{display_target}");
        let substitute = substitute_target.encode_utf16().collect::<Vec<_>>();
        let display = display_target.encode_utf16().collect::<Vec<_>>();
        let mut path_buffer = Vec::<u16>::with_capacity(substitute.len() + display.len() + 2);
        path_buffer.extend_from_slice(&substitute);
        path_buffer.push(0);
        path_buffer.extend_from_slice(&display);
        path_buffer.push(0);

        let substitute_len = (substitute.len() * 2) as u16;
        let print_offset = substitute_len + 2;
        let print_len = (display.len() * 2) as u16;
        let reparse_data_len = (8 + path_buffer.len() * 2) as u16;
        let mut input = Vec::<u8>::with_capacity(8 + reparse_data_len as usize);
        input.extend_from_slice(&0xA0000003u32.to_le_bytes()); // IO_REPARSE_TAG_MOUNT_POINT
        input.extend_from_slice(&reparse_data_len.to_le_bytes());
        input.extend_from_slice(&0u16.to_le_bytes());
        input.extend_from_slice(&0u16.to_le_bytes());
        input.extend_from_slice(&substitute_len.to_le_bytes());
        input.extend_from_slice(&print_offset.to_le_bytes());
        input.extend_from_slice(&print_len.to_le_bytes());
        for unit in path_buffer {
            input.extend_from_slice(&unit.to_le_bytes());
        }

        let mut wide_link = link.as_os_str().encode_wide().collect::<Vec<_>>();
        wide_link.push(0);
        let invalid_handle = -1isize as *mut c_void;
        let handle = unsafe {
            CreateFileW(
                wide_link.as_ptr(),
                0x40000000,                           // GENERIC_WRITE
                0x00000001 | 0x00000002 | 0x00000004, // share read/write/delete
                std::ptr::null_mut(),
                3,                       // OPEN_EXISTING
                0x00200000 | 0x02000000, // OPEN_REPARSE_POINT | BACKUP_SEMANTICS
                std::ptr::null_mut(),
            )
        };
        if handle == invalid_handle {
            let error = std::io::Error::last_os_error();
            let _ = fs::remove_dir(link);
            panic!("open junction mount point failed: {error}");
        }
        let mut bytes_returned = 0u32;
        let ok = unsafe {
            DeviceIoControl(
                handle,
                0x000900A4, // FSCTL_SET_REPARSE_POINT
                input.as_ptr() as *const c_void,
                input.len() as u32,
                std::ptr::null_mut(),
                0,
                &mut bytes_returned,
                std::ptr::null_mut(),
            )
        } != 0;
        let error = if ok {
            None
        } else {
            Some(std::io::Error::last_os_error())
        };
        unsafe {
            CloseHandle(handle);
        }
        if let Some(error) = error {
            let _ = fs::remove_dir(link);
            panic!("create test junction failed: {error}");
        }
        let metadata = fs::symlink_metadata(link).expect("inspect created junction");
        assert!(
            is_reparse_point(&metadata),
            "fixture must be an actual reparse point"
        );
        guard
    }

    #[cfg(windows)]
    struct TestJunction(PathBuf);

    #[cfg(windows)]
    impl Drop for TestJunction {
        fn drop(&mut self) {
            if fs::symlink_metadata(&self.0).is_ok() {
                let _ = fs::remove_dir(&self.0);
            }
        }
    }

    #[cfg(windows)]
    impl TestJunction {
        fn remove(self) {
            fs::remove_dir(&self.0).expect("remove own test junction");
        }
    }

    #[cfg(windows)]
    fn external_test_junction_path() -> PathBuf {
        let mut attempts = 0;
        loop {
            let id = NEXT.fetch_add(1, Ordering::Relaxed);
            let candidate = std::env::temp_dir()
                .join(format!("{ROOT_PREFIX}junction-{}-{id}", std::process::id()));
            if fs::symlink_metadata(&candidate).is_err() {
                return candidate;
            }
            attempts += 1;
            assert!(attempts < 100, "unique test junction path available");
        }
    }

    #[cfg(windows)]
    #[test]
    fn native_acceptance_rejects_real_junction_in_executable_ancestor() {
        let fixture = Fixture::new();
        let alias = external_test_junction_path();
        let junction = create_test_junction(&fixture.0, &alias);
        assert!(validate_candidate(&alias.join("acceptance.exe")).is_err());
        junction.remove();
    }

    #[cfg(windows)]
    #[test]
    fn native_acceptance_rejects_real_junction_in_owned_tree() {
        let fixture = Fixture::new();
        let target = fixture.0.join("outside-target");
        fs::create_dir(&target).unwrap();
        let profile = fixture.0.join(PROFILE_NAME);
        fs::create_dir(&profile).unwrap();
        let link = profile.join("reparse-child");
        let junction = create_test_junction(&target, &link);
        assert!(validate_candidate(&fixture.exe()).is_err());
        junction.remove();
    }
}

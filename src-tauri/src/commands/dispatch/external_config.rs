//! CR-139 / STORY-175：供候选 ZCode 适配器使用的个人模型配置。
use crate::commands::model_route::ModelApi;
use serde_json::json;
use std::fmt;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use tauri::Url;

pub(crate) const ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: &str = "ZCODE_PERSONAL_PROVIDER_CONFIG_FILE";
const STAGING: &str = "provider-config.pending";
const PUBLISHED: &str = "provider-config.json";

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ConfigError {
    InvalidIdentity,
    InvalidModelAddress,
    InvalidCredential,
    InvalidManagedRoot,
    PrivacyUnverified,
    Filesystem,
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::InvalidIdentity => "zcodeIdentityInvalid：供应商或原生模型标识无效",
            Self::InvalidModelAddress => {
                "zcodeModelAddressInvalid：模型服务地址须为不含凭证的 HTTP(S) 基址"
            }
            Self::InvalidCredential => "zcodeCredentialInvalid：缺少有效的供应商密钥",
            Self::InvalidManagedRoot => "zcodeManagedRootInvalid：受管配置目录不可用",
            Self::PrivacyUnverified => "zcodePrivacyUnverified：无法确认配置文件访问权限",
            Self::Filesystem => "zcodeConfigFileFailed：无法保存受管模型配置",
        })
    }
}

impl std::error::Error for ConfigError {}

pub(crate) struct ZcodeProviderRule {
    model_api: ModelApi,
    provider_id: String,
    native_model_id: String,
    model_base_url: String,
}

impl ZcodeProviderRule {
    pub(crate) fn new(
        model_api: ModelApi,
        provider_id: &str,
        native_model_id: &str,
        model_base_url: &str,
    ) -> Result<Self, ConfigError> {
        if !valid_field(provider_id, 512) || !valid_field(native_model_id, 1024) {
            return Err(ConfigError::InvalidIdentity);
        }
        let (_, after_scheme) = model_base_url
            .split_once("://")
            .ok_or(ConfigError::InvalidModelAddress)?;
        let authority = after_scheme
            .split(['/', '?', '#'])
            .next()
            .unwrap_or_default();
        if !valid_field(model_base_url, 8192)
            || authority.is_empty()
            || authority.contains('@')
            || model_base_url.contains('\\')
        {
            return Err(ConfigError::InvalidModelAddress);
        }
        let parsed = Url::parse(model_base_url).map_err(|_| ConfigError::InvalidModelAddress)?;
        if !matches!(parsed.scheme(), "http" | "https")
            || parsed.host().is_none()
            || !parsed.username().is_empty()
            || parsed.password().is_some()
            || parsed.query().is_some()
            || parsed.fragment().is_some()
        {
            return Err(ConfigError::InvalidModelAddress);
        }
        Ok(Self {
            model_api,
            provider_id: provider_id.to_owned(),
            native_model_id: native_model_id.to_owned(),
            model_base_url: model_base_url.to_owned(),
        })
    }

    /// 受管根目录由宿主提供。每次配置均使用同一根下独立的私有目录。
    pub(crate) fn write(
        &self,
        managed_root: &Path,
        api_key: &str,
    ) -> Result<ManagedZcodeProviderConfig, ConfigError> {
        validate_credential(api_key)?;
        let root = checked_root(managed_root)?;
        let root_guard = private::hold_root(&root)?;
        let account = private::LocalAccount::current()?;
        let directory = root.join(format!("zcode-{}", uuid::Uuid::new_v4().simple()));
        let directory_guard = account.create_directory(&directory)?;
        let mut config = ManagedZcodeProviderConfig {
            directory,
            file: None,
            directory_guard: Some(directory_guard),
            _root_guard: root_guard,
        };
        let staging = config.directory.join(STAGING);
        let mut output = account.create_file(&staging)?;
        config.file = Some(staging.clone());
        self.write_json(&mut output, api_key)?;
        output.sync_all().map_err(|_| ConfigError::Filesystem)?;
        drop(output);
        let published = config.directory.join(PUBLISHED);
        fs::rename(staging, &published).map_err(|_| ConfigError::Filesystem)?;
        config.file = Some(published);
        Ok(config)
    }

    fn write_json(&self, output: impl Write, api_key: &str) -> Result<(), ConfigError> {
        let api_type = match self.model_api {
            ModelApi::OpenaiChatCompletions => "openai-chat-completions",
            ModelApi::OpenaiResponses => "openai-responses",
            ModelApi::AnthropicMessages => "anthropic-messages",
        };
        serde_json::to_writer(output, &json!({
            "schemaVersion": 1,
            "config": {
                "providerConfigRules": {
                    "providerRules": [{
                        "providerId": self.provider_id,
                        "providerName": self.provider_id,
                        "config": {
                            "group": "standard-personal",
                            "access": {"type": "api-key", "apiKey": api_key},
                            "api": {"type": api_type, "baseUrl": self.model_base_url},
                            "personalModelIds": [self.native_model_id],
                        }
                    }]
                },
                "modelConfigRules": {"providerModelRules": [], "manualProviderModelRules": []},
                "defaultModelSelection": {"providerId": self.provider_id, "modelId": self.native_model_id},
            }
        })).map_err(|_| ConfigError::Filesystem)
    }
}

/// 持有至子进程退出。释放时只清理由本对象创建的配置文件及其空目录。
pub(crate) struct ManagedZcodeProviderConfig {
    directory: PathBuf,
    file: Option<PathBuf>,
    directory_guard: Option<private::DirectoryGuard>,
    _root_guard: private::RootGuard,
}

impl ManagedZcodeProviderConfig {
    /// 传给子进程的 ZCODE_PERSONAL_PROVIDER_CONFIG_FILE。
    pub(crate) fn path(&self) -> &Path {
        self.file.as_deref().expect("只返回发布成功的配置句柄")
    }
}

impl Drop for ManagedZcodeProviderConfig {
    fn drop(&mut self) {
        if let Some(file) = self.file.take() {
            let _ = fs::remove_file(file);
        }
        drop(self.directory_guard.take());
        let _ = fs::remove_dir(&self.directory);
    }
}

fn valid_field(value: &str, max: usize) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value.trim() == value
        && !value.chars().any(char::is_control)
}

fn validate_credential(api_key: &str) -> Result<(), ConfigError> {
    if !valid_field(api_key, 8192) || (api_key.starts_with("${") && api_key.ends_with('}')) {
        return Err(ConfigError::InvalidCredential);
    }
    Ok(())
}

fn checked_root(root: &Path) -> Result<PathBuf, ConfigError> {
    if !root.is_absolute()
        || root.parent().is_none()
        || root
            .components()
            .any(|part| matches!(part, Component::ParentDir | Component::CurDir))
    {
        return Err(ConfigError::InvalidManagedRoot);
    }
    for ancestor in root.ancestors() {
        let flags = fs::symlink_metadata(ancestor).map_err(|_| ConfigError::InvalidManagedRoot)?;
        if !flags.is_dir() || private::redirected(&flags) {
            return Err(ConfigError::InvalidManagedRoot);
        }
    }
    root.canonicalize()
        .map_err(|_| ConfigError::InvalidManagedRoot)
}

#[cfg(windows)]
mod private {
    use super::*;
    use std::mem::size_of;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::ptr::{addr_of, null_mut};
    use windows_sys::Win32::Foundation::{LocalFree, GENERIC_WRITE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Security::Authorization::{GetSecurityInfo, SE_FILE_OBJECT};
    use windows_sys::Win32::Security::*;
    use windows_sys::Win32::Storage::FileSystem::*;
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    pub(super) type DirectoryGuard = File;
    pub(super) type RootGuard = Vec<File>;

    pub(super) fn redirected(metadata: &fs::Metadata) -> bool {
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }

    fn open_directory(path: &Path, access: u32) -> Result<DirectoryGuard, ConfigError> {
        let file = fs::OpenOptions::new()
            .access_mode(access)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
            .map_err(|_| ConfigError::InvalidManagedRoot)?;
        let metadata = file
            .metadata()
            .map_err(|_| ConfigError::InvalidManagedRoot)?;
        if !metadata.is_dir() || redirected(&metadata) {
            return Err(ConfigError::InvalidManagedRoot);
        }
        Ok(file)
    }

    pub(super) fn hold_root(root: &Path) -> Result<RootGuard, ConfigError> {
        use std::path::Prefix;
        match root.components().next() {
            Some(Component::Prefix(prefix))
                if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)) => {}
            _ => return Err(ConfigError::InvalidManagedRoot),
        }
        let mut ancestors: Vec<_> = root.ancestors().collect();
        ancestors.reverse();
        ancestors
            .into_iter()
            .map(|path| open_directory(path, FILE_READ_ATTRIBUTES))
            .collect()
    }

    pub(super) struct LocalAccount {
        // GetTokenInformation 写入内部 SID 指针，缓冲区地址在本对象存活期间稳定。
        token_user: Vec<usize>,
    }

    impl LocalAccount {
        pub(super) fn current() -> Result<Self, ConfigError> {
            let mut token = null_mut();
            // SAFETY: 读取当前进程的令牌，token 是有效的可写位置。
            if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
                return Err(ConfigError::PrivacyUnverified);
            }
            // SAFETY: OpenProcessToken 成功时返回由调用方关闭的有效句柄。
            let token = unsafe { OwnedHandle::from_raw_handle(token) };
            let mut length = 0;
            // SAFETY: 长度探测使用空缓冲区，令牌仍由 OwnedHandle 持有。
            unsafe {
                GetTokenInformation(token.as_raw_handle(), TokenUser, null_mut(), 0, &mut length)
            };
            if (length as usize) < size_of::<TOKEN_USER>() || length > 1024 {
                return Err(ConfigError::PrivacyUnverified);
            }
            let mut token_user = vec![0usize; (length as usize).div_ceil(size_of::<usize>())];
            // SAFETY: usize 缓冲区对齐且容量至少为 length。
            if unsafe {
                GetTokenInformation(
                    token.as_raw_handle(),
                    TokenUser,
                    token_user.as_mut_ptr().cast(),
                    length,
                    &mut length,
                )
            } == 0
            {
                return Err(ConfigError::PrivacyUnverified);
            }
            let account = Self { token_user };
            // SAFETY: SID 来自本进程令牌，缓冲区仍由 account 持有。
            if unsafe { IsValidSid(account.sid()) } == 0 {
                return Err(ConfigError::PrivacyUnverified);
            }
            Ok(account)
        }

        fn sid(&self) -> PSID {
            // SAFETY: 缓冲由成功的 TokenUser 调用填充，布局符合 TOKEN_USER。
            unsafe { (*self.token_user.as_ptr().cast::<TOKEN_USER>()).User.Sid }
        }

        fn with_attributes<T>(
            &self,
            inheritance: ACE_FLAGS,
            create: impl FnOnce(&SECURITY_ATTRIBUTES) -> Result<T, ConfigError>,
        ) -> Result<T, ConfigError> {
            let mut storage = [0u32; 32];
            let acl = storage.as_mut_ptr().cast::<ACL>();
            let mut descriptor = SECURITY_DESCRIPTOR::default();
            let descriptor = (&mut descriptor as *mut SECURITY_DESCRIPTOR).cast();
            // SAFETY: ACL 缓冲区对齐且大于单条 SID ACE，安全描述符和 SID 均活过同步创建调用。
            let initialized = unsafe {
                InitializeAcl(acl, size_of_val(&storage) as u32, ACL_REVISION) != 0
                    && AddAccessAllowedAceEx(
                        acl,
                        ACL_REVISION,
                        inheritance,
                        FILE_ALL_ACCESS,
                        self.sid(),
                    ) != 0
                    && InitializeSecurityDescriptor(descriptor, 1) != 0
                    && SetSecurityDescriptorOwner(descriptor, self.sid(), 0) != 0
                    && SetSecurityDescriptorDacl(descriptor, 1, acl, 0) != 0
                    && SetSecurityDescriptorControl(
                        descriptor,
                        SE_DACL_PROTECTED,
                        SE_DACL_PROTECTED,
                    ) != 0
            };
            if !initialized {
                return Err(ConfigError::PrivacyUnverified);
            }
            create(&SECURITY_ATTRIBUTES {
                nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: descriptor,
                bInheritHandle: 0,
            })
        }

        fn check_acl(&self, file: &File, inheritance: ACE_FLAGS) -> Result<(), ConfigError> {
            let mut descriptor = null_mut();
            let mut owner = null_mut();
            let mut dacl = null_mut();
            // SAFETY: 对带 READ_CONTROL 的有效句柄查询安全描述符，返回对象由 LocalFree 释放。
            let verified = unsafe {
                let status = GetSecurityInfo(
                    file.as_raw_handle(),
                    SE_FILE_OBJECT,
                    OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                    &mut owner,
                    null_mut(),
                    &mut dacl,
                    null_mut(),
                    &mut descriptor,
                );
                let mut control = 0;
                let mut revision = 0;
                let mut ace = null_mut();
                let valid = status == 0
                    && !descriptor.is_null()
                    && !owner.is_null()
                    && !dacl.is_null()
                    && EqualSid(owner, self.sid()) != 0
                    && (*dacl).AceCount == 1
                    && GetSecurityDescriptorControl(descriptor, &mut control, &mut revision) != 0
                    && control & SE_DACL_PROTECTED != 0
                    && GetAce(dacl, 0, &mut ace) != 0
                    && !ace.is_null();
                let valid = if valid {
                    let header = &*ace.cast::<ACE_HEADER>();
                    if header.AceType != 0
                        || (header.AceSize as usize) < size_of::<ACCESS_ALLOWED_ACE>()
                    {
                        false
                    } else {
                        let ace = ace.cast::<ACCESS_ALLOWED_ACE>();
                        let sid = addr_of!((*ace).SidStart).cast_mut().cast();
                        u32::from(header.AceFlags) == inheritance
                            && (*ace).Mask == FILE_ALL_ACCESS
                            && EqualSid(sid, self.sid()) != 0
                    }
                } else {
                    false
                };
                if !descriptor.is_null() {
                    LocalFree(descriptor);
                }
                valid
            };
            verified.then_some(()).ok_or(ConfigError::PrivacyUnverified)
        }

        pub(super) fn create_directory(&self, path: &Path) -> Result<DirectoryGuard, ConfigError> {
            let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
            let inheritance = OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE;
            self.with_attributes(inheritance, |attributes| {
                // SAFETY: wide 以 NUL 终止，attributes 活过调用。
                (unsafe { CreateDirectoryW(wide.as_ptr(), attributes) } != 0)
                    .then_some(())
                    .ok_or(ConfigError::Filesystem)
            })?;
            let result =
                open_directory(path, FILE_READ_ATTRIBUTES | READ_CONTROL).and_then(|guard| {
                    self.check_acl(&guard, inheritance)?;
                    Ok(guard)
                });
            if result.is_err() {
                let _ = fs::remove_dir(path);
            }
            result
        }

        pub(super) fn create_file(&self, path: &Path) -> Result<File, ConfigError> {
            let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
            let file = self.with_attributes(0, |attributes| {
                // SAFETY: 路径和安全描述符活过调用，CREATE_NEW 不会打开旧对象。
                let raw = unsafe {
                    CreateFileW(
                        wide.as_ptr(),
                        GENERIC_WRITE | READ_CONTROL,
                        0,
                        attributes,
                        CREATE_NEW,
                        FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
                        null_mut(),
                    )
                };
                if raw == INVALID_HANDLE_VALUE {
                    return Err(ConfigError::Filesystem);
                }
                // SAFETY: CreateFileW 成功时返回由调用方关闭的拥有型句柄。
                Ok(unsafe { File::from_raw_handle(raw) })
            })?;
            if let Err(error) = self.check_acl(&file, 0) {
                drop(file);
                let _ = fs::remove_file(path);
                return Err(error);
            }
            Ok(file)
        }
    }
}

#[cfg(unix)]
mod private {
    use super::*;
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};

    pub(super) type DirectoryGuard = ();
    pub(super) type RootGuard = ();
    pub(super) struct LocalAccount;

    pub(super) fn redirected(metadata: &fs::Metadata) -> bool {
        metadata.file_type().is_symlink()
    }

    pub(super) fn hold_root(root: &Path) -> Result<RootGuard, ConfigError> {
        let mode = root
            .metadata()
            .map_err(|_| ConfigError::InvalidManagedRoot)?
            .permissions()
            .mode();
        if mode & 0o022 != 0 {
            return Err(ConfigError::InvalidManagedRoot);
        }
        Ok(())
    }

    impl LocalAccount {
        pub(super) fn current() -> Result<Self, ConfigError> {
            Ok(Self)
        }

        pub(super) fn create_directory(&self, path: &Path) -> Result<DirectoryGuard, ConfigError> {
            fs::DirBuilder::new()
                .mode(0o700)
                .create(path)
                .map_err(|_| ConfigError::Filesystem)?;
            let private = fs::symlink_metadata(path).is_ok_and(|info| {
                info.is_dir() && !redirected(&info) && info.permissions().mode() & 0o077 == 0
            });
            if !private {
                let _ = fs::remove_dir(path);
                return Err(ConfigError::PrivacyUnverified);
            }
            Ok(())
        }

        pub(super) fn create_file(&self, path: &Path) -> Result<File, ConfigError> {
            let file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(path)
                .map_err(|_| ConfigError::Filesystem)?;
            if !file
                .metadata()
                .is_ok_and(|info| info.is_file() && info.permissions().mode() & 0o077 == 0)
            {
                drop(file);
                let _ = fs::remove_file(path);
                return Err(ConfigError::PrivacyUnverified);
            }
            Ok(file)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    const FIXTURE_KEY: &str = "fixture-only:quoted-\"-key";

    struct Sandbox(PathBuf);
    impl Sandbox {
        fn new() -> Self {
            let parent =
                option_env!("CARGO_MANIFEST_DIR").expect("Cargo fixture has a manifest directory");
            let root =
                Path::new(parent).join(format!("zcode-fixture-{}", uuid::Uuid::new_v4().simple()));
            fs::create_dir(&root).expect("create isolated test directory");
            Self(root)
        }
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = fs::remove_dir(&self.0);
        }
    }

    fn fixture_rule() -> ZcodeProviderRule {
        ZcodeProviderRule::new(
            ModelApi::OpenaiChatCompletions,
            "tenant-1",
            "native/models/alpha",
            "https://example.invalid/proxy/v1",
        )
        .unwrap()
    }

    #[test]
    fn rule_document_uses_precise_api_and_native_identity() {
        for (api, expected) in [
            (ModelApi::OpenaiChatCompletions, "openai-chat-completions"),
            (ModelApi::OpenaiResponses, "openai-responses"),
            (ModelApi::AnthropicMessages, "anthropic-messages"),
        ] {
            let endpoint = "http://[::1]:3124/a/v1";
            let rule =
                ZcodeProviderRule::new(api, "tenant-1", "native/models/alpha", endpoint).unwrap();
            let mut out = Vec::new();
            rule.write_json(&mut out, FIXTURE_KEY).unwrap();
            let val: Value = serde_json::from_slice(&out).unwrap();
            assert_eq!(val["schemaVersion"], 1);
            let model = &val["config"]["defaultModelSelection"];
            assert_eq!(model["providerId"], "tenant-1");
            assert_eq!(model["modelId"], "native/models/alpha");
            let rules = &val["config"]["providerConfigRules"]["providerRules"];
            assert_eq!(rules.as_array().unwrap().len(), 1);
            assert_eq!(
                rules[0]["config"]["personalModelIds"],
                json!(["native/models/alpha"])
            );
            assert_eq!(
                rules[0]["config"]["api"],
                json!({"type": expected, "baseUrl": endpoint})
            );
            assert_eq!(
                rules[0]["config"]["access"],
                json!({"type": "api-key", "apiKey": FIXTURE_KEY})
            );
            assert!(!String::from_utf8(out).unwrap().contains("ZCODE_BASE_URL"));
        }
    }

    #[test]
    fn rejects_unsafe_addresses_without_echoing_inputs() {
        for address in [
            "https://account:leaked-value@example.invalid/v1",
            "https://@example.invalid/v1",
            "https://example.invalid/v1?auth=leaked-value",
            "https://example.invalid/v1#secret",
            "https:///example.invalid",
            "https://example.invalid\\host",
            "file:///private/path",
            " https://example.invalid",
            "https://ex\nample.invalid",
        ] {
            let result = ZcodeProviderRule::new(ModelApi::OpenaiResponses, "p", "native", address);
            let error = match result {
                Err(error) => error,
                Ok(_) => panic!("accepted malformed model URL"),
            };
            assert_eq!(error, ConfigError::InvalidModelAddress);
            assert!(!format!("{error} {error:?}").contains("leaked-value"));
        }
    }

    #[test]
    fn rejects_bad_credentials_and_relative_root_without_writing() {
        let fixture = Sandbox::new();
        let rule = fixture_rule();
        for key in ["", " ", "${ZCODE_PROVIDER_KEY}", "key\nsecond-header"] {
            match rule.write(&fixture.0, key) {
                Err(ConfigError::InvalidCredential) => (),
                _ => panic!("expected credential refusal before touching the filesystem"),
            }
        }
        assert_eq!(fs::read_dir(&fixture.0).unwrap().count(), 0);
        assert!(matches!(
            rule.write(Path::new("relative"), FIXTURE_KEY),
            Err(ConfigError::InvalidManagedRoot)
        ));
    }

    #[test]
    fn managed_config_is_private_unique_and_leaves_other_files_in_place() {
        let fixture = Sandbox::new();
        let managed = fixture.0.join("受管 配置");
        let original = fixture.0.join("profile.json");
        fs::create_dir(&managed).unwrap();
        fs::write(&original, b"original profile").unwrap();
        let rule = fixture_rule();
        let first = rule
            .write(&managed, FIXTURE_KEY)
            .unwrap_or_else(|error| panic!("write failed: {error}"));
        let second = rule
            .write(&managed, "second-fixture-only")
            .unwrap_or_else(|error| panic!("write failed: {error}"));
        let one = first.path().to_path_buf();
        let two = second.path().to_path_buf();
        assert_ne!(one.parent(), two.parent());
        assert_eq!(
            one.parent().unwrap().parent().unwrap(),
            managed.canonicalize().unwrap()
        );
        assert_eq!(one.file_name().unwrap(), PUBLISHED);
        assert!(!one.with_file_name(STAGING).exists());
        let value: Value = serde_json::from_slice(&fs::read(&one).unwrap()).unwrap();
        assert_eq!(
            value["config"]["providerConfigRules"]["providerRules"][0]["config"]["access"]
                ["apiKey"],
            FIXTURE_KEY
        );
        drop(first);
        assert!(!one.parent().unwrap().exists());
        assert!(two.is_file());
        drop(second);
        assert!(!two.parent().unwrap().exists());
        assert_eq!(fs::read(&original).unwrap(), b"original profile");
        fs::remove_file(original).unwrap();
        fs::remove_dir(managed).unwrap();
    }
}

//! Native scoped artifact I/O. Pins stay alive until the final file is closed.
use std::{
    fs::{File, OpenOptions},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};

pub struct ScopedParent {
    target: PathBuf,
    _ancestors: Vec<File>,
}

#[cfg(windows)]
fn normal(path: &Path) -> Result<PathBuf, String> {
    let text = path.to_str().ok_or("本地路径编码无效")?;
    let text = text.strip_prefix("\\\\?\\").unwrap_or(text);
    let bytes = text.as_bytes();
    if bytes.len() < 3
        || !bytes[0].is_ascii_alphabetic()
        || bytes[1] != b':'
        || ![b'\\', b'/'].contains(&bytes[2])
        || text[2..].contains(':')
    {
        return Err("受管制品只支持本机绝对磁盘路径".into());
    }
    let path = PathBuf::from(text);
    if path
        .components()
        .any(|p| matches!(p, Component::ParentDir | Component::CurDir))
    {
        return Err("本地路径含点段".into());
    }
    Ok(path)
}

/// 展开 8.3 短名（如 CI 临时目录的 `RUNNER~1`）为真实长名，不解析链接/junction。
/// 用于区分“纯词法差异”与“路径已变化或含链接”。
#[cfg(windows)]
fn long_path(path: &Path) -> Result<PathBuf, String> {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    #[link(name = "kernel32")]
    extern "system" {
        fn GetLongPathNameW(short: *const u16, long: *mut u16, len: u32) -> u32;
    }
    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut buffer = vec![0u16; 32768];
    let length =
        unsafe { GetLongPathNameW(wide.as_ptr(), buffer.as_mut_ptr(), buffer.len() as u32) };
    if length == 0 || length as usize >= buffer.len() {
        return Err("本地路径无法归一化".into());
    }
    buffer.truncate(length as usize);
    Ok(PathBuf::from(std::ffi::OsString::from_wide(&buffer)))
}

#[cfg(windows)]
fn pin(path: &Path, scoped: bool) -> Result<File, String> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    let file = OpenOptions::new()
        .access_mode(if scoped { 0x10080 } else { 0x80 })
        .share_mode(1)
        .custom_flags(0x02000000 | 0x00200000)
        .open(path)
        .map_err(|e| format!("无法锁定制品父目录：{e}"))?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_dir() || meta.file_attributes() & 0x400 != 0 {
        return Err("制品父目录含链接或不是目录".into());
    }
    Ok(file)
}

impl ScopedParent {
    pub fn open(root: &Path, relative: &str) -> Result<Self, String> {
        crate::ssh::managed::relative(relative)?;
        if relative.split('/').any(|part| {
            part.ends_with('.')
                || part.ends_with(' ')
                || part.chars().any(|c| "<>\"|?*".contains(c))
        }) {
            return Err("本地路径含不明确文件名".into());
        }
        #[cfg(windows)]
        {
            let root = normal(root)?;
            let target = root.join(relative);
            let parent = target.parent().ok_or("制品没有父目录")?;
            let mut ancestors = Vec::new();
            let mut cursor = PathBuf::new();
            for part in parent.components() {
                cursor.push(part.as_os_str());
                if matches!(part, Component::RootDir | Component::Normal(_)) {
                    ancestors.push(pin(&cursor, cursor.starts_with(&root))?);
                }
            }
            // Every ancestor is pinned before canonical comparison; none can be renamed
            // or turned into a junction while the final object is acquired/used.
            // 8.3 短名/大小写是纯词法差异：先展开为长名再比较；junction/symlink
            // 不会被 GetLongPathNameW 解析，仍与 canonical 路径不同而被拒绝。
            let canonical = normal(&root.canonicalize().map_err(|e| e.to_string())?)?;
            let lexical = normal(&long_path(&root)?)?;
            if lexical.to_string_lossy().to_lowercase()
                != canonical.to_string_lossy().to_lowercase()
            {
                return Err("项目根包含链接或已变化".into());
            }
            Ok(Self {
                target,
                _ancestors: ancestors,
            })
        }
        #[cfg(not(windows))]
        {
            let _ = root;
            Err("受管本地制品I/O尚未验证本平台的原子句柄能力".into())
        }
    }
    #[cfg(windows)]
    fn file(&self, create: bool) -> Result<File, String> {
        use std::os::windows::{
            ffi::OsStrExt,
            fs::MetadataExt,
            io::{AsRawHandle, FromRawHandle},
        };
        let parent = self._ancestors.last().ok_or("缺少受管父目录句柄")?;
        let name = self.target.file_name().ok_or("缺少制品文件名")?;
        let mut wide: Vec<u16> = name.encode_wide().collect();
        if wide.len() > 32767 {
            return Err("制品文件名过长".into());
        }
        #[repr(C)]
        struct UnicodeString {
            length: u16,
            maximum: u16,
            buffer: *mut u16,
        }
        #[repr(C)]
        struct ObjectAttributes {
            length: u32,
            root: *mut std::ffi::c_void,
            name: *mut UnicodeString,
            attributes: u32,
            security: *mut std::ffi::c_void,
            qos: *mut std::ffi::c_void,
        }
        #[repr(C)]
        struct IoStatus {
            status: usize,
            information: usize,
        }
        #[link(name = "ntdll")]
        extern "system" {
            fn NtCreateFile(
                handle: *mut *mut std::ffi::c_void,
                access: u32,
                attrs: *mut ObjectAttributes,
                status: *mut IoStatus,
                allocation: *mut i64,
                file_attrs: u32,
                share: u32,
                disposition: u32,
                options: u32,
                ea: *mut std::ffi::c_void,
                ea_length: u32,
            ) -> i32;
            fn RtlNtStatusToDosError(status: i32) -> u32;
        }
        let mut name = UnicodeString {
            length: (wide.len() * 2) as u16,
            maximum: (wide.len() * 2) as u16,
            buffer: wide.as_mut_ptr(),
        };
        let mut attrs = ObjectAttributes {
            length: std::mem::size_of::<ObjectAttributes>() as u32,
            root: parent.as_raw_handle(),
            name: &mut name,
            attributes: 0x40,
            security: std::ptr::null_mut(),
            qos: std::ptr::null_mut(),
        };
        let mut status = IoStatus {
            status: 0,
            information: 0,
        };
        let mut handle = std::ptr::null_mut();
        let access = if create { 0x40000000 } else { 0x80000000 };
        // FILE_CREATE vs FILE_OPEN, NON_DIRECTORY|SYNCHRONOUS_NONALERT|OPEN_REPARSE_POINT.
        let result = unsafe {
            NtCreateFile(
                &mut handle,
                access | 0x100080,
                &mut attrs,
                &mut status,
                std::ptr::null_mut(),
                0,
                1,
                if create { 2 } else { 1 },
                0x200060,
                std::ptr::null_mut(),
                0,
            )
        };
        if result < 0 {
            return Err(format!(
                "原子制品打开失败：{}",
                std::io::Error::from_raw_os_error(unsafe { RtlNtStatusToDosError(result) } as i32)
            ));
        }
        let file = unsafe { File::from_raw_handle(handle) };
        let meta = file.metadata().map_err(|e| e.to_string())?;
        if !meta.is_file() || meta.file_attributes() & 0x400 != 0 {
            return Err("制品不是普通文件或含链接".into());
        }
        Ok(file)
    }
    #[cfg(not(windows))]
    fn file(&self, _create: bool) -> Result<File, String> {
        Err("本平台不支持受管制品句柄".into())
    }
    pub fn check_new(&self) -> Result<(), String> {
        // This is only a planning precheck. Actual creation is FILE_CREATE relative
        // to the still-pinned parent and can never overwrite a raced-in object.
        match std::fs::symlink_metadata(&self.target) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Ok(_) => Err("本地目标已存在，下载不覆盖文件".into()),
            Err(e) => Err(e.to_string()),
        }
    }
    pub fn read(&self, max: usize) -> Result<Vec<u8>, String> {
        let file = self.file(false)?;
        let mut bytes = Vec::new();
        file.take(max as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() > max {
            return Err("制品大小超限".into());
        }
        Ok(bytes)
    }
    pub fn write_new(&self, bytes: &[u8]) -> Result<(), String> {
        let mut file = self.file(true)?;
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|e| format!("制品写入未完成，结果需核实：{e}"))
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn pinned_parent_prevents_swap_and_create_never_overwrites() {
        let root = std::env::temp_dir().join(crate::models::new_id("cr107-pinned"));
        std::fs::create_dir_all(root.join("nested")).unwrap();
        let pinned = ScopedParent::open(&root, "nested/artifact").unwrap();
        assert!(std::fs::rename(root.join("nested"), root.join("moved")).is_err());
        assert!(std::fs::rename(&root, root.with_extension("moved")).is_err());
        pinned.write_new(b"payload").unwrap();
        assert!(pinned.write_new(b"overwrite").is_err());
        assert_eq!(pinned.read(64).unwrap(), b"payload");
        drop(pinned);
        std::fs::rename(root.join("nested"), root.join("moved")).unwrap();
        assert_eq!(
            std::fs::read(root.join("moved/artifact")).unwrap(),
            b"payload"
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}

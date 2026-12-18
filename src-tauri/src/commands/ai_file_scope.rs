//! FEAT-023: shared project/session, knowledge and private-data boundary for AI files.
use super::ToolContext;
use crate::commands::fs::guard::{self, RootedPath};
use rusqlite::Connection;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

#[derive(Clone, Debug, PartialEq, Eq)]
struct LibraryScope {
    id: String,
    source: String,
    lexical_root: PathBuf,
    canonical_root: Option<PathBuf>,
    enabled: bool,
    readable: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct AccessPolicy {
    project_id: String,
    project_root: String,
    data_root: PathBuf,
    worktree_mirror: Option<(PathBuf, PathBuf)>,
    libraries: Vec<LibraryScope>,
    /// 子代次搜索范围中由父会话授权的额外目录。
    extra_roots: Vec<PathBuf>,
}

/// Canonical paths use a common prefix form; Windows comparisons are component-wise
/// and case-insensitive, so `data-other` cannot match the protected `data` directory.
pub(crate) fn within(path: &Path, root: &Path) -> bool {
    #[cfg(windows)]
    {
        let mut path = path.components();
        root.components().all(|part| {
            path.next().is_some_and(|candidate| {
                candidate.as_os_str().to_string_lossy().to_lowercase()
                    == part.as_os_str().to_string_lossy().to_lowercase()
            })
        })
    }
    #[cfg(not(windows))]
    {
        path.starts_with(root)
    }
}

pub(crate) fn lexical_absolute(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err("KNOWLEDGE_SCOPE_UNVERIFIABLE: 知识库路径不是绝对目录".into());
    }
    let mut result = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                if !matches!(result.components().next_back(), Some(Component::Normal(_))) {
                    return Err("KNOWLEDGE_SCOPE_UNVERIFIABLE: 知识库路径越界".into());
                }
                result.pop();
            }
            other => result.push(other.as_os_str()),
        }
    }
    // A stale/unavailable directory must not lose its protected lexical boundary.
    // Resolve the closest existing ancestor, preserving any missing tail.
    let mut ancestor = result.clone();
    let mut tail = Vec::new();
    loop {
        if let Ok(mut canonical) = fs::canonicalize(&ancestor) {
            for part in tail.iter().rev() {
                canonical.push(part);
            }
            return Ok(canonical);
        }
        let Some(name) = ancestor.file_name().map(|s| s.to_os_string()) else {
            return Ok(result);
        };
        tail.push(name);
        if !ancestor.pop() {
            return Ok(result);
        }
    }
}

fn safe_request(path: &Path) -> Result<(), String> {
    for part in path.components() {
        match part {
            Component::ParentDir => return Err("PATH_ESCAPE".into()),
            Component::Normal(name) => {
                let name = name.to_str().ok_or("PATH_NON_UNICODE")?;
                if name.contains([':', '\0']) {
                    return Err("PATH_DEVICE_OR_STREAM".into());
                }
                #[cfg(windows)]
                {
                    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
                    if matches!(
                        stem.as_str(),
                        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
                    ) || ["COM", "LPT"].iter().any(|prefix| {
                        stem.strip_prefix(prefix)
                            .is_some_and(|n| n.len() == 1 && matches!(n.as_bytes()[0], b'1'..=b'9'))
                    }) {
                        return Err("PATH_DEVICE_OR_STREAM".into());
                    }
                }
            }
            #[cfg(windows)]
            Component::Prefix(prefix) => {
                if matches!(
                    prefix.kind(),
                    std::path::Prefix::DeviceNS(_) | std::path::Prefix::Verbatim(_)
                ) {
                    return Err("PATH_DEVICE_OR_STREAM".into());
                }
            }
            _ => {}
        }
    }
    Ok(())
}

impl AccessPolicy {
    pub(crate) fn load(
        conn: &Connection,
        ctx: &ToolContext,
        project: &str,
    ) -> Result<Self, String> {
        if !cfg!(windows) {
            return Err("SAFE_PLATFORM_UNAVAILABLE: 此平台尚无受检的文件句柄隔离实现".into());
        }
        if ctx.project_id.as_deref() != Some(project) {
            return Err("文件项目与可信会话绑定不一致".into());
        }
        if let Some(session) = ctx.session_id.as_deref() {
            super::validate_context(conn, ctx, session)?;
        }
        let project_root = super::project_root_uri(conn, project)?
            .to_string_lossy()
            .to_string();
        let child_scope = crate::commands::search_tools::trusted_search_scope_on(conn, ctx)?;
        let parent_session = child_scope.as_ref().and_then(|(scope, _)| scope["parentSessionId"].as_str());
        let extra_roots = child_scope
            .as_ref()
            .and_then(|(scope, _)| scope["extraDirs"].as_array())
            .map(|dirs| {
                dirs.iter()
                    .filter_map(serde_json::Value::as_str)
                    .filter_map(|path| fs::canonicalize(path).ok())
                    .filter(|path| path.is_dir())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let worktree_mirror =
            crate::commands::chat_worktree::active(conn, project, parent_session.or(ctx.session_id.as_deref()))?
                .map(|binding| (binding.cwd().to_path_buf(), binding.source().to_path_buf()));
        let data_root = fs::canonicalize(&ctx.data_dir)
            .map_err(|_| "PRIVATE_DATA_SCOPE_UNVERIFIABLE: 应用私密数据目录无法核验")?;
        if !data_root.is_dir() {
            return Err("PRIVATE_DATA_SCOPE_UNVERIFIABLE: 应用私密数据目录无效".into());
        }
        let mut query = conn
            .prepare(
                "SELECT l.id,l.sourceRef,l.enabled,COALESCE(g.readAllowed,0)
             FROM knowledge_library l LEFT JOIN project_library_grant g
             ON g.libraryId=l.id AND g.projectId=?1 ORDER BY l.id",
            )
            .map_err(|e| e.to_string())?;
        let rows = query
            .query_map([project], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut libraries = Vec::new();
        for row in rows {
            let (id, source, enabled, readable) = row.map_err(|e| e.to_string())?;
            let lexical_root = lexical_absolute(Path::new(&source))?;
            let canonical_root = fs::canonicalize(&source).ok().filter(|p| p.is_dir());
            libraries.push(LibraryScope {
                id,
                source,
                lexical_root,
                canonical_root,
                enabled: enabled != 0,
                readable: readable != 0,
            });
        }
        Ok(Self {
            project_id: project.into(),
            project_root,
            data_root,
            worktree_mirror,
            libraries,
            extra_roots,
        })
    }

    pub(crate) fn ensure_current(
        &self,
        conn: &Connection,
        ctx: &ToolContext,
    ) -> Result<(), String> {
        if Self::load(conn, ctx, &self.project_id)? != *self {
            return Err("FILE_SCOPE_CHANGED: 文件授权或来源目录已变化，请重新检索".into());
        }
        Ok(())
    }

    pub(crate) fn project_root(&self) -> &Path {
        Path::new(&self.project_root)
    }

    pub(crate) fn working_root(&self) -> &Path {
        self.worktree_mirror
            .as_ref()
            .map(|(cwd, _)| cwd.as_path())
            .unwrap_or_else(|| self.project_root())
    }

    fn authorize(&self, canonical: &Path) -> Result<(), String> {
        if within(canonical, &self.data_root) {
            return Err("PRIVATE_DATA_DENIED: 禁止读取应用私密配置目录".into());
        }
        let source_equivalent = self.worktree_mirror.as_ref().and_then(|(cwd, source)| {
            canonical
                .strip_prefix(cwd)
                .ok()
                .map(|relative| source.join(relative))
        });
        if source_equivalent.as_ref().is_some_and(|source| within(source,&self.data_root)) {
            return Err("PRIVATE_DATA_DENIED: 禁止读取应用私密配置的 Worktree 镜像".into());
        }
        let matches_root = |root: &Path| {
            within(canonical, root)
                || source_equivalent
                    .as_ref()
                    .is_some_and(|source| within(source, root))
        };
        for library in &self.libraries {
            if library
                .canonical_root
                .as_ref()
                .is_some_and(|root| matches_root(root))
            {
                if !library.enabled || !library.readable {
                    return Err("KNOWLEDGE_DENIED: 文件位于未授权或停用的知识库".into());
                }
            } else if library.canonical_root.is_none() && matches_root(&library.lexical_root) {
                return Err("KNOWLEDGE_SCOPE_UNVERIFIABLE: 知识库范围无法核验".into());
            }
        }
        if self.extra_roots.iter().any(|root| within(canonical, root)) {
            return Ok(());
        }
        Ok(())
    }

    /// Used only to prune enumeration. Every returned file is opened with a pinned scope.
    pub(crate) fn visible_entry(&self, path: &Path) -> bool {
        if safe_request(path).is_err() {
            return false;
        }
        if path.ancestors().any(|parent| {
            fs::symlink_metadata(parent)
                .map(|meta| guard::reparse(&meta))
                .unwrap_or(true)
        }) {
            return false;
        }
        fs::canonicalize(path)
            .ok()
            .is_some_and(|path| self.authorize(&path).is_ok())
    }

    pub(crate) fn open(&self, root: &Path, target: &Path) -> Result<CheckedFile, String> {
        safe_request(target)?;
        let scope = RootedPath::new(
            root.to_str().ok_or("ROOT_NON_UNICODE")?,
            target.to_str().ok_or("PATH_NON_UNICODE")?,
            false,
        )?;
        self.authorize(&scope.path)?;
        let file = scope.read()?;
        reject_hardlinks(&file)?;
        let identity = guard::identity(&file)?;
        Ok(CheckedFile {
            scope,
            file,
            identity,
        })
    }
}

pub(crate) struct CheckedFile {
    scope: RootedPath,
    file: File,
    identity: String,
}

#[derive(Clone)]
pub(crate) struct PathProof {
    root: PathBuf,
    path: PathBuf,
    identity: String,
    content: Option<(u64, String)>,
}

impl CheckedFile {
    pub(crate) fn path(&self) -> &Path {
        &self.scope.path
    }

    pub(crate) fn bytes(&self, max: u64) -> Result<Vec<u8>, String> {
        if self.file.metadata().map_err(|e| e.to_string())?.len() > max {
            return Err("FILE_TOO_LARGE: 文件超过读取预算".into());
        }
        let mut bytes = Vec::new();
        (&self.file)
            .take(max + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 > max {
            return Err("FILE_TOO_LARGE: 文件读取时超过预算".into());
        }
        self.verify()?;
        Ok(bytes)
    }

    pub(crate) fn verify(&self) -> Result<(), String> {
        self.scope.verify()?;
        let current = self.scope.read()?;
        if guard::identity(&current)? != self.identity {
            return Err("FILE_SOURCE_CHANGED".into());
        }
        Ok(())
    }

    pub(crate) fn proof(&self) -> PathProof {
        PathProof {
            root: self.scope.root.clone(),
            path: self.scope.path.clone(),
            identity: self.identity.clone(),
            content: None,
        }
    }

    pub(crate) fn proof_bytes(&self, bytes: &[u8]) -> PathProof {
        let mut proof = self.proof();
        proof.content = Some((bytes.len() as u64, format!("{:x}", Sha256::digest(bytes))));
        proof
    }
}

impl PathProof {
    pub(crate) fn verify(&self, policy: &AccessPolicy) -> Result<(), String> {
        let file = policy.open(&self.root, &self.path)?;
        if file.identity != self.identity {
            return Err("FILE_SOURCE_CHANGED".into());
        }
        if let Some((length, hash)) = &self.content {
            if file.file.metadata().map_err(|e| e.to_string())?.len() != *length
                || format!("{:x}", Sha256::digest(file.bytes(*length)?)) != *hash
            {
                return Err("FILE_SOURCE_CHANGED".into());
            }
        }
        file.verify()
    }
}

pub(crate) fn reject_hardlinks(file: &File) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        #[repr(C)]
        struct Info {
            attributes: u32,
            created: [u32; 2],
            accessed: [u32; 2],
            written: [u32; 2],
            volume: u32,
            size_hi: u32,
            size_lo: u32,
            links: u32,
            index_hi: u32,
            index_lo: u32,
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn GetFileInformationByHandle(handle: *mut std::ffi::c_void, info: *mut Info) -> i32;
        }
        let mut info: Info = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err("FILE_IDENTITY_UNVERIFIABLE".into());
        }
        if info.links != 1 {
            return Err("FILE_HARDLINK_ALIAS_DENIED".into());
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if file.metadata().map_err(|e| e.to_string())?.nlink() != 1 {
            return Err("FILE_HARDLINK_ALIAS_DENIED".into());
        }
    }
    Ok(())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    struct Fixture {
        root: PathBuf,
        conn: Connection,
        ctx: ToolContext,
    }

    impl Fixture {
        fn new() -> Self {
            let root = fs::canonicalize(std::env::temp_dir())
                .unwrap()
                .join(crate::models::new_id("ai-file-scope"));
            for dir in ["data/secrets", "library", "plain", "data-other"] {
                fs::create_dir_all(root.join(dir)).unwrap();
            }
            for (path, content) in [
                ("plain/public.txt", "public"),
                ("data-other/normal.txt", "normal"),
                ("data/secrets/private.txt", "private data"),
                ("library/private.md", "private knowledge"),
            ] {
                fs::write(root.join(path), content).unwrap();
            }
            let conn = Connection::open(root.join("fixture.sqlite")).unwrap();
            conn.execute_batch("PRAGMA journal_mode=WAL;
                CREATE TABLE project(id TEXT,rootUri TEXT);
                CREATE TABLE session(id TEXT,projectId TEXT);
                CREATE TABLE knowledge_library(id TEXT,sourceRef TEXT,enabled INTEGER);
                CREATE TABLE project_library_grant(projectId TEXT,libraryId TEXT,readAllowed INTEGER);
                INSERT INTO session VALUES('s','p');").unwrap();
            conn.execute(
                "INSERT INTO project VALUES('p',?1)",
                [root.to_string_lossy().as_ref()],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO knowledge_library VALUES('k',?1,1)",
                [root.join("library").to_string_lossy().as_ref()],
            )
            .unwrap();
            let ctx = ToolContext {
                project_id: Some("p".into()),
                data_dir: root.join("data"),
                execution_feature_id: None,
                session_id: Some("s".into()),
            };
            Self { root, conn, ctx }
        }
        fn policy(&self) -> AccessPolicy {
            AccessPolicy::load(&self.conn, &self.ctx, "p").unwrap()
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            // Only this UUID fixture root is removed; no user paths are accepted here.
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn independent_library_read_and_private_data_rules_apply_to_exact_files() {
        let f = Fixture::new();
        let policy = f.policy();
        for path in ["library/private.md", "data/secrets/private.txt"] {
            assert!(policy.open(&f.root, Path::new(path)).is_err(), "{path}");
            assert!(!policy.visible_entry(&f.root.join(path)));
        }
        for path in ["plain/public.txt", "data-other/normal.txt"] {
            let file = policy.open(&f.root, Path::new(path)).unwrap();
            assert!(!file.bytes(1024).unwrap().is_empty());
            file.verify().unwrap();
        }
        f.conn
            .execute("INSERT INTO project_library_grant VALUES('p','k',1)", [])
            .unwrap();
        assert!(policy.ensure_current(&f.conn, &f.ctx).is_err());
        let readable = f.policy();
        assert_eq!(
            readable
                .open(&f.root, Path::new("library/private.md"))
                .unwrap()
                .bytes(1024)
                .unwrap(),
            b"private knowledge"
        );
        f.conn
            .execute("UPDATE knowledge_library SET enabled=0", [])
            .unwrap();
        assert!(f
            .policy()
            .open(&f.root, Path::new("library/private.md"))
            .is_err());
    }

    #[test]
    fn cr166_worktree_mirrors_cannot_read_private_or_ungranted_knowledge_files() {
        let fixture = Fixture::new();
        let worktree = fixture.root.join("worktree");
        for (path,text) in [("data/secrets/private.txt","private mirror"),("library/private.md","knowledge mirror"),("plain/public.txt","public mirror")] {
            fs::create_dir_all(worktree.join(path).parent().unwrap()).unwrap();
            fs::write(worktree.join(path),text).unwrap();
        }
        let mut policy = fixture.policy();
        policy.worktree_mirror = Some((fs::canonicalize(&worktree).unwrap(),fs::canonicalize(&fixture.root).unwrap()));
        let error = policy.open(&worktree,Path::new("data/secrets/private.txt")).err().unwrap();
        assert!(error.starts_with("PRIVATE_DATA_DENIED"));
        assert!(policy.open(&worktree,Path::new("library/private.md")).is_err());
        assert_eq!(policy.open(&worktree,Path::new("plain/public.txt")).unwrap().bytes(1024).unwrap(),b"public mirror");
        assert!(!policy.visible_entry(&worktree.join("data/secrets/private.txt")));
        fixture.conn.execute("INSERT INTO project_library_grant VALUES('p','k',1)",[]).unwrap();
        let mut readable = fixture.policy();
        readable.worktree_mirror = Some((fs::canonicalize(&worktree).unwrap(),fs::canonicalize(&fixture.root).unwrap()));
        assert_eq!(readable.open(&worktree,Path::new("library/private.md")).unwrap().bytes(1024).unwrap(),b"knowledge mirror");
        assert!(readable.open(&worktree,Path::new("data/secrets/private.txt")).is_err());
    }

    #[test]
    fn another_sqlite_connection_revokes_before_cached_bytes_can_return() {
        let f = Fixture::new();
        f.conn
            .execute("INSERT INTO project_library_grant VALUES('p','k',1)", [])
            .unwrap();
        let policy = f.policy();
        let file = policy
            .open(&f.root, Path::new("library/private.md"))
            .unwrap();
        assert_eq!(file.bytes(1024).unwrap(), b"private knowledge");
        let writer = Connection::open(f.root.join("fixture.sqlite")).unwrap();
        writer
            .execute("UPDATE project_library_grant SET readAllowed=0", [])
            .unwrap();
        assert!(policy.ensure_current(&f.conn, &f.ctx).is_err());
        assert!(f
            .policy()
            .open(&f.root, Path::new("library/private.md"))
            .is_err());
        writer
            .execute("UPDATE session SET projectId='other'", [])
            .unwrap();
        assert!(AccessPolicy::load(&f.conn, &f.ctx, "p").is_err());
    }

    #[test]
    fn aliases_streams_traversal_and_case_changes_cannot_bypass_scope() {
        use std::os::windows::process::CommandExt;
        let f = Fixture::new();
        let policy = f.policy();
        for path in [
            "../outside",
            "plain/public.txt:stream",
            "plain/NUL",
            "plain/COM1.txt",
        ] {
            assert!(policy.open(&f.root, Path::new(path)).is_err(), "{path}");
        }
        fs::hard_link(
            f.root.join("data/secrets/private.txt"),
            f.root.join("plain/alias.txt"),
        )
        .unwrap();
        assert!(policy.open(&f.root, Path::new("plain/alias.txt")).is_err());
        let canonical = fs::canonicalize(f.root.join("library/private.md")).unwrap();
        let lower = PathBuf::from(canonical.to_string_lossy().to_lowercase());
        assert!(policy.open(&f.root, &lower).is_err());
        let junction = f.root.join("plain/junction");
        let status = std::process::Command::new("cmd.exe")
            .creation_flags(0x08000000)
            .args(["/d", "/c", "mklink", "/J"])
            .arg(&junction)
            .arg(f.root.join("data/secrets"))
            .output()
            .unwrap();
        assert!(
            status.status.success(),
            "junction fixture creation: {:?}",
            status
        );
        assert!(!policy.visible_entry(&junction));
        assert!(policy.open(&f.root, &junction.join("private.txt")).is_err());
    }

    #[test]
    fn byte_budget_and_parent_pins_hold_during_read_and_proof_rejects_replacement() {
        let f = Fixture::new();
        let policy = f.policy();
        let proof;
        {
            let file = policy.open(&f.root, Path::new("plain/public.txt")).unwrap();
            assert!(file.bytes(2).is_err());
            assert!(fs::write(f.root.join("plain/public.txt"), "changed").is_err());
            assert!(fs::rename(f.root.join("plain"), f.root.join("moved")).is_err());
            proof = file.proof_bytes(b"public");
            file.verify().unwrap();
        }
        fs::write(f.root.join("plain/public.txt"), "change").unwrap();
        assert!(
            proof.verify(&policy).is_err(),
            "same identity with changed bytes"
        );
        fs::rename(
            f.root.join("plain/public.txt"),
            f.root.join("plain/old.txt"),
        )
        .unwrap();
        fs::write(f.root.join("plain/public.txt"), "replacement").unwrap();
        assert!(proof.verify(&policy).is_err());
        f.conn
            .execute(
                "UPDATE project SET rootUri=?1",
                [f.root.join("plain").to_string_lossy().as_ref()],
            )
            .unwrap();
        assert!(policy.ensure_current(&f.conn, &f.ctx).is_err());
    }

    #[test]
    fn stale_library_locations_keep_a_boundary_and_invalid_scopes_fail_closed() {
        let f = Fixture::new();
        let before = f.policy();
        fs::rename(f.root.join("library"), f.root.join("renamed-library")).unwrap();
        assert!(before.ensure_current(&f.conn, &f.ctx).is_err());
        let stale = f.policy();
        assert!(stale.open(&f.root, Path::new("plain/public.txt")).is_ok());
        fs::create_dir(f.root.join("library")).unwrap();
        fs::write(f.root.join("library/private.md"), "new unauthorized bytes").unwrap();
        assert!(stale.ensure_current(&f.conn, &f.ctx).is_err());
        assert!(f
            .policy()
            .open(&f.root, Path::new("library/private.md"))
            .is_err());
        f.conn
            .execute(
                "UPDATE knowledge_library SET sourceRef='relative/library'",
                [],
            )
            .unwrap();
        assert!(AccessPolicy::load(&f.conn, &f.ctx, "p").is_err());
    }
}

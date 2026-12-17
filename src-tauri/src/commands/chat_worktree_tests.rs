use super::*;

struct Fixture {
    dir: PathBuf,
    temp: PathBuf,
    repo: PathBuf,
    db: PathBuf,
}

impl Fixture {
    async fn new() -> Self {
        let temp = std::env::temp_dir().canonicalize().unwrap();
        let dir = temp.join(new_id("nestcraft-cr145"));
        let repo = dir.join("源 仓库");
        fs::create_dir_all(repo.join("module")).unwrap();
        git(&repo, &["init", "-q", "-b", "main"]).await.unwrap();
        git(&repo, &["config", "--local", "core.autocrlf", "false"])
            .await
            .unwrap();
        fs::write(repo.join("module/source.txt"), b"baseline\n").unwrap();
        fs::write(repo.join(".gitignore"), b"*.private\n").unwrap();
        git(&repo, &["add", "."]).await.unwrap();
        git(
            &repo,
            &[
                "-c",
                "user.name=fixture",
                "-c",
                "user.email=fixture@example.invalid",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-m",
                "fixture",
            ],
        )
        .await
        .unwrap();
        let db = dir.join("fixture.sqlite");
        Self {
            dir,
            temp,
            repo,
            db,
        }
    }

    fn storage(&self) -> PathBuf {
        self.dir.join("managed")
    }

    fn connection(&self) -> Connection {
        let c = Connection::open(&self.db).unwrap();
        c.execute_batch("PRAGMA foreign_keys=ON;
            CREATE TABLE IF NOT EXISTS project(id TEXT PRIMARY KEY, type TEXT, rootUri TEXT);
            CREATE TABLE IF NOT EXISTS session(id TEXT PRIMARY KEY, projectId TEXT, serverId TEXT, sessionRole TEXT,
                featureId TEXT, nativeThreadRef TEXT, nativeConfirmedTurnId TEXT);
            CREATE TABLE IF NOT EXISTS message(sessionId TEXT);
            CREATE TABLE IF NOT EXISTS execution_session_turn(sessionId TEXT);
            CREATE TABLE IF NOT EXISTS knowledge_library(id TEXT,sourceRef TEXT,enabled INTEGER);
            CREATE TABLE IF NOT EXISTS project_library_grant(libraryId TEXT,projectId TEXT,readAllowed INTEGER);"
        ).unwrap();
        c.execute(
            "INSERT OR IGNORE INTO project VALUES('p','code',?1)",
            [friendly(&self.repo.join("module"))],
        )
        .unwrap();
        c.execute("INSERT OR IGNORE INTO session VALUES('one','p',NULL,'ordinary',NULL,NULL,NULL),('two','p',NULL,'ordinary',NULL,NULL,NULL),('old','p',NULL,'ordinary',NULL,NULL,NULL)", []).unwrap();
        c
    }

    async fn create_and_bind(&self, c: &Connection, session: &str) -> Binding {
        let repo = Repo::inspect(&self.repo.join("module")).await.unwrap();
        save_selection(c, session, Some(&repo.source)).unwrap();
        let pick = placement(c, session).unwrap().unwrap();
        let binding = repo.checkout(&self.storage(), None).await.unwrap();
        publish(c, session, &pick.id, &binding).unwrap();
        binding
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        if self
            .dir
            .canonicalize()
            .ok()
            .is_some_and(|path| path == self.dir && path.parent() == Some(self.temp.as_path()))
        {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }
}

#[tokio::test]
async fn real_git_keeps_source_index_branch_and_two_sessions_independent() {
    let f = Fixture::new().await;
    let c = f.connection();
    migrate(&c).unwrap();
    fs::write(f.repo.join("module/source.txt"), b"staged\n").unwrap();
    git(&f.repo, &["add", "module/source.txt"]).await.unwrap();
    fs::write(f.repo.join("module/source.txt"), b"unstaged\n").unwrap();
    fs::write(f.repo.join("module/input.private"), b"not copied").unwrap();
    fs::write(f.repo.join("module/untracked.txt"), b"not copied").unwrap();
    let before = git(&f.repo, &["status", "--porcelain", "--branch"])
        .await
        .unwrap();
    let index = fs::read(f.repo.join(".git/index")).unwrap();
    // Even with a configured checkout hook, managed worktree creation does not run it.
    fs::create_dir(f.repo.join(".git/cr145-hooks")).unwrap();
    let hook = f.repo.join(".git/cr145-hooks/post-checkout");
    fs::write(&hook, b"#!/bin/sh\nprintf triggered > should-not-exist\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let hooks = friendly(hook.parent().unwrap());
    git(&f.repo, &["config", "--local", "core.hooksPath", &hooks])
        .await
        .unwrap();

    let one = f.create_and_bind(&c, "one").await;
    let two = f.create_and_bind(&c, "two").await;
    assert_ne!(one.cwd(), two.cwd());
    assert_eq!(one.cwd().file_name().unwrap(), "module");
    assert!(git(&one.checkout, &["symbolic-ref", "-q", "HEAD"])
        .await
        .is_err());
    let list = git(&f.repo, &["worktree", "list", "--porcelain"])
        .await
        .unwrap();
    assert_eq!(list.lines().filter(|line| *line == "detached").count(), 2);
    assert!(list.contains("branch refs/heads/main"));
    for wt in [&one, &two] {
        assert_eq!(
            fs::read(wt.cwd().join("source.txt")).unwrap(),
            b"baseline\n"
        );
        assert!(!wt.cwd().join("input.private").exists());
        assert!(!wt.cwd().join("untracked.txt").exists());
        assert!(!wt.checkout.join("should-not-exist").exists());
    }
    // Launch a real child in the chosen cwd. Its relative file must appear only there.
    #[cfg(windows)]
    let mut child = std::process::Command::new("cmd.exe");
    #[cfg(windows)]
    child.args(["/d", "/c", "echo fixture>generated.txt"]);
    #[cfg(not(windows))]
    let mut child = {
        let mut cmd = std::process::Command::new("sh");
        cmd.args(["-c", "printf fixture > generated.txt"]);
        cmd
    };
    assert!(child.current_dir(one.cwd()).status().unwrap().success());
    assert!(one.cwd().join("generated.txt").is_file());
    assert!(!two.cwd().join("generated.txt").exists());
    assert!(!f.repo.join("module/generated.txt").exists());
    assert_eq!(fs::read(f.repo.join(".git/index")).unwrap(), index);
    assert_eq!(
        git(&f.repo, &["status", "--porcelain", "--branch"])
            .await
            .unwrap(),
        before
    );
    assert_eq!(
        fs::read(f.repo.join("module/source.txt")).unwrap(),
        b"unstaged\n"
    );
}

#[tokio::test]
async fn retained_binding_reopens_and_missing_or_replaced_paths_never_fall_back() {
    let f = Fixture::new().await;
    let c = f.connection();
    migrate(&c).unwrap();
    let binding = f.create_and_bind(&c, "one").await;
    let other = f.create_and_bind(&c, "two").await;
    drop(c);
    let c = f.connection();
    migrate(&c).unwrap();
    assert_eq!(
        active(&c, "p", Some("one")).unwrap().unwrap().cwd(),
        binding.cwd()
    );
    assert!(active(&c, "p", Some("old")).unwrap().is_none());
    assert!(active(&c, "different-project", Some("one")).is_err());
    let actual = friendly(&f.repo.join("module"));
    c.execute(
        "UPDATE project SET rootUri=?1 WHERE id='p'",
        [friendly(&f.repo)],
    )
    .unwrap();
    assert_eq!(active(&c, "p", Some("one")).unwrap_err(), INVALID);
    c.execute("UPDATE project SET rootUri=?1 WHERE id='p'", [&actual])
        .unwrap();
    let link = binding.checkout.join(".git");
    let original = fs::read(&link).unwrap();
    fs::copy(other.checkout.join(".git"), &link).unwrap();
    assert_eq!(active(&c, "p", Some("one")).unwrap_err(), INVALID);
    fs::write(&link, &original).unwrap();
    assert_eq!(binding.view(&actual).state, "ready");
    let path = friendly(&binding.checkout);
    git(&f.repo, &["worktree", "remove", "--", &path])
        .await
        .unwrap();
    assert_eq!(active(&c, "p", Some("one")).unwrap_err(), INVALID);
    assert_eq!(binding.view(&actual).state, "missing");
    assert_eq!(
        binding.view(&actual).path.as_deref(),
        Some(friendly(binding.cwd()).as_str())
    );
    c.execute("DELETE FROM session WHERE id='two'", []).unwrap();
    assert!(!selected(&c, "two").unwrap());
    assert!(other.cwd().join("source.txt").is_file());
}

#[tokio::test]
async fn save_cancel_and_publish_respect_scope_and_current_placement() {
    let f = Fixture::new().await;
    let c = f.connection();
    assert!(!selected(&c, "old").unwrap());
    migrate(&c).unwrap();
    migrate(&c).unwrap();
    let repo = Repo::inspect(&f.repo.join("module")).await.unwrap();
    assert_eq!(session_root(&c, "one", "p").unwrap().1, true);
    save_selection(&c, "one", Some(&repo.source)).unwrap();
    let planned = placement(&c, "one").unwrap().unwrap();
    assert!(!f.storage().exists());
    assert!(active(&c, "p", Some("one")).is_err());
    assert!(check_mode(Some(&planned), Some(false)).is_err());
    save_selection(&c, "one", None).unwrap();
    assert!(check_mode(placement(&c, "one").unwrap().as_ref(), Some(true)).is_err());
    save_selection(&c, "one", Some(&repo.source)).unwrap();
    let current = placement(&c, "one").unwrap().unwrap();
    let candidate = repo.checkout(&f.storage(), None).await.unwrap();
    assert!(publish(&c, "one", &planned.id, &candidate).is_err());
    publish(&c, "one", &current.id, &candidate).unwrap();
    let duplicate = repo.checkout(&f.storage(), None).await.unwrap();
    assert!(publish(&c, "one", &current.id, &duplicate).is_err());
    repo.remove_unused(&duplicate).await;
    assert!(!duplicate.checkout.exists());
    assert_eq!(
        active(&c, "p", Some("one")).unwrap().unwrap().cwd(),
        candidate.cwd()
    );
    save_selection(&c, "one", None).unwrap();
    assert!(selected(&c, "one").unwrap());
    c.execute("INSERT INTO message(sessionId) VALUES('old')", [])
        .unwrap();
    assert!(!session_root(&c, "old", "p").unwrap().1);
    c.execute("UPDATE session SET serverId='remote' WHERE id='two'", [])
        .unwrap();
    assert_eq!(session_root(&c, "two", "p").unwrap(), (None, false));
    c.execute("UPDATE project SET type='work' WHERE id='p'", [])
        .unwrap();
    assert!(eligible_root(&c, "p").unwrap().is_none());
}

#[tokio::test]
async fn rejects_unborn_repo_untracked_project_subdir_and_checkout_inside_source() {
    let f = Fixture::new().await;
    let unborn = f.dir.join("unborn");
    fs::create_dir(&unborn).unwrap();
    assert!(Repo::inspect(&unborn).await.is_err());
    git(&unborn, &["init", "-q"]).await.unwrap();
    assert!(Repo::inspect(&unborn).await.is_err());
    let nested = f.repo.join("not-committed");
    fs::create_dir(&nested).unwrap();
    let repo = Repo::inspect(&nested).await.unwrap();
    assert!(repo.checkout(&f.storage(), None).await.is_err());
    let result = git(&f.repo, &["worktree", "list", "--porcelain"])
        .await
        .unwrap();
    assert!(!result.lines().any(|line| line == "detached"));
    let valid_repo = Repo::inspect(&f.repo).await.unwrap();
    assert!(valid_repo
        .checkout(&f.repo.join("nested-managed"), None)
        .await
        .is_err());
    assert!(!f.repo.join("nested-managed").exists());
    assert!(valid_repo
        .checkout(&f.storage(), Some(&f.dir))
        .await
        .is_err());
}

#[tokio::test]
async fn explicit_file_references_are_rebased_but_cannot_escape() {
    let f = Fixture::new().await;
    let c = f.connection();
    migrate(&c).unwrap();
    let binding = f.create_and_bind(&c, "one").await;
    let original = friendly(&f.repo.join("module/source.txt"));
    let actual = binding.cwd().join("source.txt");
    assert_eq!(binding.reference_path(&original).unwrap(), actual);
    assert_eq!(binding.reference_path("source.txt").unwrap(), actual);
    assert_eq!(binding.reference_path(&friendly(&actual)).unwrap(), actual);
    assert!(binding.reference_path("../.gitignore").is_err());
    assert!(binding
        .reference_path(&friendly(&f.repo.join(".gitignore")))
        .is_err());
}

#[cfg(windows)]
#[tokio::test]
async fn platform_file_policy_reads_worktree_and_retains_project_knowledge_boundary() {
    use crate::commands::ai_tools::{file_scope::AccessPolicy, ToolContext};
    let f = Fixture::new().await;
    let c = f.connection();
    migrate(&c).unwrap();
    let binding = f.create_and_bind(&c, "one").await;
    fs::write(f.repo.join("module/source.txt"), b"primary only").unwrap();
    let private = f.dir.join("private");
    fs::create_dir(&private).unwrap();
    let ctx = ToolContext {
        project_id: Some("p".into()),
        session_id: Some("one".into()),
        data_dir: private,
        execution_feature_id: None,
    };
    let policy = AccessPolicy::load(&c, &ctx, "p").unwrap();
    assert_eq!(policy.working_root(), binding.cwd());
    assert_eq!(
        policy
            .open(policy.working_root(), Path::new("source.txt"))
            .unwrap()
            .bytes(1024)
            .unwrap(),
        b"baseline\n"
    );
    c.execute(
        "INSERT INTO knowledge_library VALUES('denied',?1,1)",
        [friendly(&f.repo.join("module"))],
    )
    .unwrap();
    let policy = AccessPolicy::load(&c, &ctx, "p").unwrap();
    assert!(policy
        .open(policy.working_root(), Path::new("source.txt"))
        .is_err());
}

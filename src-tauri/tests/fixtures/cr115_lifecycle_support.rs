// 跨集成测试与宿主轮次测试共用的隔离 CLI 进程夹具。

static DB_LOCK: Mutex<()> = Mutex::new(());
fn fixture_exe() -> PathBuf {
    static EXE: OnceLock<PathBuf> = OnceLock::new();
    EXE.get_or_init(|| {
        let dir = std::env::temp_dir().join(format!("nc-cr115-cli-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("fixture.rs");
        std::fs::write(&source, include_str!("cr115_cli.rs")).unwrap();
        let exe = dir.join(if cfg!(windows) {
            "fixture.exe"
        } else {
            "fixture"
        });
        assert!(std::process::Command::new("rustc")
            .arg("--edition=2021")
            .arg(&source)
            .arg("-o")
            .arg(&exe)
            .status()
            .unwrap()
            .success());
        exe
    })
    .clone()
}
struct Fixture {
    root: PathBuf,
    ctx: ToolContext,
    session: String,
    events: Arc<Mutex<Vec<Value>>>,
    channel: Channel<Value>,
    _guard: std::sync::MutexGuard<'static, ()>,
}
impl Fixture {
    fn new() -> Self {
        let guard = DB_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let root = std::env::temp_dir().join(format!("nc-cr115-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        db::init(&root.join("workbench.db")).unwrap();
        {
            let conn = db::conn().unwrap();
            let conn = conn.as_ref().unwrap();
            conn.execute("INSERT INTO project(id,name,type,rootUri,createdAt,updatedAt) VALUES('test','test','code',?1,1,1)",[root.to_string_lossy().as_ref()]).unwrap();
            for cli in ["claude", "codex", "grok"] {
                conn.execute("INSERT OR REPLACE INTO cli_sdk(id,package,enabled,installState,path,updatedAt) VALUES(?1,'fixture',1,'installed',?2,1)",rusqlite::params![cli,fixture_exe().to_string_lossy().as_ref()]).unwrap();
            }
        }
        let session = format!("test-{}", uuid::Uuid::new_v4());
        std::fs::create_dir(root.join("secrets")).unwrap();
        std::fs::write(
            root.join("secrets/secrets.json"),
            r#"{"cr115-key":"CR115_TEST_SECRET_NEVER_RETURN"}"#,
        )
        .unwrap();
        {
            let conn = db::conn().unwrap();
            let conn = conn.as_ref().unwrap();
            conn.execute_batch("INSERT INTO provider(id,name,protocol,createdAt,updatedAt) VALUES('cr115-provider','fixture','openai',1,1);
                INSERT INTO model(id,providerId,modelId,displayName,createdAt) VALUES('cr115-model','cr115-provider','cr115-model','fixture',1);
                INSERT INTO provider_endpoint(id,providerId,protocol,baseUrl,createdAt) VALUES('cr115-openai','cr115-provider','openai','https://cr115.invalid/v1',1),('cr115-anthropic','cr115-provider','anthropic','https://cr115.invalid',1);
                INSERT INTO provider_key(id,providerId,secretRef,protocol,createdAt) VALUES('cr115-openai-key','cr115-provider','cr115-key','Chat',1),('cr115-anthropic-key','cr115-provider','cr115-key','Anthropic',1);").unwrap();
            conn.execute("INSERT INTO session(id,projectId,providerId,modelId,effort,runner,createdAt,updatedAt) VALUES(?1,'test','cr115-provider','cr115-model','medium','platform',1,1)",[&session]).unwrap();
        }
        let ctx = ToolContext {
            project_id: Some("test".into()),
            data_dir: root.clone(),
            execution_feature_id: None,
            session_id: Some(session.clone()),
        };
        let events: Arc<Mutex<Vec<Value>>> = Default::default();
        let received = events.clone();
        let channel = Channel::new(move |body| {
            if let InvokeResponseBody::Json(text) = body {
                received
                    .lock()
                    .unwrap()
                    .push(serde_json::from_str(&text).unwrap());
            }
            Ok(())
        });
        Self {
            root,
            ctx,
            session,
            events,
            channel,
            _guard: guard,
        }
    }
    fn spawn(&self, cli: &str, task: &str, abort: &watch::Receiver<bool>) -> AgentSnapshot {
        spawn_cli_subagent(
            &self.ctx,
            &self.session,
            &json!({"cli":cli,"task":task}),
            &self.channel,
            abort,
            None,
        )
        .unwrap()
    }
    async fn done(&self, abort: &watch::Receiver<bool>) -> Vec<AgentSnapshot> {
        let rows = wait_subagents(&self.session, None, Some(Duration::from_secs(10)), abort).await;
        assert!(
            rows.iter().all(|r| r.status != "running"),
            "{}",
            serde_json::to_string(&rows).unwrap()
        );
        rows
    }
}
fn assert_no_stderr(rows: &[AgentSnapshot], events: &[Value]) {
    assert!(!serde_json::to_string(rows)
        .unwrap()
        .contains("PRIVATE_STDERR"));
    assert!(!serde_json::to_string(events)
        .unwrap()
        .contains("PRIVATE_STDERR"));
}


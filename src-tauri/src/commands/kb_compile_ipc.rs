//! FEAT-029 owner-only IPC and provider/source adapters. Parent module is the real
//! knowledge::compile_host; no model-supplied actor, endpoint, credential or root.
use super::*;

#[derive(Clone)]
struct OwnerCapability {
    window: tauri::WebviewWindow,
    actor: String,
    alive: Arc<AtomicBool>,
}
static OWNERS: OnceLock<Mutex<HashMap<String, (String, Arc<AtomicBool>)>>> = OnceLock::new();
fn trusted_owner_url(url: &tauri::Url, development: Option<&tauri::Url>) -> bool {
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    if (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        || (["http", "https"].contains(&url.scheme())
            && url.host_str() == Some("tauri.localhost")
            && url.port().is_none())
    {
        return true;
    }
    development.is_some_and(|dev| {
        url.origin() == dev.origin()
            && ["localhost", "127.0.0.1"].contains(&dev.host_str().unwrap_or(""))
    })
}
impl OwnerCapability {
    fn from_window(window: tauri::WebviewWindow) -> Result<Self, String> {
        Self::check_window(&window)?;
        let map = OWNERS.get_or_init(|| Mutex::new(HashMap::new()));
        let mut entries = map.lock().map_err(|_| "COMPILE_OWNER_LOCK")?;
        if let Some((actor, alive)) = entries.get(window.label()) {
            return Ok(Self {
                window,
                actor: actor.clone(),
                alive: alive.clone(),
            });
        }
        let actor = format!("owner-ui:{}", uuid::Uuid::new_v4());
        let alive = Arc::new(AtomicBool::new(true));
        entries.insert(window.label().to_string(), (actor.clone(), alive.clone()));
        drop(entries);
        let label = window.label().to_string();
        let captured = actor.clone();
        let flag = alive.clone();
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                flag.store(false, Ordering::Release);
                if let Ok(mut entries) = OWNERS.get().unwrap().lock() {
                    if entries
                        .get(&label)
                        .is_some_and(|(actor, _)| actor == &captured)
                    {
                        entries.remove(&label);
                    }
                }
                if let Ok(active) = workers().lock() {
                    for value in active.values().filter(|v| v.owner == captured) {
                        value.cancel.store(true, Ordering::Release);
                    }
                }
            }
        });
        Ok(Self {
            window,
            actor,
            alive,
        })
    }
    fn check_window(window: &tauri::WebviewWindow) -> Result<(), String> {
        // Same app owner boundary as capabilities/default.json, additionally reject an
        // owner-labelled window navigated to external content. Debug URL comes from app config.
        if window.label() != "main" {
            return Err("COMPILE_OWNER_REQUIRED".into());
        }
        let url = window.url().map_err(|_| "COMPILE_OWNER_REQUIRED")?;
        let config = window.app_handle().config();
        let development = if cfg!(debug_assertions) {
            config.build.dev_url.as_ref()
        } else {
            None
        };
        if !trusted_owner_url(&url, development) {
            return Err("COMPILE_OWNER_REQUIRED".into());
        }
        Ok(())
    }
    fn recheck(&self) -> Result<(), String> {
        if !self.alive.load(Ordering::Acquire) {
            return Err("COMPILE_OWNER_EXPIRED".into());
        }
        Self::check_window(&self.window)
    }
    fn label(&self) -> &str {
        self.window.label()
    }
}
#[derive(Clone)]
struct Host {
    owner: OwnerCapability,
    grant: Option<AutomaticGrant>,
}
impl Host {
    fn from_window(window: tauri::WebviewWindow) -> Result<Self, String> {
        Ok(Self {
            owner: OwnerCapability::from_window(window)?,
            grant: None,
        })
    }

    fn project(&self) -> Option<&str> {
        self.grant.as_ref().map(|grant| grant.project.as_str())
    }
}
impl SourceVerifier for Host {
    fn authorize(&self, library: &str) -> Result<(), String> {
        self.owner.recheck()?;
        let conn = db::knowledge_connection()?;
        performance::source_ref(&conn, library)?;
        if let Some(grant) = self.grant.as_ref() {
            grant.recheck(&conn, library)?;
        }
        Ok(())
    }
    fn authorize_write(&self, library: &str) -> Result<(), String> {
        self.authorize(library)
    }
    fn config(&self, library: &str) -> Result<core::Config, String> {
        self.authorize(library)?;
        let conn = db::knowledge_connection()?;
        let cfg = read_config(&conn, library)?;
        if cfg.enabled {
            resolve_route(&self.owner.window.app_handle().clone(), &conn, &cfg)?;
        }
        Ok(cfg)
    }
    fn verify_source(&self, source: &core::SourceRef) -> Result<(), String> {
        self.authorize(&source.library_id)?;
        let conn = db::knowledge_connection()?;
        super::super::verify_canonical_source(&conn, self.project(), source)?;
        self.authorize(&source.library_id)
    }
    fn verify_candidate_source(&self, task: &str, source: &core::SourceRef) -> Result<(), String> {
        if self.grant.is_some() {
            return self.verify_source(source);
        }
        let conn = db::knowledge_connection()?;
        let scoped = Self {
            owner: self.owner.clone(),
            grant: automatic_grant(&conn, &source.library_id, task)?,
        };
        scoped.verify_source(source)
    }
}
impl super::super::entities::OwnerAuthority for Host {
    fn authorize_owner(&self, library: &str) -> Result<String, String> {
        self.authorize_write(library)?;
        Ok(self.owner.actor.clone())
    }
}
#[tauri::command]
pub async fn kb_compile_canonical_candidates(
    window: tauri::WebviewWindow,
    library_id: String,
    limit: usize,
) -> Result<Vec<super::super::entities::CanonicalCandidate>, String> {
    let host = Host::from_window(window)?;
    performance::blocking(move |conn| {
        host.authorize_write(&library_id)?;
        super::super::entities::canonical_candidates_conn(&conn, &library_id, &host, limit)
    })
    .await
}
#[tauri::command]
pub async fn kb_compile_canonical_resolve(
    window: tauri::WebviewWindow,
    library_id: String,
    request: super::super::entities::ResolutionActionRequest,
) -> Result<super::super::entities::ResolutionReceipt, String> {
    let host = Host::from_window(window)?;
    performance::blocking(move |conn| {
        host.authorize_write(&library_id)?;
        super::super::entities::apply_owner_resolution(&conn, &library_id, &host, &request)
    })
    .await
}
fn default_config() -> core::Config {
    core::Config {
        enabled: false,
        provider_id: String::new(),
        model_id: String::new(),
        provider_protocol: "openai".into(),
        send_body_consent: false,
        input_char_budget: 100_000,
        output_token_budget: 4096,
        max_requests: 4,
        purpose: None,
        schema: None,
    }
}
fn read_config(conn: &Connection, library: &str) -> Result<core::Config, String> {
    migrate(conn)?;
    let raw: Option<String> = conn
        .query_row(
            "SELECT configJson FROM kb_compile_host_config WHERE libraryId=?1",
            [library],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    raw.map(|v| serde_json::from_str(&v).map_err(|_| "COMPILE_CONFIG_INVALID".to_string()))
        .unwrap_or_else(|| Ok(default_config()))
}
struct Route {
    model: core::http::HttpModel,
    fingerprint: String,
}
fn resolve_route(
    app: &tauri::AppHandle,
    conn: &Connection,
    cfg: &core::Config,
) -> Result<Route, String> {
    let providers = crate::commands::providers::load_providers_inner(conn)
        .map_err(|_| "COMPILE_ROUTE_UNAVAILABLE")?;
    let route = crate::commands::model_route::resolve_for_cli(
        &providers,
        &cfg.provider_id,
        if cfg.provider_protocol == "anthropic" {
            "claude"
        } else {
            "codex"
        },
        &cfg.model_id,
    )
    .map_err(|_| "COMPILE_ROUTE_UNAVAILABLE")?;
    let provider = providers
        .iter()
        .find(|p| p.id == cfg.provider_id)
        .ok_or("COMPILE_ROUTE_UNAVAILABLE")?;
    let secret_ref: String = conn
        .query_row(
            "SELECT secretRef FROM provider_key WHERE id=?1 AND providerId=?2",
            params![route.key.id, cfg.provider_id],
            |r| r.get(0),
        )
        .map_err(|_| "COMPILE_SECRET_UNAVAILABLE")?;
    let secret = crate::commands::providers::secrets_read(app)?
        .remove(&secret_ref)
        .filter(|s| !s.trim().is_empty())
        .ok_or("COMPILE_SECRET_UNAVAILABLE")?;
    let protocol = if cfg.provider_protocol == "anthropic" {
        core::http::Protocol::Anthropic
    } else if route.key.protocol == "Responses"
        || (route.key.protocol.is_empty() && provider.api_mode == "Responses")
    {
        core::http::Protocol::Responses
    } else {
        core::http::Protocol::Chat
    };
    let suffix = match protocol {
        core::http::Protocol::Anthropic => "/messages",
        core::http::Protocol::Responses => "/responses",
        _ => "/chat/completions",
    };
    let base = route.endpoint.base_url.trim_end_matches('/');
    let url = if base.ends_with(suffix) {
        base.to_string()
    } else if base.ends_with("/v1") {
        format!("{base}{suffix}")
    } else {
        format!("{base}/v1{suffix}")
    };
    let parsed = tauri::Url::parse(&url).map_err(|_| "COMPILE_ROUTE_INVALID")?;
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.fragment().is_some() {
        return Err("COMPILE_ROUTE_INVALID".into());
    }
    let headers: std::collections::BTreeMap<String, String> = provider
        .headers_json
        .as_deref()
        .map(|raw| serde_json::from_str(raw).map_err(|_| "COMPILE_HEADER".to_string()))
        .transpose()?
        .unwrap_or_default();
    let fingerprint = core::hash(
        &serde_json::json!([
            cfg.provider_id,
            cfg.model_id,
            route.protocol,
            route.endpoint.id,
            url,
            route.key.id,
            core::hash(&secret),
            headers
        ])
        .to_string(),
    );
    let model = core::http::HttpModel::new(
        url,
        cfg.model_id.clone(),
        secret,
        protocol,
        headers.into_iter().collect(),
    )?;
    Ok(Route { model, fingerprint })
}
struct BoundModel {
    host: Host,
    library: String,
    config: core::Config,
    route_hash: String,
}
impl core::Model for BoundModel {
    fn complete(
        &mut self,
        stage: &str,
        instruction: &str,
        data: &str,
        tokens: usize,
        cancel: &AtomicBool,
    ) -> Result<core::Completion, String> {
        self.host.authorize_write(&self.library)?;
        let conn = db::knowledge_connection()?;
        let mut route = resolve_route(
            &self.host.owner.window.app_handle().clone(),
            &conn,
            &self.config,
        )?;
        drop(conn);
        if route.fingerprint != self.route_hash {
            return Err("COMPILE_ROUTE_CHANGED".into());
        }
        let result =
            core::Model::complete(&mut route.model, stage, instruction, data, tokens, cancel)?;
        self.host.owner.recheck()?;
        let conn = db::knowledge_connection()?;
        if resolve_route(
            &self.host.owner.window.app_handle().clone(),
            &conn,
            &self.config,
        )?
        .fingerprint
            != self.route_hash
        {
            return Err("COMPILE_ROUTE_CHANGED".into());
        }
        Ok(result)
    }
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateDiff {
    pub candidate_text: String,
    pub target_text: Option<String>,
    pub target_hash: Option<String>,
    pub base_hash: Option<String>,
    pub conflict: bool,
    pub is_new: bool,
}
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StructureLintItem {
    pub kind: String,
    pub note_id: String,
    pub path: String,
    pub title: String,
    pub detail: String,
}
fn structure_lint_rows(
    conn: &Connection,
    library: &str,
    index_text: &str,
) -> Result<Vec<StructureLintItem>, String> {
    let docs = {
        let mut stmt=conn.prepare("SELECT noteId,relativeUri,title FROM knowledge_note_index WHERE libraryId=?1 ORDER BY relativeUri LIMIT 2000").map_err(|e|e.to_string())?;
        let rows = stmt
            .query_map([library], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    let links = {
        let mut stmt=conn.prepare("SELECT sourceNoteId,sourcePath,name,state,targetPath,targetNoteId FROM kb_link WHERE libraryId=?1 ORDER BY sourcePath,ordinal LIMIT 10000").map_err(|e|e.to_string())?;
        let rows = stmt
            .query_map([library], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, Option<String>>(5)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    let mut connected = std::collections::HashSet::new();
    for (source, _, _, state, _, target) in &links {
        connected.insert(source.clone());
        if state == "resolved" {
            if let Some(target) = target {
                connected.insert(target.clone());
            }
        }
    }
    let mut out = Vec::new();
    for (id, path, title) in &docs {
        let lower = path.to_ascii_lowercase();
        if !connected.contains(id)
            && !lower.ends_with("index.md")
            && !lower.ends_with("log.md")
            && lower != "index.md"
            && lower != "log.md"
        {
            out.push(StructureLintItem {
                kind: "orphan_document".into(),
                note_id: id.clone(),
                path: path.clone(),
                title: title.clone(),
                detail: "无已解析的入链或出链".into(),
            });
        }
    }
    for (source, path, name, state, _, _) in &links {
        if state == "unresolved" {
            let title = docs
                .iter()
                .find(|d| d.0 == *source)
                .map(|d| d.2.clone())
                .unwrap_or_else(|| path.clone());
            out.push(StructureLintItem {
                kind: "unresolved_wikilink".into(),
                note_id: source.clone(),
                path: path.clone(),
                title,
                detail: format!("未解析链接：{}", name),
            });
        }
    }
    let registered = |path: &str| {
        index_text.lines().any(|line| {
            line.contains(path) || line.contains(&format!("[[{}]]", path.trim_end_matches(".md")))
        })
    };
    for (id, path, title) in &docs {
        if path.to_ascii_lowercase().starts_with("generated/") && !registered(path) {
            out.push(StructureLintItem {
                kind: "generated_missing_index".into(),
                note_id: id.clone(),
                path: path.clone(),
                title: title.clone(),
                detail: "生成页尚未登记在index.md".into(),
            });
        }
    }
    out.sort_by(|a, b| {
        a.path
            .cmp(&b.path)
            .then(a.kind.cmp(&b.kind))
            .then(a.note_id.cmp(&b.note_id))
    });
    out.truncate(200);
    Ok(out)
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourceSelection {
    pub note_id: String,
    pub ordinal: i64,
}
fn active_chunk_key(
    conn: &Connection,
    library: &str,
    note: &str,
    ordinal: i64,
) -> Result<i64, String> {
    let ordinal = usize::try_from(ordinal).map_err(|_| "COMPILE_SELECTION_STALE".to_string())?;
    super::super::canonical_chunk_key_by_ordinal(conn, library, note, ordinal)
        .map_err(|_| "COMPILE_SELECTION_STALE".into())
}
fn selection_inputs(
    conn: &Connection,
    host: &Host,
    library: &str,
    selection: &[SourceSelection],
) -> Result<Vec<core::SourceInput>, String> {
    host.authorize_write(library)?;
    if selection.is_empty() || selection.len() > 128 {
        return Err("COMPILE_SELECTION_BUDGET".into());
    }
    let mut sources = Vec::new();
    for item in selection {
        let key = active_chunk_key(conn, library, &item.note_id, item.ordinal)?;
        sources.push(
            super::super::canonical_source_input(conn, host.project(), library, &item.note_id, key)
                .map_err(|_| "COMPILE_SELECTION_STALE".to_string())?,
        );
    }
    Ok(sources)
}
fn roots(conn: &Connection, library: &str) -> Result<(PathBuf, PathBuf), String> {
    let root = enabled_root(conn, library)?.path;
    let staging = crate::storage_layout::category("index")?
        .join("compile")
        .join(core::hash(library).replace("sha256:", ""));
    std::fs::create_dir_all(&staging).map_err(|_| "COMPILE_STAGING_ROOT")?;
    let staging = std::fs::canonicalize(staging).map_err(|_| "COMPILE_STAGING_ROOT")?;
    let root = std::fs::canonicalize(root).map_err(|_| "COMPILE_ROOT")?;
    if staging.starts_with(&root) || root.starts_with(&staging) {
        return Err("COMPILE_STAGING_IN_LIBRARY".into());
    }
    core::ManagedFiles::new(&staging)?;
    Ok((staging, root))
}
struct Worker {
    owner: String,
    cancel: Arc<AtomicBool>,
}
static WORKERS: OnceLock<Mutex<HashMap<String, Worker>>> = OnceLock::new();
fn workers() -> &'static Mutex<HashMap<String, Worker>> {
    WORKERS.get_or_init(|| Mutex::new(HashMap::new()))
}
fn worker_key(library: &str, task: &str) -> String {
    format!("{library}\0{task}")
}
fn publish_current_task(
    host: &Host,
    library: &str,
    task: &str,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let conn = db::knowledge_connection()?;
    let (staging, root) = roots(&conn, library)?;
    let compiler = core::Compiler::new_with_roots(&conn, &staging, &root)?;
    let candidates=conn.prepare("SELECT candidateId FROM kb_compile_candidate WHERE libraryId=?1 AND taskId=?2 ORDER BY path")
        .map_err(|e|e.to_string())?.query_map(params![library,task],|row|row.get::<_,String>(0))
        .map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
    if candidates.is_empty() {
        return Err("COMPILE_NO_FILES".into());
    }
    // Validate the full candidate set before touching a destination. Existing
    // protected pages and conflicting batches stay in the staging area.
    let mut publications = Vec::with_capacity(candidates.len());
    for candidate in candidates {
        let key = format!("cr129-auto-{task}-{candidate}");
        let actor = format!(
            "project:{}",
            host.project().ok_or("COMPILE_AUTO_PROJECT_DENIED")?
        );
        publications.push(
            compiler.begin_automatic_publication(host, library, task, &candidate, &key, &actor)?,
        );
    }
    conn.execute(
        "UPDATE kb_compile_host_auto SET state='publishing' WHERE libraryId=?1 AND taskId=?2",
        params![library, task],
    )
    .map_err(|e| e.to_string())?;
    for publication in publications {
        if cancel.load(Ordering::Acquire) {
            return Err("COMPILE_CANCELLED".into());
        }
        save_accepted(&conn, host, host.owner.label(), &staging, &publication)?;
        let op = &publication.operation_id;
        let started = std::time::Instant::now();
        loop {
            host.authorize_write(library)?;
            match tauri::async_runtime::block_on(start_index(
                host.owner.window.clone(),
                library.to_string(),
                op.clone(),
            )) {
                Ok(_) => break,
                Err(error)
                    if error.starts_with("BUSY_RETRY")
                        && started.elapsed() < std::time::Duration::from_secs(90) =>
                {
                    std::thread::sleep(std::time::Duration::from_millis(400))
                }
                Err(error) => {
                    mark_recovery(
                        &conn,
                        library,
                        op,
                        safe_error(&error, "COMPILE_INDEX_START_FAILED"),
                    )?;
                    return Err(error);
                }
            }
        }
        let waited = std::time::Instant::now();
        loop {
            let outcome = (|| {
                host.authorize_write(library)?;
                let status = tauri::async_runtime::block_on(index_status(
                    host.owner.window.clone(),
                    library.to_string(),
                    op.clone(),
                ))?;
                reconcile(&conn, host, host.owner.label(), &publication, &status)
            })();
            match outcome {
                Ok(state) if state.state == "published" => break,
                Ok(state) if state.state == "recoveryRequired" => {
                    return Err(state
                        .error_code
                        .unwrap_or_else(|| "COMPILE_INDEX_FAILED".into()))
                }
                Ok(_) if waited.elapsed() < std::time::Duration::from_secs(300) => {
                    std::thread::sleep(std::time::Duration::from_millis(450))
                }
                Ok(_) => {
                    mark_recovery(&conn, library, op, "COMPILE_INDEX_TIMEOUT")?;
                    return Err("COMPILE_INDEX_TIMEOUT".into());
                }
                Err(error) => {
                    mark_recovery(
                        &conn,
                        library,
                        op,
                        safe_error(&error, "COMPILE_PUBLICATION_RECHECK_FAILED"),
                    )?;
                    return Err(error);
                }
            }
        }
    }
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute("UPDATE kb_compile_host_auto SET state='published',errorCode=NULL WHERE libraryId=?1 AND taskId=?2",params![library,task]).map_err(|e|e.to_string())?;
    tx.execute("UPDATE kb_compile_task SET status='published',errorCode=NULL,updatedAt=CURRENT_TIMESTAMP WHERE libraryId=?1 AND taskId=?2",params![library,task]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    super::super::auto::schedule(library, "编纂自动发布");
    Ok(())
}
fn start_worker(host: Host, library: String, task: String) -> Result<(), String> {
    let key = worker_key(&library, &task);
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut all = workers().lock().map_err(|_| "COMPILE_WORKER_LOCK")?;
        if all.contains_key(&key) {
            return Ok(());
        }
        if all.len() >= 1 {
            return Err("COMPILE_WORKER_BUSY".into());
        }
        all.insert(
            key.clone(),
            Worker {
                owner: host.owner.actor.clone(),
                cancel: cancel.clone(),
            },
        );
    }
    let failure_key = key.clone();
    let spawned=std::thread::Builder::new().name("kb-compile".into()).spawn(move||{
  let outcome=std::panic::catch_unwind(std::panic::AssertUnwindSafe(||{
   let conn=db::knowledge_connection()?;let(staging,root)=roots(&conn,&library)?;let compiler=core::Compiler::new_with_roots(&conn,&staging,&root)?;
   let host=Host{owner:host.owner.clone(),grant:automatic_grant(&conn,&library,&task)?};
   if host.grant.is_some(){return Err("COMPILE_USE_PROJECT_PUBLICATION".into());}
   let raw:String=conn.query_row("SELECT selectionJson FROM kb_compile_host_selection WHERE libraryId=?1 AND taskId=?2",params![library,task],|r|r.get(0)).map_err(|_|"COMPILE_SELECTION_MISSING")?;
   let selection:Vec<SourceSelection>=serde_json::from_str(&raw).map_err(|_|"COMPILE_SELECTION_INVALID")?;let inputs=selection_inputs(&conn,&host,&library,&selection)?;
   let config=host.config(&library)?;config.validate()?;let route_hash=resolve_route(&host.owner.window.app_handle().clone(),&conn,&config)?.fingerprint;
   let mut model=BoundModel{host:host.clone(),library:library.clone(),config,route_hash};
   let result=compiler.run(&host,&mut model,&library,&task,&inputs,&cancel)?;
   if host.grant.is_some()&&result.status=="ready"{publish_current_task(&host,&library,&task,&cancel)?;}
   Ok::<(),String>(())
  })).unwrap_or_else(|_|Err("COMPILE_WORKER_PANIC".into()));
  if let Err(error)=outcome{if let Ok(conn)=db::knowledge_connection(){let code=safe_error(&error,"COMPILE_WORKER_FAILED");let _=conn.execute("UPDATE kb_compile_host_auto SET state='failed',errorCode=?3 WHERE libraryId=?1 AND taskId=?2 AND state!='published'",params![library,task,code]);let _=conn.execute("UPDATE kb_compile_task SET status=CASE WHEN status='ready' THEN 'ready' ELSE 'failed' END,errorCode=?3 WHERE libraryId=?1 AND taskId=?2 AND (status IN ('queued','running') OR (status='ready' AND EXISTS(SELECT 1 FROM kb_compile_host_auto WHERE libraryId=?1 AND taskId=?2)))",params![library,task,code]);}}
  if let Ok(mut all)=workers().lock(){all.remove(&key);}
 });
    if spawned.is_err() {
        workers()
            .lock()
            .map_err(|_| "COMPILE_WORKER_LOCK")?
            .remove(&failure_key);
        return Err("COMPILE_WORKER_UNAVAILABLE".into());
    }
    Ok(())
}
fn make_diff(
    candidate_text: String,
    target_text: Option<String>,
    base_hash: Option<String>,
) -> CandidateDiff {
    let target_hash = target_text.as_ref().map(|s| core::hash(s));
    let is_new = target_text.is_none();
    let conflict = !is_new && target_hash != base_hash;
    CandidateDiff {
        candidate_text,
        target_text,
        target_hash,
        base_hash,
        conflict,
        is_new,
    }
}
#[tauri::command]
pub async fn kb_compile_diff(
    window: tauri::WebviewWindow,
    library_id: String,
    candidate_id: String,
) -> Result<CandidateDiff, String> {
    let host = Host::from_window(window)?;
    performance::blocking(move |conn| {
        host.authorize_write(&library_id)?;
        let (staging, library_root) = roots(&conn, &library_id)?;
        let compiler = core::Compiler::new_with_roots(&conn, &staging, &library_root)?;
        let (candidate, candidate_text) = compiler.preview(&host, &library_id, &candidate_id)?;
        if candidate_text.len() > 64 * 1024 {
            return Err("COMPILE_DIFF_TOO_LARGE".into());
        }
        let mut root = enabled_root(&conn, &library_id)?;
        let target_text = match root.file(&candidate.path) {
            Ok(_) => match files::read_text(&mut root, &candidate.path) {
                Ok((text, _)) if text.len() <= 64 * 1024 => Some(text),
                Ok((_text, _)) => return Err("COMPILE_DIFF_TOO_LARGE".into()),
                Err(_) => None,
            },
            Err(_) => None,
        };
        host.authorize_write(&library_id)?;
        Ok(make_diff(candidate_text, target_text, candidate.base_hash))
    })
    .await
}
#[tauri::command]
pub async fn kb_compile_structure_lint(
    window: tauri::WebviewWindow,
    library_id: String,
) -> Result<Vec<StructureLintItem>, String> {
    let host = Host::from_window(window)?;
    performance::blocking(move |conn| {
        host.authorize_write(&library_id)?;
        super::super::links::ensure_schema(&conn)?;
        let mut root = enabled_root(&conn, &library_id)?;
        let index_text = match root.file("index.md") {
            Ok(_) => {
                let (text, _) = files::read_text(&mut root, "index.md")?;
                if text.len() > 64 * 1024 {
                    return Err("COMPILE_LINT_BUDGET".into());
                }
                text
            }
            Err(_) => String::new(),
        };
        let items = structure_lint_rows(&conn, &library_id, &index_text)?;
        host.authorize_write(&library_id)?;
        Ok(items)
    })
    .await
}
#[tauri::command]
pub async fn kb_compile_semantic_lint(
    window: tauri::WebviewWindow,
    library_id: String,
) -> Result<serde_json::Value, String> {
    let host = Host::from_window(window)?;
    host.authorize_write(&library_id)?;
    Err("COMPILE_SEMANTIC_LINT_UNCONFIGURED".into())
}
#[tauri::command]
pub async fn kb_compile_research(
    window: tauri::WebviewWindow,
    library_id: String,
    query: String,
) -> Result<serde_json::Value, String> {
    let host = Host::from_window(window)?;
    host.authorize_write(&library_id)?;
    let _ = query;
    Err("COMPILE_RESEARCH_UNAVAILABLE".into())
}
#[tauri::command]
pub async fn kb_compile_config_get(
    window: tauri::WebviewWindow,
    library_id: String,
) -> Result<core::Config, String> {
    let host = Host::from_window(window)?;
    performance::blocking(move |conn| {
        host.authorize(&library_id)?;
        read_config(&conn, &library_id)
    })
    .await
}
#[tauri::command]
pub async fn kb_compile_config_save(
    window: tauri::WebviewWindow,
    library_id: String,
    config: core::Config,
) -> Result<(), String> {
    let host = Host::from_window(window)?;
    performance::blocking(move|conn|{host.authorize_write(&library_id)?;config.validate_preferences()?;if config.enabled{config.validate()?;resolve_route(&host.owner.window.app_handle().clone(),&conn,&config)?;}migrate(&conn)?;conn.execute("INSERT INTO kb_compile_host_config(libraryId,configJson) VALUES(?1,?2) ON CONFLICT(libraryId) DO UPDATE SET configJson=excluded.configJson",params![library_id,serde_json::to_string(&config).map_err(|_|"COMPILE_CONFIG_INVALID")?]).map_err(|e|e.to_string())?;Ok(())}).await
}
#[tauri::command]
pub async fn kb_compile_start(
    window: tauri::WebviewWindow,
    library_id: String,
    request_id: String,
    selection: Vec<SourceSelection>,
    project_id: Option<String>,
) -> Result<core::Task, String> {
    // CR-129 project publication uses the staged single-page tool. The historical
    // multi-file CAS path cannot provide the same activation/authorization fence.
    if project_id.is_some() {
        return Err("COMPILE_USE_PROJECT_PUBLICATION".into());
    }
    let host = Host::from_window(window)?;
    let setup_host = host.clone();
    let lib = library_id.clone();
    let task=performance::blocking(move|conn|{
     migrate(&conn)?;
     let grant=project_id.as_deref().map(|project|AutomaticGrant::from_project(&conn,&lib,project)).transpose()?;
     let setup_host=Host{grant, ..setup_host};
     let inputs=selection_inputs(&conn,&setup_host,&lib,&selection)?;
     let(staging,root)=roots(&conn,&lib)?;
     let compiler=core::Compiler::new_with_roots(&conn,&staging,&root)?;
     let request_id=project_id.as_ref().map_or(request_id.clone(),|project|format!("cr129:{}",core::hash(&serde_json::json!([project,request_id]).to_string())));
     let task=compiler.enqueue(&setup_host,&lib,&request_id,&inputs)?;
     conn.execute("INSERT OR IGNORE INTO kb_compile_host_selection(libraryId,taskId,selectionJson) VALUES(?1,?2,?3)",params![lib,task.id,serde_json::to_string(&selection).map_err(|_|"COMPILE_SELECTION_INVALID")?]).map_err(|e|e.to_string())?;
     if task.status=="queued"{if let Some(grant)=setup_host.grant.as_ref(){
         conn.execute("INSERT OR IGNORE INTO kb_compile_host_auto(libraryId,taskId,projectId,grantRevision) VALUES(?1,?2,?3,?4)",params![lib,task.id,grant.project,grant.revision]).map_err(|e|e.to_string())?;
         let registered=automatic_grant(&conn,&lib,&task.id)?;
         if registered.as_ref()!=Some(grant){return Err("COMPILE_AUTO_GRANT_CHANGED".into());}
     }}
     Ok(task)
 }).await?;
    if task.status == "queued" {
        start_worker(host, library_id, task.id.clone())?;
    }
    Ok(task)
}
#[tauri::command]
pub async fn kb_compile_task(
    window: tauri::WebviewWindow,
    library_id: String,
    task_id: String,
) -> Result<core::Task, String> {
    let host = Host::from_window(window)?;
    performance::blocking(move |conn| {
        let (staging, root) = roots(&conn, &library_id)?;
        core::Compiler::new_with_roots(&conn, &staging, &root)?.task(&host, &library_id, &task_id)
    })
    .await
}
#[tauri::command]
pub async fn kb_compile_cancel(
    window: tauri::WebviewWindow,
    library_id: String,
    task_id: String,
) -> Result<core::Task, String> {
    let host = Host::from_window(window)?;
    if let Some(worker) = workers()
        .lock()
        .map_err(|_| "COMPILE_WORKER_LOCK")?
        .get(&worker_key(&library_id, &task_id))
    {
        if worker.owner != host.owner.actor {
            return Err("COMPILE_OWNER_REQUIRED".into());
        }
        worker.cancel.store(true, Ordering::Release);
    }
    performance::blocking(move |conn| {
        let (staging, root) = roots(&conn, &library_id)?;
        core::Compiler::new_with_roots(&conn, &staging, &root)?.cancel(&host, &library_id, &task_id)
    })
    .await
}
#[tauri::command]
pub async fn kb_compile_retry(
    window: tauri::WebviewWindow,
    library_id: String,
    task_id: String,
) -> Result<core::Task, String> {
    let host = Host::from_window(window)?;
    let h = host.clone();
    let lib = library_id.clone();
    let task = performance::blocking(move |conn| {
        let (staging, root) = roots(&conn, &lib)?;
        core::Compiler::new_with_roots(&conn, &staging, &root)?.retry_task(&h, &lib, &task_id)
    })
    .await?;
    if task.status == "queued" {
        start_worker(host, library_id, task.id.clone())?;
    }
    Ok(task)
}
#[tauri::command]
pub async fn kb_compile_candidates(
    window: tauri::WebviewWindow,
    library_id: String,
) -> Result<Vec<core::Candidate>, String> {
    let host = Host::from_window(window)?;
    performance::blocking(move |conn| {
        let (staging, root) = roots(&conn, &library_id)?;
        core::Compiler::new_with_roots(&conn, &staging, &root)?.list(&host, &library_id)
    })
    .await
}
#[tauri::command]
pub async fn kb_compile_preview(
    window: tauri::WebviewWindow,
    library_id: String,
    candidate_id: String,
) -> Result<(core::Candidate, String), String> {
    let host = Host::from_window(window)?;
    performance::blocking(move |conn| {
        let (staging, root) = roots(&conn, &library_id)?;
        core::Compiler::new_with_roots(&conn, &staging, &root)?.preview(
            &host,
            &library_id,
            &candidate_id,
        )
    })
    .await
}
#[tauri::command]
pub async fn kb_compile_reviews(
    window: tauri::WebviewWindow,
    library_id: String,
) -> Result<Vec<core::ReviewItem>, String> {
    let host = Host::from_window(window)?;
    performance::blocking(move |conn| {
        let (staging, root) = roots(&conn, &library_id)?;
        core::Compiler::new_with_roots(&conn, &staging, &root)?.reviews(&host, &library_id)
    })
    .await
}
#[tauri::command]
pub async fn kb_compile_review_action(
    window: tauri::WebviewWindow,
    library_id: String,
    candidate_id: String,
    action: String,
    idempotency_key: String,
    reason: String,
) -> Result<String, String> {
    let host = Host::from_window(window)?;
    performance::blocking(move |conn| {
        let (staging, root) = roots(&conn, &library_id)?;
        core::Compiler::new_with_roots(&conn, &staging, &root)?.action(
            &host,
            &library_id,
            &candidate_id,
            &action,
            &idempotency_key,
            &host.owner.actor,
            &reason,
        )
    })
    .await
}
fn source_displays(
    conn: &Connection,
    sources: &[core::SourceRef],
) -> Result<serde_json::Map<String, serde_json::Value>, String> {
    let mut out = serde_json::Map::new();
    for source in sources {
        let row:Option<(String,String)>=conn.query_row("SELECT title,relativeUri FROM knowledge_note_index WHERE libraryId=?1 AND noteId=?2",params![source.library_id,source.note_id],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|e|e.to_string())?;
        if let Some((title, path)) = row {
            let location = source
                .locator
                .get("startLine")
                .and_then(|v| v.as_i64())
                .map(|start| {
                    let end = source
                        .locator
                        .get("endLine")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(start);
                    if end == start {
                        format!("行 {start}")
                    } else {
                        format!("行 {start}-{end}")
                    }
                });
            let mut display = serde_json::Map::new();
            display.insert("title".into(), serde_json::Value::String(title));
            display.insert("path".into(), serde_json::Value::String(path));
            if let Some(location) = location {
                display.insert("location".into(), serde_json::Value::String(location));
            }
            out.insert(source.id.clone(), serde_json::Value::Object(display));
        }
    }
    Ok(out)
}
#[tauri::command]
pub async fn kb_compile_source_manifest(
    window: tauri::WebviewWindow,
    library_id: String,
    cursor: Option<String>,
    limit: usize,
) -> Result<serde_json::Value, String> {
    let host = Host::from_window(window)?;
    performance::blocking(move|conn|{host.authorize(&library_id)?;let(sources,next)=super::super::canonical_source_manifest(&conn,None,&library_id,cursor.as_deref(),limit)?;let displays=source_displays(&conn,&sources.iter().map(|s|s.reference.clone()).collect::<Vec<_>>())?;host.owner.recheck()?;Ok(serde_json::json!({"sources":sources.iter().map(|s|&s.reference).collect::<Vec<_>>(),"sourceDisplays":displays,"nextCursor":next}))}).await
}
#[tauri::command]
pub async fn kb_compile_submit_generated(
    window: tauri::WebviewWindow,
    library_id: String,
    kind: String,
    title: String,
    body: String,
    sources: Vec<core::SourceRef>,
    idempotency_key: String,
) -> Result<String, String> {
    let host = Host::from_window(window)?;
    performance::blocking(move |conn| {
        let (staging, root) = roots(&conn, &library_id)?;
        core::Compiler::new_with_roots(&conn, &staging, &root)?.submit_generated(
            &host,
            &library_id,
            &kind,
            &title,
            &body,
            &sources,
            &idempotency_key,
        )
    })
    .await
}
#[tauri::command]
pub async fn kb_compile_publish(
    window: tauri::WebviewWindow,
    library_id: String,
    candidate_id: String,
    idempotency_key: String,
    reason: String,
) -> Result<PublicationState, String> {
    let owner = OwnerCapability::from_window(window.clone())?;
    let host = Host {
        owner: owner.clone(),
        grant: None,
    };
    let library = library_id.clone();
    let publication = performance::blocking(move |conn| {
        let (staging, root) = roots(&conn, &library)?;
        let compiler = core::Compiler::new_with_roots(&conn, &staging, &root)?;
        let publication = compiler.begin_publication(
            &host,
            &library,
            &candidate_id,
            &idempotency_key,
            &owner.actor,
            &reason,
        )?;
        save_accepted(&conn, &host, owner.label(), &staging, &publication)?;
        Ok(publication)
    })
    .await?;
    OwnerCapability::from_window(window.clone())?.recheck()?;
    start_index(window, library_id, publication.operation_id).await
}
fn publication_for(
    conn: &Connection,
    host: &Host,
    library: &str,
    op: &str,
) -> Result<Publication, String> {
    host.authorize_write(library)?;
    let before = row(conn, library, op, host.owner.label())?;
    let (staging, root) = roots(conn, library)?;
    let compiler = core::Compiler::new_with_roots(conn, &staging, &root)?;
    let (candidate, content) = compiler.preview(host, library, &before.candidate_id)?;
    Ok(Publication {
        candidate,
        content,
        operation_id: op.into(),
    })
}
#[tauri::command]
pub async fn kb_compile_publication_status(
    window: tauri::WebviewWindow,
    library_id: String,
    operation_id: String,
) -> Result<PublicationState, String> {
    let host = Host::from_window(window.clone())?;
    let before = {
        let conn = db::knowledge_connection()?;
        host.authorize(&library_id)?;
        row(&conn, &library_id, &operation_id, host.owner.label())?
    };
    if before.index_task_id.is_none() {
        return Ok(before);
    }
    let result = index_status(window, library_id.clone(), operation_id.clone()).await;
    performance::blocking(move |conn| {
        host.authorize(&library_id)?;
        let outcome = (|| {
            let task = result?;
            let p = publication_for(&conn, &host, &library_id, &operation_id)?;
            reconcile(&conn, &host, host.owner.label(), &p, &task)
        })();
        match outcome {
            Ok(state) => Ok(state),
            Err(_) => {
                mark_recovery(
                    &conn,
                    &library_id,
                    &operation_id,
                    "COMPILE_PUBLICATION_RECHECK_FAILED",
                )?;
                row(&conn, &library_id, &operation_id, host.owner.label())
            }
        }
    })
    .await
}
#[tauri::command]
pub async fn kb_compile_publication_retry(
    window: tauri::WebviewWindow,
    library_id: String,
    operation_id: String,
) -> Result<PublicationState, String> {
    let host = Host::from_window(window.clone())?;
    let library = library_id.clone();
    let op = operation_id.clone();
    performance::blocking(move|conn|{host.authorize_write(&library)?;let before=row(&conn,&library,&op,host.owner.label())?;if before.state!="recoveryRequired"{return Err("COMPILE_RECOVERY_NOT_REQUIRED".into());}
  let p=publication_for(&conn,&host,&library,&op)?;let(staging,_)=roots(&conn,&library)?;save_accepted(&conn,&host,host.owner.label(),&staging,&p)?;
  conn.execute("UPDATE kb_compile_host_publication SET state='fileCommitted',indexAttempt=indexAttempt+1,indexTaskId=NULL,indexRequestId=NULL,receipt=NULL,errorCode=NULL WHERE libraryId=?1 AND operationId=?2 AND ownerLabel=?3",params![library,op,host.owner.label()]).map_err(|e|e.to_string())?;Ok(())}).await?;
    start_index(window, library_id, operation_id).await
}
#[tauri::command]
pub async fn kb_compile_recover(
    window: tauri::WebviewWindow,
    library_id: String,
) -> Result<usize, String> {
    let host = Host::from_window(window)?;
    let active: Vec<String> = workers()
        .lock()
        .map_err(|_| "COMPILE_WORKER_LOCK")?
        .keys()
        .cloned()
        .collect();
    performance::blocking(move|conn|{host.authorize_write(&library_id)?;migrate(&conn)?;let tasks=conn.prepare("SELECT taskId FROM kb_compile_task WHERE libraryId=?1 AND status='running'").map_err(|e|e.to_string())?.query_map([&library_id],|r|r.get::<_,String>(0)).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;let mut count=0;for task in tasks{if !active.contains(&worker_key(&library_id,&task)){count+=conn.execute("UPDATE kb_compile_task SET status='failed',errorCode='COMPILE_INTERRUPTED' WHERE libraryId=?1 AND taskId=?2 AND status='running'",params![library_id,task]).map_err(|e|e.to_string())?;}}Ok(count)}).await
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn owner_origin_rejects_external_navigation_and_untrusted_hosts() {
        let dev = tauri::Url::parse("http://localhost:1420").expect("trusted dev fixture is valid");
        assert!(tauri::Url::parse("http://localhost:1420.evil.invalid").is_err());
        for raw in [
            "https://evil.invalid",
            "http://localhost:1421",
            "https://user@tauri.localhost",
            "http://127.0.0.1:8080",
        ] {
            let url = tauri::Url::parse(raw).expect("untrusted URL fixture is syntactically valid");
            assert!(!trusted_owner_url(&url, Some(&dev)), "{raw}");
        }
        for raw in [
            "tauri://localhost/index.html",
            "http://tauri.localhost/",
            "http://localhost:1420/#/knowledge",
        ] {
            let url = tauri::Url::parse(raw).expect("trusted URL fixture is syntactically valid");
            assert!(trusted_owner_url(&url, Some(&dev)));
        }
    }
    #[test]
    fn diff_reports_new_and_hash_conflict_without_unbounded_payload() {
        let new = make_diff("candidate".into(), None, None);
        assert!(new.is_new);
        assert!(!new.conflict);
        assert_eq!(new.target_hash, None);
        let changed = make_diff(
            "candidate".into(),
            Some("manual".into()),
            Some(core::hash("old")),
        );
        assert!(!changed.is_new);
        assert!(changed.conflict);
        assert_eq!(changed.target_hash, Some(core::hash("manual")));
    }
    #[test]
    fn structure_lint_finds_orphans_unresolved_links_and_unindexed_generated_pages() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE knowledge_note_index(libraryId TEXT,noteId TEXT,title TEXT,relativeUri TEXT,contentHash TEXT,updatedAt INTEGER); CREATE TABLE kb_link(libraryId TEXT,sourceNoteId TEXT,sourcePath TEXT,sourceRevision TEXT,ordinal INTEGER,rawTarget TEXT,name TEXT,targetPath TEXT,targetNoteId TEXT,heading TEXT,state TEXT,snippet TEXT);").unwrap();
        conn.execute_batch("INSERT INTO knowledge_note_index VALUES('lib','a','孤立页','孤立.md','h',0),('lib','b','源页','源.md','h',0),('lib','c','生成页','generated/concept/主题.md','h',0),('lib','d','索引','index.md','h',0); INSERT INTO kb_link VALUES('lib','b','源.md','h',0,'[[缺失]]','缺失',NULL,NULL,NULL,'unresolved',''),('lib','d','index.md','h',0,'[[孤立]]','孤立','孤立.md','a',NULL,'resolved','');").unwrap();
        let items = structure_lint_rows(&conn, "lib", "[[孤立]]").unwrap();
        assert!(items
            .iter()
            .any(|i| i.kind == "orphan_document" && i.note_id == "c"));
        assert!(items
            .iter()
            .any(|i| i.kind == "unresolved_wikilink" && i.note_id == "b"));
        assert!(items
            .iter()
            .any(|i| i.kind == "generated_missing_index" && i.note_id == "c"));
        assert!(!items
            .iter()
            .any(|i| i.kind == "orphan_document" && i.note_id == "a"));
    }
}

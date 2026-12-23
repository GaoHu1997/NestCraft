//! FEAT-011/STORY-176: real storage_layout secrets and the host-side gated wrapper.
//! Every credential is synthetic and every endpoint is a disposable loopback fixture.

use super::*;
use std::io::Read;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

const BEARER_SERVER_ID: &str = "story176-bearer";
const BEARER_TOKEN: &str = "synthetic-story176-bearer";

const OAUTH_VALID_SERVER_ID: &str = "story176-oauth-valid";
const OAUTH_VALID_ACCESS: &str = "synthetic-story176-oauth-valid-access";

const OAUTH_REVOKED_SERVER_ID: &str = "story176-oauth-refresh-revoked";
const OAUTH_REVOKED_ACCESS: &str = "synthetic-story176-oauth-revoked-access";
const OAUTH_REVOKED_REFRESH: &str = "synthetic-story176-oauth-revoked-refresh";

const OAUTH_REFRESH_SERVER_ID: &str = "story176-oauth-refresh";
const OAUTH_REFRESH_OLD_ACCESS: &str = "synthetic-story176-oauth-old-access";
const OAUTH_REFRESH_OLD_REFRESH: &str = "synthetic-story176-oauth-old-refresh";
const OAUTH_REFRESH_NEW_ACCESS: &str = "synthetic-story176-oauth-new-access";
const OAUTH_CLIENT_ID: &str = "story176-fixture-client";
const OAUTH_CLIENT_SECRET: &str = "synthetic-story176-client-secret";

const OAUTH_CAS_SERVER_ID: &str = "story176-oauth-cas";
const OAUTH_CAS_OLD_ACCESS: &str = "synthetic-story176-oauth-cas-old-access";
const OAUTH_CAS_OLD_REFRESH: &str = "synthetic-story176-oauth-cas-old-refresh";

struct IsolatedFixture {
    root: PathBuf,
}

impl IsolatedFixture {
    fn new() -> Self {
        let temp = std::env::temp_dir().canonicalize().unwrap();
        let root = temp.join(format!("story176-production-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        if let Err(error) = crate::storage_layout::bind_stdio_root(&root) {
            let _ = std::fs::remove_dir_all(&root);
            panic!(
                "run only story176_production_ tests in this process (bind_stdio_root: {error})"
            );
        }
        assert_eq!(
            crate::storage_layout::active_root().unwrap(),
            root,
            "storage_layout root was not isolated"
        );
        let db_dir = root.join("db");
        std::fs::create_dir(&db_dir).unwrap();
        crate::db::init(&db_dir.join("story176-production.sqlite")).unwrap();
        Self { root }
    }

    fn managed_secret_file<R: tauri::Runtime>(&self, app: &tauri::AppHandle<R>) -> PathBuf {
        let path = mcp_secret_path(app).unwrap();
        assert!(
            path.starts_with(&self.root),
            "managed secret path escaped the isolated storage root"
        );
        assert_eq!(path, self.root.join("secrets").join("secrets.json"));
        path
    }

    fn close_db(&self) {
        if let Ok(mut guard) = crate::db::conn() {
            *guard = None;
        }
    }
}

impl Drop for IsolatedFixture {
    fn drop(&mut self) {
        self.close_db();
        let temp = std::env::temp_dir().canonicalize().ok();
        if self.root.is_absolute()
            && self
                .root
                .file_name()
                .is_some_and(|name| name.to_string_lossy().starts_with("story176-production-"))
            && temp.as_deref() == self.root.parent()
        {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }
}

#[derive(Clone)]
struct SeenRequest {
    path: String,
    authorization: Option<String>,
    mcp_session_id: Option<String>,
    method: Option<String>,
    body: String,
}

#[derive(Default)]
struct FixtureState {
    requests: Mutex<Vec<SeenRequest>>,
    bearer_sessions: AtomicUsize,
    other_sessions: AtomicUsize,
    revoked: AtomicBool,
}

impl FixtureState {
    fn seen(&self, path: &str) -> Vec<SeenRequest> {
        self.requests
            .lock()
            .unwrap()
            .iter()
            .filter(|seen| seen.path == path)
            .cloned()
            .collect()
    }

    fn count_path(&self, path: &str) -> usize {
        self.requests
            .lock()
            .unwrap()
            .iter()
            .filter(|seen| seen.path == path)
            .count()
    }

    fn count_method(&self, path: &str, method: &str) -> usize {
        self.requests
            .lock()
            .unwrap()
            .iter()
            .filter(|seen| seen.path == path && seen.method.as_deref() == Some(method))
            .count()
    }

    fn authorization_is(&self, path: &str, expected: &str) -> bool {
        let requests = self.requests.lock().unwrap();
        let mut matched = false;
        for seen in requests.iter().filter(|seen| seen.path == path) {
            matched = true;
            if seen.authorization.as_deref() != Some(expected) {
                return false;
            }
        }
        matched
    }
}

struct FixtureHttpServer {
    base_url: String,
    stop: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
}

impl FixtureHttpServer {
    fn start(state: Arc<FixtureState>) -> Self {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let base_url = format!("http://{}", server.server_addr().to_ip().unwrap());
        let stop = Arc::new(AtomicBool::new(false));
        let worker_stop = stop.clone();
        let worker = std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + Duration::from_secs(30);
            while !worker_stop.load(Ordering::SeqCst) {
                assert!(
                    std::time::Instant::now() < deadline,
                    "loopback fixture timed out"
                );
                match server.recv_timeout(Duration::from_millis(20)) {
                    Ok(Some(request)) => serve_fixture_request(request, &state),
                    Ok(None) => {}
                    Err(error) => panic!("loopback fixture receive failed: {error}"),
                }
            }
        });
        Self {
            base_url,
            stop,
            worker: Some(worker),
        }
    }

    fn url(&self, path: &str) -> String {
        format!("{}{}", self.base_url, path)
    }

    fn finish(mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(worker) = self.worker.take() {
            worker.join().expect("loopback fixture worker failed");
        }
    }
}

impl Drop for FixtureHttpServer {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

fn header_value(request: &tiny_http::Request, name: &str) -> Option<String> {
    let static_name = match name.to_ascii_lowercase().as_str() {
        "authorization" => "Authorization",
        "mcp-session-id" => "Mcp-Session-Id",
        _ => return None,
    };
    request
        .headers()
        .iter()
        .find(|header| header.field.equiv(static_name))
        .map(|header| header.value.as_str().to_string())
}

fn respond_json(request: tiny_http::Request, status: u16, value: Value, session: Option<&str>) {
    let mut response = tiny_http::Response::from_string(value.to_string()).with_status_code(status);
    response = response
        .with_header(tiny_http::Header::from_bytes("Content-Type", "application/json").unwrap());
    if let Some(session) = session {
        response = response.with_header(
            tiny_http::Header::from_bytes("Mcp-Session-Id", session.as_bytes()).unwrap(),
        );
    }
    let _ = request.respond(response);
}

fn serve_fixture_request(mut request: tiny_http::Request, state: &FixtureState) {
    let path = request.url().split('?').next().unwrap_or("").to_string();
    let authorization = header_value(&request, "authorization");
    let mcp_session_id = header_value(&request, "mcp-session-id");
    let mut body = String::new();
    let _ = request
        .as_reader()
        .take(128 * 1024)
        .read_to_string(&mut body);
    let message: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
    state.requests.lock().unwrap().push(SeenRequest {
        path: path.clone(),
        authorization,
        mcp_session_id: mcp_session_id.clone(),
        method: message["method"].as_str().map(str::to_string),
        body: body.clone(),
    });

    match path.as_str() {
        "/mcp/bearer" | "/mcp/oauth-valid" | "/mcp/oauth-refresh" => {
            let method = message["method"].as_str().unwrap_or("");
            match method {
                "initialize" => {
                    let (key, serial) = if path == "/mcp/bearer" {
                        (
                            "bearer",
                            state.bearer_sessions.fetch_add(1, Ordering::SeqCst) + 1,
                        )
                    } else {
                        (
                            if path == "/mcp/oauth-valid" {
                                "oauth-valid"
                            } else {
                                "oauth-refresh"
                            },
                            state.other_sessions.fetch_add(1, Ordering::SeqCst) + 1,
                        )
                    };
                    let session = format!("{key}-session-{serial}");
                    respond_json(
                        request,
                        200,
                        serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": 1,
                            "result": {
                                "protocolVersion": "2025-06-18",
                                "capabilities": {},
                                "serverInfo": {"name": "story176-fixture", "version": "1"}
                            }
                        }),
                        Some(&session),
                    );
                }
                "notifications/initialized" => {
                    if path == "/mcp/bearer"
                        && mcp_session_id.as_deref() == Some("bearer-session-2")
                    {
                        // Deterministic handshake barrier: the next real gate check revokes.
                        state.revoked.store(true, Ordering::SeqCst);
                    }
                    let _ = request.respond(tiny_http::Response::empty(202));
                }
                "tools/call" => {
                    respond_json(
                        request,
                        200,
                        serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": 2,
                            "result": {
                                "content": [{"type": "text", "text": "synthetic fixture receipt"}],
                                "isError": false
                            }
                        }),
                        None,
                    );
                }
                _ => respond_json(
                    request,
                    400,
                    serde_json::json!({"error": "unexpected fixture method"}),
                    None,
                ),
            }
        }
        "/token/refresh-allow" => respond_json(
            request,
            200,
            serde_json::json!({
                "access_token": OAUTH_REFRESH_NEW_ACCESS,
                "token_type": "Bearer",
                "expires_in": 3600
            }),
            None,
        ),
        "/token/refresh-cas" => {
            if let Ok(guard) = crate::db::conn() {
                if let Some(conn) = guard.as_ref() {
                    // Replace authorization while the old refresh POST is in flight, then fail
                    // it. The follow-up CAS expiration must not overwrite this newer reference.
                    let _ = conn.execute(
                        "UPDATE mcp_server SET authStatus='authenticated', authCredentialRef=?2, authRevision=authRevision+1 WHERE id=?1",
                        rusqlite::params![
                            OAUTH_CAS_SERVER_ID,
                            format!("mcp-oauth:{OAUTH_CAS_SERVER_ID}:fixture-replacement")
                        ],
                    );
                }
            }
            respond_json(
                request,
                400,
                serde_json::json!({"error": "synthetic fixture refresh failure"}),
                None,
            );
        }
        _ if path.starts_with("/token/") => respond_json(
            request,
            200,
            serde_json::json!({
                "access_token": "synthetic-story176-unexpected-refresh",
                "token_type": "Bearer",
                "expires_in": 3600
            }),
            None,
        ),
        _ => respond_json(
            request,
            404,
            serde_json::json!({"error": "unknown fixture path"}),
            None,
        ),
    }
}

fn insert_mcp_server(
    server_id: &str,
    name: &str,
    url: &str,
    auth_mode: &str,
    auth_status: &str,
    reference: Option<&str>,
    revision: i64,
) {
    let guard = crate::db::conn().unwrap();
    let conn = guard.as_ref().expect("db not initialized");
    conn.execute(
        "INSERT INTO mcp_server (id,name,transport,url,enabled,createdAt,authMode,authStatus,authCredentialRef,authRevision,allowInsecureLocalTls) VALUES (?1,?2,'http',?3,1,?4,?5,?6,?7,?8,0)",
        rusqlite::params![
            server_id,
            name,
            url,
            now_ms(),
            auth_mode,
            auth_status,
            reference,
            revision
        ],
    )
    .unwrap();
}

fn auth_snapshot(server_id: &str) -> (String, Option<String>, i64) {
    let guard = crate::db::conn().unwrap();
    let conn = guard.as_ref().expect("db not initialized");
    conn.query_row(
        "SELECT authStatus,authCredentialRef,authRevision FROM mcp_server WHERE id=?1",
        [server_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .unwrap()
}

fn seed_oauth_token<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    reference: &str,
    access_token: &str,
    refresh_token: Option<&str>,
    expires_at: i64,
    token_endpoint: String,
    resource_url: String,
) {
    let token = StoredMcpToken {
        access_token: access_token.to_string(),
        refresh_token: refresh_token.map(str::to_string),
        token_type: "Bearer".into(),
        expires_at: Some(expires_at),
        token_endpoint,
        client_id: OAUTH_CLIENT_ID.into(),
        client_secret: Some(OAUTH_CLIENT_SECRET.into()),
        resource_url: Some(resource_url),
    };
    save_mcp_token(app, reference, &token).unwrap();
}

fn allow_all_gate() -> McpDispatchGate {
    let gate: McpDispatchGate = Arc::new(|claim| claim());
    gate
}

async fn invoke_production<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    server_id: &str,
    phase: &str,
    gate: McpDispatchGate,
) -> Result<McpCallOutcome, String> {
    let (_sender, abort) = tokio::sync::watch::channel(false);
    mcp_call_tool_checked_gated(
        app,
        server_id,
        "story176_fixture_tool",
        serde_json::json!({"phase": phase}),
        &abort,
        None,
        tokio::time::Instant::now() + Duration::from_secs(15),
        &|_: &rusqlite::Connection| Ok(()),
        gate,
    )
    .await
}

#[tokio::test]
#[ignore = "requires dedicated process/storage root; explicit isolated filter"]
async fn story176_production_http_credentials_and_live_gate() {
    let fixture = IsolatedFixture::new();
    let app = tauri::test::mock_app();
    let app_handle = app.handle().clone();
    let managed_secret_file = fixture.managed_secret_file(&app_handle);
    let state = Arc::new(FixtureState::default());
    let server = FixtureHttpServer::start(state.clone());

    // 1. Static bearer: real secrets storage -> production bearer lookup -> gated wrapper.
    //    The first call is allowed exactly once. The server revokes after the second
    //    handshake's initialized notification, so the fourth host gate check must deny.
    let bearer_ref = format!("mcp-bearer:{BEARER_SERVER_ID}");
    save_mcp_credential(&app_handle, &bearer_ref, BEARER_TOKEN).unwrap();
    assert!(
        managed_secret_file.is_file(),
        "managed bearer credential was not persisted under the isolated storage root"
    );
    let bearer_url = server.url("/mcp/bearer");
    insert_mcp_server(
        BEARER_SERVER_ID,
        "story176 bearer fixture",
        &bearer_url,
        "bearer",
        "authenticated",
        Some(&bearer_ref),
        1,
    );
    let bearer_allowed = invoke_production(
        &app_handle,
        BEARER_SERVER_ID,
        "bearer-allow",
        allow_all_gate(),
    )
    .await
    .unwrap();
    assert!(!bearer_allowed.is_error);
    assert!(bearer_allowed.content.contains("synthetic fixture receipt"));

    assert!(!state.revoked.load(Ordering::SeqCst));
    let bearer_gate: McpDispatchGate = {
        let state = state.clone();
        Arc::new(move |claim| {
            if state.revoked.load(Ordering::SeqCst) {
                Err("DSH_STORY176_FIXTURE_REVOKED".into())
            } else {
                claim()
            }
        })
    };
    let bearer_denied =
        invoke_production(&app_handle, BEARER_SERVER_ID, "bearer-revoked", bearer_gate)
            .await
            .unwrap_err();
    assert!(bearer_denied.contains("DSH_STORY176_FIXTURE_REVOKED"));
    assert_eq!(state.count_method("/mcp/bearer", "initialize"), 2);
    assert_eq!(
        state.count_method("/mcp/bearer", "notifications/initialized"),
        2
    );
    assert_eq!(state.count_method("/mcp/bearer", "tools/call"), 1);
    assert!(
        state.authorization_is("/mcp/bearer", &format!("Bearer {BEARER_TOKEN}")),
        "bearer MCP requests did not use the managed credential"
    );
    assert!(state.revoked.load(Ordering::SeqCst));

    // 2. A valid OAuth access token passes without a token endpoint POST or refresh token.
    let valid_ref = format!("mcp-oauth:{OAUTH_VALID_SERVER_ID}:fixture-valid");
    let valid_url = server.url("/mcp/oauth-valid");
    let valid_token_endpoint = server.url("/token/never-valid");
    seed_oauth_token(
        &app_handle,
        &valid_ref,
        OAUTH_VALID_ACCESS,
        None,
        now_ms() + 3_600_000,
        valid_token_endpoint,
        valid_url.clone(),
    );
    insert_mcp_server(
        OAUTH_VALID_SERVER_ID,
        "story176 oauth valid fixture",
        &valid_url,
        "oauth",
        "authenticated",
        Some(&valid_ref),
        2,
    );
    let valid_outcome = invoke_production(
        &app_handle,
        OAUTH_VALID_SERVER_ID,
        "oauth-valid",
        allow_all_gate(),
    )
    .await
    .unwrap();
    assert!(!valid_outcome.is_error);
    assert_eq!(state.count_path("/token/never-valid"), 0);
    assert_eq!(state.count_method("/mcp/oauth-valid", "initialize"), 1);
    assert_eq!(
        state.count_method("/mcp/oauth-valid", "notifications/initialized"),
        1
    );
    assert_eq!(state.count_method("/mcp/oauth-valid", "tools/call"), 1);
    assert!(
        state.authorization_is("/mcp/oauth-valid", &format!("Bearer {OAUTH_VALID_ACCESS}")),
        "valid OAuth access token was not sent to the MCP endpoint"
    );
    let valid_snapshot = auth_snapshot(OAUTH_VALID_SERVER_ID);
    assert_eq!(valid_snapshot.0, "authenticated");
    assert_eq!(valid_snapshot.1.as_deref(), Some(valid_ref.as_str()));
    assert_eq!(valid_snapshot.2, 2);

    // 3. Near-expiry refresh revoked by the real host gate before POST: zero token POSTs,
    //    and the credential state/reference stays authenticated and unchanged.
    let revoked_ref = format!("mcp-oauth:{OAUTH_REVOKED_SERVER_ID}:fixture-old");
    let revoked_url = server.url("/mcp/oauth-revoked-unused");
    let revoked_token_endpoint = server.url("/token/never-revoked");
    seed_oauth_token(
        &app_handle,
        &revoked_ref,
        OAUTH_REVOKED_ACCESS,
        Some(OAUTH_REVOKED_REFRESH),
        now_ms() + 1_000,
        revoked_token_endpoint,
        revoked_url.clone(),
    );
    insert_mcp_server(
        OAUTH_REVOKED_SERVER_ID,
        "story176 oauth refresh revoked fixture",
        &revoked_url,
        "oauth",
        "authenticated",
        Some(&revoked_ref),
        6,
    );
    let refresh_gate_calls = Arc::new(AtomicUsize::new(0));
    let refresh_gate: McpDispatchGate = {
        let calls = refresh_gate_calls.clone();
        Arc::new(move |claim| {
            if calls.fetch_add(1, Ordering::SeqCst) == 0 {
                claim()
            } else {
                Err("DSH_STORY176_REFRESH_REVOKED".into())
            }
        })
    };
    let revoked_error = invoke_production(
        &app_handle,
        OAUTH_REVOKED_SERVER_ID,
        "oauth-refresh-revoked",
        refresh_gate,
    )
    .await
    .unwrap_err();
    assert!(
        revoked_error.contains("MCP_AUTH_REFRESH_PRE_DISPATCH"),
        "gate rejection did not stay at the pre-dispatch refresh boundary"
    );
    assert!(
        revoked_error.contains("\"refreshRequestMayHaveBeenSent\":false"),
        "gate rejection did not prove the refresh request was unsent"
    );
    assert_eq!(refresh_gate_calls.load(Ordering::SeqCst), 2);
    assert_eq!(state.count_path("/token/never-revoked"), 0);
    let revoked_snapshot = auth_snapshot(OAUTH_REVOKED_SERVER_ID);
    assert_eq!(revoked_snapshot.0, "authenticated");
    assert_eq!(revoked_snapshot.1.as_deref(), Some(revoked_ref.as_str()));
    assert_eq!(revoked_snapshot.2, 6);
    let revoked_token = load_mcp_token(&app_handle, &revoked_ref).unwrap().unwrap();
    assert!(revoked_token.access_token == OAUTH_REVOKED_ACCESS);
    assert!(revoked_token.refresh_token.as_deref() == Some(OAUTH_REVOKED_REFRESH));

    // 4. Allowed near-expiry refresh: one token POST, then exactly one tools/call with
    //    the refreshed access token; the reference and auth revision stay unchanged.
    let refresh_ref = format!("mcp-oauth:{OAUTH_REFRESH_SERVER_ID}:fixture-old");
    let refresh_url = server.url("/mcp/oauth-refresh");
    let refresh_token_endpoint = server.url("/token/refresh-allow");
    seed_oauth_token(
        &app_handle,
        &refresh_ref,
        OAUTH_REFRESH_OLD_ACCESS,
        Some(OAUTH_REFRESH_OLD_REFRESH),
        now_ms() + 1_000,
        refresh_token_endpoint,
        refresh_url.clone(),
    );
    insert_mcp_server(
        OAUTH_REFRESH_SERVER_ID,
        "story176 oauth refresh allow fixture",
        &refresh_url,
        "oauth",
        "authenticated",
        Some(&refresh_ref),
        8,
    );
    let refresh_outcome = invoke_production(
        &app_handle,
        OAUTH_REFRESH_SERVER_ID,
        "oauth-refresh-allow",
        allow_all_gate(),
    )
    .await
    .unwrap();
    assert!(!refresh_outcome.is_error);
    let refresh_requests = state.seen("/token/refresh-allow");
    assert_eq!(refresh_requests.len(), 1);
    let form = &refresh_requests[0].body;
    assert!(form.contains("grant_type=refresh_token"));
    assert!(form.contains(&format!("refresh_token={OAUTH_REFRESH_OLD_REFRESH}")));
    assert!(form.contains(&format!("client_id={OAUTH_CLIENT_ID}")));
    assert!(form.contains(&format!("client_secret={OAUTH_CLIENT_SECRET}")));
    assert_eq!(state.count_method("/mcp/oauth-refresh", "initialize"), 1);
    assert_eq!(
        state.count_method("/mcp/oauth-refresh", "notifications/initialized"),
        1
    );
    assert_eq!(state.count_method("/mcp/oauth-refresh", "tools/call"), 1);
    assert!(
        state.authorization_is(
            "/mcp/oauth-refresh",
            &format!("Bearer {OAUTH_REFRESH_NEW_ACCESS}")
        ),
        "refreshed OAuth access token was not sent to the MCP endpoint"
    );
    let refreshed_token = load_mcp_token(&app_handle, &refresh_ref).unwrap().unwrap();
    assert!(refreshed_token.access_token == OAUTH_REFRESH_NEW_ACCESS);
    assert!(
        refreshed_token
            .expires_at
            .is_some_and(|at| at > now_ms() + 60_000),
        "refreshed token expiry was not persisted"
    );
    assert!(
        refreshed_token.refresh_token.as_deref() == Some(OAUTH_REFRESH_OLD_REFRESH),
        "refresh token was unexpectedly lost"
    );
    let refresh_snapshot = auth_snapshot(OAUTH_REFRESH_SERVER_ID);
    assert_eq!(refresh_snapshot.0, "authenticated");
    assert_eq!(refresh_snapshot.1.as_deref(), Some(refresh_ref.as_str()));
    assert_eq!(refresh_snapshot.2, 8);

    // 5. Concurrent reauthorization while the old refresh POST is in flight. Its failed
    //    refresh must not CAS the newer reference back to expired.
    let cas_ref = format!("mcp-oauth:{OAUTH_CAS_SERVER_ID}:fixture-old");
    let cas_new_ref = format!("mcp-oauth:{OAUTH_CAS_SERVER_ID}:fixture-replacement");
    let cas_url = server.url("/mcp/oauth-cas");
    let cas_token_endpoint = server.url("/token/refresh-cas");
    seed_oauth_token(
        &app_handle,
        &cas_ref,
        OAUTH_CAS_OLD_ACCESS,
        Some(OAUTH_CAS_OLD_REFRESH),
        now_ms() + 1_000,
        cas_token_endpoint,
        cas_url.clone(),
    );
    insert_mcp_server(
        OAUTH_CAS_SERVER_ID,
        "story176 oauth refresh CAS fixture",
        &cas_url,
        "oauth",
        "authenticated",
        Some(&cas_ref),
        5,
    );
    let cas_error = invoke_production(
        &app_handle,
        OAUTH_CAS_SERVER_ID,
        "oauth-refresh-cas",
        allow_all_gate(),
    )
    .await
    .unwrap_err();
    assert!(cas_error.contains("MCP 刷新请求失败（HTTP 400）"));
    assert_eq!(state.count_path("/token/refresh-cas"), 1);
    assert_eq!(state.count_method("/mcp/oauth-cas", "tools/call"), 0);
    let cas_snapshot = auth_snapshot(OAUTH_CAS_SERVER_ID);
    assert_eq!(cas_snapshot.0, "authenticated");
    assert_eq!(cas_snapshot.1.as_deref(), Some(cas_new_ref.as_str()));
    assert_eq!(cas_snapshot.2, 6);
    let cas_old_token = load_mcp_token(&app_handle, &cas_ref).unwrap().unwrap();
    assert!(cas_old_token.access_token == OAUTH_CAS_OLD_ACCESS);

    server.finish();
}

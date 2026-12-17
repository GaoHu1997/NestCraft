//! Isolated FEAT-029 contract tests; no app global DB, credentials, HTTP or real documents.
#[path = "../src/commands/kb_compile.rs"]
mod kb_compile;
use kb_compile::*;
use rusqlite::Connection;
use std::{
    cell::Cell,
    collections::BTreeMap,
    fs,
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};

struct Fixture {
    root: PathBuf,
    staging: PathBuf,
    db: Connection,
    host: Host,
}
impl Fixture {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("nestcraft-compile-test-{}", uuid::Uuid::new_v4()));
        let staging = root.join("..").join(format!(
            "nestcraft-compile-staging-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir(&root).unwrap();
        fs::create_dir(&staging).unwrap();
        Self {
            root,
            staging,
            db: Connection::open_in_memory().unwrap(),
            host: Host::new(),
        }
    }
    fn compiler(&self) -> Compiler<'_> {
        Compiler::new_with_roots(&self.db, &self.staging, &self.root).unwrap()
    }
    fn ready(&self, output: &str) -> String {
        let c = self.compiler();
        let inputs = inputs();
        let task = c.enqueue(&self.host, "lib", "request", &inputs).unwrap();
        let mut m = FakeModel {
            output: output.into(),
            ..Default::default()
        };
        c.run(
            &self.host,
            &mut m,
            "lib",
            &task.id,
            &inputs,
            &AtomicBool::new(false),
        )
        .unwrap();
        assert_eq!(m.calls, 2);
        c.list(&self.host, "lib").unwrap()[0].id.clone()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        if self
            .root
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("nestcraft-compile-test-")
        {
            let _ = fs::remove_dir_all(&self.root);
        }
        if self
            .staging
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("nestcraft-compile-staging-")
        {
            let _ = fs::remove_dir_all(&self.staging);
        }
    }
}
struct Host {
    allowed: Cell<bool>,
    owner: Cell<bool>,
    fresh: Cell<bool>,
    consent: Cell<bool>,
}
impl Host {
    fn new() -> Self {
        Self {
            allowed: Cell::new(true),
            owner: Cell::new(true),
            fresh: Cell::new(true),
            consent: Cell::new(true),
        }
    }
}
impl SourceVerifier for Host {
    fn authorize(&self, l: &str) -> Result<(), String> {
        if self.allowed.get() && l == "lib" {
            Ok(())
        } else {
            Err("ACCESS_DENIED".into())
        }
    }
    fn authorize_write(&self, l: &str) -> Result<(), String> {
        self.authorize(l)?;
        if self.owner.get() {
            Ok(())
        } else {
            Err("OWNER_REQUIRED".into())
        }
    }
    fn config(&self, _: &str) -> Result<Config, String> {
        Ok(Config {
            enabled: true,
            provider_id: "fixture".into(),
            model_id: "synthetic".into(),
            provider_protocol: "openai".into(),
            send_body_consent: self.consent.get(),
            input_char_budget: 100_000,
            output_token_budget: 4096,
            max_requests: 8,
            purpose: None,
            schema: None,
        })
    }
    fn verify_source(&self, s: &SourceRef) -> Result<(), String> {
        self.authorize(&s.library_id)?;
        if self.fresh.get() && s == &inputs()[0].reference {
            Ok(())
        } else {
            Err("SOURCE_STALE".into())
        }
    }
}
fn inputs() -> Vec<SourceInput> {
    vec![SourceInput {
        reference: SourceRef {
            id: "s1".into(),
            library_id: "lib".into(),
            note_id: "note-one".into(),
            chunk_id: "chunk-one".into(),
            source_hash: hash("栖造支持本地知识检索。"),
            parse_generation: "generation-7".into(),
            locator: serde_json::json!({"heading":"能力","line":2}),
            quote: "栖造支持本地知识检索。".into(),
            grant_revision: 3,
        },
        text: "# 能力\n栖造支持本地知识检索。".into(),
        generated: false,
    }]
}
const ANALYSIS: &str =
    r#"{"entities":["栖造"],"concepts":["本地知识检索"],"pages":["栖造概念"],"conflicts":[]}"#;
fn output(expected: Option<String>) -> String {
    format!("---FILE: generated/concept/nestcraft.md---\n{}\n---END FILE---\n---REVIEW: model_uncertain---\n{{\"path\":\"generated/concept/nestcraft.md\",\"title\":\"请核验\",\"description\":\"生成内容待核验，不自动当事实\"}}\n---END REVIEW---",serde_json::json!({"kind":"concept","title":"栖造","body":"# 栖造\n\n支持本地知识检索。","expectedHash":expected,"sourceRefs":["s1"]}))
}
#[derive(Default)]
struct FakeModel {
    calls: usize,
    output: String,
    fail_generation: bool,
    cancel_generation: bool,
}
impl Model for FakeModel {
    fn complete(
        &mut self,
        stage: &str,
        instruction: &str,
        data: &str,
        _: usize,
        cancel: &AtomicBool,
    ) -> Result<Completion, String> {
        self.calls += 1;
        assert!(!instruction.contains("栖造支持"));
        assert!(data.contains("栖造"));
        if stage == "generate" && self.fail_generation {
            return Err("MODEL_FAILED".into());
        }
        if stage == "generate" && self.cancel_generation {
            cancel.store(true, Ordering::SeqCst);
        }
        Ok(Completion {
            text: if stage == "analysis" {
                ANALYSIS.into()
            } else {
                self.output.clone()
            },
            output_tokens: 100,
        })
    }
}
#[derive(Default)]
struct FakePublisher {
    calls: usize,
    fail: bool,
    receipts: BTreeMap<String, String>,
}
impl Publisher for FakePublisher {
    fn lookup(&mut self, id: &str) -> Result<Option<String>, String> {
        Ok(self.receipts.get(id).cloned())
    }
    fn publish(&mut self, p: &Publication) -> Result<String, String> {
        self.calls += 1;
        if self.fail {
            return Err("INDEX_PUBLICATION_FAILED".into());
        }
        assert!(p.content.contains("generated: true"));
        assert_eq!(p.candidate.status, "accepted");
        let receipt = format!("published-test:{}", p.operation_id);
        self.receipts
            .insert(p.operation_id.clone(), receipt.clone());
        Ok(receipt)
    }
}

#[test]
fn optional_purpose_schema_default_and_bounded_user_preferences() {
    let mut legacy = serde_json::json!({"enabled":false,"providerId":"","modelId":"","sendBodyConsent":false,"inputCharBudget":100000,"outputTokenBudget":4096,"maxRequests":4});
    let parsed: Config = serde_json::from_value(legacy.clone()).unwrap();
    assert_eq!(parsed.provider_protocol, "openai");
    assert_eq!(parsed.purpose, None);
    assert_eq!(parsed.schema, None);
    legacy["providerProtocol"] = serde_json::json!("anthropic");
    let parsed: Config = serde_json::from_value(legacy).unwrap();
    assert_eq!(parsed.provider_protocol, "anthropic");
    let configured = Config {
        purpose: Some("给管理人员的概念摘要".into()),
        schema: Some("标题、定义、来源".into()),
        ..parsed
    };
    assert!(configured.validate_preferences().is_ok());
    let too_long = Config {
        schema: Some("界".repeat(16001)),
        ..configured
    };
    assert_eq!(
        too_long.validate_preferences().unwrap_err(),
        "COMPILE_CONFIG_TEXT_BUDGET"
    );
}
#[test]
fn retry_persists_unknown_output_reserve_and_cached_analysis_is_not_recharged() {
    let f = Fixture::new();
    let c = f.compiler();
    let task = c.enqueue(&f.host, "lib", "reserve", &inputs()).unwrap();
    let mut m = FakeModel {
        output: output(None),
        fail_generation: true,
        ..Default::default()
    };
    assert_eq!(
        c.run(
            &f.host,
            &mut m,
            "lib",
            &task.id,
            &inputs(),
            &AtomicBool::new(false)
        )
        .unwrap_err(),
        "MODEL_FAILED"
    );
    let (first, requests): (i64, i64) =
        f.db.query_row(
            "SELECT outputTokens,requests FROM kb_compile_usage",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert!(first > 100);
    assert_eq!(requests, 2);
    c.retry_task(&f.host, "lib", &task.id).unwrap();
    assert_eq!(
        c.run(
            &f.host,
            &mut m,
            "lib",
            &task.id,
            &inputs(),
            &AtomicBool::new(false)
        )
        .unwrap_err(),
        "MODEL_FAILED"
    );
    let (second, requests): (i64, i64) =
        f.db.query_row(
            "SELECT outputTokens,requests FROM kb_compile_usage",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert!(second >= first);
    assert_eq!(requests, 3);
    assert_eq!(m.calls, 3);
}
#[test]
fn migrations_are_repeatable_and_one_active_task_is_enforced() {
    let f = Fixture::new();
    let c = f.compiler();
    migrate(&f.db).unwrap();
    let a = c.enqueue(&f.host, "lib", "one", &inputs()).unwrap();
    assert_eq!(a.status, "queued");
    assert_eq!(
        c.enqueue(&f.host, "lib", "one", &inputs()).unwrap().id,
        a.id
    );
    assert_eq!(
        c.enqueue(&f.host, "lib", "two", &inputs()).unwrap_err(),
        "COMPILE_ACTIVE_TASK"
    );
    assert_eq!(c.cancel(&f.host, "lib", &a.id).unwrap().status, "cancelled");
    assert!(c.enqueue(&f.host, "lib", "two", &inputs()).is_ok());
}
#[test]
fn two_stage_candidate_is_reviewable_and_does_not_publish_implicitly() {
    let f = Fixture::new();
    let cid = f.ready(&output(None));
    let c = f.compiler();
    let (candidate, body) = c.preview(&f.host, "lib", &cid).unwrap();
    assert_eq!(candidate.status, "draft");
    assert!(body.contains("sourceRefs:"));
    assert!(body.contains("generation-7"));
    assert!(body.contains("generated: true"));
    assert!(!f.root.join(&candidate.path).exists());
    assert_eq!(
        f.db.query_row("SELECT type FROM kb_review_item", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "model_uncertain"
    );
    let mut p = FakePublisher::default();
    assert_eq!(
        c.publish(&f.host, &mut p, "lib", &cid, "pub", "owner", "checked")
            .unwrap_err(),
        "COMPILE_REVIEW_REQUIRED"
    );
    assert_eq!(p.calls, 0);
}
#[test]
fn permission_revocation_discloses_neither_candidates_nor_task() {
    let f = Fixture::new();
    let cid = f.ready(&output(None));
    let c = f.compiler();
    let task = c.candidate(&f.host, "lib", &cid).unwrap().task_id;
    f.host.allowed.set(false);
    assert_eq!(c.list(&f.host, "lib").unwrap_err(), "ACCESS_DENIED");
    assert_eq!(
        c.preview(&f.host, "lib", &cid).unwrap_err(),
        "ACCESS_DENIED"
    );
    assert_eq!(c.task(&f.host, "lib", &task).unwrap_err(), "ACCESS_DENIED");
    assert_eq!(
        c.action(&f.host, "lib", &cid, "accept", "op", "owner", "")
            .unwrap_err(),
        "ACCESS_DENIED"
    );
}
#[test]
fn project_read_grant_is_not_owner_write_permission() {
    let f = Fixture::new();
    let cid = f.ready(&output(None));
    f.host.owner.set(false);
    let c = f.compiler();
    assert!(c.preview(&f.host, "lib", &cid).is_ok());
    assert_eq!(
        c.action(&f.host, "lib", &cid, "accept", "op", "forged-owner", "")
            .unwrap_err(),
        "OWNER_REQUIRED"
    );
    assert_eq!(
        c.enqueue(&f.host, "lib", "two", &inputs()).unwrap_err(),
        "OWNER_REQUIRED"
    );
}
#[test]
fn consent_and_budget_gate_before_model_calls() {
    let f = Fixture::new();
    let c = f.compiler();
    f.host.consent.set(false);
    assert_eq!(
        c.enqueue(&f.host, "lib", "one", &inputs()).unwrap_err(),
        "COMPILE_CONSENT_REQUIRED"
    );
    f.host.consent.set(true);
    let task = c.enqueue(&f.host, "lib", "one", &inputs()).unwrap();
    f.host.consent.set(false);
    let mut m = FakeModel::default();
    assert_eq!(
        c.run(
            &f.host,
            &mut m,
            "lib",
            &task.id,
            &inputs(),
            &AtomicBool::new(false)
        )
        .unwrap_err(),
        "COMPILE_CONSENT_REQUIRED"
    );
    assert_eq!(m.calls, 0);
    assert_eq!(c.task(&f.host, "lib", &task.id).unwrap().status, "failed");
}
#[test]
fn target_hash_conflict_preserves_manual_edit() {
    let f = Fixture::new();
    fs::create_dir_all(f.root.join("generated/concept")).unwrap();
    fs::write(
        f.root.join("generated/concept/nestcraft.md"),
        "manual-content",
    )
    .unwrap();
    let cid = f.ready(&output(None));
    let c = f.compiler();
    assert_eq!(
        c.action(&f.host, "lib", &cid, "accept", "accept", "owner", "reviewed")
            .unwrap_err(),
        "COMPILE_TARGET_CONFLICT"
    );
    assert_eq!(
        fs::read_to_string(f.root.join("generated/concept/nestcraft.md")).unwrap(),
        "manual-content"
    );
    assert_eq!(
        c.candidate(&f.host, "lib", &cid).unwrap().status,
        "conflict"
    );
}
#[test]
fn source_stale_blocks_preview_accept_and_publication() {
    let f = Fixture::new();
    let cid = f.ready(&output(None));
    let c = f.compiler();
    c.action(&f.host, "lib", &cid, "accept", "a", "owner", "")
        .unwrap();
    f.host.fresh.set(false);
    assert_eq!(
        c.preview(&f.host, "lib", &cid).unwrap_err(),
        "COMPILE_CANDIDATE_STALE"
    );
    let mut p = FakePublisher::default();
    assert_eq!(
        c.publish(&f.host, &mut p, "lib", &cid, "p", "owner", "")
            .unwrap_err(),
        "COMPILE_CANDIDATE_STALE"
    );
    assert_eq!(p.calls, 0);
}
#[test]
fn accept_reject_retry_are_audited_and_idempotency_key_binds_payload() {
    let f = Fixture::new();
    let cid = f.ready(&output(None));
    let c = f.compiler();
    assert_eq!(
        c.action(&f.host, "lib", &cid, "reject", "r", "owner", "not yet")
            .unwrap(),
        "rejected"
    );
    assert_eq!(
        c.action(&f.host, "lib", &cid, "reject", "r", "owner", "not yet")
            .unwrap(),
        "rejected"
    );
    assert_eq!(
        c.action(&f.host, "lib", &cid, "accept", "r", "owner", "not yet")
            .unwrap_err(),
        "COMPILE_IDEMPOTENCY_CONFLICT"
    );
    assert_eq!(
        c.action(
            &f.host,
            "lib",
            &cid,
            "retry",
            "retry",
            "owner",
            "reconsider"
        )
        .unwrap(),
        "draft"
    );
    assert_eq!(
        f.db.query_row("SELECT COUNT(*) FROM kb_compile_op", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
}
#[test]
fn publication_failure_keeps_old_file_and_pending_op_then_retry_publishes_once() {
    let f = Fixture::new();
    let cid = f.ready(&output(None));
    let c = f.compiler();
    c.action(&f.host, "lib", &cid, "accept", "a", "owner", "")
        .unwrap();
    let mut p = FakePublisher {
        fail: true,
        ..Default::default()
    };
    assert_eq!(
        c.publish(&f.host, &mut p, "lib", &cid, "p", "owner", "")
            .unwrap_err(),
        "INDEX_PUBLICATION_FAILED"
    );
    assert_eq!(
        c.candidate(&f.host, "lib", &cid).unwrap().status,
        "accepted"
    );
    p.fail = false;
    let receipt = c
        .publish(&f.host, &mut p, "lib", &cid, "p", "owner", "")
        .unwrap();
    assert_eq!(
        c.publish(&f.host, &mut p, "lib", &cid, "p", "owner", "")
            .unwrap(),
        receipt
    );
    assert_eq!(p.calls, 2);
    assert_eq!(
        c.candidate(&f.host, "lib", &cid).unwrap().status,
        "published"
    );
}
#[test]
fn cancelled_generation_stages_no_candidates_and_retry_reuses_analysis() {
    let f = Fixture::new();
    let c = f.compiler();
    let task = c.enqueue(&f.host, "lib", "one", &inputs()).unwrap();
    let mut m = FakeModel {
        output: output(None),
        cancel_generation: true,
        ..Default::default()
    };
    assert_eq!(
        c.run(
            &f.host,
            &mut m,
            "lib",
            &task.id,
            &inputs(),
            &AtomicBool::new(false)
        )
        .unwrap_err(),
        "COMPILE_CANCELLED"
    );
    assert_eq!(c.list(&f.host, "lib").unwrap().len(), 0);
    assert_eq!(
        c.task(&f.host, "lib", &task.id).unwrap().status,
        "cancelled"
    );
    c.retry_task(&f.host, "lib", &task.id).unwrap();
    m.cancel_generation = false;
    c.run(
        &f.host,
        &mut m,
        "lib",
        &task.id,
        &inputs(),
        &AtomicBool::new(false),
    )
    .unwrap();
    assert_eq!(m.calls, 3);
}
#[test]
fn failure_retry_and_ready_repeat_do_not_repeat_completed_model_stages() {
    let f = Fixture::new();
    let c = f.compiler();
    let task = c.enqueue(&f.host, "lib", "one", &inputs()).unwrap();
    let mut m = FakeModel {
        output: output(None),
        fail_generation: true,
        ..Default::default()
    };
    assert_eq!(
        c.run(
            &f.host,
            &mut m,
            "lib",
            &task.id,
            &inputs(),
            &AtomicBool::new(false)
        )
        .unwrap_err(),
        "MODEL_FAILED"
    );
    c.retry_task(&f.host, "lib", &task.id).unwrap();
    m.fail_generation = false;
    c.run(
        &f.host,
        &mut m,
        "lib",
        &task.id,
        &inputs(),
        &AtomicBool::new(false),
    )
    .unwrap();
    assert_eq!(m.calls, 3);
    c.run(
        &f.host,
        &mut m,
        "lib",
        &task.id,
        &inputs(),
        &AtomicBool::new(false),
    )
    .unwrap();
    assert_eq!(m.calls, 3);
}
#[test]
fn recover_running_requires_explicit_retry() {
    let f = Fixture::new();
    let c = f.compiler();
    let task = c.enqueue(&f.host, "lib", "one", &inputs()).unwrap();
    f.db.execute("UPDATE kb_compile_task SET status='running'", [])
        .unwrap();
    assert_eq!(c.recover(&f.host, "lib").unwrap(), 1);
    assert_eq!(
        c.task(&f.host, "lib", &task.id)
            .unwrap()
            .error_code
            .as_deref(),
        Some("COMPILE_INTERRUPTED")
    );
    assert_eq!(c.retry_task(&f.host, "lib", &task.id).unwrap().attempt, 1);
}
#[test]
fn generated_submissions_are_explicit_unverified_and_cannot_reenter_raw_ingest() {
    let f = Fixture::new();
    let c = f.compiler();
    let cid = c
        .submit_generated(
            &f.host,
            "lib",
            "research",
            "草稿",
            "这是生成的研究结果。",
            &[],
            "save",
        )
        .unwrap();
    assert_eq!(
        c.submit_generated(
            &f.host,
            "lib",
            "research",
            "草稿",
            "这是生成的研究结果。",
            &[],
            "save"
        )
        .unwrap(),
        cid
    );
    let (_, body) = c.preview(&f.host, "lib", &cid).unwrap();
    assert!(body.contains("generated-unverified"));
    let mut generated = inputs();
    generated[0].generated = true;
    assert_eq!(
        c.enqueue(&f.host, "lib", "loop", &generated).unwrap_err(),
        "COMPILE_GENERATED_SOURCE_LOOP"
    );
}
#[test]
fn invalid_generation_paths_rejected_before_any_candidate_write() {
    for path in [
        "../outside.md",
        "generated/../evil.md",
        "generated/topic/C:evil.md",
        "/absolute.md",
        "generated/topic/NUL.md",
        "generated/topic/evil.md.",
        "generated/.candidates/evil.md",
    ] {
        let f = Fixture::new();
        let c = f.compiler();
        let task = c.enqueue(&f.host, "lib", "one", &inputs()).unwrap();
        let bad = output(None).replace("generated/concept/nestcraft.md", path);
        let mut m = FakeModel {
            output: bad,
            ..Default::default()
        };
        assert!(
            c.run(
                &f.host,
                &mut m,
                "lib",
                &task.id,
                &inputs(),
                &AtomicBool::new(false)
            )
            .is_err(),
            "{path}"
        );
        assert!(c.list(&f.host, "lib").unwrap().is_empty());
    }
}
#[test]
fn unknown_source_and_malformed_analysis_never_produce_candidates() {
    let f = Fixture::new();
    let c = f.compiler();
    let task = c.enqueue(&f.host, "lib", "one", &inputs()).unwrap();
    let mut m = FakeModel {
        output: output(None).replace("s1", "invented"),
        ..Default::default()
    };
    assert_eq!(
        c.run(
            &f.host,
            &mut m,
            "lib",
            &task.id,
            &inputs(),
            &AtomicBool::new(false)
        )
        .unwrap_err(),
        "COMPILE_UNKNOWN_SOURCE"
    );
    assert!(c.list(&f.host, "lib").unwrap().is_empty());
}
#[test]
fn http_transport_sends_two_separate_stages_and_redacts_provider_errors() {
    use kb_compile::http::{HttpModel, Protocol};
    let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}/v1/chat/completions", server.server_addr());
    let worker = std::thread::spawn(move || {
        for n in 0..2 {
            let mut req = server.recv().unwrap();
            assert_eq!(req.url(), "/v1/chat/completions");
            let mut raw = String::new();
            req.as_reader().read_to_string(&mut raw).unwrap();
            let value: serde_json::Value = serde_json::from_str(&raw).unwrap();
            assert_eq!(value["stream"], false);
            assert!(value["messages"][0]["content"]
                .as_str()
                .unwrap()
                .contains("正文"));
            let text = if n == 0 {
                ANALYSIS.to_string()
            } else {
                output(None)
            };
            let body=serde_json::json!({"choices":[{"finish_reason":"stop","message":{"content":text}}],"usage":{"completion_tokens":100}}).to_string();
            req.respond(tiny_http::Response::from_string(body).with_header(
                tiny_http::Header::from_bytes("Content-Type", "application/json").unwrap(),
            ))
            .unwrap();
        }
    });
    let f = Fixture::new();
    let c = f.compiler();
    let t = c.enqueue(&f.host, "lib", "http", &inputs()).unwrap();
    let mut model = HttpModel::new(
        endpoint,
        "synthetic".into(),
        "fixture-secret-not-real".into(),
        Protocol::Chat,
        vec![],
    )
    .unwrap();
    c.run(
        &f.host,
        &mut model,
        "lib",
        &t.id,
        &inputs(),
        &AtomicBool::new(false),
    )
    .unwrap();
    worker.join().unwrap();
    assert_eq!(c.list(&f.host, "lib").unwrap().len(), 1);
    let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}/v1/chat/completions", server.server_addr());
    let worker = std::thread::spawn(move || {
        let req = server.recv().unwrap();
        req.respond(
            tiny_http::Response::from_string("echo SECRET and private body").with_status_code(403),
        )
        .unwrap();
    });
    let mut model = HttpModel::new(
        endpoint,
        "synthetic".into(),
        "fixture".into(),
        Protocol::Chat,
        vec![],
    )
    .unwrap();
    assert_eq!(
        model
            .complete(
                "analysis",
                "instruction",
                "data",
                256,
                &AtomicBool::new(false)
            )
            .unwrap_err(),
        "COMPILE_HTTP_STATUS_403"
    );
    worker.join().unwrap();
}
#[test]
fn http_response_protocols_usage_and_truncation_fail_closed() {
    use kb_compile::http::{parse_response, Protocol};
    let response = serde_json::json!({"status":"completed","output":[{"content":[{"type":"output_text","text":"result"}]}],"usage":{"output_tokens":7}});
    assert_eq!(
        parse_response(Protocol::Responses, &response, 256)
            .unwrap()
            .output_tokens,
        7
    );
    let a =
        serde_json::json!({"stop_reason":"end_turn","content":[{"type":"text","text":"result"}]});
    assert_eq!(
        parse_response(Protocol::Anthropic, &a, 256)
            .unwrap()
            .output_tokens,
        256
    );
    assert!(parse_response(Protocol::Chat,&serde_json::json!({"choices":[{"finish_reason":"length","message":{"content":"partial"}}]}),256).is_err());
    assert!(parse_response(
        Protocol::Responses,
        &serde_json::json!({"status":"incomplete"}),
        256
    )
    .is_err());
    assert!(parse_response(
        Protocol::Anthropic,
        &serde_json::json!({"stop_reason":"max_tokens"}),
        256
    )
    .is_err());
}
#[test]
fn pending_publication_blocks_conflicting_review_and_stale_sources_are_recorded() {
    let f = Fixture::new();
    let cid = f.ready(&output(None));
    let c = f.compiler();
    assert_eq!(c.reviews(&f.host, "lib").unwrap().len(), 1);
    c.action(&f.host, "lib", &cid, "accept", "a", "owner", "")
        .unwrap();
    let mut p = FakePublisher {
        fail: true,
        ..Default::default()
    };
    assert!(c
        .publish(&f.host, &mut p, "lib", &cid, "p", "owner", "")
        .is_err());
    assert_eq!(
        c.action(&f.host, "lib", &cid, "reject", "r", "owner", "")
            .unwrap_err(),
        "COMPILE_OPERATION_PENDING"
    );
    f.host.fresh.set(false);
    assert_eq!(c.invalidate_sources(&f.host, "lib").unwrap(), 1);
    assert_eq!(
        f.db.query_row("SELECT status FROM kb_compile_candidate", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "stale"
    );
}

#[derive(Default)]
struct TestIndex {
    prepare_count: usize,
    commit_count: usize,
    fail_prepare: bool,
    fail_commit: bool,
}
impl kb_compile::publication::IndexPublisher for TestIndex {
    fn verify(&self, _: &kb_compile::publication::ArtifactPublication) -> Result<(), String> {
        Ok(())
    }
    fn prepare_index(
        &mut self,
        _: &kb_compile::publication::ArtifactPublication,
    ) -> Result<serde_json::Value, String> {
        self.prepare_count += 1;
        if self.fail_prepare {
            Err("PREPARE_FAILED".into())
        } else {
            Ok(serde_json::json!({"generation":91}))
        }
    }
    fn commit_index(
        &mut self,
        tx: &Connection,
        p: &kb_compile::publication::ArtifactPublication,
        _: &serde_json::Value,
    ) -> Result<String, String> {
        self.commit_count += 1;
        tx.execute_batch("CREATE TABLE IF NOT EXISTS test_index_active(path TEXT)")
            .unwrap();
        tx.execute(
            "INSERT INTO test_index_active VALUES(?1)",
            [&p.artifact_path],
        )
        .unwrap();
        if self.fail_commit {
            Err("COMMIT_FAILED".into())
        } else {
            Ok(format!("generation91:{}", p.operation_id))
        }
    }
}
#[test]
fn journal_publication_commits_pointer_index_and_receipt_together_and_replays() {
    let f = Fixture::new();
    let cid = f.ready(&output(None));
    let c = f.compiler();
    c.action(&f.host, "lib", &cid, "accept", "accept", "owner", "")
        .unwrap();
    let mut publisher =
        kb_compile::publication::JournalPublisher::new(&f.db, &f.root, TestIndex::default())
            .unwrap();
    let receipt = c
        .publish(&f.host, &mut publisher, "lib", &cid, "publish", "owner", "")
        .unwrap();
    assert_eq!(
        c.publish(&f.host, &mut publisher, "lib", &cid, "publish", "owner", "")
            .unwrap(),
        receipt
    );
    assert_eq!(publisher.index().prepare_count, 1);
    assert_eq!(publisher.index().commit_count, 1);
    let (artifact, h): (String, String) =
        f.db.query_row(
            "SELECT artifactPath,contentHash FROM kb_compile_page",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert!(artifact.starts_with("generated/.releases/"));
    let published = fs::read_to_string(f.root.join(artifact)).unwrap();
    assert_eq!(hash(&published), h);
    assert!(published.contains("status: published"));
    assert!(!f.root.join("generated/concept/nestcraft.md").exists());
}
#[test]
fn journal_commit_failure_rolls_back_index_and_pointer_then_recovers_without_new_model_call() {
    let f = Fixture::new();
    let cid = f.ready(&output(None));
    let c = f.compiler();
    c.action(&f.host, "lib", &cid, "accept", "accept", "owner", "")
        .unwrap();
    let mut publisher = kb_compile::publication::JournalPublisher::new(
        &f.db,
        &f.root,
        TestIndex {
            fail_commit: true,
            ..Default::default()
        },
    )
    .unwrap();
    assert_eq!(
        c.publish(&f.host, &mut publisher, "lib", &cid, "publish", "owner", "")
            .unwrap_err(),
        "COMMIT_FAILED"
    );
    assert_eq!(
        f.db.query_row("SELECT COUNT(*) FROM kb_compile_page", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        f.db.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE name='test_index_active'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    drop(publisher);
    let mut restarted =
        kb_compile::publication::JournalPublisher::new(&f.db, &f.root, TestIndex::default())
            .unwrap();
    assert!(c
        .publish(&f.host, &mut restarted, "lib", &cid, "publish", "owner", "")
        .is_ok());
    assert_eq!(restarted.index().prepare_count, 0);
    assert_eq!(restarted.index().commit_count, 1);
}
#[test]
fn immutable_candidate_tamper_is_detected() {
    let f = Fixture::new();
    let cid = f.ready(&output(None));
    let c = f.compiler();
    let candidate = c.candidate(&f.host, "lib", &cid).unwrap();
    fs::write(f.staging.join(candidate.candidate_path), "modified").unwrap();
    assert_eq!(
        c.preview(&f.host, "lib", &cid).unwrap_err(),
        "COMPILE_CANDIDATE_CHANGED"
    );
}

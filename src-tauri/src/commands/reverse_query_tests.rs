use super::*;
use std::{
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
};

const SOURCE: &str = "pub fn approve(allowed: bool) -> Result<u32, u32> {\n    if !allowed { return Err(403); }\n    Ok(1)\n}\n";
struct Fixture {
    c: Connection,
    root: PathBuf,
    authority: QueryAuthority,
    snapshot: reverse_source::FrozenSourceSnapshot,
}
impl Fixture {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("nestcraft-f005-query-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/approval.rs"), SOURCE).unwrap();
        let c = Connection::open(root.join(".query.sqlite")).unwrap();
        c.execute_batch("PRAGMA foreign_keys=ON;CREATE TABLE project(id TEXT PRIMARY KEY,type TEXT,rootUri TEXT);").unwrap();
        c.execute(
            "INSERT INTO project VALUES('p','code',?1)",
            [root.to_str().unwrap()],
        )
        .unwrap();
        super::super::ensure_schema(&c).unwrap();
        analysis::ensure_schema(&c).unwrap();
        let snapshot = reverse_source::freeze_project(&c, "p").unwrap();
        assert_eq!(snapshot.files().len(), 1);
        Self {
            c,
            root,
            authority: authority("p", "main"),
            snapshot,
        }
    }
    fn intent(&self) -> (AnalysisIntent, AnalysisBudget, analysis::RunTargetIdentity) {
        (
            AnalysisIntent {
                schema_version: 1,
                project_id: "p".into(),
                request_id: "persisted-before-start".into(),
                snapshot: self.snapshot.identity(),
                expected_proposal_revision: 0,
                target_config_hash: bytes_hash(b"query-config"),
                output_contract_version: "semantic-v1".into(),
                output_schema_hash: super::super::reverse_semantic::schema_hash().unwrap(),
                analysis_policy_version: "source-only-v1".into(),
            },
            AnalysisBudget {
                context_window: 32768,
                context_window_known: true,
                max_output_tokens: 4096,
                total_timeout_ms: 600000,
                max_rounds: 24,
                max_tool_calls: 128,
                max_source_bytes: 4 * 1024 * 1024,
                max_proposal_bytes: 512 * 1024,
            },
            analysis::RunTargetIdentity {
                provider_id: "local-test".into(),
                model_row_id: "model-row".into(),
                model_id: "model".into(),
                protocol: "openai".into(),
                endpoint_id: "local".into(),
            },
        )
    }
    fn start(&self) -> analysis::RunView {
        let (intent, budget, target) = self.intent();
        analysis::create_run(
            &self.c,
            &intent,
            &budget,
            &target,
            None,
            "test-trusted-main".into(),
            crate::models::now_ms() + 900000,
        )
        .unwrap()
        .0
    }
    fn request(&self) -> RequestQuery {
        RequestQuery {
            project_id: "p".into(),
            request_id: "persisted-before-start".into(),
        }
    }
    fn metadata(&self) -> MetadataQuery {
        let file = &self.snapshot.files()[0].summary;
        MetadataQuery {
            project_id: "p".into(),
            snapshot_id: self.snapshot.identity().snapshot_id,
            manifest_hash: self.snapshot.identity().manifest_hash,
            file_id: file.file_id.clone(),
            start_line: 1,
            end_line: file.line_count,
        }
    }
    fn finalize(&self, fence: &AnalysisRunFence) -> super::super::reverse_review::RevisionView {
        let file = &self.snapshot.files()[0].summary;
        let page = self
            .snapshot
            .source_lines(&file.file_id, 1, file.line_count)
            .unwrap();
        let claim = Claim {
            id: "permission".into(),
            kind: ClaimKind::Permission,
            text: "拒绝未授权审批".into(),
            provenance: Provenance::Inferred,
            evidence: vec![EvidenceRef {
                file_id: file.file_id.clone(),
                source_hash: file.source_hash.clone(),
                start_line: 1,
                end_line: file.line_count,
                excerpt_hash: page.excerpt_hash.clone(),
            }],
            limitations: vec!["仅为合成业务夹具，语义待审".into()],
        };
        let node = |id: &str, kind, parent: Option<&str>| SemanticNode {
            local_id: id.into(),
            kind,
            parent_local_id: parent.map(str::to_string),
            title: id.into(),
            value: "审批权限审核".into(),
            scope: vec!["审批".into()],
            excluded: vec!["真实模型质量".into()],
            provenance: Provenance::Inferred,
            claim_ids: vec![claim.id.clone()],
            scenarios: vec![],
        };
        let mut story = node("story", NodeKind::Story, Some("feature"));
        story.scenarios.push(ScenarioCandidate {
            local_id: "scenario".into(),
            title: "无权限".into(),
            given: "allowed=false".into(),
            when: "调用approve".into(),
            then: "403".into(),
            branch: ScenarioBranch::Permission,
            claim_ids: vec![claim.id.clone()],
            acceptance: vec![AcceptanceCandidate {
                local_id: "acceptance".into(),
                text: "禁止继续审批".into(),
                claim_ids: vec![claim.id.clone()],
            }],
        });
        let proposal = SemanticProposal {
            schema_version: 1,
            snapshot_id: self.snapshot.identity().snapshot_id,
            manifest_hash: self.snapshot.identity().manifest_hash,
            claims: vec![claim.clone()],
            nodes: vec![
                node("epic", NodeKind::Epic, None),
                node("feature", NodeKind::Feature, Some("epic")),
                story,
            ],
            unknowns: vec!["真实业务语义未评价".into()],
            coverage: ProposalCoverage {
                analyzed_file_ids: vec![file.file_id.clone()],
                omitted: vec![],
            },
        };
        let read = AnalysisReadReceipt {
            sequence: 1,
            tool_call_id: "frozen-read".into(),
            file_id: Some(file.file_id.clone()),
            start_line: Some(1),
            end_line: Some(page.end_line),
            source_hash: Some(file.source_hash.clone()),
            excerpt_hash: Some(page.excerpt_hash),
            returned_bytes: page.content.len() as u64,
            sent_bytes: 0,
            truncated: false,
        };
        analysis::append_read(&self.c, fence, &self.snapshot, &read).unwrap();
        for phase in [
            RequestReceiptPhase::Prepared,
            RequestReceiptPhase::Started,
            RequestReceiptPhase::Finished,
        ] {
            analysis::append_request(
                &self.c,
                fence,
                &AnalysisRequestReceipt {
                    request_ordinal: 1,
                    attempt: 1,
                    phase,
                    request_digest: bytes_hash(b"synthetic-wire"),
                    remote_state: RemoteState::PossiblySent,
                    started_at_ms: 1,
                    ended_at_ms: None,
                    body_bytes: 128,
                    source_sends: vec![AnalysisSourceSend {
                        read_sequence: 1,
                        serialized_bytes: 32,
                    }],
                },
            )
            .unwrap();
        }
        let (reads, requests) = analysis::read_audit(&self.c, "p", &fence.run_id).unwrap();
        let materialized = materialize_reads(&reads, &requests).unwrap();
        analysis::finalize(
            &self.c,
            fence,
            &proposal,
            &materialized,
            &read_receipt_hash(&materialized).unwrap(),
        )
        .unwrap()
    }
    fn reopen(&mut self) {
        let old = std::mem::replace(&mut self.c, Connection::open_in_memory().unwrap());
        old.close().unwrap();
        self.c = Connection::open(self.root.join(".query.sqlite")).unwrap();
        self.c.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        // A fresh host instance, not the old in-memory capability or run target.
        self.authority = authority("p", "main");
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let old = std::mem::replace(&mut self.c, Connection::open_in_memory().unwrap());
        let _ = old.close();
        if self.root.starts_with(std::env::temp_dir())
            && self
                .root
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("nestcraft-f005-query-")
        {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }
}
fn authority(project: &str, label: &str) -> QueryAuthority {
    QueryAuthority {
        project_id: project.into(),
        window: Arc::new(Instance {
            label: label.into(),
            nonce: uuid::Uuid::new_v4().to_string(),
            alive: AtomicBool::new(true),
        }),
    }
}
fn json(v: impl Serialize) -> serde_json::Value {
    serde_json::to_value(v).unwrap()
}
fn found(result: Result<RequestLookup, AnalysisError>) -> analysis::RunView {
    match result.unwrap() {
        RequestLookup::Found { run } => run,
        RequestLookup::Missing => panic!("existing durable request was lost"),
    }
}
fn assert_error<T>(result: Result<T, AnalysisError>, code: &str) {
    assert_eq!(result.err().expect("must fail closed").code, code);
}
// Full persisted table values/schema, not just a synthetic model-job counter.
fn dump(c: &Connection) -> String {
    let names: Vec<String> = c
        .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let mut out = vec![];
    for name in names {
        assert!(name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'));
        let mut stmt = c
            .prepare(&format!("SELECT * FROM {name} ORDER BY rowid"))
            .unwrap();
        let n = stmt.column_count();
        let rows: Vec<Vec<rusqlite::types::Value>> = stmt
            .query_map([], |r| (0..n).map(|i| r.get(i)).collect())
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        out.push(format!("{name}:{rows:?}"));
    }
    let schema: i64 = c
        .query_row("PRAGMA schema_version", [], |r| r.get(0))
        .unwrap();
    format!("{schema}:{}", out.join("\n"))
}
fn readonly<T>(f: &Fixture, action: impl FnOnce() -> T) -> T {
    f.c.execute_batch("PRAGMA query_only=ON").unwrap();
    let before = dump(&f.c);
    let changes: i64 =
        f.c.query_row("SELECT total_changes()", [], |r| r.get(0))
            .unwrap();
    let result = action();
    assert_eq!(dump(&f.c), before);
    assert_eq!(
        f.c.query_row("SELECT total_changes()", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        changes
    );
    f.c.execute_batch("PRAGMA query_only=OFF").unwrap();
    result
}

#[test]
fn lost_start_response_queries_exact_original_run_without_second_claim_run_or_request() {
    let f = Fixture::new();
    let queued = f.start(); // The caller loses this response; only requestId was persisted by UI.
    let queried = readonly(&f, || {
        found(query_request(&f.c, &f.authority, &f.request()))
    });
    assert_eq!(json(&queried), json(&queued));
    let fence = analysis::claim_run(&f.c, "p", &queried.id, queried.revision).unwrap();
    // Synthetic wire input through the real durable ledger, without making a model/network call.
    let mut receipt = AnalysisRequestReceipt {
        request_ordinal: 1,
        attempt: 1,
        phase: RequestReceiptPhase::Prepared,
        request_digest: bytes_hash(b"one-dispatch-ledger-fixture"),
        remote_state: RemoteState::PossiblySent,
        started_at_ms: crate::models::now_ms(),
        ended_at_ms: None,
        body_bytes: 32,
        source_sends: vec![],
    };
    analysis::append_request(&f.c, &fence, &receipt).unwrap();
    receipt.phase = RequestReceiptPhase::Started;
    analysis::append_request(&f.c, &fence, &receipt).unwrap();
    let original = analysis::read_run(&f.c, "p", &queued.id).unwrap();
    for _ in 0..3 {
        assert_eq!(
            json(readonly(&f, || found(query_request(
                &f.c,
                &f.authority,
                &f.request()
            )))),
            json(&original)
        );
    }
    assert_eq!(
        f.c.query_row("SELECT count(*) FROM reverse_analysis_run", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        f.c.query_row(
            "SELECT count(*) FROM reverse_analysis_request_receipt WHERE phase='started'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    assert_eq!(json(f.start()), json(&original)); // Original identical-input start idempotency remains.
    assert_error(
        analysis::claim_run(&f.c, "p", &original.id, original.revision),
        "ANALYSIS_INTENT_CONFLICT",
    );
    let (intent, budget, mut target) = f.intent();
    target.model_id = "different-model".into();
    assert_error(
        analysis::create_run(
            &f.c,
            &intent,
            &budget,
            &target,
            None,
            "test-trusted-main".into(),
            crate::models::now_ms() + 900000,
        ),
        "ANALYSIS_INTENT_CONFLICT",
    );
}

#[test]
fn non_success_run_states_including_queued_unknown_are_query_only() {
    let f = Fixture::new();
    let run = f.start();
    for (n, state) in [
        "queued",
        "analyzing",
        "validating",
        "partial",
        "cancelled",
        "failed",
        "unknown",
    ]
    .iter()
    .enumerate()
    {
        f.c.execute(
            "UPDATE reverse_analysis_run SET state=?1,revision=?2,fence=?2 WHERE id=?3",
            params![state, n as u64, run.id],
        )
        .unwrap();
        let expected = analysis::read_run(&f.c, "p", &run.id).unwrap();
        let actual = readonly(&f, || {
            found(query_request(&f.c, &f.authority, &f.request()))
        });
        assert_eq!(
            json(actual),
            json(expected),
            "query must not advance {state}"
        );
    }
}

#[test]
fn successful_finalize_result_draft_is_not_mistaken_for_initial_input_and_remains_queryable() {
    let mut f = Fixture::new();
    let started = f.start();
    let fence = analysis::claim_run(&f.c, "p", &started.id, started.revision).unwrap();
    let candidate = f.finalize(&fence);
    let expected = analysis::read_run(&f.c, "p", &started.id).unwrap();
    assert_eq!(expected.state, "awaiting_review");
    assert_eq!(started.draft_id, None);
    assert_eq!(
        expected.draft_id.as_deref(),
        Some(candidate.draft_id.as_str())
    );
    assert_eq!(
        json(readonly(&f, || found(query_request(
            &f.c,
            &f.authority,
            &f.request()
        )))),
        json(&expected)
    );
    let process = run_process(&f.c, &f.authority, "p", &started.id).unwrap();
    assert_eq!(process.reads.len(), 1);
    assert_eq!(process.reads[0].start_line, Some(1));
    assert_eq!(process.reads[0].send_state, "possiblySent");
    assert_eq!(
        process.reads[0].relative_path.as_deref(),
        Some(f.snapshot.files()[0].summary.relative_path.as_str())
    );
    assert_eq!(process.attempts[0].phase, RequestReceiptPhase::Prepared);
    assert_eq!(process.attempts[2].phase, RequestReceiptPhase::Finished);
    f.reopen();
    assert_eq!(
        json(readonly(&f, || found(query_request(
            &f.c,
            &f.authority,
            &f.request()
        )))),
        json(&expected)
    );
    let before = dump(&f.c);
    f.c.execute(
        "UPDATE reverse_analysis_run SET resultHash=?1",
        [bytes_hash(b"wrong-result")],
    )
    .unwrap();
    readonly(&f, || {
        assert_error(
            query_request(&f.c, &f.authority, &f.request()),
            "ANALYSIS_QUERY_READ_FAILED",
        )
    });
    f.c.execute(
        "UPDATE reverse_analysis_run SET resultHash=?1",
        [candidate.proposal_hash],
    )
    .unwrap();
    assert_eq!(dump(&f.c), before);
}

#[test]
fn existing_draft_start_and_second_real_finalize_preserve_original_input_digest_and_both_requests()
{
    let f = Fixture::new();
    let initial = f.start();
    let initial_fence = analysis::claim_run(&f.c, "p", &initial.id, initial.revision).unwrap();
    let first = f.finalize(&initial_fence);
    let (mut intent, budget, target) = f.intent();
    intent.request_id = "existing-draft-request".into();
    intent.expected_proposal_revision = first.revision;
    let second = analysis::create_run(
        &f.c,
        &intent,
        &budget,
        &target,
        Some(&first.draft_id),
        "test-trusted-main".into(),
        crate::models::now_ms() + 900000,
    )
    .unwrap()
    .0;
    let query = RequestQuery {
        project_id: "p".into(),
        request_id: intent.request_id.clone(),
    };
    assert_eq!(
        json(readonly(&f, || found(query_request(
            &f.c,
            &f.authority,
            &query
        )))),
        json(&second)
    );
    let fence = analysis::claim_run(&f.c, "p", &second.id, second.revision).unwrap();
    let result = f.finalize(&fence);
    assert_eq!(result.draft_id, first.draft_id);
    assert_eq!(result.revision, first.revision + 1);
    let expected = analysis::read_run(&f.c, "p", &second.id).unwrap();
    assert_eq!(
        json(readonly(&f, || found(query_request(
            &f.c,
            &f.authority,
            &query
        )))),
        json(&expected)
    );
    assert_eq!(
        found(readonly(&f, || query_request(
            &f.c,
            &f.authority,
            &f.request()
        )))
        .id,
        initial.id
    );
    assert_eq!(
        f.c.query_row("SELECT count(*) FROM reverse_analysis_run", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
}

#[test]
fn restart_original_request_finds_same_unknown_run_without_recovery_or_replay() {
    let mut f = Fixture::new();
    let run = f.start();
    analysis::claim_run(&f.c, "p", &run.id, run.revision).unwrap();
    f.reopen();
    // Only the existing trusted startup recovery mutates; query itself never calls it.
    assert_eq!(analysis::recover_interrupted(&f.c).unwrap(), 1);
    let expected = analysis::read_run(&f.c, "p", &run.id).unwrap();
    assert_eq!(expected.state, "unknown");
    f.reopen();
    let actual = readonly(&f, || {
        found(query_request(&f.c, &f.authority, &f.request()))
    });
    assert_eq!(json(actual), json(expected));
}

#[test]
fn missing_is_explicit_and_storage_error_is_never_not_found_or_schema_repaired() {
    let f = Fixture::new();
    assert_eq!(
        json(readonly(&f, || query_request(
            &f.c,
            &f.authority,
            &f.request()
        )
        .unwrap())),
        serde_json::json!({"status":"missing"})
    );
    f.c.execute_batch("ALTER TABLE reverse_analysis_run RENAME TO unavailable_analysis_run")
        .unwrap();
    readonly(&f, || {
        assert_error(
            query_request(&f.c, &f.authority, &f.request()),
            "ANALYSIS_QUERY_READ_FAILED",
        )
    });
    assert_eq!(
        f.c.query_row(
            "SELECT count(*) FROM sqlite_master WHERE name='reverse_analysis_run'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
fn same_request_in_other_project_does_not_leak_or_alias_run() {
    let f = Fixture::new();
    let p_run = f.start();
    f.c.execute(
        "INSERT INTO project VALUES('other','code',?1)",
        [f.root.to_str().unwrap()],
    )
    .unwrap();
    let q = RequestQuery {
        project_id: "other".into(),
        request_id: f.request().request_id,
    };
    let other = authority("other", "main");
    readonly(&f, || {
        assert_error(
            query_request(&f.c, &f.authority, &q),
            "ANALYSIS_PERMISSION_DENIED",
        )
    });
    assert_eq!(
        json(readonly(&f, || query_request(&f.c, &other, &q).unwrap())),
        serde_json::json!({"status":"missing"})
    );
    let snapshot = reverse_source::freeze_project(&f.c, "other").unwrap();
    let (mut intent, budget, target) = f.intent();
    intent.project_id = "other".into();
    intent.snapshot = snapshot.identity();
    let other_run = analysis::create_run(
        &f.c,
        &intent,
        &budget,
        &target,
        None,
        "test-trusted-main".into(),
        crate::models::now_ms() + 900000,
    )
    .unwrap()
    .0;
    let actual = readonly(&f, || found(query_request(&f.c, &other, &q)));
    assert_eq!(json(actual), json(&other_run));
    assert_ne!(p_run.id, other_run.id);
    assert_eq!(
        json(readonly(&f, || found(query_request(
            &f.c,
            &f.authority,
            &f.request()
        )))),
        json(p_run)
    );
}

#[test]
fn revoked_window_non_main_or_changed_project_permission_refuses_both_projections() {
    let f = Fixture::new();
    f.start();
    for label in ["", "ai", "main-other"] {
        let untrusted = authority("p", label);
        readonly(&f, || {
            assert_error(
                query_request(&f.c, &untrusted, &f.request()),
                "ANALYSIS_PERMISSION_DENIED",
            )
        });
        readonly(&f, || {
            assert_error(
                source_metadata(&f.c, &untrusted, &f.metadata()),
                "ANALYSIS_PERMISSION_DENIED",
            )
        });
    }
    f.authority.window.alive.store(false, Ordering::Release);
    readonly(&f, || {
        assert_error(
            query_request(&f.c, &f.authority, &f.request()),
            "ANALYSIS_PERMISSION_DENIED",
        )
    });
    readonly(&f, || {
        assert_error(
            source_metadata(&f.c, &f.authority, &f.metadata()),
            "ANALYSIS_PERMISSION_DENIED",
        )
    });
    f.authority.window.alive.store(true, Ordering::Release);
    for sql in [
        "UPDATE project SET type='work' WHERE id='p'",
        "UPDATE project SET type='code',rootUri='' WHERE id='p'",
        "DELETE FROM project WHERE id='p'",
    ] {
        f.c.execute_batch(sql).unwrap();
        readonly(&f, || {
            assert_error(
                query_request(&f.c, &f.authority, &f.request()),
                "ANALYSIS_PERMISSION_DENIED",
            )
        });
        readonly(&f, || {
            assert_error(
                source_metadata(&f.c, &f.authority, &f.metadata()),
                "ANALYSIS_PERMISSION_DENIED",
            )
        });
    }
}

#[test]
fn persistent_intent_input_digest_and_redundant_identity_corruption_fail_closed() {
    let f = Fixture::new();
    f.start();
    for (column, bad) in [
        ("intentDigest", bytes_hash(b"bad-intent")),
        ("inputDigest", bytes_hash(b"bad-input")),
        ("intentJson", "{}".into()),
        ("budgetJson", "null".into()),
        ("targetJson", "[]".into()),
        ("targetConfigHash", bytes_hash(b"wrong-config")),
    ] {
        let old: String =
            f.c.query_row(
                &format!("SELECT {column} FROM reverse_analysis_run"),
                [],
                |r| r.get(0),
            )
            .unwrap();
        f.c.execute(
            &format!("UPDATE reverse_analysis_run SET {column}=?1"),
            [&bad],
        )
        .unwrap();
        readonly(&f, || {
            assert_error(
                query_request(&f.c, &f.authority, &f.request()),
                "ANALYSIS_QUERY_READ_FAILED",
            )
        });
        f.c.execute(
            &format!("UPDATE reverse_analysis_run SET {column}=?1"),
            [&old],
        )
        .unwrap();
    }
    let old: String =
        f.c.query_row("SELECT intentJson FROM reverse_analysis_run", [], |r| {
            r.get(0)
        })
        .unwrap();
    let mut bad: serde_json::Value = serde_json::from_str(&old).unwrap();
    bad["requestId"] = "another-original-request".into();
    f.c.execute(
        "UPDATE reverse_analysis_run SET intentJson=?1",
        [bad.to_string()],
    )
    .unwrap();
    readonly(&f, || {
        assert_error(
            query_request(&f.c, &f.authority, &f.request()),
            "ANALYSIS_QUERY_READ_FAILED",
        )
    });
}

#[test]
fn ipc_inputs_reject_actor_approved_paths_unknown_fields_and_invalid_requests() {
    for field in [
        "actor",
        "approved",
        "root",
        "runId",
        "scope",
        "sendConfirmed",
    ] {
        let mut input = serde_json::json!({"projectId":"p","requestId":"request"});
        input[field] = true.into();
        assert!(serde_json::from_value::<RequestQuery>(input).is_err());
        let mut input = serde_json::json!({"projectId":"p","snapshotId":"s","manifestHash":"h","fileId":"f","startLine":1,"endLine":2});
        input[field] = true.into();
        assert!(serde_json::from_value::<MetadataQuery>(input).is_err());
    }
    let f = Fixture::new();
    for request in [
        "".to_string(),
        " request".into(),
        "request\n".into(),
        "x".repeat(257),
    ] {
        readonly(&f, || {
            assert_error(
                query_request(
                    &f.c,
                    &f.authority,
                    &RequestQuery {
                        project_id: "p".into(),
                        request_id: request,
                    },
                ),
                "ANALYSIS_TARGET_INVALID",
            )
        });
    }
    assert!(serde_json::from_value::<MetadataQuery>(serde_json::json!({"projectId":"p","snapshotId":"s","manifestHash":"h","fileId":"f","startLine":-1,"endLine":2})).is_err());
}

#[test]
fn metadata_uses_exact_frozen_path_language_hash_bytes_and_original_source_lines_contract() {
    let f = Fixture::new();
    let i = f.metadata();
    let metadata = readonly(&f, || source_metadata(&f.c, &f.authority, &i).unwrap());
    assert_eq!(metadata.snapshot, f.snapshot.identity());
    assert_eq!(metadata.file_id, i.file_id);
    assert_eq!(metadata.relative_path, "src/approval.rs");
    assert_eq!(metadata.language, "rust");
    assert_eq!(metadata.source_hash, bytes_hash(SOURCE.as_bytes()));
    assert_eq!(metadata.byte_length, SOURCE.len() as u64);
    assert_eq!(metadata.view_hash, f.snapshot.files()[0].view_hash);
    assert_eq!(metadata.redaction_count, 0);
    assert_eq!(
        (metadata.start_line, metadata.end_line, metadata.line_count),
        (1, 4, 4)
    );
    let wire = json(&metadata).to_string();
    assert!(!wire.contains(f.root.to_str().unwrap()));
    assert!(!wire.contains("rootScopeHash"));
    assert!(!wire.contains("content"));
    let lines = json(f.snapshot.source_lines(&i.file_id, 1, 4).unwrap());
    let mut fields: Vec<_> = lines
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    fields.sort();
    assert_eq!(
        fields,
        [
            "content",
            "endLine",
            "excerptHash",
            "fileId",
            "nextStartLine",
            "redactions",
            "snapshot",
            "sourceHash",
            "startLine"
        ]
    );
}

#[test]
fn metadata_rejects_unsafe_unknown_file_ids_wrong_scope_and_out_of_bounds_ranges() {
    let f = Fixture::new();
    for bad in [
        "../src/approval.rs".to_string(),
        "C:/src/approval.rs".into(),
        "src\\approval.rs".into(),
        bytes_hash(b"unknown-file"),
    ] {
        let mut i = f.metadata();
        i.file_id = bad;
        readonly(&f, || {
            assert_error(
                source_metadata(&f.c, &f.authority, &i),
                "ANALYSIS_SOURCE_RANGE",
            )
        });
    }
    for (start, end) in [(0, 1), (2, 1), (1, 5), (1, 201), (u32::MAX, u32::MAX)] {
        let mut i = f.metadata();
        i.start_line = start;
        i.end_line = end;
        readonly(&f, || {
            assert_error(
                source_metadata(&f.c, &f.authority, &i),
                "ANALYSIS_SOURCE_RANGE",
            )
        });
    }
    let mut i = f.metadata();
    i.manifest_hash = bytes_hash(b"wrong-manifest");
    readonly(&f, || {
        assert_error(
            source_metadata(&f.c, &f.authority, &i),
            "ANALYSIS_SCOPE_CHANGED",
        )
    });
    let mut i = f.metadata();
    i.snapshot_id = bytes_hash(b"different-snapshot");
    readonly(&f, || {
        assert_error(
            source_metadata(&f.c, &f.authority, &i),
            "ANALYSIS_SCOPE_CHANGED",
        )
    });
    let mut i = f.metadata();
    i.project_id = "other".into();
    readonly(&f, || {
        assert_error(
            source_metadata(&f.c, &f.authority, &i),
            "ANALYSIS_PERMISSION_DENIED",
        )
    });
}

#[test]
fn live_source_change_refuses_queries_and_never_substitutes_new_disk_metadata() {
    let f = Fixture::new();
    f.start();
    let stored = dump(&f.c);
    std::fs::write(
        f.root.join("src/approval.rs"),
        "pub fn replacement() -> bool { false }\n",
    )
    .unwrap();
    readonly(&f, || {
        assert_error(
            source_metadata(&f.c, &f.authority, &f.metadata()),
            "ANALYSIS_SCOPE_CHANGED",
        )
    });
    readonly(&f, || {
        assert_error(
            query_request(&f.c, &f.authority, &f.request()),
            "ANALYSIS_SCOPE_CHANGED",
        )
    });
    assert_eq!(dump(&f.c), stored);
    std::fs::write(f.root.join("src/approval.rs"), SOURCE).unwrap();
    assert_eq!(
        readonly(&f, || source_metadata(&f.c, &f.authority, &f.metadata())
            .unwrap())
        .source_hash,
        bytes_hash(SOURCE.as_bytes())
    );
}

#[test]
fn rebind_to_other_root_with_identical_source_bytes_is_not_original_scope() {
    let f = Fixture::new();
    f.start();
    let other = f.root.join("other");
    std::fs::create_dir_all(other.join("src")).unwrap();
    std::fs::write(other.join("src/approval.rs"), SOURCE).unwrap();
    f.c.execute(
        "UPDATE project SET rootUri=?1 WHERE id='p'",
        [other.to_str().unwrap()],
    )
    .unwrap();
    readonly(&f, || {
        assert_error(
            source_metadata(&f.c, &f.authority, &f.metadata()),
            "ANALYSIS_SCOPE_CHANGED",
        )
    });
    readonly(&f, || {
        assert_error(
            query_request(&f.c, &f.authority, &f.request()),
            "ANALYSIS_SCOPE_CHANGED",
        )
    });
}

#[test]
fn frozen_path_hash_or_root_proof_tamper_is_rejected_without_storage_repair() {
    let f = Fixture::new();
    let original: String =
        f.c.query_row(
            "SELECT snapshotJson FROM reverse_source_snapshot",
            [],
            |r| r.get(0),
        )
        .unwrap();
    for variant in 0..4 {
        let mut bad: serde_json::Value = serde_json::from_str(&original).unwrap();
        match variant {
            0 => bad["files"][0]["summary"]["relativePath"] = "../private.rs".into(),
            1 => bad["files"][0]["summary"]["sourceHash"] = bytes_hash(b"different-source").into(),
            2 => bad["rootScopeHash"] = bytes_hash(b"another-root").into(),
            _ => bad["files"][0]["language"] = "made-up-language".into(),
        }
        f.c.execute(
            "UPDATE reverse_source_snapshot SET snapshotJson=?1",
            [bad.to_string()],
        )
        .unwrap();
        readonly(&f, || {
            assert_error(
                source_metadata(&f.c, &f.authority, &f.metadata()),
                "ANALYSIS_SCOPE_CHANGED",
            )
        });
    }
}

#[test]
fn legacy_request_survives_upgrade_restart_without_inventing_historical_root_proof() {
    let mut f = Fixture::new();
    let mut legacy = json(&f.snapshot);
    legacy.as_object_mut().unwrap().remove("rootScopeHash");
    let files = legacy["files"].as_array().unwrap();
    let manifest = serde_json::json!({"policyVersion":SOURCE_POLICY_VERSION,"normalizerVersion":NORMALIZER_VERSION,
        "files":files.iter().map(|v|serde_json::json!({"file":v["summary"],"viewHash":v["viewHash"],"language":v["language"],"byteLength":v["byteLength"],"redactions":v["redactions"]})).collect::<Vec<_>>(),
        "omitted":legacy["omissions"]});
    let manifest_hash = domain_hash("nestcraft/reverse-source-manifest/v1", &manifest).unwrap();
    let snapshot_id = domain_hash(
        "nestcraft/reverse-source-snapshot/v1",
        &serde_json::json!({"projectId":"p","manifestHash":manifest_hash}),
    )
    .unwrap();
    legacy["identity"]["snapshotId"] = snapshot_id.clone().into();
    legacy["identity"]["manifestHash"] = manifest_hash.clone().into();
    f.c.execute("INSERT INTO reverse_source_snapshot(id,projectId,manifestHash,policyVersion,normalizerVersion,snapshotJson,createdAt) VALUES(?1,'p',?2,?3,?4,?5,1)",
        params![snapshot_id,manifest_hash,SOURCE_POLICY_VERSION,NORMALIZER_VERSION,legacy.to_string()]).unwrap();
    let old = reverse_source::read_snapshot_existing(&f.c, "p", &snapshot_id).unwrap();
    assert_eq!(
        old.source_lines(&f.metadata().file_id, 1, 4)
            .unwrap()
            .source_hash,
        bytes_hash(SOURCE.as_bytes())
    );
    let mut input = f.metadata();
    input.snapshot_id = snapshot_id.clone();
    input.manifest_hash = manifest_hash;
    let (mut intent, budget, target) = f.intent();
    intent.snapshot = old.identity();
    let original = analysis::create_run(
        &f.c,
        &intent,
        &budget,
        &target,
        None,
        "test-trusted-main".into(),
        crate::models::now_ms() + 900000,
    )
    .unwrap()
    .0;
    analysis::claim_run(&f.c, "p", &original.id, original.revision).unwrap();
    f.reopen();
    assert_eq!(analysis::recover_interrupted(&f.c).unwrap(), 1);
    let expected = analysis::read_run(&f.c, "p", &original.id).unwrap();
    assert_eq!(expected.state, "unknown");
    assert_eq!(
        json(readonly(&f, || found(query_request(
            &f.c,
            &f.authority,
            &f.request()
        )))),
        json(expected)
    );
    let meta = readonly(&f, || source_metadata(&f.c, &f.authority, &input).unwrap());
    assert_eq!(meta.snapshot, old.identity());
    assert_eq!(meta.relative_path, "src/approval.rs");
    let persisted: String =
        f.c.query_row(
            "SELECT snapshotJson FROM reverse_source_snapshot WHERE id=?1",
            [snapshot_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(persisted, legacy.to_string());
    assert!(!persisted.contains("rootScopeHash"));
    std::fs::write(
        f.root.join("src/approval.rs"),
        "pub fn changed() -> bool { true }\n",
    )
    .unwrap();
    readonly(&f, || {
        assert_error(
            query_request(&f.c, &f.authority, &f.request()),
            "ANALYSIS_SCOPE_CHANGED",
        )
    });
    readonly(&f, || {
        assert_error(
            source_metadata(&f.c, &f.authority, &input),
            "ANALYSIS_SCOPE_CHANGED",
        )
    });
}

#[test]
fn metadata_page_range_matches_original_frozen_byte_cap_and_next_cursor() {
    let f = Fixture::new();
    let long = format!(
        "pub fn approve() {{}}\n{}\n{}\n",
        "a".repeat(16000),
        "b".repeat(16000)
    );
    std::fs::write(f.root.join("src/approval.rs"), &long).unwrap();
    let snapshot = reverse_source::freeze_project(&f.c, "p").unwrap();
    let file = &snapshot.files()[0].summary;
    let input = MetadataQuery {
        project_id: "p".into(),
        snapshot_id: snapshot.identity().snapshot_id,
        manifest_hash: snapshot.identity().manifest_hash,
        file_id: file.file_id.clone(),
        start_line: 1,
        end_line: file.line_count,
    };
    let page = snapshot
        .source_lines(&file.file_id, 1, file.line_count)
        .unwrap();
    assert_eq!(page.end_line, 2);
    assert_eq!(page.next_start_line, Some(3));
    let meta = readonly(&f, || source_metadata(&f.c, &f.authority, &input).unwrap());
    assert_eq!((meta.start_line, meta.end_line, meta.line_count), (1, 2, 3));
    assert_eq!(meta.source_hash, bytes_hash(long.as_bytes()));
    let mut next = input;
    next.start_line = 3;
    let meta = readonly(&f, || source_metadata(&f.c, &f.authority, &next).unwrap());
    assert_eq!((meta.start_line, meta.end_line), (3, 3));
}

#[test]
fn live_source_cache_reuses_only_exact_bytes_and_never_persists_the_view() {
    let fixture = Fixture::new();
    let snapshot = reverse_source::live_project(&fixture.c, "p").unwrap();
    let file = snapshot.file_for_path("src/approval.rs").unwrap();
    let first = snapshot
        .analysis_source_lines(&file.file_id, 1, 4, MAX_SOURCE_PAGE_BYTES)
        .unwrap();
    let again = snapshot
        .analysis_source_lines(&file.file_id, 1, 4, MAX_SOURCE_PAGE_BYTES)
        .unwrap();
    assert_eq!(first.content, again.content);
    assert_eq!(first.excerpt_hash, again.excerpt_hash);
    let changed = SOURCE.replace("Err(403)", "Err(401)");
    std::fs::write(fixture.root.join("src/approval.rs"), &changed).unwrap();
    let fresh = snapshot
        .analysis_source_lines(&file.file_id, 1, 4, MAX_SOURCE_PAGE_BYTES)
        .unwrap();
    assert!(fresh.content.contains("Err(401)"));
    assert_ne!(first.source_hash, fresh.source_hash);
    assert_ne!(first.excerpt_hash, fresh.excerpt_hash);
    let stored = serde_json::to_string(&snapshot).unwrap();
    assert!(!stored.contains("Err(401)") && !stored.contains("live_cache"));
    let decoded: reverse_source::FrozenSourceSnapshot = serde_json::from_str(&stored).unwrap();
    assert_eq!(decoded.identity(), snapshot.identity());
}

#[test]
fn live_scope_reads_large_files_without_copying_project_bodies() {
    let f = Fixture::new();
    let mut text = SOURCE.to_owned();
    for line in 5..=100_000 {
        text.push_str(&format!("pub fn sample_{line}() -> u32 {{ {line} }}\n"));
    }
    std::fs::write(f.root.join("src/large.rs"), &text).unwrap();
    std::fs::write(f.root.join("src/invalid.rs"), [0xff, 0x00]).unwrap();
    let scope = reverse_source::live_project(&f.c, "p").unwrap();
    let stored: String =
        f.c.query_row(
            "SELECT snapshotJson FROM reverse_source_snapshot WHERE id=?1",
            [&scope.identity().snapshot_id],
            |r| r.get(0),
        )
        .unwrap();
    assert!(stored.len() < 30_000 && !stored.contains("sample_100000"));
    let file = scope.file_for_path("src/large.rs").unwrap();
    assert!(scope.file_for_path("../large.rs").is_none());
    assert!(
        scope.file_for_path("src/invalid.rs").is_some(),
        "listing files must not open their bodies"
    );
    let (metadata, first) = scope
        .read_analysis_page(&file, 1, 400, MAX_SOURCE_PAGE_BYTES)
        .unwrap();
    assert_eq!(metadata.line_count, 100_000);
    let first = first.unwrap();
    assert_eq!((first.start_line, first.end_line), (1, 400));
    let (_, middle) = scope
        .read_analysis_page(&file, 50_000, 80_000, MAX_SOURCE_PAGE_BYTES)
        .unwrap();
    let middle = middle.unwrap();
    assert!(middle.content.starts_with("pub fn sample_50000"));
    let (_, next) = scope
        .read_analysis_page(
            &file,
            middle.next_start_line.unwrap(),
            80_000,
            MAX_SOURCE_PAGE_BYTES,
        )
        .unwrap();
    assert_eq!(next.unwrap().start_line, middle.end_line + 1);
    let (_, last) = scope
        .read_analysis_page(&file, 99_999, 100_500, MAX_SOURCE_PAGE_BYTES)
        .unwrap();
    let last = last.unwrap();
    assert_eq!(last.end_line, 100_000);
    assert!(last.content.contains("sample_100000"));
    assert_eq!(last.next_start_line, None);
    assert!(scope
        .read_analysis_page(&file, 100_001, u32::MAX, MAX_SOURCE_PAGE_BYTES)
        .unwrap()
        .1
        .is_none());
    let old_hash = last.source_hash;
    std::fs::write(
        f.root.join("src/large.rs"),
        text.replace("100000 }", "100001 }"),
    )
    .unwrap();
    assert_ne!(
        scope
            .read_analysis_page(&file, 100_000, 100_000, MAX_SOURCE_PAGE_BYTES)
            .unwrap()
            .1
            .unwrap()
            .source_hash,
        old_hash
    );
}

#[test]
fn cr133_live_preview_is_metadata_only_and_detects_changed_scope() {
    let f = Fixture::new();
    std::fs::write(f.root.join("src/binary.rs"), [0xff, 0x00]).unwrap();
    let count = || -> i64 {
        f.c.query_row("SELECT count(*) FROM reverse_source_snapshot", [], |row| {
            row.get(0)
        })
        .unwrap()
    };
    let before = count();
    let first = reverse_source::preview_live_project(&f.c, "p").unwrap();
    let projection = serde_json::to_value(path_scope(&first)).unwrap();
    assert_eq!(
        projection["paths"],
        serde_json::json!(["src/approval.rs", "src/binary.rs"])
    );
    assert!(first.files().iter().all(|file| file.content.is_empty()));
    assert_eq!(count(), before);
    assert!(list_runs(&f.c, &f.authority, "p").unwrap().is_empty());

    let (mut intent, budget, target) = f.intent();
    intent.snapshot = first.identity();
    let hash = analysis::run_plan_hash(&intent, &budget, &target, None).unwrap();
    std::fs::write(f.root.join("src/extra.rs"), "fn extra() {} ").unwrap();
    intent.snapshot = reverse_source::preview_live_project(&f.c, "p")
        .unwrap()
        .identity();
    assert_ne!(
        analysis::run_plan_hash(&intent, &budget, &target, None).unwrap(),
        hash
    );
    assert_eq!(count(), before);
}

#[test]
fn cr133_replays_confirmed_plan_and_archive_stays_project_scoped() {
    let f = Fixture::new();
    let (intent, budget, target) = f.intent();
    let hash = analysis::run_plan_hash(&intent, &budget, &target, None).unwrap();
    let run = f.start();
    assert!(run.id.starts_with("system-"));
    let replay = |plan_hash| {
        analysis::replay_confirmed_plan(
            &f.c,
            "p",
            &intent.request_id,
            plan_hash,
            &intent.target_config_hash,
            &target,
            None,
            0,
        )
    };
    assert_eq!(replay(&hash).unwrap().unwrap().id, run.id);
    assert_eq!(
        replay(&bytes_hash(b"new plan")).unwrap_err().code,
        "ANALYSIS_INTENT_CONFLICT"
    );
    f.c.execute("UPDATE project SET rootUri='' WHERE id='p'", [])
        .unwrap();
    f.c.execute("INSERT INTO project VALUES('other','code','')", [])
        .unwrap();
    let own = list_runs(&f.c, &f.authority, "p").unwrap();
    assert_eq!(own.len(), 1);
    assert_eq!(own[0].id, run.id);
    let archive = run_process(&f.c, &f.authority, "p", &run.id).unwrap();
    assert_eq!(archive.plan.plan_hash, hash);
    assert!(archive.plan.scope.is_some());
    assert!(archive.events.is_empty());
    assert!(archive.attempts.is_empty());
    assert!(run_process(&f.c, &authority("other", "main"), "other", &run.id).is_err());
    assert!(run_process(&f.c, &authority("p", "aux"), "p", &run.id).is_err());
}

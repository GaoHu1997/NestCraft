use super::*;
use crate::commands::sync::{reverse_analysis as analysis, reverse_contract::*};

struct Fixture {
    c: Connection,
    root: PathBuf,
    snapshot: FrozenSourceSnapshot,
    proposal: SemanticProposal,
}
impl Fixture {
    fn new() -> Self {
        Self::database(false)
    }
    fn database(persistent: bool) -> Self {
        let root = std::env::temp_dir().join(format!("nestcraft-f005-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/order.rs"),"pub fn approve(allowed: bool) -> Result<u32, u32> {\n    if !allowed { return Err(403); }\n    Ok(1)\n}\n").unwrap();
        let c = if persistent {
            Connection::open(root.join(".review.sqlite")).unwrap()
        } else {
            Connection::open_in_memory().unwrap()
        };
        c.execute_batch("PRAGMA foreign_keys=ON;CREATE TABLE project(id TEXT PRIMARY KEY,type TEXT,rootUri TEXT);").unwrap();
        c.execute(
            "INSERT INTO project VALUES('p','code',?1)",
            [root.to_str().unwrap()],
        )
        .unwrap();
        super::super::ensure_schema(&c).unwrap();
        ensure_schema(&c).unwrap();
        analysis::ensure_schema(&c).unwrap();
        let snapshot = reverse_source::freeze_project(&c, "p").unwrap();
        assert_eq!(snapshot.files().len(), 1);
        let f = &snapshot.files()[0].summary;
        let page = snapshot.source_lines(&f.file_id, 1, f.line_count).unwrap();
        let claim = Claim {
            id: "claim-permission".into(),
            kind: ClaimKind::Permission,
            text: "拒绝未授权审批请求".into(),
            provenance: Provenance::Inferred,
            evidence: vec![EvidenceRef {
                file_id: f.file_id.clone(),
                source_hash: f.source_hash.clone(),
                start_line: 1,
                end_line: f.line_count,
                excerpt_hash: page.excerpt_hash,
            }],
            limitations: vec!["业务意图待核对".into()],
        };
        let base = |id: &str, kind, parent: Option<&str>| SemanticNode {
            local_id: id.into(),
            kind,
            parent_local_id: parent.map(str::to_string),
            title: id.into(),
            value: "审核审批权限".into(),
            scope: vec!["审批".into()],
            excluded: vec!["未编码的原始意图".into()],
            provenance: Provenance::Inferred,
            claim_ids: vec![claim.id.clone()],
            scenarios: vec![],
        };
        let mut story = base("story", NodeKind::Story, Some("feature"));
        story.scenarios.push(ScenarioCandidate {
            local_id: "scenario".into(),
            title: "无权限".into(),
            given: "allowed=false".into(),
            when: "调用approve".into(),
            then: "返回403".into(),
            branch: ScenarioBranch::Permission,
            claim_ids: vec![claim.id.clone()],
            acceptance: vec![AcceptanceCandidate {
                local_id: "ac".into(),
                text: "禁止继续审批".into(),
                claim_ids: vec![claim.id.clone()],
            }],
        });
        let proposal = SemanticProposal {
            schema_version: 1,
            snapshot_id: snapshot.identity().snapshot_id,
            manifest_hash: snapshot.identity().manifest_hash,
            claims: vec![claim.clone()],
            nodes: vec![
                base("epic", NodeKind::Epic, None),
                base("feature", NodeKind::Feature, Some("epic")),
                story,
            ],
            unknowns: vec!["没有持久化数据证据".into()],
            coverage: ProposalCoverage {
                analyzed_file_ids: vec![f.file_id.clone()],
                omitted: vec![],
            },
        };
        Self {
            c,
            root,
            snapshot,
            proposal,
        }
    }
    fn save(&self) -> RevisionView {
        save_review(
            &self.c,
            &SaveReview {
                project_id: "p".into(),
                draft_id: None,
                expected_revision: 0,
                request_id: "review-1".into(),
                proposal: self.proposal.clone(),
                selection: vec!["epic".into(), "feature".into(), "story".into()],
            },
        )
        .unwrap()
    }
    fn prepare(&self, v: &RevisionView) -> ReviewPlan {
        prepare(
            &self.c,
            &PrepareReview {
                project_id: "p".into(),
                draft_id: v.draft_id.clone(),
                revision: v.revision,
                proposal_hash: v.proposal_hash.clone(),
                manifest_hash: v.proposal.manifest_hash.clone(),
                selection: v.selection.clone(),
                request_id: "prepare-1".into(),
            },
        )
        .unwrap()
    }
    fn decision(&self, p: &ReviewPlan) -> ReviewDecision {
        ReviewDecision::issue(
            "p",
            &p.plan_hash,
            "test-main",
            crate::models::now_ms() + 900_000,
        )
        .unwrap()
    }
    fn run(&self) -> (RunViewForTest, AnalysisRunFence) {
        let budget = AnalysisBudget {
            context_window: 32768,
            context_window_known: true,
            max_output_tokens: 4096,
            total_timeout_ms: 600000,
            max_rounds: 24,
            max_tool_calls: 128,
            max_source_bytes: 4 * 1024 * 1024,
            max_proposal_bytes: 512 * 1024,
        };
        let intent = AnalysisIntent {
            schema_version: 1,
            project_id: "p".into(),
            request_id: "analysis-1".into(),
            snapshot: self.snapshot.identity(),
            expected_proposal_revision: 0,
            target_config_hash: bytes_hash(b"config"),
            output_contract_version: "semantic-v1".into(),
            output_schema_hash: reverse_semantic::schema_hash().unwrap(),
            analysis_policy_version: "source-only-v1".into(),
        };
        let target = analysis::RunTargetIdentity {
            provider_id: "local-test".into(),
            model_row_id: "model-row".into(),
            model_id: "model".into(),
            protocol: "openai".into(),
            endpoint_id: "local".into(),
        };
        let (v, _) = analysis::create_run(
            &self.c,
            &intent,
            &budget,
            &target,
            None,
            "test-main".into(),
            crate::models::now_ms() + 900000,
        )
        .unwrap();
        let fence = analysis::claim_run(&self.c, "p", &v.id, v.revision).unwrap();
        (RunViewForTest { id: v.id }, fence)
    }
}
struct RunViewForTest {
    id: String,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        if self.root.starts_with(std::env::temp_dir())
            && self
                .root
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("nestcraft-f005-")
        {
            let open = std::mem::replace(&mut self.c, Connection::open_in_memory().unwrap());
            let _ = open.close();
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }
}

fn reopen(f: &mut Fixture) {
    let old = std::mem::replace(&mut f.c, Connection::open_in_memory().unwrap());
    old.close().unwrap();
    f.c = Connection::open(f.root.join(".review.sqlite")).unwrap();
    f.c.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
    ensure_schema(&f.c).unwrap();
}
// Assert the public failure contract and every target, not merely Result::Ok.
// The remaining targets must be staged and absent; a failed acceptance never advances the head.
fn assert_outcome(
    f: &Fixture,
    p: &ReviewPlan,
    view: &CommitView,
    applied: &[usize],
    pending: &[usize],
    conflicts: &[usize],
) {
    assert_eq!(view.plan.state, "partial");
    assert_eq!(view.plan.plan_hash, p.plan_hash);
    let paths = |indices: &[usize]| -> Vec<String> {
        indices
            .iter()
            .map(|i| p.targets[*i].relative_path.clone())
            .collect()
    };
    assert_eq!(view.written, paths(applied));
    assert_eq!(view.conflicts, paths(conflicts));
    let rest: Vec<_> = (0..p.targets.len())
        .filter(|i| !applied.contains(i) && !conflicts.contains(i))
        .collect();
    assert_eq!(view.pending, paths(&rest));
    for (i, t) in p.targets.iter().enumerate() {
        let expected = if applied.contains(&i) {
            "applied"
        } else if pending.contains(&i) {
            "pending"
        } else if conflicts.contains(&i) {
            "conflict"
        } else {
            "staged"
        };
        let (base,new,staging,uri,state):(String,String,String,String,String)=f.c.query_row(
            "SELECT baseHash,newHash,stagingRef,targetUri,applyState FROM sync_target_journal WHERE batchId=?1 AND targetId=?2",
            params![p.batch_id,t.formal_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).unwrap();
        assert_eq!(
            (base, new, staging, uri, state),
            (
                "missing".into(),
                t.content_hash.clone(),
                p.plan_hash.clone(),
                t.relative_path.clone(),
                expected.into()
            )
        );
        if expected == "applied" {
            assert_eq!(
                std::fs::read(f.root.join(&t.relative_path)).unwrap(),
                t.content.as_bytes()
            );
        }
        if expected == "staged" {
            assert!(!f.root.join(&t.relative_path).exists());
        }
    }
    let head = read_revision(&f.c, "p", &p.draft_id, None).unwrap();
    assert!(head.accepted.is_empty());
    assert_eq!(head.state, "awaiting_review");
    let (request, actor): (String, String) =
        f.c.query_row(
            "SELECT commitRequestId,decisionRef FROM reverse_review_plan WHERE planHash=?1",
            [&p.plan_hash],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(
        (request.as_str(), actor.as_str()),
        ("commit-1", "test-main")
    );
}

#[test]
fn revision_cas_idempotency_and_old_plan_invalidation() {
    let f = Fixture::new();
    let v = f.save();
    let replay = f.save();
    assert_eq!(v.draft_id, replay.draft_id);
    assert_eq!(v.revision, replay.revision);
    let p = f.prepare(&v);
    let mut input = SaveReview {
        project_id: "p".into(),
        draft_id: Some(v.draft_id.clone()),
        expected_revision: 1,
        request_id: "edit-2".into(),
        proposal: v.proposal.clone(),
        selection: v.selection.clone(),
    };
    input.proposal.nodes[2].title = "修改标题".into();
    let next = save_review(&f.c, &input).unwrap();
    assert_eq!(next.revision, 2);
    assert!(commit(&f.c, "p", &p.plan_hash, "commit-1", &f.decision(&p)).is_err());
    input.request_id = "edit-stale".into();
    assert!(save_review(&f.c, &input).is_err());
    input.request_id = "edit-2".into();
    input.proposal.nodes[2].title = "同请求换内容".into();
    assert!(save_review(&f.c, &input).is_err());
    assert!(!f.root.join("docs/Plan").exists());
}
#[test]
fn closure_and_evidence_negatives_are_rejected_before_persistence() {
    let f = Fixture::new();
    assert!(reverse_semantic::selection_closure(&f.proposal, &["story".into()]).is_err());
    for variant in 0..8 {
        let mut p = f.proposal.clone();
        match variant {
            0 => p.claims[0].evidence[0].excerpt_hash = bytes_hash(b"forged"),
            1 => p.claims[0].evidence[0].source_hash = bytes_hash(b"wrong-source"),
            2 => p.claims[0].evidence[0].end_line = 9999,
            3 => p.nodes[1].parent_local_id = Some("story".into()),
            4 => p.nodes[2].scenarios.clear(),
            5 => {
                let duplicate = p.nodes[2].scenarios[0].acceptance[0].clone();
                p.nodes[2].scenarios[0].acceptance.push(duplicate);
            }
            6 => {
                p.claims[0].evidence.clear();
                p.claims[0].provenance = Provenance::Observed;
            }
            _ => p.nodes[2].scenarios[0].claim_ids = vec!["missing".into()],
        }
        assert!(
            reverse_semantic::validate(&p, &f.snapshot).is_err(),
            "variant {variant}"
        );
    }
    let mut value = serde_json::to_value(&f.proposal).unwrap();
    value["approved"] = true.into();
    assert!(reverse_semantic::parse_and_validate(
        &serde_json::to_vec(&value).unwrap(),
        &f.snapshot
    )
    .is_err());
    assert_eq!(
        f.c.query_row("SELECT COUNT(*) FROM reverse_proposal_revision", [], |r| {
            r.get::<_, u64>(0)
        })
        .unwrap(),
        0
    );
}
#[test]
fn acceptance_is_new_only_and_repeat_commit_does_not_rewrite() {
    let f = Fixture::new();
    std::fs::create_dir_all(f.root.join("docs/Plan/Story/deep")).unwrap();
    let manual = f.root.join("docs/Plan/Story/deep/story-001-human.MD");
    std::fs::write(&manual, "# 保留人工稿\n").unwrap();
    let v = f.save();
    let p = f.prepare(&v);
    assert_ne!(p.id_map["story"], "STORY-001");
    let d = f.decision(&p);
    let result = commit(&f.c, "p", &p.plan_hash, "commit-1", &d).unwrap();
    assert_eq!(result.plan.state, "accepted_candidate");
    assert!(result.pending.is_empty());
    let times: Vec<_> = p
        .targets
        .iter()
        .map(|t| {
            std::fs::metadata(f.root.join(&t.relative_path))
                .unwrap()
                .modified()
                .unwrap()
        })
        .collect();
    let again = commit(&f.c, "p", &p.plan_hash, "commit-1", &d).unwrap();
    assert_eq!(again.written.len(), p.targets.len());
    for (i, t) in p.targets.iter().enumerate() {
        assert_eq!(
            std::fs::metadata(f.root.join(&t.relative_path))
                .unwrap()
                .modified()
                .unwrap(),
            times[i]
        );
        assert_eq!(
            bytes_hash(&std::fs::read(f.root.join(&t.relative_path)).unwrap()),
            t.content_hash
        );
        assert!(t.content.contains("待澄清"));
    }
    assert_eq!(std::fs::read_to_string(manual).unwrap(), "# 保留人工稿\n");
    assert!(commit(&f.c, "p", &p.plan_hash, "another-request", &d).is_err());
}
#[test]
fn target_created_after_prepare_never_overwrites_even_identical_bytes() {
    let f = Fixture::new();
    let p = f.prepare(&f.save());
    let t = &p.targets[0];
    std::fs::create_dir_all(f.root.join(&t.relative_path).parent().unwrap()).unwrap();
    std::fs::write(f.root.join(&t.relative_path), &t.content).unwrap();
    let d = f.decision(&p);
    let before = std::fs::metadata(f.root.join(&t.relative_path))
        .unwrap()
        .modified()
        .unwrap();
    let result = commit(&f.c, "p", &p.plan_hash, "commit-1", &d).unwrap();
    assert_outcome(&f, &p, &result, &[], &[], &[0]);
    assert!(creation_id(&f.c, &p, t).unwrap().is_none());
    let queried = reconcile(&f.c, "p", &p.plan_hash).unwrap();
    assert_outcome(&f, &p, &queried, &[], &[], &[0]);
    // Same bytes must never clear the ownership conflict or allow later targets.
    let again = commit(&f.c, "p", &p.plan_hash, "commit-1", &d).unwrap();
    assert_outcome(&f, &p, &again, &[], &[], &[0]);
    assert!(commit(&f.c, "p", &p.plan_hash, "different-request", &d).is_err());
    assert_eq!(
        bytes_hash(&std::fs::read(f.root.join(&t.relative_path)).unwrap()),
        t.content_hash
    );
    assert_eq!(
        std::fs::metadata(f.root.join(&t.relative_path))
            .unwrap()
            .modified()
            .unwrap(),
        before
    );
}
#[test]
fn crash_after_file_sync_reconciles_exact_hash_and_never_rolls_back_third_party() {
    let mut f = Fixture::database(true);
    let p = f.prepare(&f.save());
    let d = f.decision(&p);
    // Inject durable pre-I/O journal + exact committed request, then write one target as a crashed process.
    let digest=domain_hash("nestcraft/reverse-commit/v1",&serde_json::json!({"projectId":"p","planHash":p.plan_hash,"requestId":"commit-1","actor":"test-main"})).unwrap();
    f.c.execute("UPDATE reverse_review_plan SET state='committing',commitRequestId='commit-1',commitDigest=?1,decisionRef='test-main' WHERE planHash=?2",params![digest,p.plan_hash]).unwrap();
    journal(&f.c, &p, &p.targets[0].formal_id, "pending").unwrap();
    write_new(&f.c, &p, &f.root, &p.targets[0]).unwrap();
    reopen(&mut f);
    recover_interrupted(&f.c).unwrap();
    assert_eq!(read_plan(&f.c, "p", &p.plan_hash).unwrap().state, "unknown");
    let r = reconcile(&f.c, "p", &p.plan_hash).unwrap();
    assert_eq!(r.written.len(), 1);
    assert!(!f.root.join(&p.targets[1].relative_path).exists());
    let done = commit(&f.c, "p", &p.plan_hash, "commit-1", &d).unwrap();
    assert_eq!(done.plan.state, "accepted_candidate");
    std::fs::write(f.root.join(&p.targets[0].relative_path), "third party").unwrap();
    let conflict = reconcile(&f.c, "p", &p.plan_hash).unwrap();
    assert_eq!(conflict.conflicts.len(), 1);
    assert_eq!(
        std::fs::read_to_string(f.root.join(&p.targets[0].relative_path)).unwrap(),
        "third party"
    );
}

#[test]
fn create_new_competitor_same_bytes_is_not_owned_after_pending_or_restart() {
    let mut f = Fixture::database(true);
    let p = f.prepare(&f.save());
    let d = f.decision(&p);
    let mut calls = 0;
    let result = commit_with_writer(
        &f.c,
        "p",
        &p.plan_hash,
        "commit-1",
        &d,
        &mut |c, plan, root, t, u| {
            calls += 1;
            checked_target(root, &t.relative_path, true)?;
            // An external creator wins after the absent check but before production create_new.
            std::fs::write(root.join(&t.relative_path), t.content.as_bytes()).unwrap();
            write_target(c, plan, root, t, u)
        },
    )
    .unwrap();
    assert_eq!(calls, 1);
    assert_outcome(&f, &p, &result, &[], &[0], &[]);
    assert!(creation_id(&f.c, &p, &p.targets[0]).unwrap().is_none());
    reopen(&mut f);
    let r = reconcile(&f.c, "p", &p.plan_hash).unwrap();
    assert_outcome(&f, &p, &r, &[], &[], &[0]);
    let retry = commit(&f.c, "p", &p.plan_hash, "commit-1", &d).unwrap();
    assert_outcome(&f, &p, &retry, &[], &[], &[0]);
    assert_eq!(
        std::fs::read(f.root.join(&p.targets[0].relative_path)).unwrap(),
        p.targets[0].content.as_bytes()
    );
}

#[test]
fn creation_record_failure_leaves_unclaimed_file_and_cannot_adopt_later_equal_bytes() {
    let f = Fixture::new();
    let p = f.prepare(&f.save());
    let d = f.decision(&p);
    f.c.execute_batch("CREATE TRIGGER fail_creation BEFORE INSERT ON reverse_review_creation BEGIN SELECT RAISE(ABORT,'injected journal failure'); END;").unwrap();
    let r = commit(&f.c, "p", &p.plan_hash, "commit-1", &d).unwrap();
    assert_outcome(&f, &p, &r, &[], &[0], &[]);
    let t = &p.targets[0];
    assert_eq!(std::fs::read(f.root.join(&t.relative_path)).unwrap(), b"");
    assert!(creation_id(&f.c, &p, t).unwrap().is_none());
    f.c.execute_batch("DROP TRIGGER fail_creation;").unwrap();
    std::fs::write(f.root.join(&t.relative_path), &t.content).unwrap();
    let r = reconcile(&f.c, "p", &p.plan_hash).unwrap();
    assert_outcome(&f, &p, &r, &[], &[], &[0]);
    assert_outcome(
        &f,
        &p,
        &commit(&f.c, "p", &p.plan_hash, "commit-1", &d).unwrap(),
        &[],
        &[],
        &[0],
    );
}

#[test]
fn conflicted_partial_cannot_be_cleared_by_later_expected_bytes_on_same_object() {
    let f = Fixture::new();
    let p = f.prepare(&f.save());
    let d = f.decision(&p);
    let r = commit_with_writer(
        &f.c,
        "p",
        &p.plan_hash,
        "commit-1",
        &d,
        &mut |c, plan, root, t, _| {
            write_new_with_body(c, plan, root, t, &mut |file| {
                file.write_all(b"incomplete").unwrap();
                file.sync_all().unwrap();
                Err(error("ANALYSIS_PARTIAL_WRITE"))
            })
        },
    )
    .unwrap();
    assert_outcome(&f, &p, &r, &[], &[0], &[]);
    assert_outcome(
        &f,
        &p,
        &reconcile(&f.c, "p", &p.plan_hash).unwrap(),
        &[],
        &[],
        &[0],
    );
    let t = &p.targets[0];
    let id = creation_id(&f.c, &p, t).unwrap().unwrap();
    std::fs::write(f.root.join(&t.relative_path), &t.content).unwrap();
    assert_eq!(read_file_identity(&f.root, &t.relative_path).unwrap().1, id);
    assert_outcome(
        &f,
        &p,
        &reconcile(&f.c, "p", &p.plan_hash).unwrap(),
        &[],
        &[],
        &[0],
    );
    assert_outcome(
        &f,
        &p,
        &commit(&f.c, "p", &p.plan_hash, "commit-1", &d).unwrap(),
        &[],
        &[],
        &[0],
    );
    assert_eq!(
        std::fs::read(f.root.join(&t.relative_path)).unwrap(),
        t.content.as_bytes()
    );
}

#[test]
fn identical_replacement_or_missing_owned_file_never_resumes_creation() {
    for replace in [false, true] {
        let mut f = Fixture::database(true);
        let p = f.prepare(&f.save());
        let d = f.decision(&p);
        let r = commit_with_writer(
            &f.c,
            "p",
            &p.plan_hash,
            "commit-1",
            &d,
            &mut |c, plan, root, t, u| {
                write_target(c, plan, root, t, u)?;
                Err(error("ANALYSIS_PARTIAL_WRITE")) // crash after successful sync, before applied
            },
        )
        .unwrap();
        assert_outcome(&f, &p, &r, &[], &[0], &[]);
        let t = &p.targets[0];
        let original_id = creation_id(&f.c, &p, t).unwrap().unwrap();
        // Keep the original object alive so Windows cannot recycle its file index.
        let moved = f.root.join("original-owned-file");
        std::fs::rename(f.root.join(&t.relative_path), &moved).unwrap();
        if replace {
            std::fs::write(f.root.join(&t.relative_path), &t.content).unwrap();
            assert_ne!(
                read_file_identity(&f.root, &t.relative_path).unwrap().1,
                original_id
            );
        }
        reopen(&mut f);
        let r = reconcile(&f.c, "p", &p.plan_hash).unwrap();
        assert_outcome(&f, &p, &r, &[], &[], &[0]);
        assert_outcome(
            &f,
            &p,
            &commit(&f.c, "p", &p.plan_hash, "commit-1", &d).unwrap(),
            &[],
            &[],
            &[0],
        );
        assert_eq!(std::fs::read(&moved).unwrap(), t.content.as_bytes());
        if replace {
            assert_eq!(
                std::fs::read(f.root.join(&t.relative_path)).unwrap(),
                t.content.as_bytes()
            );
        } else {
            assert!(!f.root.join(&t.relative_path).exists());
        }
    }
}

#[test]
fn corrupt_journal_binding_cannot_claim_equal_bytes_or_continue() {
    for (column, value) in [
        ("baseHash", "forged"),
        ("newHash", "forged"),
        ("stagingRef", "forged"),
        ("targetUri", "docs/DB/DB-999-逆向候选.md"),
        ("kind", "code"),
    ] {
        let f = Fixture::new();
        let p = f.prepare(&f.save());
        let d = f.decision(&p);
        let r = commit_with_writer(
            &f.c,
            "p",
            &p.plan_hash,
            "commit-1",
            &d,
            &mut |c, plan, root, t, u| {
                write_target(c, plan, root, t, u)?;
                Err(error("ANALYSIS_PARTIAL_WRITE"))
            },
        )
        .unwrap();
        assert_outcome(&f, &p, &r, &[], &[0], &[]);
        f.c.execute(
            &format!("UPDATE sync_target_journal SET {column}=?1 WHERE batchId=?2 AND targetId=?3"),
            params![value, p.batch_id, p.targets[0].formal_id],
        )
        .unwrap();
        assert!(reconcile(&f.c, "p", &p.plan_hash).is_err(), "{column}");
        assert!(
            commit(&f.c, "p", &p.plan_hash, "commit-1", &d).is_err(),
            "{column}"
        );
        assert_eq!(
            std::fs::read(f.root.join(&p.targets[0].relative_path)).unwrap(),
            p.targets[0].content.as_bytes()
        );
        for t in &p.targets[1..] {
            assert!(!f.root.join(&t.relative_path).exists());
        }
        assert!(read_revision(&f.c, "p", &p.draft_id, None)
            .unwrap()
            .accepted
            .is_empty());
    }
}

#[test]
fn managed_parent_equal_bytes_on_different_file_identity_are_not_adopted() {
    for (local_id, after_prepare) in [
        ("feature", false),
        ("feature", true),
        ("epic", false),
        ("epic", true),
    ] {
        let f = siblings(false);
        let (v, a) = accept_a(&f);
        let b = after_prepare.then(|| prepare_b(&f, &v));
        let t = a.targets.iter().find(|t| t.local_id == local_id).unwrap();
        let prior = read_file_identity(&f.root, &t.relative_path).unwrap().1;
        std::fs::rename(
            f.root.join(&t.relative_path),
            f.root.join("saved-human-parent"),
        )
        .unwrap();
        std::fs::write(f.root.join(&t.relative_path), &t.content).unwrap();
        assert_ne!(
            read_file_identity(&f.root, &t.relative_path).unwrap().1,
            prior
        );
        if let Some(b) = b {
            let error = commit(&f.c, "p", &b.plan_hash, "commit-b", &f.decision(&b))
                .err()
                .unwrap();
            assert_eq!(error.code, "ANALYSIS_MANAGED_PARENT_CONFLICT");
            assert!(summary(&f.c, b).unwrap().written.is_empty());
        } else {
            let saved = save_review(
                &f.c,
                &SaveReview {
                    project_id: "p".into(),
                    draft_id: Some(v.draft_id),
                    expected_revision: v.revision,
                    request_id: "save-b".into(),
                    proposal: v.proposal,
                    selection: vec!["epic".into(), "feature".into(), "story-b".into()],
                },
            )
            .unwrap();
            assert!(prepare(
                &f.c,
                &PrepareReview {
                    project_id: "p".into(),
                    draft_id: saved.draft_id,
                    revision: saved.revision,
                    proposal_hash: saved.proposal_hash,
                    manifest_hash: saved.proposal.manifest_hash,
                    selection: saved.selection,
                    request_id: "prepare-b".into()
                }
            )
            .is_err());
        }
        assert_eq!(
            std::fs::read(f.root.join(&t.relative_path)).unwrap(),
            t.content.as_bytes()
        );
    }
}
#[test]
fn stage_checkpoints_are_immutable_idempotent_and_block_late_cancelled_writes() {
    let mut fixture = Fixture::database(true);
    let (run, fence) = fixture.run();
    analysis::append_stage(&fixture.c, &fence, &fixture.snapshot, 1, &fixture.proposal).unwrap();
    analysis::append_stage(&fixture.c, &fence, &fixture.snapshot, 1, &fixture.proposal).unwrap();
    let mut changed = fixture.proposal.clone();
    changed.nodes[0].title = "不同的候选".into();
    assert_eq!(
        analysis::append_stage(&fixture.c, &fence, &fixture.snapshot, 1, &changed)
            .unwrap_err()
            .code,
        "ANALYSIS_STAGE_CONFLICT"
    );
    reopen(&mut fixture);
    analysis::ensure_schema(&fixture.c).unwrap();
    let (stored, hash): (String, String) = fixture
        .c
        .query_row(
            "SELECT proposalJson,proposalHash FROM reverse_analysis_stage WHERE runId=?1",
            [&run.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(bytes_hash(stored.as_bytes()), hash);
    assert_eq!(stored, serde_json::to_string(&fixture.proposal).unwrap());
    let current = analysis::read_run(&fixture.c, "p", &run.id).unwrap();
    analysis::stop_run(&fixture.c, "p", &run.id, current.revision).unwrap();
    assert!(
        analysis::append_stage(&fixture.c, &fence, &fixture.snapshot, 2, &fixture.proposal)
            .is_err()
    );
    let count: i64 = fixture
        .c
        .query_row(
            "SELECT count(*) FROM reverse_analysis_stage WHERE runId=?1",
            [&run.id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn request_ledger_retries_and_cancel_hash_rebuild_are_durable() {
    let f = Fixture::new();
    let (run, fence) = f.run();
    let e = &f.proposal.claims[0].evidence[0];
    let read = AnalysisReadReceipt {
        sequence: 1,
        tool_call_id: "read-1".into(),
        file_id: Some(e.file_id.clone()),
        start_line: Some(e.start_line),
        end_line: Some(e.end_line),
        source_hash: Some(e.source_hash.clone()),
        excerpt_hash: Some(e.excerpt_hash.clone()),
        returned_bytes: f
            .snapshot
            .source_lines(&e.file_id, e.start_line, e.end_line)
            .unwrap()
            .content
            .len() as u64,
        sent_bytes: 0,
        truncated: false,
    };
    analysis::append_read(&f.c, &fence, &f.snapshot, &read).unwrap();
    analysis::append_read(&f.c, &fence, &f.snapshot, &read).unwrap();
    for attempt in 1..=3 {
        for phase in [
            RequestReceiptPhase::Prepared,
            RequestReceiptPhase::Started,
            RequestReceiptPhase::Finished,
        ] {
            let request = AnalysisRequestReceipt {
                request_ordinal: 1,
                attempt,
                phase,
                request_digest: bytes_hash(b"request"),
                remote_state: RemoteState::PossiblySent,
                started_at_ms: 1,
                ended_at_ms: None,
                body_bytes: 128,
                source_sends: vec![AnalysisSourceSend {
                    read_sequence: 1,
                    serialized_bytes: 40,
                }],
            };
            analysis::append_request(&f.c, &fence, &request).unwrap();
            analysis::append_request(&f.c, &fence, &request).unwrap();
        }
    }
    let (reads, requests) = analysis::read_audit(&f.c, "p", &run.id).unwrap();
    assert_eq!(reads.len(), 1);
    let materialized = materialize_reads(&reads, &requests).unwrap();
    assert_eq!(materialized[0].sent_bytes, 120);
    let v = analysis::read_run(&f.c, "p", &run.id).unwrap();
    analysis::stop_run(&f.c, "p", &run.id, v.revision).unwrap();
    assert!(analysis::append_read(&f.c, &fence, &f.snapshot, &read).is_err());
    let stored: String =
        f.c.query_row(
            "SELECT readReceiptHash FROM reverse_analysis_run WHERE id=?1",
            [&run.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(stored, read_receipt_hash(&materialized).unwrap());
    assert!(analysis::read_audit(&f.c, "other-project", &run.id).is_err());
}
#[test]
fn receipt_overflow_cross_read_and_duplicate_started_are_rejected() {
    let r = AnalysisReadReceipt {
        sequence: 1,
        tool_call_id: "read".into(),
        file_id: None,
        start_line: None,
        end_line: None,
        source_hash: None,
        excerpt_hash: None,
        returned_bytes: 1,
        sent_bytes: 0,
        truncated: false,
    };
    let req = |ordinal, sequence, bytes| AnalysisRequestReceipt {
        request_ordinal: ordinal,
        attempt: 1,
        phase: RequestReceiptPhase::Started,
        request_digest: bytes_hash(b"body"),
        remote_state: RemoteState::PossiblySent,
        started_at_ms: 1,
        ended_at_ms: None,
        body_bytes: bytes,
        source_sends: vec![AnalysisSourceSend {
            read_sequence: sequence,
            serialized_bytes: bytes,
        }],
    };
    assert!(materialize_reads(&[r.clone()], &[req(1, 2, 10)]).is_err());
    assert!(materialize_reads(&[r.clone()], &[req(1, 1, 10), req(1, 1, 10)]).is_err());
    assert!(materialize_reads(&[r], &[req(1, 1, u64::MAX), req(2, 1, 1)]).is_err());
}

#[test]
fn real_partial_write_preserves_completed_targets_and_exact_request_resumes_only_missing() {
    let f = Fixture::new();
    let p = f.prepare(&f.save());
    let d = f.decision(&p);
    let mut calls = 0;
    let partial = commit_with_writer(
        &f.c,
        "p",
        &p.plan_hash,
        "commit-1",
        &d,
        &mut |c, plan, root, target, update| {
            calls += 1;
            if calls == 2 {
                return Err(error("ANALYSIS_PARTIAL_WRITE"));
            }
            write_target(c, plan, root, target, update)
        },
    )
    .unwrap();
    assert_eq!(partial.plan.state, "partial");
    assert_eq!(partial.written.len(), 1);
    assert_eq!(partial.pending.len(), p.targets.len() - 1);
    assert!(reject(&f.c, "p", &p.draft_id, p.revision, "reject-1", "test-main").is_err());
    let before = std::fs::metadata(f.root.join(&p.targets[0].relative_path))
        .unwrap()
        .modified()
        .unwrap();
    let done = commit(&f.c, "p", &p.plan_hash, "commit-1", &d).unwrap();
    assert_eq!(done.plan.state, "accepted_candidate");
    assert_eq!(
        std::fs::metadata(f.root.join(&p.targets[0].relative_path))
            .unwrap()
            .modified()
            .unwrap(),
        before
    );
}
#[test]
fn disk_failure_after_create_new_keeps_partial_bytes_and_does_not_retry_over_them() {
    let mut f = Fixture::database(true);
    let p = f.prepare(&f.save());
    let d = f.decision(&p);
    let mut calls = 0;
    let partial = commit_with_writer(
        &f.c,
        "p",
        &p.plan_hash,
        "commit-1",
        &d,
        &mut |c, plan, root, target, update| {
            calls += 1;
            if calls == 1 {
                return write_target(c, plan, root, target, update);
            }
            assert_eq!(calls, 2);
            assert!(update.is_none());
            // Exercise the production create_new + durable identity path, inject only body I/O.
            write_new_with_body(c, plan, root, target, &mut |file| {
                file.write_all(b"partial bytes from simulated disk failure")
                    .unwrap();
                file.sync_all().unwrap();
                Err(error("ANALYSIS_PARTIAL_WRITE"))
            })
        },
    )
    .unwrap();
    assert_eq!(calls, 2);
    assert_outcome(&f, &p, &partial, &[0], &[1], &[]);
    let completed = std::fs::read(f.root.join(&p.targets[0].relative_path)).unwrap();
    let completed_stamp = std::fs::metadata(f.root.join(&p.targets[0].relative_path))
        .unwrap()
        .modified()
        .unwrap();
    let half = &p.targets[1];
    let partial_stamp = std::fs::metadata(f.root.join(&half.relative_path))
        .unwrap()
        .modified()
        .unwrap();
    assert!(creation_id(&f.c, &p, half).unwrap().is_some());
    reopen(&mut f);
    assert_eq!(recover_interrupted(&f.c).unwrap(), 0); // durable partial remains partial
    let result = reconcile(&f.c, "p", &p.plan_hash).unwrap();
    assert_outcome(&f, &p, &result, &[0], &[], &[1]);
    let retry = commit(&f.c, "p", &p.plan_hash, "commit-1", &d).unwrap();
    assert_outcome(&f, &p, &retry, &[0], &[], &[1]);
    assert!(commit(&f.c, "p", &p.plan_hash, "other-request", &d).is_err());
    assert_eq!(
        std::fs::read_to_string(f.root.join(&half.relative_path)).unwrap(),
        "partial bytes from simulated disk failure"
    );
    assert_eq!(
        std::fs::metadata(f.root.join(&half.relative_path))
            .unwrap()
            .modified()
            .unwrap(),
        partial_stamp
    );
    assert_eq!(
        std::fs::read(f.root.join(&p.targets[0].relative_path)).unwrap(),
        completed
    );
    assert_eq!(
        std::fs::metadata(f.root.join(&p.targets[0].relative_path))
            .unwrap()
            .modified()
            .unwrap(),
        completed_stamp
    );
}
#[test]
fn restart_unknown_is_query_only_and_old_fence_cannot_finalize() {
    let f = Fixture::new();
    let (run, fence) = f.run();
    assert_eq!(analysis::recover_interrupted(&f.c).unwrap(), 1);
    let view = analysis::read_run(&f.c, "p", &run.id).unwrap();
    assert_eq!(view.state, "unknown");
    assert!(view.fence > fence.fence);
    let stored: String =
        f.c.query_row(
            "SELECT readReceiptHash FROM reverse_analysis_run WHERE id=?1",
            [&run.id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(stored, read_receipt_hash(&[]).unwrap());
    assert!(analysis::finalize(
        &f.c,
        &fence,
        &f.proposal,
        &[],
        &read_receipt_hash(&[]).unwrap()
    )
    .is_err());
    assert_eq!(
        f.c.query_row("SELECT COUNT(*) FROM reverse_proposal_revision", [], |r| {
            r.get::<_, u64>(0)
        })
        .unwrap(),
        0
    );
    assert_eq!(analysis::recover_interrupted(&f.c).unwrap(), 0);
}
#[test]
fn source_change_stales_prepare_and_rejection_is_idempotent_without_files() {
    let f = Fixture::new();
    let v = f.save();
    std::fs::write(
        f.root.join("src/order.rs"),
        "pub fn changed() -> bool { true }\n",
    )
    .unwrap();
    let input = PrepareReview {
        project_id: "p".into(),
        draft_id: v.draft_id.clone(),
        revision: v.revision,
        proposal_hash: v.proposal_hash.clone(),
        manifest_hash: v.proposal.manifest_hash.clone(),
        selection: v.selection.clone(),
        request_id: "prepare".into(),
    };
    assert!(prepare(&f.c, &input).is_err());
    assert_eq!(
        reject(&f.c, "p", &v.draft_id, 1, "reject-1", "test-main")
            .unwrap()
            .state,
        "rejected"
    );
    assert_eq!(
        reject(&f.c, "p", &v.draft_id, 1, "reject-1", "test-main")
            .unwrap()
            .state,
        "rejected"
    );
    assert!(reject(&f.c, "p", &v.draft_id, 1, "other-request", "test-main").is_err());
    assert!(!f.root.join("docs/Plan").exists());
}
#[test]
fn semantic_batches_cannot_use_generic_sync_mutation_and_migrations_repeat() {
    let f = Fixture::new();
    let p = f.prepare(&f.save());
    assert!(super::super::reverse::ensure_generic_mutation_allowed(&f.c, &p.batch_id).is_err());
    super::super::ensure_schema(&f.c).unwrap();
    super::super::ensure_schema(&f.c).unwrap();
    assert_eq!(
        read_plan(&f.c, "p", &p.plan_hash).unwrap().plan_hash,
        p.plan_hash
    );
    assert_eq!(
        f.c.query_row("SELECT COUNT(*) FROM reverse_draft", [], |r| r
            .get::<_, u64>(0))
            .unwrap(),
        0
    );
}

fn siblings(persistent: bool) -> Fixture {
    let mut f = Fixture::database(persistent);
    for suffix in ["b", "c"] {
        let mut sibling = f.proposal.nodes[2].clone();
        sibling.local_id = format!("story-{suffix}");
        sibling.title = format!("兄弟 {suffix}");
        sibling.scenarios[0].local_id = format!("scenario-{suffix}");
        sibling.scenarios[0].acceptance[0].local_id = format!("ac-{suffix}");
        f.proposal.nodes.push(sibling);
    }
    f
}
fn accept_a(f: &Fixture) -> (RevisionView, ReviewPlan) {
    let v = f.save();
    let p = f.prepare(&v);
    assert_eq!(
        commit(&f.c, "p", &p.plan_hash, "commit-1", &f.decision(&p))
            .unwrap()
            .plan
            .state,
        "accepted_candidate"
    );
    (v, p)
}
fn prepare_b(f: &Fixture, v: &RevisionView) -> ReviewPlan {
    prepare(&f.c, &save_b(f, v)).unwrap()
}
fn save_b(f: &Fixture, v: &RevisionView) -> PrepareReview {
    let saved = save_review(
        &f.c,
        &SaveReview {
            project_id: "p".into(),
            draft_id: Some(v.draft_id.clone()),
            expected_revision: v.revision,
            request_id: "save-b".into(),
            proposal: v.proposal.clone(),
            selection: vec!["epic".into(), "feature".into(), "story-b".into()],
        },
    )
    .unwrap();
    PrepareReview {
        project_id: "p".into(),
        draft_id: saved.draft_id,
        revision: saved.revision,
        proposal_hash: saved.proposal_hash,
        manifest_hash: saved.proposal.manifest_hash,
        selection: saved.selection,
        request_id: "prepare-b".into(),
    }
}
fn assert_batch_denominator(f: &Fixture, plan: &ReviewPlan, count: i64) {
    assert_eq!(plan.targets.len(), count as usize);
    let batch = super::super::list_sync_batches(&f.c, "p")
        .unwrap()
        .into_iter()
        .find(|batch| batch.id == plan.batch_id)
        .unwrap();
    assert_eq!(batch.target_count, count);
    assert_eq!(batch.conflict_count, 0);
}
#[test]
fn sibling_a_then_b_keeps_ids_body_status_and_bidirectional_links_without_duplicates() {
    let f = siblings(false);
    let dir = f.root.join("docs/Plan/Story");
    std::fs::create_dir_all(&dir).unwrap();
    let manual = dir.join("STORY-099-human.md");
    std::fs::write(&manual, b"# Human draft\r\n").unwrap();
    let (v, a) = accept_a(&f);
    let epic = a.targets.iter().find(|t| t.local_id == "epic").unwrap();
    let epic_path = f.root.join(&epic.relative_path);
    let keep_time =
        std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_600_000_000);
    std::fs::File::options()
        .write(true)
        .open(&epic_path)
        .unwrap()
        .set_modified(keep_time)
        .unwrap();
    let epic_before = read_file_identity(&f.root, &epic.relative_path).unwrap();
    let original: BTreeMap<_, _> = a
        .targets
        .iter()
        .map(|t| {
            (
                t.relative_path.clone(),
                std::fs::read(f.root.join(&t.relative_path)).unwrap(),
            )
        })
        .collect();
    assert!(a.targets.iter().all(|t| !t.content.contains("兄弟 b")));
    let b = prepare_b(&f, &v);
    assert_eq!(a.id_map["epic"], b.id_map["epic"]);
    assert_eq!(a.id_map["feature"], b.id_map["feature"]);
    assert_ne!(a.id_map["story"], b.id_map["story-b"]);
    assert!(!b.id_map.contains_key("story-c"));
    assert_batch_denominator(&f, &b, 2);
    assert_eq!(b.managed_link_updates.len(), 1);
    assert!(b.selection.contains(&epic.local_id));
    assert!(b
        .targets
        .iter()
        .all(|t| t.relative_path != epic.relative_path));
    let update = b
        .managed_link_updates
        .iter()
        .find(|u| u.local_id == "feature")
        .unwrap();
    assert_eq!(update.creator_plan_hash, a.plan_hash);
    assert_eq!(update.added_child_links.len(), 1);
    let d = f.decision(&b);
    let mut calls = Vec::new();
    let done = commit_with_writer(
        &f.c,
        "p",
        &b.plan_hash,
        "commit-b",
        &d,
        &mut |c, p, root, t, u| {
            calls.push(t.relative_path.clone());
            write_target(c, p, root, t, u)
        },
    )
    .unwrap();
    assert_eq!(done.plan.state, "accepted_candidate");
    assert_eq!(done.plan.plan_hash, b.plan_hash);
    assert_eq!(done.written, calls);
    assert_eq!(
        done.written,
        b.targets
            .iter()
            .map(|t| t.relative_path.clone())
            .collect::<Vec<_>>()
    );
    assert!(done.pending.is_empty() && done.conflicts.is_empty());
    assert_batch_denominator(&f, &done.plan, 2);
    for t in &b.targets {
        assert_eq!(
            std::fs::read_to_string(f.root.join(&t.relative_path)).unwrap(),
            t.content
        );
    }
    let feature = b.targets.iter().find(|t| t.local_id == "feature").unwrap();
    assert_eq!(
        link_delta(&update.base_content, &feature.content).unwrap(),
        update.added_child_links
    );
    assert_eq!(
        feature
            .content
            .matches(&format!("../Story/{}-逆向候选.md", a.id_map["story"]))
            .count(),
        1
    );
    assert_eq!(
        feature
            .content
            .matches(&format!("../Story/{}-逆向候选.md", b.id_map["story-b"]))
            .count(),
        1
    );
    let story = b.targets.iter().find(|t| t.local_id == "story-b").unwrap();
    assert!(story
        .content
        .contains(&format!("../Feature/{}-逆向候选.md", a.id_map["feature"])));
    for t in a
        .targets
        .iter()
        .filter(|t| !["Epic", "Feature"].contains(&t.kind.as_str()))
    {
        assert_eq!(
            std::fs::read(f.root.join(&t.relative_path)).unwrap(),
            original[&t.relative_path]
        );
    }
    let after = read_revision(&f.c, "p", &v.draft_id, None).unwrap();
    assert!(after.accepted.contains(&"story-b".into()));
    assert!(!after.accepted.contains(&"story-c".into()));
    assert_eq!(after.state, "awaiting_review");
    // A's old expected hash is legitimately superseded only through B's same-owner chain.
    assert!(reconcile(&f.c, "p", &a.plan_hash)
        .unwrap()
        .conflicts
        .is_empty());
    let repeated = commit_with_writer(
        &f.c,
        "p",
        &b.plan_hash,
        "commit-b",
        &d,
        &mut |_, _, _, _, _| panic!("accepted retry must not write"),
    )
    .unwrap();
    assert_eq!(repeated.written, done.written);
    assert!(repeated.pending.is_empty() && repeated.conflicts.is_empty());
    assert_batch_denominator(&f, &repeated.plan, 2);
    assert_eq!(
        read_file_identity(&f.root, &epic.relative_path).unwrap(),
        epic_before
    );
    assert_eq!(
        std::fs::metadata(epic_path).unwrap().modified().unwrap(),
        keep_time
    );
    assert_eq!(std::fs::read(manual).unwrap(), b"# Human draft\r\n");
}
#[test]
fn one_real_run_fence_receipt_finalize_then_accept_a_and_b_uses_same_draft() {
    let f = siblings(false);
    let (run, fence) = f.run();
    let e = &f.proposal.claims[0].evidence[0];
    let page = f
        .snapshot
        .source_lines(&e.file_id, e.start_line, e.end_line)
        .unwrap();
    let read = AnalysisReadReceipt {
        sequence: 1,
        tool_call_id: "run-source".into(),
        file_id: Some(e.file_id.clone()),
        start_line: Some(e.start_line),
        end_line: Some(e.end_line),
        source_hash: Some(e.source_hash.clone()),
        excerpt_hash: Some(e.excerpt_hash.clone()),
        returned_bytes: page.content.len() as u64,
        sent_bytes: 0,
        truncated: false,
    };
    analysis::append_read(&f.c, &fence, &f.snapshot, &read).unwrap();
    // A local protocol fixture records the real durable run ledger; no external model quality claim.
    for phase in [
        RequestReceiptPhase::Prepared,
        RequestReceiptPhase::Started,
        RequestReceiptPhase::Finished,
    ] {
        analysis::append_request(
            &f.c,
            &fence,
            &AnalysisRequestReceipt {
                request_ordinal: 1,
                attempt: 1,
                phase,
                request_digest: bytes_hash(b"local source fixture"),
                remote_state: RemoteState::PossiblySent,
                started_at_ms: 1,
                ended_at_ms: None,
                body_bytes: 512,
                source_sends: vec![AnalysisSourceSend {
                    read_sequence: 1,
                    serialized_bytes: 128,
                }],
            },
        )
        .unwrap();
    }
    let (reads, requests) = analysis::read_audit(&f.c, "p", &run.id).unwrap();
    let materialized = materialize_reads(&reads, &requests).unwrap();
    let candidate = analysis::finalize(
        &f.c,
        &fence,
        &f.proposal,
        &materialized,
        &read_receipt_hash(&materialized).unwrap(),
    )
    .unwrap();
    let v = save_review(
        &f.c,
        &SaveReview {
            project_id: "p".into(),
            draft_id: Some(candidate.draft_id.clone()),
            expected_revision: candidate.revision,
            request_id: "select-a".into(),
            proposal: candidate.proposal.clone(),
            selection: vec!["epic".into(), "feature".into(), "story".into()],
        },
    )
    .unwrap();
    let a = f.prepare(&v);
    commit(&f.c, "p", &a.plan_hash, "commit-a", &f.decision(&a)).unwrap();
    let b = prepare_b(&f, &v);
    assert_eq!(b.origin_run_id.as_deref(), Some(run.id.as_str()));
    assert!(create_from_run(
        &f.c,
        "p",
        Some(&candidate.draft_id),
        b.revision,
        &f.proposal,
        &f.snapshot,
        "different-run"
    )
    .is_err());
    assert_eq!(
        commit(&f.c, "p", &b.plan_hash, "commit-b", &f.decision(&b))
            .unwrap()
            .plan
            .state,
        "accepted_candidate"
    );
    let current = analysis::read_run(&f.c, "p", &run.id).unwrap();
    assert_eq!(
        current.draft_id.as_deref(),
        Some(candidate.draft_id.as_str())
    );
    assert_eq!(current.state, "awaiting_review");
    assert_eq!(a.id_map["feature"], b.id_map["feature"]);
    assert_eq!(
        f.c.query_row("SELECT COUNT(*) FROM reverse_analysis_run", [], |r| r
            .get::<_, u64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        read_revision(&f.c, "p", &candidate.draft_id, None)
            .unwrap()
            .analysis_context,
        "source-only"
    );
}
#[test]
fn manual_parent_edit_before_prepare_or_after_prepare_is_never_overwritten() {
    for (local_id, after_prepare) in [
        ("feature", false),
        ("feature", true),
        ("epic", false),
        ("epic", true),
    ] {
        let f = siblings(false);
        let (v, a) = accept_a(&f);
        let parent = a.targets.iter().find(|t| t.local_id == local_id).unwrap();
        let b = after_prepare.then(|| prepare_b(&f, &v));
        let manual = format!("{}\n人工新增范围，状态由人工决定。\n", parent.content);
        std::fs::write(f.root.join(&parent.relative_path), &manual).unwrap();
        if let Some(b) = b {
            assert!(commit(&f.c, "p", &b.plan_hash, "commit-b", &f.decision(&b)).is_err());
        } else {
            let saved = save_review(
                &f.c,
                &SaveReview {
                    project_id: "p".into(),
                    draft_id: Some(v.draft_id),
                    expected_revision: 1,
                    request_id: "save-b".into(),
                    proposal: v.proposal,
                    selection: vec!["epic".into(), "feature".into(), "story-b".into()],
                },
            )
            .unwrap();
            assert!(prepare(
                &f.c,
                &PrepareReview {
                    project_id: "p".into(),
                    draft_id: saved.draft_id,
                    revision: 2,
                    proposal_hash: saved.proposal_hash,
                    manifest_hash: saved.proposal.manifest_hash,
                    selection: saved.selection,
                    request_id: "prepare-b".into()
                }
            )
            .is_err());
        }
        assert_eq!(
            std::fs::read_to_string(f.root.join(&parent.relative_path)).unwrap(),
            manual
        );
    }
}
#[test]
fn legacy_frozen_noop_target_keeps_hash_and_original_denominator_across_reopen() {
    let mut f = siblings(true);
    let (v, a) = accept_a(&f);
    let epic = a.targets.iter().find(|t| t.local_id == "epic").unwrap();
    let epic_before = read_file_identity(&f.root, &epic.relative_path).unwrap();
    let input = save_b(&f, &v);
    let mut b = prepare(&f.c, &input).unwrap();
    // Persist the precise legacy v2 representation of an identical Epic update.
    // All other plan fields and the real A ownership chain come from prepare/commit.
    if !b.targets.iter().any(|t| t.local_id == "epic") {
        let new_hash = b.plan_hash.clone();
        b.targets.push(epic.clone());
        b.targets
            .sort_by(|x, y| x.relative_path.cmp(&y.relative_path));
        b.managed_link_updates.push(ManagedLinkUpdate {
            local_id: epic.local_id.clone(),
            relative_path: epic.relative_path.clone(),
            creator_plan_hash: a.plan_hash.clone(),
            base_hash: epic.content_hash.clone(),
            base_content: epic.content.clone(),
            added_child_links: vec![],
        });
        b.managed_link_updates
            .sort_by(|x, y| x.relative_path.cmp(&y.relative_path));
        b.plan_hash = plan_hash(&b).unwrap();
        assert_ne!(b.plan_hash, new_hash);
        let tx = f.c.unchecked_transaction().unwrap();
        tx.execute(
            "UPDATE reverse_review_plan SET planHash=?1,planJson=?2 WHERE planHash=?3",
            params![b.plan_hash, json(&b).unwrap(), new_hash],
        )
        .unwrap();
        tx.execute(
            "UPDATE sync_batch SET idempotencyKey=?1,proposalRef=?2 WHERE id=?3",
            params![
                format!("semantic:{}", b.plan_hash),
                format!("reverse-semantic:{}", b.plan_hash),
                b.batch_id
            ],
        )
        .unwrap();
        tx.execute(
            "UPDATE sync_target_journal SET stagingRef=?1 WHERE batchId=?2",
            params![b.plan_hash, b.batch_id],
        )
        .unwrap();
        tx.execute("INSERT INTO sync_target_journal(batchId,targetId,kind,baseHash,newHash,stagingRef,targetUri,applyState,updatedAt) VALUES(?1,?2,'document',?3,?3,?4,?5,'staged',?6)", params![b.batch_id, epic.formal_id, epic.content_hash, b.plan_hash, epic.relative_path, crate::models::now_ms()]).unwrap();
        tx.commit().unwrap();
    }
    let frozen = json(&b).unwrap();
    reopen(&mut f);
    assert_eq!(json(&prepare(&f.c, &input).unwrap()).unwrap(), frozen);
    assert_batch_denominator(&f, &b, 3);
    let feature = b.targets.iter().find(|t| t.local_id == "feature").unwrap();
    let story = b.targets.iter().find(|t| t.local_id == "story-b").unwrap();
    let decision = f.decision(&b);
    let partial = commit_with_writer(
        &f.c,
        "p",
        &b.plan_hash,
        "commit-b",
        &decision,
        &mut |c, p, root, target, update| {
            assert_eq!(target.local_id, "feature");
            write_target(c, p, root, target, update)?;
            // Interrupt before acknowledging the synced Feature bytes.
            Err(error("ANALYSIS_PARTIAL_WRITE"))
        },
    )
    .unwrap();
    assert_eq!(partial.plan.state, "partial");
    assert_eq!(partial.written, [epic.relative_path.clone()]);
    assert_eq!(
        partial.pending,
        [feature.relative_path.clone(), story.relative_path.clone()]
    );
    f.c.execute(
        "UPDATE reverse_review_plan SET state='committing' WHERE planHash=?1",
        [&b.plan_hash],
    )
    .unwrap();
    reopen(&mut f);
    assert_eq!(recover_interrupted(&f.c).unwrap(), 1);
    let checked = reconcile(&f.c, "p", &b.plan_hash).unwrap();
    assert_eq!(
        checked.written,
        [epic.relative_path.clone(), feature.relative_path.clone()]
    );
    assert_eq!(checked.pending, [story.relative_path.clone()]);
    assert!(checked.conflicts.is_empty() && !f.root.join(&story.relative_path).exists());
    assert_batch_denominator(&f, &checked.plan, 3);
    assert!(commit(&f.c, "p", &b.plan_hash, "other-request", &decision).is_err());
    let done = commit_with_writer(
        &f.c,
        "p",
        &b.plan_hash,
        "commit-b",
        &decision,
        &mut |c, p, root, target, update| {
            assert_eq!(target.local_id, "story-b");
            write_target(c, p, root, target, update)
        },
    )
    .unwrap();
    assert_eq!(done.plan.state, "accepted_candidate");
    assert_eq!(done.plan.plan_hash, b.plan_hash);
    assert_eq!(done.written.len(), 3);
    reopen(&mut f);
    let retried = commit_with_writer(
        &f.c,
        "p",
        &b.plan_hash,
        "commit-b",
        &decision,
        &mut |_, _, _, _, _| panic!("accepted retry must not write"),
    )
    .unwrap();
    assert_eq!(retried.written, done.written);
    assert_batch_denominator(&f, &retried.plan, 3);
    assert_eq!(
        read_file_identity(&f.root, &epic.relative_path).unwrap(),
        epic_before
    );
    let stored: String =
        f.c.query_row(
            "SELECT planJson FROM reverse_review_plan WHERE planHash=?1",
            [&b.plan_hash],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(stored, frozen);
}
#[test]
fn managed_plan_freezes_old_new_bodies_effects_and_creator_proof() {
    let f = siblings(false);
    let (v, _) = accept_a(&f);
    let b = prepare_b(&f, &v);
    let mut changed = b.clone();
    changed.managed_link_updates[0].creator_plan_hash = bytes_hash(b"forged-owner");
    assert_ne!(plan_hash(&changed).unwrap(), b.plan_hash);
    let u = b
        .managed_link_updates
        .iter()
        .find(|u| u.local_id == "feature")
        .unwrap();
    let target = b.targets.iter().find(|t| t.local_id == "feature").unwrap();
    assert!(link_delta(
        &u.base_content,
        &target.content.replace("status: 待澄清", "status: 已完成")
    )
    .is_err());
    assert!(link_delta(
        &u.base_content,
        &target.content.replace(
            &u.added_child_links[0],
            &format!("{}\n{}", u.added_child_links[0], u.added_child_links[0])
        )
    )
    .is_err());
    f.c.execute(
        "UPDATE reverse_review_plan SET planJson=?1 WHERE planHash=?2",
        params![json(&changed).unwrap(), b.plan_hash],
    )
    .unwrap();
    assert!(read_plan(&f.c, "p", &b.plan_hash).is_err());
}
#[test]
fn managed_ownership_requires_real_creation_journal_not_marker_or_matching_hash() {
    let f = siblings(false);
    let (v, a) = accept_a(&f);
    f.c.execute(
        "UPDATE sync_target_journal SET baseHash='not-missing' WHERE batchId=?1 AND targetId=?2",
        params![a.batch_id, a.id_map["feature"]],
    )
    .unwrap();
    assert!(owned_documents(&f.c, "p", &v.draft_id, &v.proposal.snapshot_id, None).is_err());
    assert!(owned_documents(&f.c, "p", &v.draft_id, "other-snapshot", None).is_err());
    assert!(owned_documents(
        &f.c,
        "other-project",
        &v.draft_id,
        &v.proposal.snapshot_id,
        None
    )
    .unwrap()
    .is_empty());
    assert!(
        owned_documents(&f.c, "p", "manual-draft", &v.proposal.snapshot_id, None)
            .unwrap()
            .is_empty()
    );
}
#[test]
fn full_inventory_pins_deep_uppercase_markdown_bytes_for_later_sibling_commit() {
    let f = siblings(false);
    let directory = f.root.join("docs/Plan/Story/a/b/c/d/e/f/g/h/i");
    std::fs::create_dir_all(&directory).unwrap();
    let manual = directory.join("STORY-001-human.MARKDOWN");
    std::fs::write(&manual, "# 人工原稿\n").unwrap();
    let (v, a) = accept_a(&f);
    assert_ne!(a.id_map["story"], "STORY-001");
    let b = prepare_b(&f, &v);
    std::fs::write(&manual, "# 人工修改，编号和路径未变\n").unwrap();
    assert!(commit(&f.c, "p", &b.plan_hash, "commit-b", &f.decision(&b)).is_err());
    assert_eq!(
        std::fs::read_to_string(&manual).unwrap(),
        "# 人工修改，编号和路径未变\n"
    );
    let new_story = b.targets.iter().find(|t| t.local_id == "story-b").unwrap();
    assert!(!f.root.join(&new_story.relative_path).exists());
}
#[test]
fn managed_handle_and_root_occupancy_reject_commit_without_writing() {
    let f = siblings(false);
    let (v, _) = accept_a(&f);
    let b = prepare_b(&f, &v);
    let t = b.targets.iter().find(|t| t.local_id == "feature").unwrap();
    let before = std::fs::read(f.root.join(&t.relative_path)).unwrap();
    let guard = crate::commands::fs::guard::RootedPath::new(
        f.root.to_str().unwrap(),
        &t.relative_path,
        false,
    )
    .unwrap();
    let occupied = guard.exclusive().unwrap();
    assert!(commit(&f.c, "p", &b.plan_hash, "commit-b", &f.decision(&b)).is_err());
    drop(occupied);
    assert_eq!(
        std::fs::read(f.root.join(&t.relative_path)).unwrap(),
        before
    );
    let root_permit =
        crate::commands::fs::guard::lock_file(&format!("reverse-review:{}", guard.root_id))
            .unwrap();
    assert!(commit(&f.c, "p", &b.plan_hash, "commit-b", &f.decision(&b)).is_err());
    drop(root_permit);
    assert_eq!(
        commit(&f.c, "p", &b.plan_hash, "commit-b", &f.decision(&b))
            .unwrap()
            .plan
            .state,
        "accepted_candidate"
    );
}
#[test]
fn managed_competitor_between_precheck_and_write_loses_cas_without_overwrite() {
    let f = siblings(false);
    let (v, _) = accept_a(&f);
    let b = prepare_b(&f, &v);
    let mut competed = false;
    let partial = commit_with_writer(
        &f.c,
        "p",
        &b.plan_hash,
        "commit-b",
        &f.decision(&b),
        &mut |c, plan, root, target, update| {
            if update
                .map(|u| !u.added_child_links.is_empty())
                .unwrap_or(false)
            {
                std::fs::write(root.join(&target.relative_path), "competing human version")
                    .unwrap();
                competed = true;
            }
            write_target(c, plan, root, target, update)
        },
    )
    .unwrap();
    assert!(competed);
    assert_eq!(partial.plan.state, "partial");
    let result = reconcile(&f.c, "p", &b.plan_hash).unwrap();
    assert_eq!(result.conflicts.len(), 1);
    let t = b.targets.iter().find(|t| t.local_id == "feature").unwrap();
    let retry = commit(&f.c, "p", &b.plan_hash, "commit-b", &f.decision(&b)).unwrap();
    assert_eq!(retry.plan.state, "partial");
    assert_eq!(retry.conflicts, vec![t.relative_path.clone()]);
    assert_eq!(retry.written, result.written);
    assert_eq!(retry.pending, result.pending);
    assert_eq!(
        std::fs::read_to_string(f.root.join(&t.relative_path)).unwrap(),
        "competing human version"
    );
}
#[test]
fn managed_partial_and_database_restart_reconcile_old_and_new_without_blind_replay() {
    for crash_after_sync in [false, true] {
        let mut f = siblings(true);
        let (v, _) = accept_a(&f);
        let b = prepare_b(&f, &v);
        assert_batch_denominator(&f, &b, 2);
        let d = f.decision(&b);
        let partial = commit_with_writer(
            &f.c,
            "p",
            &b.plan_hash,
            "commit-b",
            &d,
            &mut |c, plan, root, target, update| {
                if update
                    .map(|u| !u.added_child_links.is_empty())
                    .unwrap_or(false)
                {
                    if crash_after_sync {
                        write_target(c, plan, root, target, update)?;
                    }
                    return Err(error("ANALYSIS_PARTIAL_WRITE"));
                }
                write_target(c, plan, root, target, update)
            },
        )
        .unwrap();
        assert_eq!(partial.plan.state, "partial");
        assert!(partial.written.is_empty());
        assert_eq!(partial.pending.len(), 2);
        f.c.execute(
            "UPDATE reverse_review_plan SET state='committing' WHERE planHash=?1",
            [&b.plan_hash],
        )
        .unwrap();
        let db_path = f.root.join(".review.sqlite");
        let previous = std::mem::replace(&mut f.c, Connection::open_in_memory().unwrap());
        previous.close().unwrap();
        f.c = Connection::open(&db_path).unwrap();
        f.c.execute_batch("PRAGMA foreign_keys=ON;").unwrap();
        assert_eq!(recover_interrupted(&f.c).unwrap(), 1);
        assert_eq!(read_plan(&f.c, "p", &b.plan_hash).unwrap().state, "unknown");
        let t = b.targets.iter().find(|t| t.local_id == "feature").unwrap();
        let prior = std::fs::read(f.root.join(&t.relative_path)).unwrap();
        let stamp = std::fs::metadata(f.root.join(&t.relative_path))
            .unwrap()
            .modified()
            .unwrap();
        let story = b.targets.iter().find(|t| t.local_id == "story-b").unwrap();
        assert!(!f.root.join(&story.relative_path).exists());
        let r = reconcile(&f.c, "p", &b.plan_hash).unwrap();
        assert!(r.conflicts.is_empty());
        assert_eq!(r.written.len() + r.pending.len(), 2);
        assert_batch_denominator(&f, &r.plan, 2);
        assert_eq!(std::fs::read(f.root.join(&t.relative_path)).unwrap(), prior);
        assert_eq!(r.written.contains(&t.relative_path), crash_after_sync);
        assert!(!f.root.join(&story.relative_path).exists());
        assert!(!read_revision(&f.c, "p", &v.draft_id, None)
            .unwrap()
            .accepted
            .contains(&"story-b".into()));
        assert!(commit(&f.c, "p", &b.plan_hash, "new-request", &d).is_err());
        let done = commit(&f.c, "p", &b.plan_hash, "commit-b", &d).unwrap();
        assert_eq!(done.plan.state, "accepted_candidate");
        assert_eq!(done.written.len(), 2);
        assert!(done.pending.is_empty() && done.conflicts.is_empty());
        assert_eq!(
            std::fs::read_to_string(f.root.join(&t.relative_path)).unwrap(),
            t.content
        );
        if crash_after_sync {
            assert_eq!(
                std::fs::metadata(f.root.join(&t.relative_path))
                    .unwrap()
                    .modified()
                    .unwrap(),
                stamp
            );
        }
    }
}
#[test]
fn managed_half_write_stays_conflict_and_never_restores_base_over_third_party() {
    let f = siblings(false);
    let (v, _) = accept_a(&f);
    let b = prepare_b(&f, &v);
    let r = commit_with_writer(
        &f.c,
        "p",
        &b.plan_hash,
        "commit-b",
        &f.decision(&b),
        &mut |c, plan, root, target, update| {
            if let Some(u) = update {
                if !u.added_child_links.is_empty() {
                    let guard = crate::commands::fs::guard::RootedPath::new(
                        root.to_str().unwrap(),
                        &target.relative_path,
                        false,
                    )
                    .unwrap();
                    let mut file = guard.exclusive().unwrap();
                    file.write_all(b"simulated interrupted managed bytes")
                        .unwrap();
                    file.sync_all().unwrap();
                    return Err(error("ANALYSIS_PARTIAL_WRITE"));
                }
            }
            write_target(c, plan, root, target, update)
        },
    )
    .unwrap();
    assert_eq!(r.plan.state, "partial");
    assert_eq!(
        reconcile(&f.c, "p", &b.plan_hash).unwrap().conflicts.len(),
        1
    );
    let t = b.targets.iter().find(|t| t.local_id == "feature").unwrap();
    let before = std::fs::read(f.root.join(&t.relative_path)).unwrap();
    let retry = commit(&f.c, "p", &b.plan_hash, "commit-b", &f.decision(&b)).unwrap();
    assert_eq!(retry.plan.state, "partial");
    assert_eq!(retry.conflicts, vec![t.relative_path.clone()]);
    assert_eq!(
        std::fs::read(f.root.join(&t.relative_path)).unwrap(),
        before
    );
}

fn omitted_fixture() -> Fixture {
    let root = std::env::temp_dir().join(format!("nestcraft-f005-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::write(
        root.join("src/order.rs"),
        "pub fn approve(allowed: bool) -> Result<u32, u32> {\n    if !allowed { return Err(403); }\n    Ok(1)\n}\n",
    )
    .unwrap();
    std::fs::write(root.join("src/invalid.ts"), [0xff_u8, 0xfe_u8, 0x00_u8]).unwrap();
    std::fs::write(root.join("src/oversize.ts"), vec![b'x'; 128 * 1024 + 1]).unwrap();
    let c = Connection::open_in_memory().unwrap();
    c.execute_batch(
        "PRAGMA foreign_keys=ON;CREATE TABLE project(id TEXT PRIMARY KEY,type TEXT,rootUri TEXT);",
    )
    .unwrap();
    c.execute(
        "INSERT INTO project VALUES('p','code',?1)",
        [root.to_str().unwrap()],
    )
    .unwrap();
    super::super::ensure_schema(&c).unwrap();
    ensure_schema(&c).unwrap();
    analysis::ensure_schema(&c).unwrap();
    let snapshot = reverse_source::freeze_project(&c, "p").unwrap();
    assert_eq!(snapshot.files().len(), 1);
    assert_eq!(snapshot.omissions().len(), 2);
    let file = &snapshot.files()[0].summary;
    let page = snapshot
        .source_lines(&file.file_id, 1, file.line_count)
        .unwrap();
    let claim = Claim {
        id: "claim-no-omission".into(),
        kind: ClaimKind::Permission,
        text: "未授权审批被拒绝".into(),
        provenance: Provenance::Inferred,
        evidence: vec![EvidenceRef {
            file_id: file.file_id.clone(),
            source_hash: file.source_hash.clone(),
            start_line: 1,
            end_line: file.line_count,
            excerpt_hash: page.excerpt_hash,
        }],
        limitations: vec!["只覆盖已读文件；快照遗漏不能由模型消除".into()],
    };
    let base = |id: &str, kind, parent: Option<&str>| SemanticNode {
        local_id: id.into(),
        kind,
        parent_local_id: parent.map(str::to_string),
        title: id.into(),
        value: "审核审批权限".into(),
        scope: vec!["审批".into()],
        excluded: vec!["未编码的原始意图".into()],
        provenance: Provenance::Inferred,
        claim_ids: vec![claim.id.clone()],
        scenarios: vec![],
    };
    let mut story = base("story", NodeKind::Story, Some("feature"));
    story.scenarios.push(ScenarioCandidate {
        local_id: "scenario".into(),
        title: "无权限".into(),
        given: "allowed=false".into(),
        when: "调用approve".into(),
        then: "返回403".into(),
        branch: ScenarioBranch::Permission,
        claim_ids: vec![claim.id.clone()],
        acceptance: vec![AcceptanceCandidate {
            local_id: "ac".into(),
            text: "禁止继续审批".into(),
            claim_ids: vec![claim.id.clone()],
        }],
    });
    let proposal = SemanticProposal {
        schema_version: 1,
        snapshot_id: snapshot.identity().snapshot_id,
        manifest_hash: snapshot.identity().manifest_hash,
        claims: vec![claim.clone()],
        nodes: vec![
            base("epic", NodeKind::Epic, None),
            base("feature", NodeKind::Feature, Some("epic")),
            story,
        ],
        unknowns: vec!["模型只报告已读文件".into()],
        coverage: ProposalCoverage {
            analyzed_file_ids: vec![file.file_id.clone()],
            omitted: vec![],
        },
    };
    Fixture {
        c,
        root,
        snapshot,
        proposal,
    }
}

#[test]
fn snapshot_omissions_are_authoritative_when_model_reports_none() {
    let f = omitted_fixture();
    let view = f.save();
    assert!(view.proposal.coverage.omitted.is_empty());
    assert_eq!(view.coverage.analyzed_file_ids.len(), 1);
    assert_eq!(view.coverage.omitted.len(), 2);
    assert!(view.coverage.partial);
    assert!(view.coverage.omitted.iter().all(|o| o.file_id.is_none()));
    assert_eq!(
        view.coverage
            .omitted
            .iter()
            .map(|o| (o.relative_path.as_str(), o.reason.as_str()))
            .collect::<Vec<_>>(),
        vec![
            ("src/invalid.ts", "not_utf8_product_source"),
            ("src/oversize.ts", "snapshot_budget_exceeded"),
        ]
    );
}

#[test]
fn host_omissions_survive_revision_lineage_and_model_unknowns_are_additive() {
    let f = omitted_fixture();
    let first = f.save();
    let mut edited = first.proposal.clone();
    edited.nodes[0].title = "审核权限的修订标题".into();
    edited.unknowns.push("模型明确附加的未知".into());
    let second = save_review(
        &f.c,
        &SaveReview {
            project_id: "p".into(),
            draft_id: Some(first.draft_id.clone()),
            expected_revision: first.revision,
            request_id: "review-2".into(),
            proposal: edited,
            selection: vec![],
        },
    )
    .unwrap();
    assert_eq!(second.coverage.omitted.len(), 2);
    assert!(second.coverage.partial);
    assert!(second.proposal.coverage.omitted.is_empty());
    assert_eq!(
        second.proposal.unknowns.last().map(String::as_str),
        Some("模型明确附加的未知")
    );
    let history = read_revision(&f.c, "p", &first.draft_id, Some(first.revision)).unwrap();
    assert_eq!(history.coverage.omitted.len(), 2);
}

#[test]
fn model_omission_is_additive_but_cannot_replace_the_host_denominator() {
    let mut f = omitted_fixture();
    let file_id = f.snapshot.files()[0].summary.file_id.clone();
    f.proposal.coverage.analyzed_file_ids.clear();
    f.proposal.coverage.omitted = vec![OmittedFile {
        file_id: file_id.clone(),
        reason: "model_did_not_analyze_declared_file".into(),
    }];
    let view = f.save();
    assert_eq!(view.proposal.coverage.omitted.len(), 1);
    assert_eq!(view.coverage.omitted.len(), 3);
    assert!(view.coverage.partial);
    assert_eq!(
        view.coverage
            .omitted
            .iter()
            .filter(|o| o.file_id.as_deref() == Some(file_id.as_str()))
            .map(|o| (o.relative_path.as_str(), o.reason.as_str()))
            .collect::<Vec<_>>(),
        vec![("src/order.rs", "model_did_not_analyze_declared_file")]
    );
}

#[test]
fn model_cannot_claim_snapshot_omitted_paths_or_smuggle_host_metadata() {
    let f = omitted_fixture();
    let mut fabricated = f.proposal.clone();
    fabricated
        .coverage
        .analyzed_file_ids
        .push("src/invalid.ts".into());
    assert!(reverse_semantic::validate(&fabricated, &f.snapshot).is_err());

    let mut value = serde_json::to_value(&f.proposal).unwrap();
    value["coverage"]["snapshotOmitted"] = serde_json::json!([{
        "relativePath": "src/invalid.ts",
        "reason": "not_utf8_product_source"
    }]);
    assert!(reverse_semantic::parse_and_validate(
        serde_json::to_vec(&value).unwrap().as_slice(),
        &f.snapshot
    )
    .is_err());

    let mut value = serde_json::to_value(&f.proposal).unwrap();
    value["coverage"]["omitted"] = serde_json::json!([{
        "fileId": f.snapshot.files()[0].summary.file_id.clone(),
        "relativePath": "src/forged.ts",
        "reason": "model-supplied path"
    }]);
    assert!(reverse_semantic::parse_and_validate(
        serde_json::to_vec(&value).unwrap().as_slice(),
        &f.snapshot
    )
    .is_err());

    let mut value = serde_json::to_value(&f.proposal).unwrap();
    value["claims"][0]["evidence"][0]["fileId"] = serde_json::json!("src/invalid.ts");
    assert!(reverse_semantic::parse_and_validate(
        serde_json::to_vec(&value).unwrap().as_slice(),
        &f.snapshot
    )
    .is_err());
}

#[test]
fn complete_source_projection_remains_unpartial() {
    let f = Fixture::new();
    let view = f.save();
    assert!(view.coverage.omitted.is_empty());
    assert!(!view.coverage.partial);
    assert_eq!(view.coverage.analyzed_file_ids.len(), 1);
}

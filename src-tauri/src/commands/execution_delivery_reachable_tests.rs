//! FEAT020/STORY123, CR111-019-C01 regression coverage. No caller-supplied graph.
use super::*;

const SCOPE: &str = "DELIVERY_DEPENDENCY_GRAPH_SCOPE_OR_ENDPOINT_INVALID";
const BUDGET: &str = "DELIVERY_DEPENDENCY_GRAPH_BUDGET";
fn graph() -> Connection {
    let c = Connection::open_in_memory().unwrap();
    c.execute_batch("CREATE TABLE execution_task(id TEXT PRIMARY KEY,projectId TEXT,batchId TEXT,status TEXT);
        CREATE TABLE execution_dependency(projectId TEXT,predecessorTaskId TEXT,successorTaskId TEXT);
        CREATE INDEX dep_in ON execution_dependency(successorTaskId);
        CREATE INDEX dep_out ON execution_dependency(predecessorTaskId);
        INSERT INTO execution_task VALUES('current','p','batch','verifying');").unwrap();
    c
}
fn node(c: &Connection, id: &str, batch: &str) {
    c.execute(
        "INSERT INTO execution_task VALUES(?1,'p',?2,'succeeded')",
        params![id, batch],
    )
    .unwrap();
}
fn edge(c: &Connection, owner: &str, p: &str, s: &str) {
    c.execute(
        "INSERT INTO execution_dependency VALUES(?1,?2,?3)",
        params![owner, p, s],
    )
    .unwrap();
}
fn check(c: &Connection) -> Result<(), String> {
    validate_dependency_graph(c, "p", "current")
}

#[test]
fn unrelated_terminal_and_active_history_does_not_spend_reachable_budget() {
    for status in ["succeeded", "cancelled", "running", "queued"] {
        let c = graph();
        c.execute_batch("BEGIN").unwrap();
        for i in 0..2050 {
            c.execute(
                "INSERT INTO execution_task VALUES(?1,'p','other',?2)",
                params![format!("history-{i}"), status],
            )
            .unwrap();
            // Even unrelated broken rows, including foreign labels and cycles,
            // cannot poison a delivery graph they do not touch.
            edge(
                &c,
                "foreign",
                &format!("history-{i}"),
                &format!("history-{i}"),
            );
        }
        c.execute_batch("COMMIT").unwrap();
        check(&c).unwrap();
        node(&c, "producer", "batch");
        edge(&c, "p", "producer", "current");
        check(&c).unwrap();
    }
}

#[test]
fn associated_foreign_owner_missing_or_foreign_endpoint_and_cross_batch_fail_closed() {
    for (owner, p, s, kind) in [
        ("other", "producer", "current", "owner"),
        ("p", "missing", "current", "missing-predecessor"),
        ("p", "current", "missing", "missing-successor"),
        ("p", "producer", "current", "foreign-predecessor"),
        ("p", "current", "producer", "foreign-successor"),
        ("p", "producer", "current", "cross-batch-in"),
        ("p", "current", "producer", "cross-batch-out"),
        ("other", "current", "producer", "outgoing-owner"),
    ] {
        let c = graph();
        node(&c, "producer", "batch");
        if kind.starts_with("foreign-") {
            c.execute(
                "UPDATE execution_task SET projectId='foreign' WHERE id='producer'",
                [],
            )
            .unwrap();
        }
        if kind.starts_with("cross-batch") {
            c.execute(
                "UPDATE execution_task SET batchId='other' WHERE id='producer'",
                [],
            )
            .unwrap();
        }
        edge(&c, owner, p, s);
        assert_eq!(check(&c).unwrap_err(), SCOPE, "{kind}");
    }
    let c = graph();
    assert_eq!(
        validate_dependency_graph(&c, "p", "missing").unwrap_err(),
        SCOPE
    );
    assert_eq!(
        validate_dependency_graph(&c, "foreign", "current").unwrap_err(),
        SCOPE
    );
    c.execute("UPDATE execution_task SET batchId=NULL", [])
        .unwrap();
    assert_eq!(check(&c).unwrap_err(), SCOPE);
}

#[test]
fn associated_damage_on_ancestor_outgoing_side_is_not_filtered() {
    let c = graph();
    node(&c, "ancestor", "batch");
    edge(&c, "p", "ancestor", "current");
    edge(&c, "foreign", "ancestor", "missing");
    assert_eq!(check(&c).unwrap_err(), SCOPE);
}

#[test]
fn outgoing_valid_consumers_do_not_expand_roots_or_spend_edge_budget() {
    let c = graph();
    c.execute_batch("BEGIN").unwrap();
    for i in 0..8200 {
        node(&c, &format!("consumer-{i}"), "batch");
        edge(&c, "p", "current", &format!("consumer-{i}"));
    }
    c.execute_batch("COMMIT").unwrap();
    check(&c).unwrap();
}

#[test]
fn self_loop_and_multi_node_cycle_keep_cycle_error() {
    let c = graph();
    edge(&c, "p", "current", "current");
    assert_eq!(check(&c).unwrap_err(), "DELIVERY_DEPENDENCY_GRAPH_CYCLE");
    let c = graph();
    node(&c, "a", "batch");
    node(&c, "b", "batch");
    edge(&c, "p", "a", "current");
    edge(&c, "p", "b", "a");
    edge(&c, "p", "current", "b");
    assert_eq!(check(&c).unwrap_err(), "DELIVERY_DEPENDENCY_GRAPH_CYCLE");
    // Keep the cycle code even when the cycle exceeds the depth limit.
    let c = graph();
    let mut last = "current".to_string();
    for i in 0..70 {
        let p = format!("cycle-{i}");
        node(&c, &p, "batch");
        edge(&c, "p", &p, &last);
        last = p;
    }
    edge(&c, "p", "current", &last);
    assert_eq!(check(&c).unwrap_err(), "DELIVERY_DEPENDENCY_GRAPH_CYCLE");
}

#[test]
fn exact_depth_boundary_and_shortcut_still_use_longest_path() {
    for count in [64, 65] {
        let c = graph();
        let mut successor = "current".to_owned();
        for i in 1..count {
            let p = format!("n{i}");
            node(&c, &p, "batch");
            edge(&c, "p", &p, &successor);
            successor = p;
        }
        // A shortcut forces shortest traversal depth to disagree with DAG depth.
        edge(&c, "p", &successor, "current");
        if count == 64 {
            check(&c).unwrap();
        } else {
            assert_eq!(
                check(&c).unwrap_err(),
                "DELIVERY_DEPENDENCY_GRAPH_DEPTH_BUDGET"
            );
        }
    }
}

#[test]
fn exact_node_budget_and_one_over_with_wide_frontier() {
    for count in [2048, 2049] {
        let c = graph();
        c.execute_batch("BEGIN").unwrap();
        for i in 1..count {
            let p = format!("p{i}");
            node(&c, &p, "batch");
            edge(&c, "p", &p, "current");
        }
        c.execute_batch("COMMIT").unwrap();
        if count == 2048 {
            check(&c).unwrap();
        } else {
            assert_eq!(check(&c).unwrap_err(), BUDGET);
        }
    }
}

#[test]
fn exact_edge_budget_and_one_over_do_not_truncate_duplicate_artifact_edges() {
    for count in [8192, 8193] {
        let c = graph();
        node(&c, "p", "batch");
        c.execute_batch("BEGIN").unwrap();
        for _ in 0..count {
            edge(&c, "p", "p", "current");
        }
        c.execute_batch("COMMIT").unwrap();
        if count == 8192 {
            check(&c).unwrap();
        } else {
            assert_eq!(check(&c).unwrap_err(), BUDGET);
        }
    }
}

#[test]
fn missing_database_contract_is_an_error_and_never_an_empty_graph() {
    let c = graph();
    c.execute_batch("DROP TABLE execution_dependency").unwrap();
    assert!(check(&c).unwrap_err().contains("no such table"));
}

#[test]
fn diamond_shared_ancestors_and_duplicate_inputs_are_legal() {
    let c = graph();
    for id in ["a", "b", "source"] {
        node(&c, id, "batch");
    }
    for (p, s) in [
        ("a", "current"),
        ("b", "current"),
        ("source", "a"),
        ("source", "b"),
        ("a", "current"),
    ] {
        edge(&c, "p", p, s);
    }
    check(&c).unwrap();
}

// These use the existing real Git/receipt/authority fixture and strict readiness
// assertions. The shared FEAT020 fixture supplies the original batch structure;
// no production compatibility bypass or softened assertion is used here.
#[test]
fn current_delivery_with_over_2048_unrelated_terminal_and_active_tasks() {
    for status in ["succeeded", "running"] {
        let f = super::tests::fixture();
        super::tests::complete(&f);
        f.conn.execute_batch("BEGIN").unwrap();
        for i in 0..2050 {
            f.conn.execute("INSERT INTO execution_task(id,projectId,storyId,featureId,fencingToken,status,stopPending,batchId)
                VALUES(?1,'p',?2,'FEAT-OTHER',0,?3,0,'other')",params![format!("unrelated-{i}"),format!("STORY-HISTORY-{i}"),status]).unwrap();
        }
        f.conn.execute_batch("COMMIT").unwrap();
        let result = query_task_delivery(&f.conn, "p", "t").unwrap();
        assert!(result.technical_ready, "{status}: {:?}", result.blockers);
    }
}

#[test]
fn legal_other_batch_published_consumers_do_not_invalidate_original_producer() {
    let f = super::publication_integration_tests::fixture();
    let before = resolve_verified_artifact(&f.conn, "p", "t", "report.final", None).unwrap();
    let (store, bound, frozen, _root) =
        super::publication_integration_tests::freeze_real_consumer(&f);
    assert_eq!(frozen.publication.producer_task_id, "t");
    use crate::commands::execution::{
        authority, CreatePackageInput, ObligationInput, PackageStoryInput,
    };
    use crate::commands::execution_artifact_publications as publications;
    let live = crate::commands::projects::compile_feature_manifest(&f.root, "FEAT-001").unwrap();
    // Freeze real consumers in three other batches. Each owns its package and
    // authorization; none creates a live cross-batch edge to the producer.
    for i in 0..3 {
        let batch = format!("other-{i}");
        let task = format!("consumer-history-{i}");
        let package_id = format!("consumer-package-{i}");
        let plan = format!("consumer-plan-{i}");
        let mut package = CreatePackageInput {
            project_id: "p".into(),
            batch_id: Some(batch.clone()),
            feature_id: "FEAT-001".into(),
            work_level: "story".into(),
            source_manifest_hash: live.manifest_hash.clone(),
            package_hash: String::new(),
            stories: vec![],
            obligations: vec![],
        };
        for story in &live.stories {
            let producer = story.node.as_ref().unwrap().entity_id == "STORY-001";
            package.stories.push(PackageStoryInput {
                story_id: story.node.as_ref().unwrap().entity_id.clone(),
                feature_id: "FEAT-001".into(),
                source_hash: story.document_hash.clone().unwrap(),
                disposition: if producer {
                    "deferred".into()
                } else {
                    "execute".into()
                },
                reason_ref: producer.then(|| "published-producer-in-original-batch".into()),
            });
        }
        for o in &live.obligations {
            let producer = o.owner_story_id == "STORY-001";
            package.obligations.push(ObligationInput {
                obligation_id: o.obligation_id.clone(),
                owner_story_id: o.owner_story_id.clone(),
                kind: if o.kind == "scenario" {
                    "rule".into()
                } else {
                    o.kind.clone()
                },
                source_locator: format!("{}#L{}", o.source_uri, o.line),
                source_hash: o.source_hash.clone(),
                applicability: if producer {
                    "notApplicable".into()
                } else {
                    "required".into()
                },
                applicability_basis_ref: producer
                    .then(|| "published-producer-in-original-batch".into()),
                method_ref: Some("manual:observed".into()),
                manifest_item_hash: o.item_hash.clone(),
            });
        }
        let package_hash = authority::package_hash(&package).unwrap();
        f.conn
            .execute(
                "INSERT INTO execution_batch VALUES(?1,'p','legacy-fixture',NULL)",
                [&batch],
            )
            .unwrap();
        f.conn.execute("INSERT INTO execution_task(id,projectId,storyId,featureId,fencingToken,status,stopPending,batchId)
            VALUES(?1,'p','STORY-002','FEAT-001',0,'succeeded',0,?2)",params![task,batch]).unwrap();
        f.conn.execute("INSERT INTO execution_work_package(id,revision,projectId,featureId,state,sourceManifestHash,packageHash,batchId,workLevel)
            VALUES(?1,1,'p','FEAT-001','confirmed',?2,?3,?4,'story')",params![package_id,live.manifest_hash,package_hash,batch]).unwrap();
        f.conn.execute("INSERT INTO execution_work_package_story(projectId,packageId,packageRevision,storyId,featureId,disposition,reasonRef,sourceHash)
            SELECT projectId,?1,packageRevision,storyId,featureId,disposition,reasonRef,sourceHash FROM execution_work_package_story WHERE packageId='w'",[&package_id]).unwrap();
        f.conn.execute("INSERT INTO execution_obligation(projectId,packageId,packageRevision,obligationId,ownerStoryId,kind,applicability,applicabilityBasisRef,methodRef,sourceHash,manifestItemHash,sourceLocator)
            SELECT projectId,?1,packageRevision,obligationId,ownerStoryId,kind,applicability,applicabilityBasisRef,methodRef,sourceHash,manifestItemHash,sourceLocator FROM execution_obligation WHERE packageId='w'",[&package_id]).unwrap();
        f.conn.execute("INSERT INTO execution_obligation_mapping(projectId,packageId,packageRevision,obligationId,taskId,validationItemId,mappingHash)
            SELECT projectId,?1,packageRevision,obligationId,?2,validationItemId,mappingHash FROM execution_obligation_mapping WHERE packageId='w'",params![package_id,task]).unwrap();
        f.conn.execute("UPDATE execution_work_package_story SET disposition='deferred',reasonRef='published-producer-in-original-batch' WHERE packageId=?1 AND storyId='STORY-001'",[&package_id]).unwrap();
        f.conn.execute("UPDATE execution_obligation SET applicability='notApplicable',applicabilityBasisRef='published-producer-in-original-batch' WHERE packageId=?1 AND ownerStoryId='STORY-001'",[&package_id]).unwrap();
        f.conn.execute("INSERT INTO execution_plan(id,projectId,taskId,planHash,requirementHash,acHash,designHash,capabilityManifestHash,phase,hashRuleVersion,createdAt)
            SELECT ?1,projectId,?2,?1,requirementHash,acHash,designHash,capabilityManifestHash,phase,hashRuleVersion,createdAt FROM execution_plan WHERE taskId='consumer'",params![plan,task]).unwrap();
        f.conn.execute("INSERT INTO execution_plan_authorization(projectId,planHash,revokedAt,expiresAt,actorRef,source,scope,id,createdAt)
            VALUES('p',?1,NULL,NULL,'user','trusted-test','task',?1,1)",[&plan]).unwrap();
        f.conn.execute("INSERT INTO execution_published_input_selection VALUES('p',?1,'STORY-002','STORY-001','report.final',?2)",params![batch,serde_json::to_string(&frozen.selection).unwrap()]).unwrap();
        authority::validate_package(&f.conn, "p", &package_id, 1).unwrap();
        let context = publications::host_consumer_context(&f.conn, &bound, &task, &plan).unwrap();
        let auth =
            publications::host::consumer_authorization(&f.conn, &bound, &task, &plan).unwrap();
        let input = publications::freeze_published_consumption(
            &f.conn,
            &store,
            &bound,
            &context,
            &frozen.selection,
            &auth,
        )
        .unwrap();
        let valid = publications::validate_published_consumption(
            &f.conn,
            &store,
            &bound,
            &task,
            &plan,
            &input.frozen_input_hash,
        )
        .unwrap();
        assert!(valid.valid, "{valid:?}");
    }
    assert_eq!(
        f.conn
            .query_row(
                "SELECT count(*) FROM execution_published_artifact_consumption",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        4
    );
    assert_eq!(
        resolve_verified_artifact(&f.conn, "p", "t", "report.final", Some(&before.revision_id))
            .unwrap(),
        before
    );
    let result = query_task_delivery(&f.conn, "p", "t").unwrap();
    assert!(result.technical_ready, "{:?}", result.blockers);
}

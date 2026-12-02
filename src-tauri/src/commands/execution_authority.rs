//! CR107: independent disk authority for formal work packages.
use super::{CreatePackageInput, ObligationInput, PackageStoryInput};
use crate::commands::projects::{self, RequirementFeatureManifest};
use rusqlite::{Connection, OptionalExtension};
use std::{collections::BTreeMap, path::PathBuf};

pub fn project_root(conn: &Connection, project: &str) -> Result<PathBuf, String> {
    let (kind, uri): (String, String) = conn
        .query_row(
            "SELECT type,rootUri FROM project WHERE id=?1",
            [project],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or("PROJECT_NOT_FOUND")?;
    if kind != "code" {
        return Err("PROJECT_NOT_CODE：受管编码只接受代码项目".into());
    }
    let root = if uri.starts_with("file:") {
        tauri::Url::parse(&uri)
            .map_err(|e| e.to_string())?
            .to_file_path()
            .map_err(|_| "PROJECT_ROOT_INVALID")?
    } else {
        PathBuf::from(uri)
    };
    let root = std::fs::canonicalize(root).map_err(|e| format!("PROJECT_ROOT_UNAVAILABLE：{e}"))?;
    if !root.is_dir() {
        return Err("PROJECT_ROOT_NOT_DIRECTORY".into());
    }
    Ok(root)
}

/// Host callers can calculate the immutable package fingerprint before creating it.
/// Order is immaterial; all source, disposition, method and applicability fields are bound.
pub fn package_hash(input: &CreatePackageInput) -> Result<String, String> {
    let mut canonical = input.clone();
    canonical.package_hash.clear();
    canonical
        .stories
        .sort_by(|a, b| a.story_id.cmp(&b.story_id));
    canonical
        .obligations
        .sort_by(|a, b| a.obligation_id.cmp(&b.obligation_id));
    Ok(projects::document_hash(
        &serde_json::to_string(&canonical).map_err(|e| e.to_string())?,
    ))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PackageManifestCheck {
    Create,
    Persisted,
}

fn check_manifest(
    input: &CreatePackageInput,
    manifest: &RequirementFeatureManifest,
    check: PackageManifestCheck,
) -> Result<(), String> {
    if !manifest.complete || !manifest.ready {
        return Err(format!(
            "SOURCE_MANIFEST_NOT_READY：{}",
            manifest.blocking_issues.join("；")
        ));
    }
    if manifest.feature_id != input.feature_id
        || manifest.manifest_hash != input.source_manifest_hash
    {
        return Err("SOURCE_MANIFEST_CHANGED：完整权威清单版本不一致".into());
    }
    if !matches!(
        input.work_level.as_str(),
        "story" | "feature" | "epic" | "allEligible"
    ) {
        return Err("WORK_LEVEL_INVALID".into());
    }
    let mut stories = BTreeMap::new();
    for story in &input.stories {
        if stories.insert(story.story_id.as_str(), story).is_some() {
            return Err("STORY_DUPLICATE".into());
        }
        if story.feature_id != input.feature_id {
            return Err("FEATURE_SCOPE_MISMATCH".into());
        }
        if !matches!(
            story.disposition.as_str(),
            "execute" | "deferred" | "cancelled" | "notReady"
        ) {
            return Err("STORY_DISPOSITION_INVALID".into());
        }
        if story.disposition != "execute"
            && story
                .reason_ref
                .as_deref()
                .is_none_or(|s| s.trim().is_empty())
        {
            return Err("STORY_DISPOSITION_REQUIRES_REASON".into());
        }
    }
    if stories.len() != manifest.stories.len() {
        return Err("STORY_DENOMINATOR_MISMATCH：必须逐项处置完整特性Story".into());
    }
    for source in &manifest.stories {
        let node = source.node.as_ref().ok_or("STORY_SOURCE_INVALID")?;
        let story = stories
            .get(node.entity_id.as_str())
            .ok_or("STORY_OMITTED")?;
        if Some(story.source_hash.as_str()) != source.document_hash.as_deref() {
            return Err("STORY_SOURCE_CHANGED".into());
        }
        if check == PackageManifestCheck::Create
            && story.disposition == "execute"
            && !matches!(node.status.as_deref(), Some("已就绪" | "ready"))
        {
            return Err(format!(
                "STORY_NOT_READY：{} · {}",
                node.entity_id,
                node.status.as_deref().unwrap_or("未登记状态")
            ));
        }
    }
    if !stories.values().any(|s| s.disposition == "execute") {
        return Err("NO_EXECUTABLE_STORY".into());
    }
    let mut obligations = BTreeMap::new();
    for item in &input.obligations {
        if obligations
            .insert(item.obligation_id.as_str(), item)
            .is_some()
        {
            return Err("OBLIGATION_DUPLICATE".into());
        }
    }
    if obligations.len() != manifest.obligations.len() {
        return Err("OBLIGATION_DENOMINATOR_MISMATCH：漏项或额外义务".into());
    }
    for expected in &manifest.obligations {
        let actual = obligations
            .get(expected.obligation_id.as_str())
            .ok_or("OBLIGATION_OMITTED")?;
        let kind = if expected.kind == "scenario" {
            "rule"
        } else {
            expected.kind.as_str()
        };
        let locator = format!("{}#L{}", expected.source_uri, expected.line);
        if actual.owner_story_id != expected.owner_story_id
            || actual.kind != kind
            || actual.source_hash != expected.source_hash
            || actual.manifest_item_hash != expected.item_hash
            || (actual.source_locator != locator && actual.source_locator != expected.source_uri)
        {
            return Err(format!(
                "OBLIGATION_SOURCE_MISMATCH：{}",
                expected.obligation_id
            ));
        }
        let owner = stories
            .get(expected.owner_story_id.as_str())
            .ok_or("OBLIGATION_OWNER_MISSING")?;
        if owner.disposition == "execute" {
            if actual.applicability != "required" {
                return Err(format!(
                    "REQUIRED_OBLIGATION_DOWNGRADED：{}",
                    expected.obligation_id
                ));
            }
        } else if actual.applicability != "notApplicable"
            || actual.applicability_basis_ref != owner.reason_ref
        {
            return Err("DEFERRED_OBLIGATION_REQUIRES_DISPOSITION_REASON".into());
        }
    }
    if input.package_hash != package_hash(input)? {
        return Err("PACKAGE_HASH_MISMATCH：工作包内容与指纹不一致".into());
    }
    Ok(())
}

pub fn validate_input(
    conn: &Connection,
    input: &CreatePackageInput,
) -> Result<RequirementFeatureManifest, String> {
    validate_input_with_mode(conn, input, PackageManifestCheck::Create)
}

fn validate_persisted_input(
    conn: &Connection,
    input: &CreatePackageInput,
) -> Result<RequirementFeatureManifest, String> {
    validate_input_with_mode(conn, input, PackageManifestCheck::Persisted)
}

fn validate_input_with_mode(
    conn: &Connection,
    input: &CreatePackageInput,
    check: PackageManifestCheck,
) -> Result<RequirementFeatureManifest, String> {
    let root = project_root(conn, &input.project_id)?;
    let manifest = projects::compile_feature_manifest(&root, &input.feature_id)?;
    check_manifest(input, &manifest, check)?;
    if let Some(batch) = &input.batch_id {
        let (project,): (String,) = conn
            .query_row(
                "SELECT projectId FROM execution_batch WHERE id=?1",
                [batch],
                |r| Ok((r.get(0)?,)),
            )
            .map_err(|_| "BATCH_NOT_FOUND")?;
        if project != input.project_id {
            return Err("BATCH_PROJECT_MISMATCH".into());
        }
        for story in input.stories.iter().filter(|s| s.disposition == "execute") {
            let feature: Option<String> = conn.query_row("SELECT featureId FROM execution_task WHERE projectId=?1 AND batchId=?2 AND storyId=?3",
                rusqlite::params![input.project_id,batch,story.story_id],|r|r.get(0)).map_err(|_|"EXECUTABLE_STORY_HAS_NO_TASK")?;
            if feature.as_deref() != Some(input.feature_id.as_str()) {
                return Err("TASK_FEATURE_MISMATCH".into());
            }
        }
    }
    // The source may have changed while the compiler was reading it. Never send a mixed snapshot.
    for source in &manifest.frozen_sources {
        let text =
            std::fs::read_to_string(&source.source_uri).map_err(|_| "FROZEN_SOURCE_UNREADABLE")?;
        if projects::document_hash(&text) != source.source_hash {
            return Err("SOURCE_CHANGED_DURING_VALIDATION".into());
        }
    }
    Ok(manifest)
}

pub fn validate_package(
    conn: &Connection,
    project: &str,
    package: &str,
    revision: i64,
) -> Result<RequirementFeatureManifest, String> {
    let (batch,feature,level,source,hash,state):(Option<String>,String,String,String,String,String)=conn.query_row(
        "SELECT batchId,featureId,workLevel,sourceManifestHash,packageHash,state FROM execution_work_package WHERE projectId=?1 AND id=?2 AND revision=?3",
        rusqlite::params![project,package,revision],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).map_err(|_|"PACKAGE_NOT_FOUND")?;
    if !matches!(state.as_str(), "prepared" | "confirmed") {
        return Err("PACKAGE_INVALIDATED".into());
    }
    let stories = {
        let mut stmt=conn.prepare("SELECT storyId,featureId,sourceHash,disposition,reasonRef FROM execution_work_package_story WHERE projectId=?1 AND packageId=?2 AND packageRevision=?3").map_err(|e|e.to_string())?;
        let rows = stmt
            .query_map(rusqlite::params![project, package, revision], |r| {
                Ok(PackageStoryInput {
                    story_id: r.get(0)?,
                    feature_id: r.get(1)?,
                    source_hash: r.get(2)?,
                    disposition: r.get(3)?,
                    reason_ref: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    let obligations = {
        let mut stmt=conn.prepare("SELECT obligationId,ownerStoryId,kind,sourceLocator,sourceHash,applicability,applicabilityBasisRef,methodRef,manifestItemHash FROM execution_obligation WHERE projectId=?1 AND packageId=?2 AND packageRevision=?3").map_err(|e|e.to_string())?;
        let rows = stmt
            .query_map(rusqlite::params![project, package, revision], |r| {
                Ok(ObligationInput {
                    obligation_id: r.get(0)?,
                    owner_story_id: r.get(1)?,
                    kind: r.get(2)?,
                    source_locator: r.get(3)?,
                    source_hash: r.get(4)?,
                    applicability: r.get(5)?,
                    applicability_basis_ref: r.get(6)?,
                    method_ref: r.get(7)?,
                    manifest_item_hash: r.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?
    };
    let mut input = CreatePackageInput {
        project_id: project.into(),
        batch_id: batch,
        feature_id: feature,
        work_level: level,
        source_manifest_hash: source,
        package_hash: hash,
        stories,
        obligations,
    };
    if let Some((selection_hash, content_hash)) =
        super::published_input_ledger::package_binding(conn, project, package, revision)?
    {
        let expected =
            super::dispatch_preparation::bound_package_hash(&content_hash, &selection_hash)?;
        if expected != input.package_hash {
            return Err("PACKAGE_PUBLISHED_INPUT_BINDING_MISMATCH".into());
        }
        input.package_hash = content_hash;
    }
    let manifest = validate_persisted_input(conn, &input)?;
    super::dispatch_preparation::validate_managed_mappings(conn, &input, package, revision)?;
    Ok(manifest)
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    pub(crate) fn fixture() -> (Connection, PathBuf, CreatePackageInput) {
        let root =
            std::env::temp_dir().join(format!("nestcraft-authority-{}", uuid::Uuid::new_v4()));
        for dir in [
            "docs/Plan/Epic",
            "docs/Plan/Feature",
            "docs/Plan/Story",
            "docs/LLD",
        ] {
            std::fs::create_dir_all(root.join(dir)).unwrap();
        }
        std::fs::write(root.join("AGENTS.md"), "# Fixture rules").unwrap();
        std::fs::write(
            root.join("docs/Plan/Epic/EPIC-001-test.md"),
            "---\nid: EPIC-001\ntype: epic\n---\n# Epic\n",
        )
        .unwrap();
        std::fs::write(
            root.join("docs/Plan/Feature/FEAT-001-test.md"),
            "---\nid: FEAT-001\ntype: feature\nparent: EPIC-001\n---\n# Feature\n",
        )
        .unwrap();
        std::fs::write(root.join("docs/LLD/fixture.md"), "# frozen design").unwrap();
        let scenario = serde_json::json!({"id":"SC-STORY-001-01","title":"Normal","kind":"normal","given":"有效项目","when":"查询","then":"读到全源","acceptanceCriteria":["AC-STORY-001-01"],"design":{"ui":{"refs":[],"notApplicable":"无UI"},"lld":{"refs":["docs/LLD/fixture.md"],"notApplicable":null},"db":{"refs":[],"notApplicable":"无迁移"}},"implementationRefs":[],"verification":{"method":"fixture","status":"not-run","evidenceRefs":[]},"provenance":"explicit"});
        std::fs::write(root.join("docs/Plan/Story/STORY-001-test.md"),format!("---\nid: STORY-001\ntype: story\nparent: FEAT-001\nstatus: 已就绪\n---\n# Story\nAC-STORY-001-01：可观察结果\n```requirement-scenarios\n[{scenario}]\n```\n")).unwrap();
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE project(id TEXT PRIMARY KEY,type TEXT,rootUri TEXT);")
            .unwrap();
        conn.execute(
            "INSERT INTO project VALUES('p','code',?1)",
            [root.to_string_lossy().as_ref()],
        )
        .unwrap();
        super::super::ensure_schema(&conn).unwrap();
        let manifest = projects::compile_feature_manifest(&root, "FEAT-001").unwrap();
        assert!(manifest.ready, "{:?}", manifest.blocking_issues);
        let input = package_input(&manifest, &[]);
        (conn, root, input)
    }

    fn package_input(
        manifest: &RequirementFeatureManifest,
        decisions: &[(&str, &str, Option<&str>)],
    ) -> CreatePackageInput {
        let stories: Vec<_> = manifest
            .stories
            .iter()
            .map(|source| {
                let node = source.node.as_ref().unwrap();
                let (disposition, reason) = decisions
                    .iter()
                    .copied()
                    .find(|entry| entry.0 == node.entity_id.as_str())
                    .map(|entry| (entry.1, entry.2))
                    .unwrap_or(("execute", None));
                PackageStoryInput {
                    story_id: node.entity_id.clone(),
                    feature_id: "FEAT-001".into(),
                    source_hash: source.document_hash.clone().unwrap(),
                    disposition: disposition.into(),
                    reason_ref: reason.map(str::to_string),
                }
            })
            .collect();
        let mut input = CreatePackageInput {
            project_id: "p".into(),
            batch_id: None,
            feature_id: "FEAT-001".into(),
            work_level: "story".into(),
            source_manifest_hash: manifest.manifest_hash.clone(),
            package_hash: String::new(),
            stories: stories.clone(),
            obligations: manifest
                .obligations
                .iter()
                .map(|item| {
                    let owner = stories
                        .iter()
                        .find(|story| story.story_id == item.owner_story_id)
                        .expect("manifest obligation owner");
                    let required = owner.disposition == "execute";
                    ObligationInput {
                        obligation_id: item.obligation_id.clone(),
                        owner_story_id: item.owner_story_id.clone(),
                        kind: if item.kind == "scenario" {
                            "rule".into()
                        } else {
                            item.kind.clone()
                        },
                        source_locator: format!("{}#L{}", item.source_uri, item.line),
                        source_hash: item.source_hash.clone(),
                        applicability: if required {
                            "required"
                        } else {
                            "notApplicable"
                        }
                        .into(),
                        applicability_basis_ref: if required {
                            None
                        } else {
                            owner.reason_ref.clone()
                        },
                        method_ref: Some("fixture-test-v1".into()),
                        manifest_item_hash: item.item_hash.clone(),
                    }
                })
                .collect(),
        };
        input.package_hash = package_hash(&input).unwrap();
        input
    }

    fn add_second_story(root: &std::path::Path) -> PathBuf {
        let first =
            std::fs::read_to_string(root.join("docs/Plan/Story/STORY-001-test.md")).unwrap();
        let path = root.join("docs/Plan/Story/STORY-002-test.md");
        std::fs::write(&path, first.replace("STORY-001", "STORY-002")).unwrap();
        path
    }

    #[test]
    fn cr107_authority_independent_denominator_and_hash_reject_omission_or_downgrade() {
        let (conn, root, input) = fixture();
        assert!(validate_input(&conn, &input).is_ok());
        let mut bad = input.clone();
        bad.obligations.pop();
        bad.package_hash = package_hash(&bad).unwrap();
        assert!(validate_input(&conn, &bad)
            .unwrap_err()
            .contains("DENOMINATOR"));
        let mut bad = input.clone();
        bad.obligations[0].applicability = "optional".into();
        bad.package_hash = package_hash(&bad).unwrap();
        assert!(validate_input(&conn, &bad)
            .unwrap_err()
            .contains("DOWNGRADED"));
        let mut bad = input.clone();
        bad.obligations[0].method_ref = Some("changed".into());
        assert!(validate_input(&conn, &bad)
            .unwrap_err()
            .contains("PACKAGE_HASH"));
        let mut bad = input.clone();
        bad.stories[0].feature_id = "FEAT-999".into();
        bad.package_hash = package_hash(&bad).unwrap();
        assert!(validate_input(&conn, &bad).unwrap_err().contains("SCOPE"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn cr111_execute_creation_requires_ready_but_skip_review_needs_only_reason() {
        let (conn, root, _) = fixture();
        let second = add_second_story(&root);

        let manifest = projects::compile_feature_manifest(&root, "FEAT-001").unwrap();
        assert!(
            validate_input(&conn, &package_input(&manifest, &[])).is_ok(),
            "两条已就绪 execute Story 应通过"
        );

        let second_ready = std::fs::read_to_string(&second).unwrap();
        std::fs::write(
            &second,
            second_ready.replace("status: 已就绪", "status: 待确认"),
        )
        .unwrap();
        let manifest = projects::compile_feature_manifest(&root, "FEAT-001").unwrap();
        assert!(validate_input(&conn, &package_input(&manifest, &[]))
            .unwrap_err()
            .contains("STORY_NOT_READY"));

        for disposition in ["deferred", "cancelled", "notReady"] {
            let skipped = package_input(
                &manifest,
                &[("STORY-002", disposition, Some("用户确认跳过本轮范围"))],
            );
            assert!(
                validate_input(&conn, &skipped).is_ok(),
                "{disposition} 有理由时不应要求 Story ready"
            );
        }

        let missing_reason = package_input(&manifest, &[("STORY-002", "deferred", None)]);
        assert!(validate_input(&conn, &missing_reason)
            .unwrap_err()
            .contains("STORY_DISPOSITION_REQUIRES_REASON"));

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn cr111_confirmed_running_package_revalidation_does_not_reapply_creation_status() {
        let (conn, root, _) = fixture();
        let first = root.join("docs/Plan/Story/STORY-001-test.md");
        let second = add_second_story(&root);
        let first_ready = std::fs::read_to_string(&first).unwrap();
        std::fs::write(
            &first,
            first_ready.replace("status: 已就绪", "status: 开发中"),
        )
        .unwrap();
        let second_ready = std::fs::read_to_string(&second).unwrap();
        std::fs::write(
            &second,
            second_ready.replace("status: 已就绪", "status: 验证中"),
        )
        .unwrap();
        let manifest = projects::compile_feature_manifest(&root, "FEAT-001").unwrap();
        let input = package_input(&manifest, &[]);
        assert!(validate_input(&conn, &input)
            .unwrap_err()
            .contains("STORY_NOT_READY"));

        let package = super::super::create_package(&conn, &input).unwrap();
        conn.execute(
            "UPDATE execution_work_package SET state='confirmed' WHERE projectId='p' AND id=?1 AND revision=?2",
            rusqlite::params![package.id, package.revision],
        )
        .unwrap();
        let revalidated = validate_package(&conn, "p", &package.id, package.revision).unwrap();
        assert_eq!(revalidated.manifest_hash, manifest.manifest_hash);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn cr107_authority_persisted_package_rechecks_design_and_does_not_trust_old_hash() {
        let (conn, root, input) = fixture();
        let package = super::super::create_package(&conn, &input).unwrap();
        assert!(validate_package(&conn, "p", &package.id, package.revision).is_ok());
        std::fs::write(root.join("docs/LLD/fixture.md"), "# changed design").unwrap();
        assert!(validate_package(&conn, "p", &package.id, package.revision)
            .unwrap_err()
            .contains("SOURCE_MANIFEST_CHANGED"));
        assert!(
            validate_package(&conn, "other", &package.id, package.revision)
                .unwrap_err()
                .contains("NOT_FOUND")
        );
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn cr107_authority_missing_scenario_and_unknown_ownership_never_ready() {
        let (conn, root, input) = fixture();
        std::fs::write(
            root.join("docs/Plan/Story/STORY-002-unknown.md"),
            "# STORY-002 missing parent",
        )
        .unwrap();
        assert!(validate_input(&conn, &input)
            .unwrap_err()
            .contains("NOT_READY"));
        std::fs::remove_dir_all(root).unwrap();
    }
}

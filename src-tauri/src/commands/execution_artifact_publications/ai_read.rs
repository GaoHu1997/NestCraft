//! FEAT020 read-only ToolContext adapter. No worker/task capability or path escapes.
//! Context is supplied by the trusted tool host, never deserialized from tool args.
use super::*;
use crate::commands::ai_tools::ToolContext;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;

const DENIED: &str = "PUBLICATION_NOT_FOUND_OR_NOT_AUTHORIZED";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ListRequest {
    pub producer_story_id: Option<String>,
    pub artifact_key: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<usize>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DetailRequest {
    pub publication_id: String,
    pub expected_publication_hash: String,
    pub cursor: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ReadRequest {
    pub publication_id: String,
    pub expected_publication_hash: String,
    pub expected_revision: String,
    pub file_id: String,
    pub offset: u64,
    pub length: Option<u64>,
}

#[derive(Clone, Copy)]
pub(super) enum Action {
    List,
    Detail,
    Read,
}
impl Action {
    fn registry(self) -> &'static str {
        match self {
            Self::List => "workbench.artifact_publication_list",
            Self::Detail => "workbench.artifact_publication_detail",
            Self::Read => "workbench.artifact_publication_read",
        }
    }
}

// The repository has no separate publication/session grant table. Current read
// authority is a real session bound to this code project + its current read mode
// and capability switch. Group/schema visibility stays in FEAT023's real router.
// Absent capability rows follow the existing built-in enabled default; DB errors
// do NOT default to enabled. Unknown modes and missing/rebound sessions fail shut.
pub(super) fn authorize(
    c: &Connection,
    ctx: &ToolContext,
    action: Action,
) -> PubResult<BoundProject> {
    let project = ctx
        .project_id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .ok_or(DENIED)?;
    let session = ctx
        .session_id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .ok_or(DENIED)?;
    let mode: Option<String> = c.query_row(
        "SELECT s.permissionMode FROM session s JOIN project p ON p.id=s.projectId WHERE s.id=?1 AND s.projectId=?2 AND p.type='code'",
        params![session,project], |r| r.get(0),
    ).map_err(|_| DENIED)?;
    if !matches!(
        mode.as_deref(),
        None | Some("default" | "readonly" | "plan" | "limited" | "agent" | "auto" | "full")
    ) {
        return Err(DENIED.into());
    }
    let enabled: Option<i64> = c
        .query_row(
            "SELECT enabled FROM capability WHERE kind='tool' AND name=?1",
            [action.registry()],
            |r| r.get(0),
        )
        .optional()
        .map_err(|_| DENIED)?;
    if enabled.is_some_and(|v| v != 1) {
        return Err(DENIED.into());
    }
    let b = BoundProject {
        project_id: project.into(),
        window_instance: None,
    };
    super::service::bound(c, &b)?;
    Ok(b)
}

fn checked<T>(
    c: &Connection,
    ctx: &ToolContext,
    action: Action,
    f: impl FnOnce(&BoundProject) -> PubResult<T>,
) -> PubResult<T> {
    if ctx.execution_feature_id.is_some() {
        return Err(DENIED.into());
    }
    let b = authorize(c, ctx, action)?;
    let value = f(&b);
    // Recheck after archive verification / byte I/O. Never return bytes after a
    // session rebind, deletion, project removal, or capability revocation.
    authorize(c, ctx, action)?;
    value
}

pub(super) fn open_store(ctx: &ToolContext) -> PubResult<Option<PublicationStore>> {
    // The platform/stdio host supplies the data directory for this very DB.
    // A subprocess must not resolve a fresh storage preference independently.
    if !ctx.data_dir.is_absolute() {
        return Err("PUBLICATION_STORE_INVALID".into());
    }
    super::host::optional_store_at(&ctx.data_dir.join("execution-artifacts"))
}

fn reject_stale_revocation(
    c: &Connection,
    project: &str,
    publication_id: &str,
    status: PublicationStatus,
) -> PubResult<()> {
    let revoked:bool=c.query_row(
        "SELECT EXISTS(SELECT 1 FROM execution_artifact_publication_event WHERE projectId=?1 AND publicationId=?2 AND type='revoked')",
        params![project,publication_id],|r|r.get(0),
    ).map_err(|_|DENIED)?;
    if revoked && status != PublicationStatus::Revoked {
        return Err("PUBLICATION_REVOKED".into());
    }
    Ok(())
}

pub(crate) fn list(
    c: &Connection,
    ctx: &ToolContext,
    i: &ListRequest,
) -> PubResult<PublicationPage> {
    checked(c, ctx, Action::List, |b| {
        let s = open_store(ctx)?;
        let page = list_artifact_publications(
            c,
            s.as_ref(),
            b,
            &PublicationFilter {
                producer_story_id: i.producer_story_id.clone(),
                artifact_key: i.artifact_key.clone(),
                cursor: i.cursor.clone(),
                limit: i.limit,
            },
        )?;
        for item in &page.items {
            reject_stale_revocation(c, &b.project_id, &item.publication_id, item.status)?;
        }
        Ok(page)
    })
}
pub(crate) fn detail(
    c: &Connection,
    ctx: &ToolContext,
    i: &DetailRequest,
) -> PubResult<PublicationDetail> {
    checked(c, ctx, Action::Detail, |b| {
        let s = open_store(ctx)?;
        let detail = publication_detail(
            c,
            s.as_ref(),
            b,
            &i.publication_id,
            &i.expected_publication_hash,
            i.cursor.as_deref(),
        )?;
        if detail.read_allowed {
            reject_stale_revocation(c, &b.project_id, &i.publication_id, detail.summary.status)?;
        }
        Ok(detail)
    })
}
pub(crate) fn read(c: &Connection, ctx: &ToolContext, i: &ReadRequest) -> PubResult<VerifiedChunk> {
    checked(c, ctx, Action::Read, |b| {
        let s = open_store(ctx)?;
        super::service::read_published_artifact_with_optional_store(
            c,
            s.as_ref(),
            b,
            &i.publication_id,
            &i.expected_publication_hash,
            &i.expected_revision,
            &i.file_id,
            i.offset,
            i.length.unwrap_or(256 * 1024),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn fixture() -> (Connection, ToolContext) {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE project(id TEXT PRIMARY KEY,type TEXT);INSERT INTO project VALUES('p','code'),('other','code');CREATE TABLE session(id TEXT PRIMARY KEY,projectId TEXT,permissionMode TEXT);INSERT INTO session VALUES('s','p','readonly');CREATE TABLE capability(kind TEXT,name TEXT,enabled INTEGER);").unwrap();
        ensure_schema(&c).unwrap();
        (
            c,
            ToolContext {
                project_id: Some("p".into()),
                session_id: Some("s".into()),
                execution_feature_id: None,
                data_dir: std::env::temp_dir(),
            },
        )
    }
    #[test]
    fn strict_dtos_reject_forged_authority_and_wrong_ranges() {
        for key in [
            "projectId",
            "sessionId",
            "actorRef",
            "approved",
            "taskId",
            "root",
            "decision",
        ] {
            let mut list = json!({});
            list[key] = json!("forged");
            assert!(serde_json::from_value::<ListRequest>(list).is_err());
            let mut detail = json!({"publicationId":"p","expectedPublicationHash":"h"});
            detail[key] = json!(true);
            assert!(serde_json::from_value::<DetailRequest>(detail).is_err());
            let mut read = json!({"publicationId":"p","expectedPublicationHash":"h","expectedRevision":"r","fileId":"f","offset":0});
            read[key] = json!(true);
            assert!(serde_json::from_value::<ReadRequest>(read).is_err());
        }
        for offset in [json!(-1), json!(0.5), json!("0")] {
            assert!(serde_json::from_value::<ReadRequest>(json!({"publicationId":"p","expectedPublicationHash":"h","expectedRevision":"r","fileId":"f","offset":offset})).is_err());
        }
    }
    #[test]
    fn real_session_project_and_modes_are_rechecked_each_call() {
        let (c, mut ctx) = fixture();
        for mode in [
            "readonly", "plan", "default", "limited", "agent", "auto", "full",
        ] {
            c.execute("UPDATE session SET permissionMode=?1", [mode])
                .unwrap();
            assert!(authorize(&c, &ctx, Action::Read).is_ok());
        }
        c.execute("UPDATE session SET permissionMode='unknown-mode'", [])
            .unwrap();
        assert!(authorize(&c, &ctx, Action::Read).is_err());
        c.execute(
            "UPDATE session SET permissionMode='readonly',projectId='other'",
            [],
        )
        .unwrap();
        assert!(authorize(&c, &ctx, Action::List).is_err());
        c.execute("UPDATE session SET projectId='p'", []).unwrap();
        ctx.session_id = None;
        assert!(authorize(&c, &ctx, Action::List).is_err());
        ctx.session_id = Some("missing".into());
        assert!(authorize(&c, &ctx, Action::Detail).is_err());
        ctx.session_id = Some("s".into());
        ctx.project_id = Some("other".into());
        assert!(authorize(&c, &ctx, Action::Read).is_err());
        ctx.project_id = Some("p".into());
        c.execute("UPDATE project SET type='work' WHERE id='p'", [])
            .unwrap();
        assert!(authorize(&c, &ctx, Action::List).is_err());
    }
    #[test]
    fn each_switch_revokes_only_its_read_operation_and_schema_errors_fail_closed() {
        let (c, ctx) = fixture();
        for action in [Action::List, Action::Detail, Action::Read] {
            c.execute(
                "INSERT INTO capability VALUES('tool',?1,0)",
                [action.registry()],
            )
            .unwrap();
            assert!(authorize(&c, &ctx, action).is_err());
            c.execute(
                "UPDATE capability SET enabled=1 WHERE name=?1",
                [action.registry()],
            )
            .unwrap();
            assert!(authorize(&c, &ctx, action).is_ok());
        }
        c.execute("DROP TABLE capability", []).unwrap();
        assert!(authorize(&c, &ctx, Action::Read).is_err());
    }
    #[test]
    fn return_gate_rejects_revocation_or_rebinding_during_io() {
        let (c, ctx) = fixture();
        let result = checked(&c, &ctx, Action::Read, |_| {
            c.execute(
                "INSERT INTO capability VALUES('tool',?1,0)",
                [Action::Read.registry()],
            )
            .unwrap();
            Ok("bytes must not escape")
        });
        assert_eq!(result.unwrap_err(), DENIED);
        let result = checked(&c, &ctx, Action::List, |_| {
            c.execute("UPDATE session SET projectId='other'", [])
                .unwrap();
            Ok(())
        });
        assert!(result.is_err());
    }
    #[test]
    fn list_and_detail_status_cannot_return_stale_active_publication_after_revoke() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE execution_artifact_publication_event(projectId TEXT,publicationId TEXT,type TEXT);").unwrap();
        c.execute(
            "INSERT INTO execution_artifact_publication_event VALUES('p','pub','revoked')",
            [],
        )
        .unwrap();
        assert_eq!(
            reject_stale_revocation(&c, "p", "pub", PublicationStatus::Current).unwrap_err(),
            "PUBLICATION_REVOKED"
        );
        assert!(reject_stale_revocation(&c, "p", "pub", PublicationStatus::Revoked).is_ok());
        assert!(reject_stale_revocation(&c, "p", "other", PublicationStatus::Current).is_ok());
    }
    #[test]
    fn empty_store_lists_empty_and_unauthorized_requests_reveal_nothing() {
        let (c, mut ctx) = fixture();
        ctx.data_dir =
            std::env::temp_dir().join(crate::models::new_id("publication-empty-ai-store"));
        let page = list(&c, &ctx, &serde_json::from_value(json!({})).unwrap()).unwrap();
        assert!(page.items.is_empty());
        assert!(!ctx.data_dir.exists());
        assert_eq!(
            c.query_row(
                "SELECT count(*) FROM execution_artifact_publication_operation",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        c.execute("DELETE FROM session", []).unwrap();
        let a = list(&c, &ctx, &serde_json::from_value(json!({})).unwrap()).unwrap_err();
        let b = detail(
            &c,
            &ctx,
            &serde_json::from_value(
                json!({"publicationId":"guess","expectedPublicationHash":"guess"}),
            )
            .unwrap(),
        )
        .unwrap_err();
        let d=read(&c,&ctx,&serde_json::from_value(json!({"publicationId":"guess","expectedPublicationHash":"guess","expectedRevision":"guess","fileId":"guess","offset":0})).unwrap()).unwrap_err();
        assert_eq!(a, DENIED);
        assert_eq!(a, b);
        assert_eq!(b, d);
    }
}

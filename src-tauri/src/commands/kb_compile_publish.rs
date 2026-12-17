//! Copy-on-write publication journal. Never overwrites original/manual files.
//! Immutable releases precede the SQLite commit; index preparation must remain invisible
//! until commit_index runs in the SAME SQLite transaction as the page pointer + receipt.
use super::{err, files, hash, Candidate, ManagedFiles, Publication, Publisher};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::path::Path;
#[derive(Clone)]
pub struct ArtifactPublication {
    pub candidate: Candidate,
    pub artifact_path: String,
    pub artifact_hash: String,
    pub content: String,
    pub operation_id: String,
}
pub trait IndexPublisher {
    /// Recheck owner capability, current source refs and grant before preparation AND commit.
    fn verify(&self, publication: &ArtifactPublication) -> Result<(), String>;
    /// Build a non-active index generation. The result must be serializable and restartable.
    fn prepare_index(&mut self, publication: &ArtifactPublication) -> Result<Value, String>;
    /// Only SQL pointer/receipt writes in the supplied transaction. No nested transaction,
    /// file/network I/O, global DB lock or independent durable active-generation commit.
    fn commit_index(
        &mut self,
        tx: &Connection,
        publication: &ArtifactPublication,
        prepared: &Value,
    ) -> Result<String, String>;
}
pub struct JournalPublisher<'a, I: IndexPublisher> {
    conn: &'a Connection,
    files: ManagedFiles,
    index: I,
}
impl<'a, I: IndexPublisher> JournalPublisher<'a, I> {
    pub fn new(conn: &'a Connection, root: &Path, index: I) -> Result<Self, String> {
        conn.execute_batch("CREATE TABLE IF NOT EXISTS kb_compile_page(libraryId TEXT NOT NULL,path TEXT NOT NULL,artifactPath TEXT NOT NULL,contentHash TEXT NOT NULL,operationId TEXT NOT NULL,PRIMARY KEY(libraryId,path));
CREATE TABLE IF NOT EXISTS kb_compile_publication(libraryId TEXT NOT NULL,operationId TEXT NOT NULL,candidateId TEXT NOT NULL,path TEXT NOT NULL,expectedHash TEXT,artifactPath TEXT NOT NULL,artifactHash TEXT NOT NULL,state TEXT NOT NULL,preparedJson TEXT,receipt TEXT,errorCode TEXT,PRIMARY KEY(libraryId,operationId),UNIQUE(operationId));").map_err(err)?;
        Ok(Self {
            conn,
            files: ManagedFiles::new(root)?,
            index,
        })
    }
    fn current_hash(&self, c: &Candidate) -> Result<Option<String>, String> {
        if let Some((path,expected))=self.conn.query_row("SELECT artifactPath,contentHash FROM kb_compile_page WHERE libraryId=?1 AND path=?2",params![c.library_id,c.path],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional().map_err(err)?{let content=self.files.read(&path)?;if hash(&content)!=expected{return Err("COMPILE_PUBLISHED_CHANGED".into());}Ok(Some(expected))}else{self.files.target_hash(&c.path)}
    }
    pub fn index(&self) -> &I {
        &self.index
    }
}
impl<I: IndexPublisher> Publisher for JournalPublisher<'_, I> {
    fn lookup(&mut self, op: &str) -> Result<Option<String>, String> {
        let row = self
            .conn
            .query_row(
                "SELECT state,receipt FROM kb_compile_publication WHERE operationId=?1",
                [op],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)),
            )
            .optional()
            .map_err(err)?;
        match row {
            None => Ok(None),
            Some((state, receipt)) if state == "committed" => {
                receipt.map(Some).ok_or("COMPILE_RECEIPT_MISSING".into())
            }
            Some(_) => Ok(None),
        }
    }
    fn publish(&mut self, p: &Publication) -> Result<String, String> {
        if let Some(receipt) = self.lookup(&p.operation_id)? {
            return Ok(receipt);
        }
        files::validate_target(&p.candidate.path)?;
        if self.current_hash(&p.candidate)? != p.candidate.base_hash {
            return Err("COMPILE_TARGET_CONFLICT".into());
        }
        let artifact_path = format!(
            "generated/.releases/{}/{}.md",
            p.operation_id, p.candidate.id
        );
        let content = if p.candidate.sources.is_empty() {
            p.content.clone()
        } else {
            p.content
                .replacen("\nstatus: draft\n", "\nstatus: published\n", 1)
        };
        let publication = ArtifactPublication {
            candidate: p.candidate.clone(),
            artifact_path: artifact_path.clone(),
            artifact_hash: hash(&content),
            content,
            operation_id: p.operation_id.clone(),
        };
        self.index.verify(&publication)?;
        self.files
            .write_release(&artifact_path, &publication.content)?;
        self.conn.execute("INSERT OR IGNORE INTO kb_compile_publication(libraryId,operationId,candidateId,path,expectedHash,artifactPath,artifactHash,state) VALUES(?1,?2,?3,?4,?5,?6,?7,'file-staged')",params![p.candidate.library_id,p.operation_id,p.candidate.id,p.candidate.path,p.candidate.base_hash,artifact_path,publication.artifact_hash]).map_err(err)?;
        let old:(String,String,String)=self.conn.query_row("SELECT candidateId,artifactHash,path FROM kb_compile_publication WHERE operationId=?1",[&p.operation_id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(err)?;
        if old
            != (
                p.candidate.id.clone(),
                publication.artifact_hash.clone(),
                p.candidate.path.clone(),
            )
        {
            return Err("COMPILE_IDEMPOTENCY_CONFLICT".into());
        }
        let prepared: Option<String> = self
            .conn
            .query_row(
                "SELECT preparedJson FROM kb_compile_publication WHERE operationId=?1",
                [&p.operation_id],
                |r| r.get(0),
            )
            .map_err(err)?;
        let prepared = if let Some(raw) = prepared {
            serde_json::from_str(&raw).map_err(err)?
        } else {
            let prepared = match self.index.prepare_index(&publication) {
                Ok(value) => value,
                Err(error) => {
                    self.conn.execute("UPDATE kb_compile_publication SET errorCode='COMPILE_INDEX_PREPARE_FAILED' WHERE operationId=?1",[&p.operation_id]).map_err(err)?;
                    return Err(error);
                }
            };
            let raw = serde_json::to_string(&prepared).map_err(err)?;
            if raw.len() > 65536 {
                return Err("COMPILE_INDEX_RECEIPT_BUDGET".into());
            }
            self.conn.execute("UPDATE kb_compile_publication SET preparedJson=?2,state='index-prepared',errorCode=NULL WHERE operationId=?1",params![p.operation_id,raw]).map_err(err)?;
            prepared
        };
        self.index.verify(&publication)?;
        let tx = self.conn.unchecked_transaction().map_err(err)?;
        if self.current_hash(&p.candidate)? != p.candidate.base_hash {
            return Err("COMPILE_TARGET_CONFLICT".into());
        }
        let receipt = self.index.commit_index(&tx, &publication, &prepared)?;
        if receipt.is_empty() || receipt.len() > 16000 {
            return Err("COMPILE_INDEX_RECEIPT_BUDGET".into());
        }
        tx.execute("INSERT INTO kb_compile_page(libraryId,path,artifactPath,contentHash,operationId) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(libraryId,path) DO UPDATE SET artifactPath=excluded.artifactPath,contentHash=excluded.contentHash,operationId=excluded.operationId",params![p.candidate.library_id,p.candidate.path,artifact_path,publication.artifact_hash,p.operation_id]).map_err(err)?;
        tx.execute("UPDATE kb_compile_publication SET state='committed',receipt=?2,errorCode=NULL WHERE operationId=?1",params![p.operation_id,receipt]).map_err(err)?;
        tx.commit().map_err(err)?;
        Ok(receipt)
    }
}

CREATE TABLE IF NOT EXISTS execution_artifact_publication (
 publicationId TEXT PRIMARY KEY, projectId TEXT NOT NULL, producerFeatureId TEXT NOT NULL,
 producerBatchId TEXT NOT NULL, producerStoryId TEXT NOT NULL, producerTaskId TEXT NOT NULL,
 artifactKey TEXT NOT NULL, revisionId TEXT NOT NULL, publicationHash TEXT NOT NULL,
 archiveManifestHash TEXT NOT NULL, requestId TEXT NOT NULL, requestDigest TEXT NOT NULL,
 payloadJson TEXT NOT NULL CHECK(length(payloadJson)<=4194304), createdAt INTEGER NOT NULL,
 UNIQUE(projectId,requestId), UNIQUE(projectId,publicationId)
);
CREATE INDEX IF NOT EXISTS idx_publication_story ON execution_artifact_publication(projectId,producerStoryId,artifactKey,createdAt,publicationId);
CREATE INDEX IF NOT EXISTS idx_publication_feature ON execution_artifact_publication(projectId,producerFeatureId,createdAt);
CREATE TABLE IF NOT EXISTS execution_artifact_publication_file (
 publicationId TEXT NOT NULL,projectId TEXT NOT NULL,fileId TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('artifact','sourceProof','verificationProof','finalReview')),
 relativeUri TEXT NOT NULL,sha256 TEXT NOT NULL,bytes INTEGER NOT NULL CHECK(bytes>=0),mediaType TEXT NOT NULL,blobKey TEXT NOT NULL,
 PRIMARY KEY(publicationId,fileId),UNIQUE(publicationId,relativeUri),
 FOREIGN KEY(projectId,publicationId) REFERENCES execution_artifact_publication(projectId,publicationId)
);
CREATE TABLE IF NOT EXISTS execution_artifact_publication_event (
 eventId TEXT PRIMARY KEY,projectId TEXT NOT NULL,publicationId TEXT NOT NULL,
 type TEXT NOT NULL CHECK(type IN ('published','revoked')),actorRef TEXT NOT NULL,source TEXT NOT NULL,decisionRef TEXT NOT NULL,reason TEXT NOT NULL,createdAt INTEGER NOT NULL,
 UNIQUE(projectId,publicationId,type),FOREIGN KEY(projectId,publicationId) REFERENCES execution_artifact_publication(projectId,publicationId)
);
CREATE INDEX IF NOT EXISTS idx_publication_event ON execution_artifact_publication_event(projectId,publicationId,createdAt,eventId);
CREATE TABLE IF NOT EXISTS execution_artifact_publication_operation (
 projectId TEXT NOT NULL,requestId TEXT NOT NULL,digest TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('publish','revoke')),
 previewHash TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('preparing','committed','failed','unknown')),
 publicationId TEXT,errorCode TEXT,createdAt INTEGER NOT NULL,updatedAt INTEGER NOT NULL,taskId TEXT,artifactKey TEXT,
 PRIMARY KEY(projectId,requestId),FOREIGN KEY(projectId,publicationId) REFERENCES execution_artifact_publication(projectId,publicationId)
);
CREATE TABLE IF NOT EXISTS execution_published_artifact_consumption (
 projectId TEXT NOT NULL,consumerTaskId TEXT NOT NULL,consumerPlanHash TEXT NOT NULL,predecessorStoryId TEXT NOT NULL,artifactKey TEXT NOT NULL,
 publicationId TEXT NOT NULL,publicationHash TEXT NOT NULL,actualRevisionId TEXT NOT NULL,
 producerFeatureId TEXT NOT NULL,producerBatchId TEXT NOT NULL,producerTaskId TEXT NOT NULL,sourceDeclarationHash TEXT NOT NULL,
 historicalAcknowledged INTEGER NOT NULL CHECK(historicalAcknowledged IN (0,1)),consumerAuthorizationId TEXT NOT NULL,frozenInputHash TEXT NOT NULL,
 payloadJson TEXT NOT NULL CHECK(length(payloadJson)<=4194304),createdAt INTEGER NOT NULL,
 PRIMARY KEY(projectId,consumerTaskId,consumerPlanHash,predecessorStoryId,artifactKey),
 FOREIGN KEY(projectId,publicationId) REFERENCES execution_artifact_publication(projectId,publicationId)
);
CREATE INDEX IF NOT EXISTS idx_published_consumption ON execution_published_artifact_consumption(projectId,consumerTaskId,consumerPlanHash);
CREATE INDEX IF NOT EXISTS idx_published_consumption_publication ON execution_published_artifact_consumption(publicationId,projectId);

-- Durable decisions and frozen facts are append-only even if a future service
-- accidentally issues a broad UPDATE/DELETE. Operation rows remain mutable for
-- preparing/unknown/committed recovery.
CREATE TRIGGER IF NOT EXISTS trg_publication_no_update BEFORE UPDATE ON execution_artifact_publication BEGIN SELECT RAISE(ABORT,'PUBLICATION_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_publication_no_delete BEFORE DELETE ON execution_artifact_publication BEGIN SELECT RAISE(ABORT,'PUBLICATION_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_publication_file_no_update BEFORE UPDATE ON execution_artifact_publication_file BEGIN SELECT RAISE(ABORT,'PUBLICATION_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_publication_file_no_delete BEFORE DELETE ON execution_artifact_publication_file BEGIN SELECT RAISE(ABORT,'PUBLICATION_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_publication_event_no_update BEFORE UPDATE ON execution_artifact_publication_event BEGIN SELECT RAISE(ABORT,'PUBLICATION_EVENT_APPEND_ONLY'); END;
CREATE TRIGGER IF NOT EXISTS trg_publication_event_no_delete BEFORE DELETE ON execution_artifact_publication_event BEGIN SELECT RAISE(ABORT,'PUBLICATION_EVENT_APPEND_ONLY'); END;
CREATE TRIGGER IF NOT EXISTS trg_published_consumption_no_update BEFORE UPDATE ON execution_published_artifact_consumption BEGIN SELECT RAISE(ABORT,'PUBLISHED_CONSUMPTION_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_published_consumption_no_delete BEFORE DELETE ON execution_published_artifact_consumption BEGIN SELECT RAISE(ABORT,'PUBLISHED_CONSUMPTION_IMMUTABLE'); END;

-- REPLACE can delete conflicting rows without invoking DELETE triggers on
-- connections that leave recursive_triggers off. Reject collisions directly.
CREATE TRIGGER IF NOT EXISTS trg_publication_no_replace BEFORE INSERT ON execution_artifact_publication
WHEN EXISTS(SELECT 1 FROM execution_artifact_publication WHERE publicationId=NEW.publicationId OR (projectId=NEW.projectId AND requestId=NEW.requestId))
BEGIN SELECT RAISE(ABORT,'PUBLICATION_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_publication_file_no_replace BEFORE INSERT ON execution_artifact_publication_file
WHEN EXISTS(SELECT 1 FROM execution_artifact_publication_file WHERE publicationId=NEW.publicationId AND (fileId=NEW.fileId OR relativeUri=NEW.relativeUri))
BEGIN SELECT RAISE(ABORT,'PUBLICATION_IMMUTABLE'); END;
CREATE TRIGGER IF NOT EXISTS trg_publication_event_no_replace BEFORE INSERT ON execution_artifact_publication_event
WHEN EXISTS(SELECT 1 FROM execution_artifact_publication_event WHERE eventId=NEW.eventId OR (projectId=NEW.projectId AND publicationId=NEW.publicationId AND type=NEW.type))
BEGIN SELECT RAISE(ABORT,'PUBLICATION_EVENT_APPEND_ONLY'); END;
CREATE TRIGGER IF NOT EXISTS trg_published_consumption_no_replace BEFORE INSERT ON execution_published_artifact_consumption
WHEN EXISTS(SELECT 1 FROM execution_published_artifact_consumption WHERE projectId=NEW.projectId AND consumerTaskId=NEW.consumerTaskId AND consumerPlanHash=NEW.consumerPlanHash AND predecessorStoryId=NEW.predecessorStoryId AND artifactKey=NEW.artifactKey)
BEGIN SELECT RAISE(ABORT,'PUBLISHED_CONSUMPTION_IMMUTABLE'); END;

-- Additive FEAT016 migration; execute in an IMMEDIATE transaction. No old row rewrite.
CREATE TABLE IF NOT EXISTS server_deployment_artifact (
  plan_id TEXT NOT NULL REFERENCES server_managed_plan(id),
  relative_path TEXT NOT NULL, source_path TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK(length(sha256)=64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  size_bytes INTEGER NOT NULL CHECK(size_bytes>=0 AND size_bytes<=33554432),
  mode TEXT NOT NULL CHECK(mode IN ('0600','0700')), payload BLOB NOT NULL,
  PRIMARY KEY(plan_id,relative_path), CHECK(length(payload)=size_bytes)
);
CREATE TABLE IF NOT EXISTS server_deployment_job (
  job_id TEXT PRIMARY KEY, plan_id TEXT NOT NULL UNIQUE REFERENCES server_managed_plan(id),
  approval_id TEXT NOT NULL UNIQUE REFERENCES tool_approval(id),
  project_id TEXT NOT NULL, session_id TEXT NOT NULL, host_id TEXT NOT NULL,
  target_hash TEXT NOT NULL, manifest_hash TEXT NOT NULL, runner_hash TEXT NOT NULL,
  remote_run_id TEXT NOT NULL UNIQUE, instance_nonce TEXT NOT NULL
    CHECK(length(instance_nonce)=64 AND instance_nonce NOT GLOB '*[^0-9a-f]*'),
  canonical_root TEXT NOT NULL, binding_json TEXT NOT NULL CHECK(length(binding_json)<=8192),
  state TEXT NOT NULL CHECK(state IN ('starting','waiting-lock','preflight','staging','installing',
    'configuring','activating','checking','succeeded','compensating','failed','failed-restored',
    'failed-partial','recovery-failed','cancelling','cancelled','unknown')),
  observation TEXT NOT NULL CHECK(observation IN ('live','lost','terminal')),
  revision INTEGER NOT NULL CHECK(revision>=1), remote_receipt_revision INTEGER,
  started_at INTEGER NOT NULL, observed_at INTEGER, completed_at INTEGER,
  receipt_json TEXT CHECK(length(receipt_json)<=65536), receipt_hash TEXT,
  cancel_json TEXT CHECK(length(cancel_json)<=16384), cancel_nonce TEXT,
  remote_log_sequence INTEGER NOT NULL DEFAULT 0 CHECK(remote_log_sequence>=0),
  truncated_before_sequence INTEGER, reason_code TEXT
);
CREATE TABLE IF NOT EXISTS server_deployment_lock (
  target_hash TEXT NOT NULL, canonical_root TEXT NOT NULL,
  job_id TEXT NOT NULL UNIQUE REFERENCES server_deployment_job(job_id),
  revision INTEGER NOT NULL CHECK(revision>=1), acquired_at INTEGER NOT NULL,
  PRIMARY KEY(target_hash,canonical_root)
);
CREATE TABLE IF NOT EXISTS server_deployment_event (
  job_id TEXT NOT NULL REFERENCES server_deployment_job(job_id), sequence INTEGER NOT NULL CHECK(sequence>=1),
  receipt_revision INTEGER NOT NULL, step_id TEXT, phase TEXT NOT NULL, state TEXT NOT NULL,
  stream TEXT NOT NULL CHECK(stream IN ('stdout','stderr','system')), exit_code INTEGER,
  occurred_at INTEGER NOT NULL, output TEXT NOT NULL CHECK(length(CAST(output AS BLOB))<=8192),
  output_truncated INTEGER NOT NULL CHECK(output_truncated IN (0,1)), receipt_hash TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('remote','local')), PRIMARY KEY(job_id,sequence)
);
CREATE INDEX IF NOT EXISTS idx_deployment_project_host ON server_deployment_job(project_id,host_id,started_at DESC);
CREATE INDEX IF NOT EXISTS idx_deployment_project_state ON server_deployment_job(project_id,state);
CREATE INDEX IF NOT EXISTS idx_deployment_event_sequence ON server_deployment_event(job_id,sequence);
CREATE TRIGGER IF NOT EXISTS deployment_artifact_total_limit BEFORE INSERT ON server_deployment_artifact
WHEN NEW.size_bytes+(SELECT coalesce(sum(size_bytes),0) FROM server_deployment_artifact WHERE plan_id=NEW.plan_id)>33554432
BEGIN SELECT RAISE(ABORT,'artifact total exceeds 32MiB'); END;
CREATE TRIGGER IF NOT EXISTS deployment_artifact_immutable BEFORE UPDATE ON server_deployment_artifact
BEGIN SELECT RAISE(ABORT,'frozen deployment artifact is immutable'); END;
CREATE TRIGGER IF NOT EXISTS deployment_binding_immutable BEFORE UPDATE OF
  plan_id,approval_id,project_id,session_id,host_id,target_hash,manifest_hash,runner_hash,
  remote_run_id,instance_nonce,canonical_root,binding_json ON server_deployment_job
BEGIN SELECT RAISE(ABORT,'deployment identity is immutable'); END;

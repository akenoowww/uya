import type { Database } from "bun:sqlite";

// Keep earlier migrations immutable so unversioned installs can adopt them in order.
const migrations = [
  `
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      started_at INTEGER NOT NULL,
      status TEXT NOT NULL,
      input TEXT NOT NULL,
      value TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS runs_started_at ON runs (started_at DESC);
    CREATE TABLE IF NOT EXISTS run_events (
      run_id TEXT NOT NULL REFERENCES runs (id),
      seq INTEGER NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY (run_id, seq)
    );
    CREATE TABLE IF NOT EXISTS raw_events (
      run_id TEXT NOT NULL REFERENCES runs (id),
      provider_id TEXT NOT NULL,
      line TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    SELECT id, started_at, status, input, value FROM runs LIMIT 0;
    SELECT run_id, seq, value FROM run_events LIMIT 0;
    SELECT run_id, provider_id, line FROM raw_events LIMIT 0;
    SELECT key, value FROM settings LIMIT 0;
  `,
  `
    CREATE TABLE IF NOT EXISTS conversation_runs (
      run_id TEXT PRIMARY KEY REFERENCES runs (id),
      workspace TEXT NOT NULL,
      conversation_id TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS conversation_scope ON conversation_runs (workspace, conversation_id);
    SELECT run_id, workspace, conversation_id FROM conversation_runs LIMIT 0;
  `,
  `
    CREATE TABLE IF NOT EXISTS broadcast_runs (
      run_id TEXT PRIMARY KEY REFERENCES runs (id),
      group_id TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS broadcast_group_idx ON broadcast_runs (group_id);
    CREATE VIRTUAL TABLE IF NOT EXISTS run_search USING fts5(run_id UNINDEXED, prompt, response);
    DELETE FROM run_search;
    INSERT INTO run_search (run_id, prompt, response)
    SELECT r.id, COALESCE(json_extract(r.value, '$.prompt'), ''), COALESCE((
      SELECT group_concat(text, '') FROM (
        SELECT json_extract(e.value, '$.text') AS text FROM run_events AS e
        WHERE e.run_id = r.id AND json_extract(e.value, '$.type') = 'text'
        ORDER BY e.seq
      )
    ), '') FROM runs AS r;
  `,
  `
    CREATE TABLE IF NOT EXISTS provider_sessions (
      workspace TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      access_mode TEXT NOT NULL,
      session_id TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (workspace, conversation_id, provider_id, access_mode)
    );
    CREATE INDEX IF NOT EXISTS provider_sessions_conv_idx
      ON provider_sessions (workspace, conversation_id);
    CREATE TABLE IF NOT EXISTS checkpoints (
      id TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      run_id TEXT,
      created_at INTEGER NOT NULL,
      restored_at INTEGER,
      label TEXT NOT NULL,
      files_count INTEGER NOT NULL,
      metadata TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS checkpoints_workspace_idx
      ON checkpoints (workspace, created_at DESC);
    CREATE TABLE IF NOT EXISTS arenas (
      id TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      status TEXT NOT NULL,
      value TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS arenas_workspace_idx
      ON arenas (workspace, created_at DESC);
    SELECT workspace, conversation_id, provider_id, access_mode, session_id, updated_at FROM provider_sessions LIMIT 0;
    SELECT id, workspace, run_id, created_at, restored_at, label, files_count, metadata FROM checkpoints LIMIT 0;
    SELECT id, workspace, created_at, status, value FROM arenas LIMIT 0;
  `,
  `
    CREATE TABLE IF NOT EXISTS arena_ratings (
      model_slug TEXT NOT NULL,
      domain TEXT NOT NULL,
      display_name TEXT NOT NULL,
      organization TEXT,
      elo REAL NOT NULL,
      rank INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (model_slug, domain)
    );
    CREATE INDEX IF NOT EXISTS arena_ratings_domain_idx
      ON arena_ratings (domain, rank ASC);
    CREATE TABLE IF NOT EXISTS model_outcomes (
      workspace TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      model TEXT NOT NULL,
      verify_passed INTEGER NOT NULL DEFAULT 0,
      verify_total INTEGER NOT NULL DEFAULT 0,
      arena_wins INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (workspace, provider_id, model)
    );
    CREATE TABLE IF NOT EXISTS missions (
      id TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      status TEXT NOT NULL,
      value TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS missions_workspace_idx
      ON missions (workspace, updated_at DESC);
    CREATE TABLE IF NOT EXISTS capabilities (
      id TEXT PRIMARY KEY,
      updated_at INTEGER NOT NULL,
      value TEXT NOT NULL
    );
    SELECT model_slug, domain, display_name, organization, elo, rank, updated_at FROM arena_ratings LIMIT 0;
    SELECT workspace, provider_id, model, verify_passed, verify_total, arena_wins, updated_at FROM model_outcomes LIMIT 0;
    SELECT id, workspace, created_at, updated_at, status, value FROM missions LIMIT 0;
    SELECT id, updated_at, value FROM capabilities LIMIT 0;
  `,
  `
    CREATE TABLE IF NOT EXISTS conversation_titles (
      workspace TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      title TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (workspace, conversation_id)
    );
    CREATE TRIGGER IF NOT EXISTS conversation_title_cleanup
    AFTER DELETE ON conversation_runs
    WHEN NOT EXISTS (
      SELECT 1 FROM conversation_runs WHERE workspace = OLD.workspace AND conversation_id = OLD.conversation_id
    )
    BEGIN
      DELETE FROM conversation_titles WHERE workspace = OLD.workspace AND conversation_id = OLD.conversation_id;
    END;
    SELECT workspace, conversation_id, title, updated_at FROM conversation_titles LIMIT 0;
  `,
] as const;

const errorMessages = {
  history_schema_newer: "The local run history was created by a newer Uya. Update Uya to open it.",
  history_schema_unsupported: "This Uya version does not support the local run history schema.",
  history_schema_migration_failed: "Uya could not upgrade the local run history database.",
} as const;

export class HistorySchemaError extends Error {
  constructor(readonly code: keyof typeof errorMessages) {
    super(errorMessages[code]);
    this.name = "HistorySchemaError";
  }
}

function version(db: Database): number {
  const current = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version;
  if (current === undefined || !Number.isSafeInteger(current) || current < 0) {
    throw new HistorySchemaError("history_schema_unsupported");
  }
  if (current > migrations.length) throw new HistorySchemaError("history_schema_newer");
  return current;
}

export function migrateHistory(db: Database) {
  try {
    if (version(db) === migrations.length) return;

    db.transaction(() => {
      // Recheck under the write lock in case another connection migrated first.
      const current = version(db);
      for (const [index, migration] of migrations.entries()) {
        if (index < current) continue;
        db.exec(migration);
        db.exec(`PRAGMA user_version = ${index + 1}`);
      }
    }).immediate();
  } catch (error) {
    if (error instanceof HistorySchemaError) throw error;
    throw new HistorySchemaError("history_schema_migration_failed");
  }
}

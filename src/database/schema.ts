/**
 * Database schema for ZeroNetwork offline authentication system.
 * Strictly aligned with the hackathon blueprint:
 *   - enrolled_users: biometric face embeddings (vector stored as JSON)
 *   - auth_logs: authentication events with idempotency_key + sync_status
 *
 * Per the blueprint's P-256 ECDSA requirement, every auth_logs row stores:
 *   - signature: DER-encoded ECDSA signature of the canonical payload
 *   - public_key: SEC1-encoded P-256 public key (sent to Datalake 3.0)
 *   - key_id: monotonic counter so re-enrollment creates a new keypair
 *
 * MIGRATION NOTE — DEV BUILDS ONLY
 * =================================
 * Because this build pre-dates a proper `PRAGMA user_version`-based
 * migration framework, the first statement is a destructive `DROP TABLE
 * IF EXISTS`. This forces a clean schema on every cold start, so any
 * older build that had different column definitions does not produce
 * "no such column" INSERT errors.
 *
 * For production: replace the DROP statements with a versioned migration
 * that does ALTER TABLE … ADD COLUMN. The dev destructive path is the
 * simpler and safer choice for a hackathon where enrolled users can
 * be re-registered in 30 seconds.
 */

// Migration version tracking
export const PRAGMA_USER_VERSION = `PRAGMA user_version;`;
export const SET_USER_VERSION = `PRAGMA user_version = 1;`;

export const CREATE_ENROLLED_USERS_TABLE = `
  CREATE TABLE IF NOT EXISTS enrolled_users (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,
    vector_json   TEXT NOT NULL,
    vector_hash   TEXT NOT NULL,
    enrolled_at   INTEGER NOT NULL,
    keystore_alias TEXT NOT NULL,
    thumbnail_b64 TEXT
  );
`;

export const CREATE_AUTH_LOGS_TABLE = `
  CREATE TABLE IF NOT EXISTS auth_logs (
    id                TEXT PRIMARY KEY,
    user_id           TEXT NOT NULL,
    timestamp         INTEGER NOT NULL,
    result            TEXT NOT NULL CHECK (result IN ('success','fail_liveness','fail_match','fail_spoof','fail_quality')),
    similarity        REAL,
    vector_hash       TEXT NOT NULL,
    idempotency_key   TEXT NOT NULL UNIQUE,
    sync_status       TEXT NOT NULL DEFAULT 'pending' CHECK (sync_status IN ('pending','synced','failed')),
    sync_attempts     INTEGER NOT NULL DEFAULT 0,
    public_key        BLOB NOT NULL,
    key_id            INTEGER NOT NULL,
    signature         BLOB NOT NULL,
    created_at        INTEGER NOT NULL
  );
`;

export const CREATE_SYNC_INDEX = `
  CREATE INDEX IF NOT EXISTS idx_auth_logs_sync ON auth_logs(sync_status);
`;

export const CREATE_USER_INDEX = `
  CREATE INDEX IF NOT EXISTS idx_enrolled_user_id ON enrolled_users(user_id);
`;

export const CREATE_TIMESTAMP_INDEX = `
  CREATE INDEX IF NOT EXISTS idx_auth_logs_timestamp ON auth_logs(timestamp);
`;

export const CREATE_USER_LOG_INDEX = `
  CREATE INDEX IF NOT EXISTS idx_auth_logs_user ON auth_logs(user_id);
`;

export const DROP_ENROLLED_USERS_TABLE = `DROP TABLE IF EXISTS enrolled_users;`;
export const DROP_AUTH_LOGS_TABLE = `DROP TABLE IF EXISTS auth_logs;`;

export const ALL_SCHEMA_STATEMENTS = [
  // 0-1: destructive reset (dev only — replace with versioned migration for production)
  DROP_ENROLLED_USERS_TABLE,
  DROP_AUTH_LOGS_TABLE,
  // 2-3: canonical tables
  CREATE_ENROLLED_USERS_TABLE,
  CREATE_AUTH_LOGS_TABLE,
  // 4-7: indices
  CREATE_SYNC_INDEX,
  CREATE_USER_INDEX,
  CREATE_TIMESTAMP_INDEX,
  CREATE_USER_LOG_INDEX,
];

/** DEV-ONLY emergency destructive reset. NEVER use in production. */
export const DESTRUCTIVE_RESET_STATEMENTS = [
  `DROP TABLE IF EXISTS enrolled_users;`,
  `DROP TABLE IF EXISTS auth_logs;`,
];

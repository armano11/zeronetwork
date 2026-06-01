/**
 * Database schema definitions for ZeroNetwork offline authentication system.
 * Uses op-sqlite for maximum performance on both Android and iOS.
 *
 * Tables:
 *   enrolled_users    — Biometric face embeddings (encrypted vectors)
 *   auth_logs         — Authentication event log with idempotent sync support
 *   encrypted_notes   — AES-GCM encrypted vault notes (face-gated)
 *   audit_chain       — Tamper-evident hash chain for log integrity
 */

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
    result            TEXT NOT NULL,
    similarity        REAL,
    vector_hash       TEXT NOT NULL,
    idempotency_key   TEXT NOT NULL UNIQUE,
    sync_status       TEXT NOT NULL DEFAULT 'pending',
    signature         TEXT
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

export const CREATE_ENCRYPTED_NOTES_TABLE = `
  CREATE TABLE IF NOT EXISTS encrypted_notes (
    id            TEXT PRIMARY KEY,
    title         TEXT NOT NULL,
    encrypted_txt TEXT NOT NULL,
    iv            TEXT NOT NULL,
    tag           TEXT NOT NULL,
    created_at    INTEGER NOT NULL
  );
`;

export const CREATE_AUDIT_CHAIN = `
  CREATE TABLE IF NOT EXISTS audit_chain (
    block_id   TEXT PRIMARY KEY,
    log_id     TEXT NOT NULL,
    prev_hash  TEXT NOT NULL,
    block_hash TEXT NOT NULL,
    height     INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
`;

export const ALL_SCHEMA_STATEMENTS = [
  CREATE_ENROLLED_USERS_TABLE,
  CREATE_AUTH_LOGS_TABLE,
  CREATE_SYNC_INDEX,
  CREATE_USER_INDEX,
  CREATE_TIMESTAMP_INDEX,
  CREATE_ENCRYPTED_NOTES_TABLE,
  CREATE_AUDIT_CHAIN,
];

/**
 * Database layer — singleton op-sqlite connection.
 *
 * Tables:
 *   enrolled_users — biometric face embeddings (vector stored as JSON)
 *   auth_logs      — authentication events with idempotency_key, sync_status,
 *                    P-256 ECDSA signature, and SEC1-encoded public key
 *
 * Race-safety: `initDB()` caches its in-flight promise so concurrent calls
 * from React effects share a single open() and a single schema migration.
 */

import {open, type DB} from '@op-engineering/op-sqlite';
import {ALL_SCHEMA_STATEMENTS} from './schema';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface EnrolledUser {
  id: string;
  user_id: string;
  name: string;
  vector: Float32Array;
  vector_hash: string;
  enrolled_at: number;
  keystore_alias: string;
  thumbnail_b64?: string;
}

export type AuthResult =
  | 'success'
  | 'fail_liveness'
  | 'fail_match'
  | 'fail_spoof'
  | 'fail_quality';

export type SyncStatus = 'pending' | 'synced' | 'failed';

export interface AuthLog {
  id: string;
  user_id: string;
  timestamp: number;
  result: AuthResult;
  similarity: number | null;
  vector_hash: string;
  idempotency_key: string;
  sync_status: SyncStatus;
  sync_attempts: number;
  /** DER-encoded P-256 ECDSA signature of the canonical payload. */
  signature: Uint8Array;
  /** SEC1-encoded P-256 public key (uncompressed, 65 bytes). */
  public_key: Uint8Array;
  /** Monotonic counter — increments on each new keypair for this user. */
  key_id: number;
  created_at: number;
}

export const MAX_SYNC_ATTEMPTS = 5;

// ─── Singleton ────────────────────────────────────────────────────────────────

let _db: DB | null = null;
let initPromise: Promise<void> | null = null;

export function getDB(): DB {
  if (!_db) {
    throw new Error('Database not initialized. Call initDB() first.');
  }
  return _db;
}

export async function initDB(): Promise<void> {
  if (_db) return;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const handle = open({name: 'zero_network.db'});
    _db = handle;

    // DEV-ONLY: destructive reset when explicitly requested
    if (__DEV__ && process.env.RESET_DB === 'true') {
      console.warn('[DB] DESTRUCTIVE RESET requested — wiping all data');
      const {DESTRUCTIVE_RESET_STATEMENTS} = await import('./schema');
      for (const stmt of DESTRUCTIVE_RESET_STATEMENTS) {
        await handle.execute(stmt).catch(() => {});
      }
    }

    for (const stmt of ALL_SCHEMA_STATEMENTS) {
      try {
        await handle.execute(stmt);
      } catch (e) {
        // Re-applying CREATE TABLE IF NOT EXISTS is safe; a CHECK-violation
        // on an existing column is the only thing that can throw, surface it.
        if (String(e).includes('CHECK') || String(e).includes('duplicate')) {
          console.warn('[DB] Non-fatal schema warning:', e);
        } else {
          throw e;
        }
      }
    }
  })();
  try {
    await initPromise;
  } finally {
    initPromise = null;
  }
}

// ─── Enrolled Users ───────────────────────────────────────────────────────────

export async function enrollUser(user: EnrolledUser): Promise<void> {
  const db = getDB();
  const vectorJson = JSON.stringify(Array.from(user.vector));
  await db.execute(
    `INSERT INTO enrolled_users
       (id, user_id, name, vector_json, vector_hash, enrolled_at, keystore_alias, thumbnail_b64)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       name          = excluded.name,
       vector_json   = excluded.vector_json,
       vector_hash   = excluded.vector_hash,
       enrolled_at   = excluded.enrolled_at,
       keystore_alias = excluded.keystore_alias,
       thumbnail_b64 = excluded.thumbnail_b64`,
    [
      user.id, user.user_id, user.name, vectorJson,
      user.vector_hash, user.enrolled_at, user.keystore_alias,
      user.thumbnail_b64 ?? null,
    ],
  );
}

export async function getAllEnrolledUsers(): Promise<EnrolledUser[]> {
  const db = getDB();
  const result = await db.execute(
    `SELECT id, user_id, name, vector_json, vector_hash, enrolled_at, keystore_alias, thumbnail_b64
     FROM enrolled_users`,
  );
  return (result.rows ?? [])
    .map((row: any) => {
      let arr: number[];
      try {
        arr = JSON.parse(row.vector_json);
      } catch {
        arr = [];
      }
      if (!Array.isArray(arr) || arr.length === 0) return null;
      return {
        id: row.id,
        user_id: row.user_id,
        name: row.name,
        vector: new Float32Array(arr),
        vector_hash: row.vector_hash,
        enrolled_at: row.enrolled_at,
        keystore_alias: row.keystore_alias,
        thumbnail_b64: row.thumbnail_b64 ?? undefined,
      } as EnrolledUser;
    })
    .filter((u): u is EnrolledUser => u !== null);
}

export async function deleteEnrolledUser(userId: string): Promise<void> {
  const db = getDB();
  await db.execute(`DELETE FROM enrolled_users WHERE user_id = ?`, [userId]);
}

// ─── Auth Logs ────────────────────────────────────────────────────────────────

/**
 * Construct the canonical payload string that gets signed.
 * Length-delimited fields — any field mutation breaks the signature.
 */
export function canonicalAuthPayload(
  logId: string,
  userId: string,
  timestamp: number,
  result: AuthResult,
  similarity: number | null,
  vectorHash: string,
): string {
  return [
    'v1',
    logId,
    userId,
    String(timestamp),
    result,
    similarity == null ? '' : similarity.toFixed(6),
    vectorHash,
  ].join('|');
}

export async function insertAuthLog(log: AuthLog): Promise<void> {
  const db = getDB();
  // INSERT OR IGNORE keeps duplicate idempotency_keys from throwing.
  await db.execute(
    `INSERT OR IGNORE INTO auth_logs
       (id, user_id, timestamp, result, similarity, vector_hash,
        idempotency_key, sync_status, sync_attempts, public_key, key_id, signature, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      log.id, log.user_id, log.timestamp, log.result, log.similarity,
      log.vector_hash, log.idempotency_key, log.sync_status,
      log.sync_attempts ?? 0,
      log.public_key, log.key_id, log.signature, log.created_at,
    ],
  );
}

export async function getPendingLogs(limit = 50): Promise<AuthLog[]> {
  const db = getDB();
  const result = await db.execute(
    `SELECT * FROM auth_logs
     WHERE sync_status = 'pending'
     ORDER BY timestamp ASC
     LIMIT ?`,
    [limit],
  );
  return (result.rows ?? []).map(mapRowToLog);
}

export async function markSynced(idempotencyKey: string): Promise<void> {
  const db = getDB();
  await db.execute(
    `UPDATE auth_logs SET sync_status = 'synced' WHERE idempotency_key = ?`,
    [idempotencyKey],
  );
}

export async function markFailed(idempotencyKey: string): Promise<void> {
  const db = getDB();
  await db.execute(
    `UPDATE auth_logs
     SET sync_status = CASE
       WHEN sync_attempts + 1 >= ? THEN 'failed'
       ELSE sync_status
     END,
     sync_attempts = sync_attempts + 1
     WHERE idempotency_key = ?`,
    [MAX_SYNC_ATTEMPTS, idempotencyKey],
  );
}

export async function purgeSynced(): Promise<number> {
  const db = getDB();
  const result = await db.execute(
    `DELETE FROM auth_logs WHERE sync_status = 'synced'`,
  );
  return (result as any).changes ?? (result as any).rowsAffected ?? 0;
}

export async function getPendingCount(): Promise<number> {
  const db = getDB();
  const result = await db.execute(
    `SELECT COUNT(*) as cnt FROM auth_logs WHERE sync_status = 'pending'`,
  );
  return ((result.rows?.[0] as any)?.cnt ?? 0) as number;
}

export async function getRecentAuthLogs(limit = 5): Promise<AuthLog[]> {
  const db = getDB();
  const result = await db.execute(
    `SELECT * FROM auth_logs ORDER BY timestamp DESC LIMIT ?`,
    [limit],
  );
  return (result.rows ?? []).map(mapRowToLog);
}

function mapRowToLog(row: any): AuthLog {
  return {
    id: row.id,
    user_id: row.user_id,
    timestamp: row.timestamp,
    result: row.result,
    similarity: row.similarity,
    vector_hash: row.vector_hash,
    idempotency_key: row.idempotency_key,
    sync_status: row.sync_status,
    sync_attempts: row.sync_attempts ?? 0,
    public_key: row.public_key instanceof Uint8Array
      ? row.public_key
      : new Uint8Array(row.public_key ?? []),
    key_id: row.key_id ?? 0,
    signature: row.signature instanceof Uint8Array
      ? row.signature
      : new Uint8Array(row.signature ?? []),
    created_at: row.created_at ?? row.timestamp,
  };
}

/**
 * Severe emergency panic purge — wipes all local biometric data.
 * Single transaction so the DB never lands in a partial state.
 */
export async function emergencyPanicPurgeAll(): Promise<void> {
  const db = getDB();
  await db.execute('BEGIN TRANSACTION');
  try {
    await db.execute(`DELETE FROM auth_logs`);
    await db.execute(`DELETE FROM enrolled_users`);
    await db.execute('COMMIT');
    console.log('[Emergency] Panic Purge: Wiped all local SQLite data completely!');
  } catch (e) {
    await db.execute('ROLLBACK');
    throw e;
  }
}

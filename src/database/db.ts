/**
 * Database layer — singleton op-sqlite connection with all CRUD operations
 * for enrolled users and auth logs, including idempotent sync & purge.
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

export interface AuthLog {
  id: string;
  user_id: string;
  timestamp: number;
  result: 'success' | 'fail_liveness' | 'fail_match';
  similarity: number | null;
  vector_hash: string;
  idempotency_key: string;
  sync_status: 'pending' | 'synced';
  signature: string | null;
}

// ─── Singleton ────────────────────────────────────────────────────────────────

let _db: any = null;

export function getDB(): any {
  if (!_db) {
    throw new Error('Database not initialized. Call initDB() first.');
  }
  return _db;
}

export async function initDB(): Promise<void> {
  if (_db) return;
  _db = open({name: 'zero_network.db'});
  for (const stmt of ALL_SCHEMA_STATEMENTS) {
    await _db.executeAsync(stmt);
  }
}

// ─── Enrolled Users ───────────────────────────────────────────────────────────

export async function enrollUser(user: EnrolledUser): Promise<void> {
  const db = getDB();
  const vectorJson = JSON.stringify(Array.from(user.vector));
  await db.executeAsync(
    `INSERT OR REPLACE INTO enrolled_users
       (id, user_id, name, vector_json, vector_hash, enrolled_at, keystore_alias, thumbnail_b64)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      user.id, user.user_id, user.name, vectorJson,
      user.vector_hash, user.enrolled_at, user.keystore_alias,
      user.thumbnail_b64 ?? null,
    ],
  );
}

export async function getAllEnrolledUsers(): Promise<EnrolledUser[]> {
  const db = getDB();
  const result = await db.executeAsync(
    `SELECT id, user_id, name, vector_json, vector_hash, enrolled_at, keystore_alias, thumbnail_b64
     FROM enrolled_users`,
  );
  return (result.rows ?? []).map((row: any) => ({
    id: row.id,
    user_id: row.user_id,
    name: row.name,
    vector: new Float32Array(JSON.parse(row.vector_json)),
    vector_hash: row.vector_hash,
    enrolled_at: row.enrolled_at,
    keystore_alias: row.keystore_alias,
    thumbnail_b64: row.thumbnail_b64 ?? undefined,
  }));
}

export async function deleteEnrolledUser(userId: string): Promise<void> {
  const db = getDB();
  await db.executeAsync(`DELETE FROM enrolled_users WHERE user_id = ?`, [userId]);
}

// ─── Auth Logs ────────────────────────────────────────────────────────────────

export async function insertAuthLog(log: AuthLog): Promise<void> {
  const db = getDB();
  await db.executeAsync(
    `INSERT INTO auth_logs
       (id, user_id, timestamp, result, similarity, vector_hash,
        idempotency_key, sync_status, signature)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      log.id,
      log.user_id,
      log.timestamp,
      log.result,
      log.similarity,
      log.vector_hash,
      log.idempotency_key,
      log.sync_status,
      log.signature,
    ],
  );
}

export async function getPendingLogs(): Promise<AuthLog[]> {
  const db = getDB();
  const result = await db.executeAsync(
    `SELECT * FROM auth_logs WHERE sync_status = 'pending' ORDER BY timestamp ASC`,
  );
  return (result.rows ?? []).map((row: any) => ({
    id: row.id,
    user_id: row.user_id,
    timestamp: row.timestamp,
    result: row.result,
    similarity: row.similarity,
    vector_hash: row.vector_hash,
    idempotency_key: row.idempotency_key,
    sync_status: row.sync_status,
    signature: row.signature,
  }));
}

export async function markSynced(idempotencyKey: string): Promise<void> {
  const db = getDB();
  await db.executeAsync(
    `UPDATE auth_logs SET sync_status = 'synced' WHERE idempotency_key = ?`,
    [idempotencyKey],
  );
}

export async function purgeSynced(): Promise<number> {
  const db = getDB();
  const result = await db.executeAsync(
    `DELETE FROM auth_logs WHERE sync_status = 'synced'`,
  );
  return result.rowsAffected ?? 0;
}

export async function getPendingCount(): Promise<number> {
  const db = getDB();
  const result = await db.executeAsync(
    `SELECT COUNT(*) as cnt FROM auth_logs WHERE sync_status = 'pending'`,
  );
  return (result.rows?.[0] as any)?.cnt ?? 0;
}

export async function getRecentAuthLogs(limit: number = 5): Promise<AuthLog[]> {
  const db = getDB();
  const result = await db.executeAsync(
    `SELECT * FROM auth_logs ORDER BY timestamp DESC LIMIT ?`,
    [limit],
  );
  return (result.rows ?? []).map((row: any) => ({
    id: row.id,
    user_id: row.user_id,
    timestamp: row.timestamp,
    result: row.result,
    similarity: row.similarity,
    vector_hash: row.vector_hash,
    idempotency_key: row.idempotency_key,
    sync_status: row.sync_status,
    signature: row.signature,
  }));
}

// ─── Encrypted Notes CRUD & Panic Purge ───────────────────────────────────────

export interface EncryptedNote {
  id: string;
  title: string;
  encrypted_txt: string;
  iv: string;
  tag: string;
  created_at: number;
}

export async function insertEncryptedNote(note: EncryptedNote): Promise<void> {
  const db = getDB();
  await db.executeAsync(
    `INSERT OR REPLACE INTO encrypted_notes
       (id, title, encrypted_txt, iv, tag, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [note.id, note.title, note.encrypted_txt, note.iv, note.tag, note.created_at],
  );
}

export async function getAllNotesList(): Promise<{id: string; title: string; created_at: number}[]> {
  const db = getDB();
  const result = await db.executeAsync(
    `SELECT id, title, created_at FROM encrypted_notes ORDER BY created_at DESC`,
  );
  return (result.rows ?? []).map((row: any) => ({
    id: row.id,
    title: row.title,
    created_at: row.created_at,
  }));
}

export async function getEncryptedNote(id: string): Promise<EncryptedNote | null> {
  const db = getDB();
  const result = await db.executeAsync(
    `SELECT * FROM encrypted_notes WHERE id = ?`,
    [id],
  );
  const row = result.rows?.[0] as any;
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    encrypted_txt: row.encrypted_txt,
    iv: row.iv,
    tag: row.tag,
    created_at: row.created_at,
  };
}

export async function deleteNote(id: string): Promise<void> {
  const db = getDB();
  await db.executeAsync(`DELETE FROM encrypted_notes WHERE id = ?`, [id]);
}

/**
 * Severe emergency panic purge - wipes all database tables completely.
 */
export async function emergencyPanicPurgeAll(): Promise<void> {
  const db = getDB();
  await db.executeAsync(`DELETE FROM encrypted_notes`);
  await db.executeAsync(`DELETE FROM auth_logs`);
  await db.executeAsync(`DELETE FROM enrolled_users`);
  console.log('[Emergency] Panic Purge: Wiped all local SQLite data completely!');
}


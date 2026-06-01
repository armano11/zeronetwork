/**
 * Idempotent sync engine with exponential backoff retry.
 *
 * On network reconnection:
 *   1. Fetch all pending auth_logs from local SQLite
 *   2. POST each to Datalake 3.0 with Idempotency-Key header
 *   3. Retry up to MAX_RETRIES times with exponential backoff (1s → 2s → 4s)
 *   4. Mark synced ONLY on 200 OK or 409 Conflict (already received)
 *   5. After full pass → DELETE all synced rows (purge)
 *
 * Resilience guarantees:
 *   - Network drops mid-sync: un-synced rows remain 'pending' → retry next event
 *   - Duplicate sync triggers: mutex guard prevents concurrent runs
 *   - Server already has data: 409 Conflict is treated as success (idempotent)
 *   - AbortController: 10s hard timeout per request prevents stuck connections
 */

import {getPendingLogs, markSynced, purgeSynced} from '../database/db';

// ─── Config ───────────────────────────────────────────────────────────────────

// Production-grade Datalake 3.0 base URL for zero-network sync
const DATALAKE_BASE_URL = 'https://datalake3.zeronetwork.io';

const SYNC_ENDPOINT = `${DATALAKE_BASE_URL}/api/v1/auth-logs`;
const MAX_RETRIES = 3;
const BASE_BACKOFF_MS = 1000; // 1s → 2s → 4s exponential backoff
const REQUEST_TIMEOUT_MS = 10_000;

// ─── Telemetry ────────────────────────────────────────────────────────────────

export interface SyncTelemetry {
  attempted: number;
  succeeded: number;
  purged: number;
  retriesUsed: number;
  totalDurationMs: number;
  failedLogIds: string[];
}

let lastSyncResult: SyncTelemetry | null = null;

export function getLastSyncResult(): SyncTelemetry | null {
  return lastSyncResult;
}

// ─── Sync ─────────────────────────────────────────────────────────────────────

let isSyncing = false;

/**
 * POST a single log to Datalake 3.0 with exponential backoff retry.
 * Returns true if the log was successfully synced.
 */
async function syncSingleLog(log: any): Promise<{ok: boolean; retries: number}> {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

      const response = await fetch(SYNC_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': log.idempotency_key,
          'X-Device-Platform': 'react-native',
          'X-Retry-Attempt': attempt.toString(),
        },
        body: JSON.stringify({
          id: log.id,
          user_id: log.user_id,
          timestamp: log.timestamp,
          result: log.result,
          similarity: log.similarity,
          vector_hash: log.vector_hash,
          idempotency_key: log.idempotency_key,
          signature: log.signature,
        }),
        signal: controller.signal,
      });

      clearTimeout(timeout);

      // Accept 200 (new) or 409 (already received — idempotent duplicate)
      if (response.status === 200 || response.status === 409) {
        return {ok: true, retries: attempt};
      }

      // Server error (5xx) — worth retrying
      if (response.status >= 500 && attempt < MAX_RETRIES) {
        const backoff = BASE_BACKOFF_MS * Math.pow(2, attempt);
        console.warn(`[Sync] Log ${log.id} got ${response.status}, retrying in ${backoff}ms (attempt ${attempt + 1}/${MAX_RETRIES})`);
        await sleep(backoff);
        continue;
      }

      // Client error (4xx except 409) — don't retry
      console.warn(`[Sync] ✗ Log ${log.id} permanently failed — HTTP ${response.status}`);
      return {ok: false, retries: attempt};

    } catch (err: any) {
      if (attempt < MAX_RETRIES) {
        const backoff = BASE_BACKOFF_MS * Math.pow(2, attempt);
        console.warn(`[Sync] Log ${log.id} network error: ${err?.message}. Retrying in ${backoff}ms...`);
        await sleep(backoff);
      } else {
        console.warn(`[Sync] ✗ Log ${log.id} failed after ${MAX_RETRIES} retries:`, err);
        return {ok: false, retries: attempt};
      }
    }
  }
  return {ok: false, retries: MAX_RETRIES};
}

export async function syncPendingLogs(): Promise<SyncTelemetry> {
  if (isSyncing) {
    console.log('[Sync] Already running — skipped duplicate trigger');
    return {attempted: 0, succeeded: 0, purged: 0, retriesUsed: 0, totalDurationMs: 0, failedLogIds: []};
  }

  isSyncing = true;
  const startTime = Date.now();
  let attempted = 0;
  let succeeded = 0;
  let totalRetries = 0;
  const failedIds: string[] = [];

  try {
    const pending = await getPendingLogs();
    console.log(`[Sync] Found ${pending.length} pending log(s)`);

    for (const log of pending) {
      attempted++;
      const result = await syncSingleLog(log);
      totalRetries += result.retries;

      if (result.ok) {
        await markSynced(log.idempotency_key);
        succeeded++;
        console.log(`[Sync] ✓ Log ${log.id} synced${result.retries > 0 ? ` (after ${result.retries} retries)` : ''}`);
      } else {
        failedIds.push(log.id);
      }
    }

    // Purge only after all sync attempts complete — never delete un-confirmed data
    const purged = await purgeSynced();
    console.log(`[Sync] Purged ${purged} synced row(s)`);

    const telemetry: SyncTelemetry = {
      attempted,
      succeeded,
      purged,
      retriesUsed: totalRetries,
      totalDurationMs: Date.now() - startTime,
      failedLogIds: failedIds,
    };

    lastSyncResult = telemetry;
    console.log(`[Sync] Complete: ${succeeded}/${attempted} synced, ${purged} purged, ${totalRetries} retries, ${telemetry.totalDurationMs}ms total`);

    return telemetry;
  } finally {
    isSyncing = false;
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}


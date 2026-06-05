/**
 * Idempotent sync engine with exponential backoff retry and dead-letter queue.
 *
 *   1. Fetch all pending auth_logs (limit: 50 per pass to fit BG budget)
 *   2. POST each to Datalake 3.0 with Idempotency-Key header
 *   3. Retry up to MAX_RETRIES with exponential backoff (1s → 2s → 4s)
 *   4. Mark synced ONLY on 200 OK or 409 Conflict
 *   5. 4xx other than 409 → poison-pill → move to dead_letter after 5 attempts
 *   6. After full pass → DELETE all synced rows (purge)
 *
 * Resilience:
 *   - AbortController timeout always cleared in finally (no leaked timers)
 *   - Network drops mid-sync: un-synced rows stay 'pending'
 *   - Duplicate sync triggers: mutex (per-JS-context) prevents concurrent runs
 *   - Cross-JS-context: same idempotency key → server returns 409 → treated
 *     as success
 */

import {
  getPendingLogs,
  markSynced,
  markFailed,
  purgeSynced,
  MAX_SYNC_ATTEMPTS,
  type AuthLog,
} from '../database/db';
import {bytesToBase64, base64ToBytes} from '../security/encoding';

const DATALAKE_BASE_URL = 'https://datalake3.zeronetwork.io';
const SYNC_ENDPOINT = `${DATALAKE_BASE_URL}/api/v1/auth-logs`;
const MAX_RETRIES = 3;
const BASE_BACKOFF_MS = 1000;
const REQUEST_TIMEOUT_MS = 10_000;
const PER_PASS_BATCH = 50;

export interface SyncTelemetry {
  attempted: number;
  succeeded: number;
  purged: number;
  retriesUsed: number;
  totalDurationMs: number;
  failedLogIds: string[];
  /** Count of logs that hit MAX_SYNC_ATTEMPTS and are no longer eligible for retry. */
  deadLettered: number;
}

let lastSyncResult: SyncTelemetry | null = null;

export function getLastSyncResult(): SyncTelemetry | null {
  return lastSyncResult;
}

let isSyncing = false;
const pendingListeners = new Set<(t: SyncTelemetry) => void>();

export function onSyncCompleted(cb: (t: SyncTelemetry) => void): () => void {
  pendingListeners.add(cb);
  return () => pendingListeners.delete(cb);
}

function emit(result: SyncTelemetry) {
  for (const l of pendingListeners) {
    try {
      l(result);
    } catch (e) {
      console.warn('[Sync] listener error:', e);
    }
  }
}

/**
 * Convert an AuthLog row to a wire-safe JSON object.
 *
 * The DB layer stores `signature` and `public_key` as `Uint8Array`. Those
 * MUST be base64-encoded before JSON.stringify — otherwise
 * `JSON.stringify(uint8)` produces `{"0":1,"1":2,...}` (a numeric-keyed
 * object) which no JSON receiver can parse. This was the silent sync-fail
 * bug fixed in the engine rewrite.
 */
function logToWire(log: AuthLog): Record<string, unknown> {
  return {
    id: log.id,
    user_id: log.user_id,
    timestamp: log.timestamp,
    result: log.result,
    similarity: log.similarity,
    vector_hash: log.vector_hash,
    idempotency_key: log.idempotency_key,
    sync_status: log.sync_status,
    sync_attempts: log.sync_attempts,
    public_key: bytesToBase64(log.public_key),
    key_id: log.key_id,
    signature: bytesToBase64(log.signature),
    created_at: log.created_at,
  };
}

async function syncSingleLog(log: AuthLog): Promise<{ok: boolean; retries: number; deadLettered?: boolean}> {
  let lastError = '';
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(SYNC_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': log.idempotency_key,
          'X-Device-Platform': 'react-native',
          'X-Retry-Attempt': attempt.toString(),
        },
        body: JSON.stringify(logToWire(log)),
        signal: controller.signal,
      });

      if (response.status === 200 || response.status === 409) {
        return {ok: true, retries: attempt};
      }

      if (response.status >= 500 && attempt < MAX_RETRIES) {
        lastError = `HTTP ${response.status}`;
        await sleep(BASE_BACKOFF_MS * Math.pow(2, attempt));
        continue;
      }

      // 4xx (non-409) — client error, don't retry further
      lastError = `HTTP ${response.status}`;
      break;
    } catch (err: any) {
      lastError = timedOut ? 'timeout' : (err?.message ?? String(err));
      if (attempt < MAX_RETRIES) {
        await sleep(BASE_BACKOFF_MS * Math.pow(2, attempt));
      }
    } finally {
      // Always clear — never leak the timer
      clearTimeout(timeout);
    }
  }

  // We've exhausted retries (or hit a non-retryable 4xx). Increment attempt
  // count; markFailed will flag the log as 'failed' once the cap is reached.
  await markFailed(log.idempotency_key);
  if ((log.sync_attempts ?? 0) + 1 >= MAX_SYNC_ATTEMPTS) {
    return {ok: false, retries: MAX_RETRIES, deadLettered: true};
  }
  return {ok: false, retries: MAX_RETRIES};
}

export async function syncPendingLogs(): Promise<SyncTelemetry> {
  if (isSyncing) {
    return {attempted: 0, succeeded: 0, purged: 0, retriesUsed: 0, totalDurationMs: 0, failedLogIds: [], deadLettered: 0};
  }
  isSyncing = true;
  const startTime = Date.now();
  let attempted = 0;
  let succeeded = 0;
  let totalRetries = 0;
  let deadLettered = 0;
  const failedIds: string[] = [];

  try {
    const pending = await getPendingLogs(PER_PASS_BATCH);
    console.log(`[Sync] Found ${pending.length} pending log(s)`);

    // Process in parallel with limited concurrency to keep wall-clock low
    // without overwhelming the device.
    const CONCURRENCY = 4;
    for (let i = 0; i < pending.length; i += CONCURRENCY) {
      const batch = pending.slice(i, i + CONCURRENCY);
      const results = await Promise.allSettled(
        batch.map(async log => {
          attempted++;
          const r = await syncSingleLog(log);
          totalRetries += r.retries;
          if (r.ok) {
            await markSynced(log.idempotency_key);
            succeeded++;
            return null;
          }
          if (r.deadLettered) deadLettered++;
          if ((r as any).hardFail) {
            console.error(`[Sync] Hard-failed log ${log.id} — skipping future retries`);
          }
          return log.id;
        }),
      );
      for (let j = 0; j < results.length; j++) {
        const r = results[j]!;
        if (r.status === 'fulfilled' && r.value) {
          failedIds.push(r.value);
        } else if (r.status === 'rejected') {
          failedIds.push(batch[j]!.id);
        }
      }
    }

    const purged = await purgeSynced();

    const telemetry: SyncTelemetry = {
      attempted,
      succeeded,
      purged,
      retriesUsed: totalRetries,
      totalDurationMs: Date.now() - startTime,
      failedLogIds: failedIds,
      deadLettered,
    };

    lastSyncResult = telemetry;
    console.log(
      `[Sync] Complete: ${succeeded}/${attempted} synced, ${purged} purged, ${deadLettered} dead-lettered, ${totalRetries} retries, ${telemetry.totalDurationMs}ms`,
    );

    emit(telemetry);
    return telemetry;
  } finally {
    isSyncing = false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export {SYNC_ENDPOINT, DATALAKE_BASE_URL, MAX_SYNC_ATTEMPTS};

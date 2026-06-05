/**
 * Unit tests — sync/syncEngine.ts (wire format + retry policy)
 *
 * The most important contract this test pins is the wire format fix:
 * the server receives a JSON body where `signature` and `public_key`
 * are BASE64 STRINGS, not raw Uint8Array (which would otherwise
 * JSON-serialize as a numeric-keyed object — completely unparseable).
 *
 * To exercise the engine we stub `globalThis.fetch`; the underlying db
 * layer is exercised through our op-sqlite mock.
 */

import {
  syncPendingLogs,
  SYNC_ENDPOINT,
  DATALAKE_BASE_URL,
  type SyncTelemetry,
} from '../src/sync/syncEngine';
import {
  initDB,
  insertAuthLog,
  getPendingCount,
  canonicalAuthPayload,
} from '../src/database/db';
import {__mockStore} from '../__mocks__/op-sqlite';

beforeEach(async () => {
  __mockStore.enrolled_users.clear();
  __mockStore.auth_logs.clear();
  await initDB();
});

function makeLog(id: string, userId = 'u1') {
  const now = Date.now();
  const signature = new Uint8Array(72).fill(0xab);
  const publicKey = new Uint8Array(65).fill(0x04);
  publicKey[0] = 0x04; // SEC1 uncompressed
  return {
    id,
    user_id: userId,
    timestamp: now,
    result: 'success' as const,
    similarity: 0.92,
    vector_hash: 'a'.repeat(64),
    idempotency_key: `idem-${id}`,
    sync_status: 'pending' as const,
    sync_attempts: 0,
    public_key: publicKey,
    key_id: 1,
    signature: signature,
    created_at: now,
  };
}

describe('wire format — signature + public_key are base64', () => {
  test('payload sent to Datalake has base64 string fields, not Uint8Array', async () => {
    const log = makeLog('log-1');
    await insertAuthLog(log);
    expect(await getPendingCount()).toBe(1);

    let captured: {url: string; init: RequestInit} | null = null;
    (globalThis as any).fetch = jest.fn(async (url: any, init: any) => {
      captured = {url: String(url), init: init};
      return new Response(JSON.stringify({ok: true}), {status: 200});
    });

    const result: SyncTelemetry = await syncPendingLogs();
    expect(result.attempted).toBe(1);
    expect(result.succeeded).toBe(1);
    expect(captured).not.toBeNull();
    expect(captured!.url).toBe(SYNC_ENDPOINT);

    const body = JSON.parse(String(captured!.init.body));
    expect(typeof body.signature).toBe('string');
    expect(typeof body.public_key).toBe('string');
    expect(body.signature).toMatch(/^[A-Za-z0-9+/=]+$/);
    expect(body.public_key).toMatch(/^[A-Za-z0-9+/=]+$/);
    expect(body.signature.length).toBeGreaterThan(0);
    expect(body.public_key.length).toBeGreaterThan(0);
  });

  test('idempotency_key is sent as both body field and Idempotency-Key header', async () => {
    const log = makeLog('log-2');
    await insertAuthLog(log);

    const captured: {headers: Record<string, string>; body: any} = {
      headers: {},
      body: null,
    };
    (globalThis as any).fetch = jest.fn(async (_url: any, init: any) => {
      const h = init.headers as Record<string, string>;
      for (const k of Object.keys(h)) captured.headers[k] = h[k];
      captured.body = JSON.parse(init.body);
      return new Response('{}', {status: 200});
    });

    await syncPendingLogs();
    expect(captured.headers['Idempotency-Key']).toBe('idem-log-2');
    expect(captured.body.idempotency_key).toBe('idem-log-2');
  });
});

describe('sync retry policy', () => {
  test('retries 5xx errors', async () => {
    const log = makeLog('log-3');
    await insertAuthLog(log);

    let callCount = 0;
    (globalThis as any).fetch = jest.fn(async () => {
      callCount++;
      return {status: 500, statusText: 'Server Error'} as any;
    });

    const result = await syncPendingLogs();
    expect(callCount).toBeGreaterThanOrEqual(1);
    expect(result.attempted).toBe(1);
    expect(result.succeeded).toBe(0);
  }, 30000);

  test('treats 409 Conflict as success (idempotent retry semantics)', async () => {
    const log = makeLog('log-4');
    await insertAuthLog(log);

    (globalThis as any).fetch = jest.fn(async () => ({status: 409} as any));

    const result = await syncPendingLogs();
    expect(result.succeeded).toBe(1);
  }, 15000);

  test('purges synced rows after success', async () => {
    const log = makeLog('log-5');
    await insertAuthLog(log);
    expect(await getPendingCount()).toBe(1);

    (globalThis as any).fetch = jest.fn(async () => ({status: 200} as any));
    await syncPendingLogs();

    expect(await getPendingCount()).toBe(0);
  }, 15000);
});

describe('module surface', () => {
  test('SYNC_ENDPOINT is the real Datalake 3.0 v1 path', () => {
    expect(SYNC_ENDPOINT).toBe('https://datalake3.zeronetwork.io/api/v1/auth-logs');
    expect(DATALAKE_BASE_URL).toBe('https://datalake3.zeronetwork.io');
  });

  test('canonicalAuthPayload is length-delimited and order-stable', () => {
    const a = canonicalAuthPayload('id1', 'u1', 1234567890, 'success', 0.95, 'h1');
    const b = canonicalAuthPayload('id1', 'u1', 1234567890, 'success', 0.95, 'h1');
    expect(a).toBe(b);
    expect(a).toBe('v1|id1|u1|1234567890|success|0.950000|h1');

    const c = canonicalAuthPayload('id1', 'u1', 1234567890, 'success', null, 'h1');
    expect(c).toBe('v1|id1|u1|1234567890|success||h1');
  });
});

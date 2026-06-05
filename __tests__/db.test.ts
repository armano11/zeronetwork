/**
 * Unit tests — database/db.ts
 *
 * Verifies the op-sqlite mock is wired correctly to the production
 * db.ts surface (enroll, list, log insertion, sync status transitions,
 * panic purge). The mock is the same one the boot path uses, so a
 * regression in the mock or the schema would surface here.
 */

import {
  initDB,
  enrollUser,
  getAllEnrolledUsers,
  deleteEnrolledUser,
  insertAuthLog,
  getPendingLogs,
  getPendingCount,
  markSynced,
  markFailed,
  purgeSynced,
  emergencyPanicPurgeAll,
  MAX_SYNC_ATTEMPTS,
  canonicalAuthPayload,
} from '../src/database/db';
import {__mockStore} from '../__mocks__/op-sqlite';

beforeEach(async () => {
  __mockStore.enrolled_users.clear();
  __mockStore.auth_logs.clear();
  await initDB();
});

function makeUser(userId: string) {
  const vec = new Float32Array(512).fill(0);
  for (let i = 0; i < 512; i++) vec[i] = (i % 17) / 17;
  return {
    id: `id-${userId}`,
    user_id: userId,
    name: `User ${userId}`,
    vector: vec,
    vector_hash: 'a'.repeat(64),
    enrolled_at: Date.now(),
    keystore_alias: `alias.${userId}`,
  };
}

function makeLog(id: string, userId = 'u1') {
  const now = Date.now();
  return {
    id,
    user_id: userId,
    timestamp: now,
    result: 'success' as const,
    similarity: 0.9,
    vector_hash: 'b'.repeat(64),
    idempotency_key: `idem-${id}`,
    sync_status: 'pending' as const,
    sync_attempts: 0,
    public_key: new Uint8Array(65),
    key_id: 1,
    signature: new Uint8Array(72),
    created_at: now,
  };
}

describe('enrolled users CRUD', () => {
  test('enroll + list round-trip preserves the vector', async () => {
    await enrollUser(makeUser('alice'));
    const list = await getAllEnrolledUsers();
    expect(list).toHaveLength(1);
    expect(list[0]!.user_id).toBe('alice');
    expect(list[0]!.vector.length).toBe(512);
  });

  test('re-enrolling the same user_id updates the row (ON CONFLICT DO UPDATE)', async () => {
    await enrollUser(makeUser('alice'));
    const updated = {...makeUser('alice'), name: 'Alice Updated'};
    await enrollUser(updated);
    const list = await getAllEnrolledUsers();
    expect(list).toHaveLength(1);
    expect(list[0]!.name).toBe('Alice Updated');
  });

  test('deleteEnrolledUser removes the row', async () => {
    await enrollUser(makeUser('alice'));
    await deleteEnrolledUser('alice');
    expect(await getAllEnrolledUsers()).toHaveLength(0);
  });
});

describe('auth_logs sync-state machine', () => {
  test('insertAuthLog is idempotent on idempotency_key', async () => {
    const log = makeLog('log-1');
    await insertAuthLog(log);
    await insertAuthLog(log); // duplicate
    const pending = await getPendingLogs(10);
    expect(pending).toHaveLength(1);
  });

  test('markSynced transitions pending → synced', async () => {
    await insertAuthLog(makeLog('log-1'));
    await markSynced('idem-log-1');
    expect(await getPendingCount()).toBe(0);
  });

  test('markFailed increments sync_attempts up to MAX_SYNC_ATTEMPTS', async () => {
    await insertAuthLog(makeLog('log-1'));
    for (let i = 0; i < MAX_SYNC_ATTEMPTS; i++) {
      await markFailed('idem-log-1');
    }
    const pending = await getPendingLogs(10);
    // After MAX_SYNC_ATTEMPTS the row is no longer pending — it's "failed".
    expect(pending).toHaveLength(0);
  });

  test('purgeSynced only removes synced rows', async () => {
    const synced = makeLog('synced');
    const pending = makeLog('pending');
    await insertAuthLog(synced);
    await insertAuthLog(pending);
    await markSynced(synced.idempotency_key);

    const removed = await purgeSynced();
    expect(removed).toBe(1);
    expect(await getPendingCount()).toBe(1);
  });
});

describe('emergencyPanicPurgeAll', () => {
  test('wipes every row in a single transaction', async () => {
    await enrollUser(makeUser('alice'));
    await enrollUser(makeUser('bob'));
    await insertAuthLog(makeLog('log-1'));
    expect(await getAllEnrolledUsers()).toHaveLength(2);
    expect(await getPendingCount()).toBe(1);

    await emergencyPanicPurgeAll();

    expect(await getAllEnrolledUsers()).toHaveLength(0);
    expect(await getPendingCount()).toBe(0);
  });
});

describe('canonicalAuthPayload', () => {
  test('format is length-delimited and order-stable', () => {
    const a = canonicalAuthPayload('L', 'U', 1, 'success', 0.9, 'H');
    expect(a).toBe('v1|L|U|1|success|0.900000|H');
  });

  test('null similarity serialises as empty string', () => {
    const a = canonicalAuthPayload('L', 'U', 1, 'fail_match', null, 'H');
    expect(a).toBe('v1|L|U|1|fail_match||H');
  });

  test('floating-point similarity is fixed to 6 decimal places', () => {
    const a = canonicalAuthPayload('L', 'U', 1, 'success', 0.1 + 0.2, 'H');
    // 0.1 + 0.2 = 0.30000000000000004 → 0.300000
    expect(a).toBe('v1|L|U|1|success|0.300000|H');
  });
});

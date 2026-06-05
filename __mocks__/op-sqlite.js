// Mock for @op-engineering/op-sqlite that mirrors the real (v16) async API.
// Production code calls: `await db.execute(query, params?)` which returns
// `Promise<QueryResult>` with `{ rows: [...], rowsAffected, insertId, ... }`.
// This mock must NOT use the older `executeAsync` name — that's the bug we
// fixed; production code uses `execute`.

const makeRows = (rows = []) => ({
  rows,
  rowsAffected: rows.length,
  insertId: rows.length > 0 ? 1 : undefined,
});

// In-memory table that lets the canonical app boot path exercise the full
// schema + a couple of real CRUD ops without touching sqlite native code.
const _store = {
  enrolled_users: new Map(),
  auth_logs: new Map(),
};

function evalWhere(row, sql) {
  // Very narrow SQL evaluator: only handles `WHERE col = 'literal'` or
  // `WHERE col = number` — exactly the WHERE clauses our db.ts uses.
  const m = sql.match(/WHERE\s+(\w+)\s*=\s*(?:'([^']*)'|(\d+))/i);
  if (!m) return true;
  const [, col, strVal, numVal] = m;
  const want = strVal !== undefined ? strVal : Number(numVal);
  return row[col] === want;
}

function evalSet(sql) {
  // Extracts `SET col = value` pairs from an UPDATE.
  const setMatch = sql.match(/SET\s+(.+?)\s+WHERE/i);
  if (!setMatch) return {};
  const out = {};
  for (const part of setMatch[1].split(',')) {
    const m = part.trim().match(/^(\w+)\s*=\s*(?:'([^']*)'|(\d+)|(\w+))$/);
    if (!m) continue;
    const [, col, strVal, numVal, ident] = m;
    if (strVal !== undefined) out[col] = strVal;
    else if (numVal !== undefined) out[col] = Number(numVal);
    else if (ident === 'sync_attempts' || ident === 'sync_status') {
      // special-cased to keep tests from having to compute increments
    }
  }
  return out;
}

function handleExecute(query, params = []) {
  const q = query.trim();
  const upper = q.toUpperCase();

  // INSERT OR IGNORE INTO auth_logs ...
  if (upper.startsWith('INSERT') && upper.includes('AUTH_LOGS')) {
    const id = params[0];
    if (!_store.auth_logs.has(id)) {
      _store.auth_logs.set(id, {
        id: params[0],
        user_id: params[1],
        timestamp: params[2],
        result: params[3],
        similarity: params[4],
        vector_hash: params[5],
        idempotency_key: params[6],
        sync_status: params[7],
        sync_attempts: params[8] ?? 0,
        public_key: params[9],
        key_id: params[10],
        signature: params[11],
        created_at: params[12],
      });
    }
    return Promise.resolve(makeRows([]));
  }

  // INSERT INTO enrolled_users ... ON CONFLICT DO UPDATE
  if (upper.startsWith('INSERT') && upper.includes('ENROLLED_USERS')) {
    _store.enrolled_users.set(params[1], {
      id: params[0],
      user_id: params[1],
      name: params[2],
      vector_json: params[3],
      vector_hash: params[4],
      enrolled_at: params[5],
      keystore_alias: params[6],
      thumbnail_b64: params[7] ?? null,
    });
    return Promise.resolve(makeRows([]));
  }

  // SELECT COUNT(*) as cnt FROM auth_logs WHERE sync_status = 'pending'
  // MUST be checked before the generic 'FROM AUTH_LOGS AND PENDING' check
  // below, otherwise the COUNT query matches the pending-logs branch first
  // and returns the wrong shape.
  if (upper.startsWith('SELECT COUNT')) {
    const cnt = [..._store.auth_logs.values()].filter(r => r.sync_status === 'pending').length;
    return Promise.resolve(makeRows([{cnt}]));
  }

  // SELECT * FROM auth_logs WHERE sync_status = 'pending' ORDER BY timestamp ASC LIMIT ?
  if (upper.startsWith('SELECT') && upper.includes('FROM AUTH_LOGS') && upper.includes('PENDING')) {
    const limit = Number(params[0] ?? 50);
    const rows = [..._store.auth_logs.values()]
      .filter(r => r.sync_status === 'pending')
      .sort((a, b) => a.timestamp - b.timestamp)
      .slice(0, limit)
      .map(r => ({...r}));
    return Promise.resolve(makeRows(rows));
  }

  // SELECT * FROM auth_logs ORDER BY timestamp DESC LIMIT ?
  if (upper.startsWith('SELECT') && upper.includes('FROM AUTH_LOGS')) {
    const limit = Number(params[0] ?? 5);
    const rows = [..._store.auth_logs.values()]
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, limit)
      .map(r => ({...r}));
    return Promise.resolve(makeRows(rows));
  }

  // SELECT id, user_id, name, vector_json, vector_hash, enrolled_at, keystore_alias, thumbnail_b64 FROM enrolled_users
  if (upper.startsWith('SELECT') && upper.includes('FROM ENROLLED_USERS')) {
    const rows = [..._store.enrolled_users.values()].map(r => ({...r}));
    return Promise.resolve(makeRows(rows));
  }

  // UPDATE auth_logs SET sync_status = 'synced' WHERE idempotency_key = ?
  if (upper.startsWith('UPDATE') && upper.includes('SYNC_STATUS = ') && upper.includes("'SYNCED'")) {
    const key = params[0];
    let count = 0;
    for (const row of _store.auth_logs.values()) {
      if (row.idempotency_key === key) {
        row.sync_status = 'synced';
        count++;
      }
    }
    return Promise.resolve({rows: [], rowsAffected: count, changes: count});
  }

  // UPDATE auth_logs SET sync_status = CASE ... sync_attempts = sync_attempts + 1 WHERE idempotency_key = ?
  if (upper.startsWith('UPDATE') && upper.includes('SYNC_ATTEMPTS')) {
    const [maxAttempts, key] = params;
    let count = 0;
    for (const row of _store.auth_logs.values()) {
      if (row.idempotency_key === key) {
        row.sync_attempts = (row.sync_attempts ?? 0) + 1;
        if (row.sync_attempts >= maxAttempts) row.sync_status = 'failed';
        count++;
      }
    }
    return Promise.resolve({rows: [], rowsAffected: count, changes: count});
  }

  // DELETE FROM auth_logs WHERE sync_status = 'synced'
  if (upper.startsWith('DELETE') && upper.includes('AUTH_LOGS') && upper.includes('SYNCED')) {
    const before = _store.auth_logs.size;
    for (const [k, v] of [..._store.auth_logs]) {
      if (v.sync_status === 'synced') _store.auth_logs.delete(k);
    }
    return Promise.resolve({rows: [], rowsAffected: before - _store.auth_logs.size, changes: before - _store.auth_logs.size});
  }

  // DELETE FROM auth_logs
  if (upper.startsWith('DELETE') && upper.includes('AUTH_LOGS')) {
    const n = _store.auth_logs.size;
    _store.auth_logs.clear();
    return Promise.resolve({rows: [], rowsAffected: n, changes: n});
  }

  // DELETE FROM enrolled_users WHERE user_id = ?
  // MUST be checked before the unconditional DELETE (the unconditional
  // version would also match this WHERE case otherwise).
  if (upper.startsWith('DELETE') && upper.includes('ENROLLED_USERS') && upper.includes('WHERE')) {
    const uid = params[0];
    const had = _store.enrolled_users.delete(uid);
    return Promise.resolve({rows: [], rowsAffected: had ? 1 : 0, changes: had ? 1 : 0});
  }

  // DELETE FROM enrolled_users
  if (upper.startsWith('DELETE') && upper.includes('ENROLLED_USERS')) {
    const n = _store.enrolled_users.size;
    _store.enrolled_users.clear();
    return Promise.resolve({rows: [], rowsAffected: n, changes: n});
  }

  // DROP TABLE IF EXISTS enrolled_users
  if (upper.startsWith('DROP') && upper.includes('ENROLLED_USERS')) {
    _store.enrolled_users.clear();
    return Promise.resolve(makeRows([]));
  }

  // DROP TABLE IF EXISTS auth_logs
  if (upper.startsWith('DROP') && upper.includes('AUTH_LOGS')) {
    _store.auth_logs.clear();
    return Promise.resolve(makeRows([]));
  }

  // BEGIN / COMMIT / ROLLBACK — accepted as no-ops
  if (/^(BEGIN|COMMIT|ROLLBACK)/i.test(upper)) {
    return Promise.resolve(makeRows([]));
  }

  // CREATE TABLE / CREATE INDEX — accepted as no-ops (we use in-memory store)
  if (upper.startsWith('CREATE')) {
    return Promise.resolve(makeRows([]));
  }

  // PRAGMA — accepted as no-ops
  if (upper.startsWith('PRAGMA')) {
    return Promise.resolve(makeRows([]));
  }

  // Unhandled query — surface it loudly so a real production issue isn't
  // silently swallowed by the mock.
  throw new Error(`op-sqlite mock: unhandled query: ${q.slice(0, 120)}`);
}

const handle = {
  execute: jest.fn((query, params) => handleExecute(query, params)),
  executeSync: jest.fn((query, params) => {
    const r = handleExecute(query, params);
    // mirror sync/async mismatch to surface accidental use
    throw new Error('op-sqlite mock: use execute() (async) in production, not executeSync');
  }),
  close: jest.fn(),
  closeAsync: jest.fn().mockResolvedValue(undefined),
  transaction: jest.fn(async fn => {
    const tx = {execute: q => handleExecute(q)};
    await fn(tx);
  }),
  delete: jest.fn(),
};

module.exports = {
  open: jest.fn(() => handle),
  Storage: jest.fn(),
  IOS_DOCUMENT_PATH: '/tmp',
  IOS_LIBRARY_PATH: '/tmp',
  ANDROID_DATABASE_PATH: '/tmp',
  ANDROID_FILES_PATH: '/tmp',
  ANDROID_EXTERNAL_FILES_PATH: '/tmp',
  __mockHandle: handle,
  __mockStore: _store,
};

/**
 * Cryptographic Audit Chain (Tamper-Evident Local Ledger)
 * ─────────────────────────────────────────────────────────────────────────────
 * Each authentication log entry references the SHA-256 hash of the previous
 * entry, forming a tamper-evident hash chain (like a simplified blockchain).
 *
 * If any entry is modified, deleted, or reordered, the chain breaks and the
 * integrity check fails — providing strong evidence of log tampering.
 *
 * This is entirely local and offline — no consensus mechanism needed.
 * The chain can be exported and independently verified by auditors.
 *
 * Structure:
 *   block_n.prev_hash = SHA256(block_n-1.id + block_n-1.payload + block_n-1.prev_hash)
 *
 * Genesis block has prev_hash = SHA256("ZERO_NETWORK_GENESIS").
 */

import {getDB} from '../database/db';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface ChainBlock {
  blockId: string;
  logId: string;
  prevHash: string;
  blockHash: string;
  height: number;
  createdAt: number;
}

export interface ChainVerifyResult {
  valid: boolean;
  blocksVerified: number;
  firstBrokenAt?: number; // block height where chain breaks
  reason: string;
}

// ─── Genesis hash ─────────────────────────────────────────────────────────────

const GENESIS_PREV_HASH_INPUT = 'ZERO_NETWORK_GENESIS_v1';

async function genesisHash(): Promise<string> {
  return _sha256Hex(GENESIS_PREV_HASH_INPUT);
}

// ─── Chain operations ─────────────────────────────────────────────────────────

/**
 * Append a new block to the chain for the given auth log entry.
 * Must be called immediately after inserting the log row.
 */
export async function appendChainBlock(logId: string, logPayloadJson: string): Promise<ChainBlock> {
  const db = getDB();

  // Get current chain tip
  const tipRow = await db.executeAsync(
    'SELECT block_hash, height FROM audit_chain ORDER BY height DESC LIMIT 1',
    [],
  );

  const prevHash = tipRow.rows && tipRow.rows.length > 0
    ? tipRow.rows[0].block_hash
    : await genesisHash();

  const height = tipRow.rows && tipRow.rows.length > 0
    ? tipRow.rows[0].height + 1
    : 0;

  // Compute this block's hash
  const blockPayload = `${logId}|${logPayloadJson}|${prevHash}`;
  const blockHash = await _sha256Hex(blockPayload);
  const blockId = `block_${height}_${blockHash.slice(0, 8)}`;

  const block: ChainBlock = {
    blockId,
    logId,
    prevHash,
    blockHash,
    height,
    createdAt: Date.now(),
  };

  await db.executeAsync(
    `INSERT INTO audit_chain (block_id, log_id, prev_hash, block_hash, height, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [blockId, logId, prevHash, blockHash, height, block.createdAt],
  );

  return block;
}

/**
 * Verify the entire chain from genesis to the current tip.
 * Returns a result indicating if the chain is intact.
 */
export async function verifyAuditChain(): Promise<ChainVerifyResult> {
  const db = getDB();
  const rows = await db.executeAsync(
    'SELECT * FROM audit_chain ORDER BY height ASC',
    [],
  );

  if (!rows.rows || rows.rows.length === 0) {
    return {valid: true, blocksVerified: 0, reason: 'chain_empty'};
  }

  let expectedPrevHash = await genesisHash();
  let blocksVerified = 0;

  for (let i = 0; i < rows.rows.length; i++) {
    const block = rows.rows[i];

    // Check prev_hash linkage
    if (block.prev_hash !== expectedPrevHash) {
      return {
        valid: false,
        blocksVerified,
        firstBrokenAt: block.height,
        reason: `prev_hash mismatch at height ${block.height}`,
      };
    }

    // Fetch the original log payload for re-hashing
    const logRow = await db.executeAsync(
      'SELECT id, user_id, timestamp, result, similarity, vector_hash, signature FROM auth_logs WHERE id = ?',
      [block.log_id],
    );

    if (!logRow.rows || logRow.rows.length === 0) {
      return {
        valid: false,
        blocksVerified,
        firstBrokenAt: block.height,
        reason: `log entry missing for block at height ${block.height}`,
      };
    }

    // Construct canonical payload exactly matching AuthScreen insertion
    // This fixes audit chain mutation by ensuring deterministic JSON serialization
    const row = logRow.rows[0];
    const immutablePayload = {
      id: row.id,
      user_id: row.user_id,
      timestamp: row.timestamp,
      result: row.result,
      similarity: row.similarity,
      vector_hash: row.vector_hash,
      signature: row.signature,
    };
    const logPayloadJson = JSON.stringify(immutablePayload);
    const recomputedHash = await _sha256Hex(`${block.log_id}|${logPayloadJson}|${block.prev_hash}`);

    if (recomputedHash !== block.block_hash) {
      return {
        valid: false,
        blocksVerified,
        firstBrokenAt: block.height,
        reason: `block_hash tampered at height ${block.height}`,
      };
    }

    expectedPrevHash = block.block_hash;
    blocksVerified++;
  }

  return {valid: true, blocksVerified, reason: 'chain_intact'};
}

/**
 * Export the full chain as a JSON array for external auditing.
 */
export async function exportChain(): Promise<ChainBlock[]> {
  const db = getDB();
  const rows = await db.executeAsync(
    'SELECT * FROM audit_chain ORDER BY height ASC',
    [],
  );

  const chain: ChainBlock[] = [];
  for (let i = 0; i < (rows.rows?.length ?? 0); i++) {
    const r = rows.rows![i];
    chain.push({
      blockId: r.block_id,
      logId: r.log_id,
      prevHash: r.prev_hash,
      blockHash: r.block_hash,
      height: r.height,
      createdAt: r.created_at,
    });
  }
  return chain;
}

async function _sha256Hex(input: string): Promise<string> {
  const buf = await globalThis.crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(input),
  );
  return Array.from(new Uint8Array(buf))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

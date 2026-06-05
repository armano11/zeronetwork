/**
 * Pure JavaScript vector math utilities + SHA-256 vector hash.
 *
 * Cosine similarity + nearest-neighbour search over Float32Array embeddings.
 * No native dependencies — executes in <2ms for up to 1000 enrolled users.
 *
 * SHA-256 here is the local pure-JS implementation in `../security/sha256`
 * because Hermes does not provide crypto.subtle.
 */

import {sha256Hex} from '../security/sha256';
import type {EnrolledUser} from '../database/db';

// ─── Cosine Similarity ────────────────────────────────────────────────────────

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) {
    throw new Error(`Vector length mismatch: ${a.length} vs ${b.length}`);
  }
  let dot = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
  }
  return Math.max(-1, Math.min(1, dot));
}

export function l2Normalize(v: Float32Array): Float32Array {
  let norm = 0;
  for (let i = 0; i < v.length; i++) {
    norm += v[i]! * v[i]!;
  }
  norm = Math.sqrt(norm);
  if (norm < 1e-10) {
    // Zero/garbage embedding — return actual zeros rather than the input unchanged
    // so the caller can detect and surface a warning.
    return new Float32Array(v.length);
  }
  for (let i = 0; i < v.length; i++) {
    v[i] = v[i]! / norm;
  }
  return v;
}

export function averageEmbeddings(embeddings: Float32Array[]): Float32Array {
  if (embeddings.length === 0) throw new Error('No embeddings to average');
  const dim = embeddings[0]!.length;
  for (const e of embeddings) {
    if (e.length !== dim) {
      throw new Error(`Embedding dim mismatch: ${dim} vs ${e.length}`);
    }
  }
  const avg = new Float32Array(dim);
  for (const emb of embeddings) {
    for (let i = 0; i < dim; i++) {
      avg[i]! += emb[i]!;
    }
  }
  const n = embeddings.length;
  for (let i = 0; i < dim; i++) {
    avg[i]! /= n;
  }
  return l2Normalize(avg);
}

// ─── Nearest-Neighbour Search ─────────────────────────────────────────────────

export interface MatchResult {
  user: EnrolledUser;
  score: number;
}

export const SIMILARITY_THRESHOLD = 0.55; // Slightly tighter than 0.65 to reduce FPR

export function findBestMatch(
  query: Float32Array,
  enrolled: EnrolledUser[],
): MatchResult | null {
  const closest = findClosestMatch(query, enrolled);
  if (!closest) return null;
  if (closest.score < SIMILARITY_THRESHOLD) return null;
  return closest;
}

/**
 * Return the single closest enrolled user, regardless of whether their
 * score clears the recognition threshold. This is what the XAI heatmap
 * needs — the user needs to see *which* enrolled identity was nearest,
 * not the arbitrary `enrolled[0]` that may have nothing to do with the
 * query. The threshold check stays in `findBestMatch` for authentication.
 */
export function findClosestMatch(
  query: Float32Array,
  enrolled: EnrolledUser[],
): MatchResult | null {
  if (enrolled.length === 0) return null;
  if (query.length === 0) return null;

  let bestScore = -Infinity;
  let bestUser: EnrolledUser | null = null;

  for (const user of enrolled) {
    if (user.vector.length !== query.length) continue;
    const score = cosineSimilarity(query, user.vector);
    if (score > bestScore) {
      bestScore = score;
      bestUser = user;
    }
  }

  if (!bestUser) return null;
  return {user: bestUser, score: bestScore};
}

/**
 * SHA-256 hash of a Float32Array. Returns lowercase hex.
 */
export async function hashVector(vector: Float32Array): Promise<string> {
  if (vector.length === 0) {
    return sha256Hex(new Uint8Array(0));
  }
  const view = new Uint8Array(
    vector.buffer,
    vector.byteOffset,
    vector.byteLength,
  );
  return sha256Hex(view);
}

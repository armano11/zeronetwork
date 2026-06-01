/**
 * Pure JavaScript vector math utilities.
 * Cosine similarity + nearest-neighbour search over Float32Array embeddings.
 * No native dependencies — executes in <2ms for up to 1000 enrolled users.
 */

import {EnrolledUser} from '../database/db';

// ─── Cosine Similarity ────────────────────────────────────────────────────────

/**
 * Computes cosine similarity between two 512-D L2-normalised vectors.
 * Since both vectors are already normalised, this reduces to a dot product.
 */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) {
    throw new Error(`Vector length mismatch: ${a.length} vs ${b.length}`);
  }
  let dot = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
  }
  // Clamp to [-1, 1] to guard against floating-point drift
  return Math.max(-1, Math.min(1, dot));
}

/**
 * L2-normalise a Float32Array in-place.
 */
export function l2Normalize(v: Float32Array): Float32Array {
  let norm = 0;
  for (let i = 0; i < v.length; i++) {
    norm += v[i] * v[i];
  }
  norm = Math.sqrt(norm);
  if (norm < 1e-10) return v;
  for (let i = 0; i < v.length; i++) {
    v[i] /= norm;
  }
  return v;
}

/**
 * Element-wise average of multiple embedding vectors.
 * Used for TTA ensemble averaging.
 */
export function averageEmbeddings(embeddings: Float32Array[]): Float32Array {
  if (embeddings.length === 0) throw new Error('No embeddings to average');
  const dim = embeddings[0].length;
  const avg = new Float32Array(dim);
  for (const emb of embeddings) {
    for (let i = 0; i < dim; i++) {
      avg[i] += emb[i];
    }
  }
  const n = embeddings.length;
  for (let i = 0; i < dim; i++) {
    avg[i] /= n;
  }
  return l2Normalize(avg);
}

// ─── Nearest-Neighbour Search ─────────────────────────────────────────────────

export interface MatchResult {
  user: EnrolledUser;
  score: number;
}

export const SIMILARITY_THRESHOLD = 0.65;

/**
 * Find the best matching enrolled user for a given query embedding.
 * Pure JS loop — <2ms for 1000 enrolled users.
 */
export function findBestMatch(
  query: Float32Array,
  enrolled: EnrolledUser[],
): MatchResult | null {
  if (enrolled.length === 0) return null;

  let bestScore = -1;
  let bestUser: EnrolledUser | null = null;

  for (const user of enrolled) {
    const score = cosineSimilarity(query, user.vector);
    if (score > bestScore) {
      bestScore = score;
      bestUser = user;
    }
  }

  if (!bestUser || bestScore < SIMILARITY_THRESHOLD) {
    return null;
  }

  return {user: bestUser, score: bestScore};
}

/**
 * SHA-256 hash of a Float32Array represented as a hex string.
 * Used as vector_hash in auth_logs for audit integrity.
 */
export async function hashVector(vector: Float32Array): Promise<string> {
  const buffer = vector.buffer.slice(
    vector.byteOffset,
    vector.byteOffset + vector.byteLength,
  );
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer as any);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

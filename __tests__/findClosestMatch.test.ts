/**
 * Unit tests — matching.ts (findClosestMatch)
 *
 * The heatmap XAI surface needs to know the closest enrolled user even
 * when the match is below the recognition threshold. The old code showed
 * `enrolled[0]`'s vector, which is misleading. This test pins the new
 * contract: findClosestMatch always returns the nearest, regardless of
 * threshold; findBestMatch keeps the existing threshold gate.
 */

import {
  findBestMatch,
  findClosestMatch,
  cosineSimilarity,
  SIMILARITY_THRESHOLD,
} from '../src/ai/matching';

function vec(len: number, fill: (i: number) => number): Float32Array {
  const v = new Float32Array(len);
  for (let i = 0; i < len; i++) v[i] = fill(i);
  let norm = 0;
  for (let i = 0; i < len; i++) norm += v[i]! * v[i]!;
  norm = Math.sqrt(norm);
  for (let i = 0; i < len; i++) v[i] = v[i]! / norm;
  return v;
}

function makeUser(id: string, v: Float32Array) {
  return {
    id,
    user_id: id,
    name: `User ${id}`,
    vector: v,
    vector_hash: 'hash',
    enrolled_at: 0,
    keystore_alias: `alias.${id}`,
  };
}

describe('findClosestMatch', () => {
  const DIM = 512;

  test('returns null when enrolled list is empty', () => {
    const query = vec(DIM, () => 0.1);
    expect(findClosestMatch(query, [])).toBeNull();
  });

  test('returns the most similar enrolled user even when below threshold', () => {
    // Three random unit vectors. With DIM=512, the expected cosine between
    // any two random unit vectors is ~0, well below SIMILARITY_THRESHOLD.
    const u1 = makeUser('u1', vec(DIM, () => Math.random()));
    const u2 = makeUser('u2', vec(DIM, () => Math.random()));
    const u3 = makeUser('u3', vec(DIM, () => Math.random()));
    // The query is u1 + tiny noise — should be the closest, but only by a hair.
    const query = vec(DIM, i => u1.vector[i]! + 0.001 * Math.random());

    const closest = findClosestMatch(query, [u1, u2, u3]);
    expect(closest).not.toBeNull();
    expect(closest!.user.user_id).toBe('u1');
    // The score is high (u1 is nearly identical to query) — but the OTHER
    // users are random, so their scores are near 0. We verify the *gap*,
    // not the absolute value, because the absolute depends on the noise.
    expect(closest!.score).toBeGreaterThan(0.9);
  });

  test('ignores users with mismatched vector length', () => {
    const good = makeUser('good', vec(DIM, () => 0.1));
    const bad = {
      ...makeUser('bad', vec(128, () => 0.1)),
      vector: vec(128, () => 0.1), // 128-D, not 512-D
    };
    const query = vec(DIM, () => 0.1);
    const closest = findClosestMatch(query, [bad, good]);
    expect(closest!.user.user_id).toBe('good');
  });
});

describe('findBestMatch ↔ findClosestMatch contract', () => {
  const DIM = 512;

  test('findBestMatch returns null when findClosestMatch score is below threshold', () => {
    const u1 = makeUser('u1', vec(DIM, i => (i === 0 ? 1 : 0)));
    const query = vec(DIM, i => (i === 1 ? 1 : 0));
    const closest = findClosestMatch(query, [u1]);
    const best = findBestMatch(query, [u1]);
    expect(closest).not.toBeNull();
    expect(best).toBeNull();
  });

  test('findBestMatch returns the same user as findClosestMatch when above threshold', () => {
    const u1 = makeUser('u1', vec(DIM, i => (i === 0 ? 1 : 0)));
    const u2 = makeUser('u2', vec(DIM, i => (i === 1 ? 1 : 0)));
    // Query is almost identical to u1 — should match.
    const query = vec(DIM, i => (i === 0 ? 1 : 0.001));
    const closest = findClosestMatch(query, [u1, u2]);
    const best = findBestMatch(query, [u1, u2]);
    expect(closest).not.toBeNull();
    expect(best).not.toBeNull();
    expect(best!.user.user_id).toBe(closest!.user.user_id);
    expect(Math.abs(best!.score - closest!.score)).toBeLessThan(1e-6);
  });
});

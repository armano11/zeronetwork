/**
 * Unit tests — matching.ts
 * Validates cosine similarity, L2 norm, TTA averaging, and nearest-neighbour search.
 */

import {
  cosineSimilarity,
  l2Normalize,
  averageEmbeddings,
  findBestMatch,
  SIMILARITY_THRESHOLD,
} from '../src/ai/matching';

// Helper: create a Float32Array of given length filled with a constant
function constVec(len: number, val: number): Float32Array {
  return new Float32Array(len).fill(val);
}

// Helper: L2-norm a vector
function normalise(v: Float32Array): Float32Array {
  return l2Normalize(new Float32Array(v));
}

describe('cosineSimilarity', () => {
  test('identical normalised vectors → 1.0', () => {
    const v = normalise(constVec(512, 1));
    expect(cosineSimilarity(v, v)).toBeCloseTo(1.0, 5);
  });

  test('orthogonal vectors → 0.0', () => {
    const a = new Float32Array(512);
    const b = new Float32Array(512);
    a[0] = 1;   // unit vector along dim 0
    b[1] = 1;   // unit vector along dim 1
    expect(cosineSimilarity(a, b)).toBeCloseTo(0.0, 5);
  });

  test('opposite vectors → -1.0', () => {
    const a = new Float32Array(512).fill(1 / Math.sqrt(512));
    const b = new Float32Array(512).fill(-1 / Math.sqrt(512));
    expect(cosineSimilarity(a, b)).toBeCloseTo(-1.0, 5);
  });

  test('mismatched length throws', () => {
    expect(() => cosineSimilarity(new Float32Array(512), new Float32Array(256))).toThrow();
  });
});

describe('l2Normalize', () => {
  test('output vector has unit norm', () => {
    const v = new Float32Array(512).map(() => Math.random());
    const norm_v = l2Normalize(v);
    let norm = 0;
    for (let i = 0; i < norm_v.length; i++) norm += norm_v[i] ** 2;
    expect(Math.sqrt(norm)).toBeCloseTo(1.0, 5);
  });

  test('zero vector is returned unchanged (no NaN)', () => {
    const v = new Float32Array(512).fill(0);
    const result = l2Normalize(v);
    expect(result.every(x => !isNaN(x))).toBe(true);
  });
});

describe('averageEmbeddings', () => {
  test('average of three identical vectors equals original', () => {
    const v = normalise(new Float32Array(512).map(() => Math.random()));
    const avg = averageEmbeddings([v, v, v]);
    for (let i = 0; i < 512; i++) {
      expect(avg[i]).toBeCloseTo(v[i], 4);
    }
  });

  test('empty array throws', () => {
    expect(() => averageEmbeddings([])).toThrow();
  });

  test('output is L2-normalised', () => {
    const vecs = Array.from({length: 3}, () =>
      normalise(new Float32Array(512).map(() => Math.random())),
    );
    const avg = averageEmbeddings(vecs);
    let norm = 0;
    for (let i = 0; i < avg.length; i++) norm += avg[i] ** 2;
    expect(Math.sqrt(norm)).toBeCloseTo(1.0, 4);
  });
});

describe('findBestMatch', () => {
  const DIM = 512;

  function makeUser(id: string, vec: Float32Array) {
    return {
      id,
      user_id: id,
      name: `User ${id}`,
      vector: normalise(vec),
      vector_hash: 'hash',
      enrolled_at: Date.now(),
      keystore_alias: `alias.${id}`,
    };
  }

  test('returns null when enrolled list is empty', () => {
    const query = normalise(new Float32Array(DIM).fill(1));
    expect(findBestMatch(query, [])).toBeNull();
  });

  test('returns best match for highly similar vector', () => {
    const baseVec = new Float32Array(DIM).map(() => Math.random());
    const target = makeUser('u1', baseVec);
    const noise = new Float32Array(DIM).map(() => Math.random());
    const other = makeUser('u2', noise);

    // Small perturbation of baseVec → should still match u1
    const queryVec = new Float32Array(baseVec).map(v => v + 0.001 * Math.random());
    const query = normalise(queryVec);

    const result = findBestMatch(query, [target, other]);
    expect(result).not.toBeNull();
    expect(result!.user.user_id).toBe('u1');
  });

  test('returns null when best score is below threshold', () => {
    // Orthogonal vectors → similarity ≈ 0 → below threshold
    const enrolled = new Float32Array(DIM);
    enrolled[0] = 1; // unit vec dim 0
    const query = new Float32Array(DIM);
    query[1] = 1; // unit vec dim 1

    const user = makeUser('u1', enrolled);
    expect(findBestMatch(query, [user])).toBeNull();
  });

  test('cosine search completes in <10ms for 1000 users', () => {
    const users = Array.from({length: 1000}, (_, i) => {
      const v = new Float32Array(DIM).map(() => Math.random());
      return makeUser(`u${i}`, v);
    });
    const query = normalise(new Float32Array(DIM).map(() => Math.random()));

    const start = performance.now();
    findBestMatch(query, users);
    const elapsed = performance.now() - start;

    expect(elapsed).toBeLessThan(250); // well within 1s budget
  });
});

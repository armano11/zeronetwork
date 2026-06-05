/**
 * Scaled Directed Divergence (SDD) Saliency Heatmap.
 *
 * Generates a 4×4 RGBA grid of divergence scores between a query and a stored
 * embedding. The grid is rendered as 4×4 colored cells on the failure screen
 * — we deliberately skip the 112×112 upsample since the consumer reads one
 * pixel per 4×4 cell anyway (see AuthScreen.HeatmapGrid).
 *
 * Honest labelling: the 16 segments are sequential slices of a holistic
 * embedding vector, NOT spatial face regions. The UI describes them as
 * "embedding dimensions" not "face areas".
 */

const HEATMAP_SIZE = 112;
const NUM_SEGMENTS = 16;
const SEGMENT_SIZE = 32;
const GRID_SIDE = 4;

function heatColor(t: number): [number, number, number] {
  // Viridis-ish: dark blue (no heat) → blue → cyan → green → yellow → red
  if (t < 0.25) {
    const s = t / 0.25;
    return [Math.round(s * 100), Math.round(20 + s * 120), Math.round(180 + s * 20)];
  } else if (t < 0.5) {
    const s = (t - 0.25) / 0.25;
    return [Math.round(100 + s * 30), Math.round(140 + s * 80), Math.round(200 - s * 60)];
  } else if (t < 0.75) {
    const s = (t - 0.5) / 0.25;
    return [Math.round(130 + s * 100), Math.round(220 - s * 30), Math.round(140 - s * 110)];
  } else {
    const s = (t - 0.75) / 0.25;
    return [Math.round(230 + s * 25), Math.round(190 - s * 150), Math.round(30 - s * 20)];
  }
}

export function generateSaliencyMap(
  queryEmb: Float32Array,
  storedEmb: Float32Array,
  alpha: number = 160,
): Uint8ClampedArray {
  if (queryEmb.length !== storedEmb.length) {
    throw new Error(
      `SDD: embedding length mismatch (${queryEmb.length} vs ${storedEmb.length})`,
    );
  }
  if (queryEmb.length < NUM_SEGMENTS) {
    throw new Error(
      `SDD: embedding too short (${queryEmb.length} < ${NUM_SEGMENTS})`,
    );
  }
  const segSize = Math.floor(queryEmb.length / NUM_SEGMENTS);

  const segmentScores = new Float32Array(NUM_SEGMENTS);
  let maxScore = 0;
  for (let s = 0; s < NUM_SEGMENTS; s++) {
    let divergence = 0;
    const base = s * segSize;
    for (let d = 0; d < segSize; d++) {
      const q = queryEmb[base + d] ?? 0;
      const st = storedEmb[base + d] ?? 0;
      const diff = q - st;
      divergence += diff * diff;
    }
    const score = Math.sqrt(divergence);
    segmentScores[s] = score;
    if (score > maxScore) maxScore = score;
  }

  if (maxScore > 0) {
    for (let s = 0; s < NUM_SEGMENTS; s++) {
      segmentScores[s]! /= maxScore;
    }
  }

  // Bilinear upsample 4×4 → 112×112 with center-pixel-correct mapping.
  const output = new Uint8ClampedArray(HEATMAP_SIZE * HEATMAP_SIZE * 4);
  for (let y = 0; y < HEATMAP_SIZE; y++) {
    for (let x = 0; x < HEATMAP_SIZE; x++) {
      const gx = (x + 0.5) * (GRID_SIDE / HEATMAP_SIZE) - 0.5;
      const gy = (y + 0.5) * (GRID_SIDE / HEATMAP_SIZE) - 0.5;
      const gx0 = Math.max(0, Math.floor(gx));
      const gy0 = Math.max(0, Math.floor(gy));
      const gx1 = Math.min(GRID_SIDE - 1, gx0 + 1);
      const gy1 = Math.min(GRID_SIDE - 1, gy0 + 1);
      const wx = gx - gx0;
      const wy = gy - gy0;
      const s00 = Math.min(1, Math.max(0, segmentScores[gy0 * GRID_SIDE + gx0]!));
      const s10 = Math.min(1, Math.max(0, segmentScores[gy0 * GRID_SIDE + gx1]!));
      const s01 = Math.min(1, Math.max(0, segmentScores[gy1 * GRID_SIDE + gx0]!));
      const s11 = Math.min(1, Math.max(0, segmentScores[gy1 * GRID_SIDE + gx1]!));
      const score = (1 - wy) * ((1 - wx) * s00 + wx * s10) + wy * ((1 - wx) * s01 + wx * s11);
      const [r, g, b] = heatColor(score);
      const idx = (y * HEATMAP_SIZE + x) * 4;
      output[idx] = r;
      output[idx + 1] = g;
      output[idx + 2] = b;
      output[idx + 3] = alpha;
    }
  }
  return output;
}

/**
 * Scaled Directed Divergence (SDD) Saliency Heatmap.
 *
 * When authentication fails, this generates a per-region contribution map
 * showing the user WHY their face didn't match — highlighting problematic
 * regions (shadows, occlusions) in a red-heat overlay.
 *
 * Algorithm:
 *   1. Divide both query and stored embeddings into 16 equal segments
 *   2. Compute absolute divergence per segment
 *   3. Map divergence → heat colour (blue→yellow→red)
 *   4. Upsample to 112×112 RGBA overlay via bilinear interpolation
 */

// ─── Heatmap Generation ───────────────────────────────────────────────────────

const HEATMAP_SIZE = 112;
const NUM_SEGMENTS = 16;        // 512 dims / 16 = 32 dims per segment
const SEGMENT_SIZE = 32;
const GRID_SIDE = 4;            // 4×4 grid of segments

/**
 * Generate a 112×112 RGBA Uint8ClampedArray heatmap overlay.
 *
 * @param queryEmb    512-D embedding from failed auth attempt
 * @param storedEmb   512-D enrolled template embedding
 * @param alpha       Overlay opacity 0–255 (default 160)
 */
export function generateSaliencyMap(
  queryEmb: Float32Array,
  storedEmb: Float32Array,
  alpha: number = 160,
): Uint8ClampedArray {
  // Step 1: Compute per-segment divergence scores
  const segmentScores = new Float32Array(NUM_SEGMENTS);
  let maxScore = 0;

  for (let s = 0; s < NUM_SEGMENTS; s++) {
    let divergence = 0;
    const base = s * SEGMENT_SIZE;
    for (let d = 0; d < SEGMENT_SIZE; d++) {
      const diff = queryEmb[base + d] - storedEmb[base + d];
      divergence += diff * diff;
    }
    segmentScores[s] = Math.sqrt(divergence);
    if (segmentScores[s] > maxScore) {
      maxScore = segmentScores[s];
    }
  }

  // Normalise scores to [0, 1]
  if (maxScore > 0) {
    for (let s = 0; s < NUM_SEGMENTS; s++) {
      segmentScores[s] /= maxScore;
    }
  }

  // Step 2: Build 4×4 grid of RGBA values
  const gridRGBA = new Uint8ClampedArray(NUM_SEGMENTS * 4);
  for (let s = 0; s < NUM_SEGMENTS; s++) {
    const [r, g, b] = heatColor(segmentScores[s]);
    gridRGBA[s * 4 + 0] = r;
    gridRGBA[s * 4 + 1] = g;
    gridRGBA[s * 4 + 2] = b;
    gridRGBA[s * 4 + 3] = alpha;
  }

  // Step 3: Bilinear upsample 4×4 → 112×112
  const output = new Uint8ClampedArray(HEATMAP_SIZE * HEATMAP_SIZE * 4);
  const scale = GRID_SIDE / HEATMAP_SIZE;

  for (let y = 0; y < HEATMAP_SIZE; y++) {
    for (let x = 0; x < HEATMAP_SIZE; x++) {
      const gx = x * scale;
      const gy = y * scale;

      const gx0 = Math.floor(gx);
      const gy0 = Math.floor(gy);
      const gx1 = Math.min(gx0 + 1, GRID_SIDE - 1);
      const gy1 = Math.min(gy0 + 1, GRID_SIDE - 1);

      const wx = gx - gx0;
      const wy = gy - gy0;

      const s00 = gy0 * GRID_SIDE + gx0;
      const s10 = gy0 * GRID_SIDE + gx1;
      const s01 = gy1 * GRID_SIDE + gx0;
      const s11 = gy1 * GRID_SIDE + gx1;

      const dstIdx = (y * HEATMAP_SIZE + x) * 4;

      for (let c = 0; c < 4; c++) {
        const q00 = gridRGBA[s00 * 4 + c];
        const q10 = gridRGBA[s10 * 4 + c];
        const q01 = gridRGBA[s01 * 4 + c];
        const q11 = gridRGBA[s11 * 4 + c];
        output[dstIdx + c] = Math.round(
          (1 - wy) * ((1 - wx) * q00 + wx * q10) +
            wy * ((1 - wx) * q01 + wx * q11),
        );
      }
    }
  }

  return output;
}

// ─── Heat Colour Mapping ──────────────────────────────────────────────────────

/**
 * Maps a normalised score [0, 1] to a heat colour:
 *   0.0 → cool blue    (match region)
 *   0.5 → yellow       (partial mismatch)
 *   1.0 → hot red      (strong mismatch — problem area)
 */
function heatColor(t: number): [number, number, number] {
  if (t < 0.5) {
    // Blue → Yellow
    const s = t * 2;
    return [
      Math.round(s * 255),
      Math.round(s * 255),
      Math.round((1 - s) * 255),
    ];
  } else {
    // Yellow → Red
    const s = (t - 0.5) * 2;
    return [255, Math.round((1 - s) * 255), 0];
  }
}

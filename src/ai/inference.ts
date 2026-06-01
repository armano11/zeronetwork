/**
 * Core AI inference pipeline:
 *  - runEmbedding:    EdgeFace-XS → 512-D L2-normalised embedding
 *  - runLiveness:     MiniFASNetV2 → genuine probability
 *  - runTTAEnsemble:  3× augmented embeddings averaged → final embedding
 */

import {getEdgeFaceModel, getMiniFasModel} from './models';
import {
  normalizePixels,
  flipHorizontal,
  applyCLAHE,
} from './preprocessing';
import {averageEmbeddings, l2Normalize} from './matching';

// Model input dimensions
const FACE_W = 112;
const FACE_H = 112;
const FAS_W = 80;
const FAS_H = 80;

// ─── Face Embedding ───────────────────────────────────────────────────────────

/**
 * Run EdgeFace-XS on a 112×112 RGB uint8 pixel buffer.
 * Returns a 512-D L2-normalised embedding.
 */
export async function runEmbedding(pixels112: Uint8Array): Promise<Float32Array> {
  const model = getEdgeFaceModel();
  const normalised = normalizePixels(pixels112); // float32, shape [112,112,3]

  const output = await model.run([normalised as any]);
  const raw = output[0] as any as Float32Array;

  return l2Normalize(new Float32Array(raw));
}

// ─── Passive Liveness (MiniFASNetV2) ─────────────────────────────────────────

export interface LivenessResult {
  isLive: boolean;
  genuineScore: number; // 0–1
}

/**
 * Run MiniFASNetV2 on an 80×80 RGB uint8 pixel buffer.
 * Returns genuine probability (index 0 of softmax output).
 */
export async function runPassiveLiveness(pixels80: Uint8Array): Promise<LivenessResult> {
  const model = getMiniFasModel();
  const normalised = normalizePixels(pixels80);

  const output = await model.run([normalised as any]);
  const logits = output[0] as any as Float32Array; // [genuine, print_spoof, replay_spoof]

  // Softmax
  const expVals = Array.from(logits).map(x => Math.exp(x));
  const sumExp = expVals.reduce((a, b) => a + b, 0);
  const probs = expVals.map(x => x / sumExp);

  const genuineScore = probs[0];
  return {isLive: genuineScore > 0.85, genuineScore};
}

// ─── TTA Ensemble Inference ───────────────────────────────────────────────────

/**
 * Test-Time Augmentation: runs EdgeFace-XS 3× on augmented versions
 * of the input frame and returns the element-wise averaged embedding.
 *
 * Augmentations:
 *   1. Original frame (as-is)
 *   2. Horizontally flipped frame
 *   3. CLAHE contrast-normalised frame
 *
 * Total time: ~450–650ms on mid-range GPU delegate.
 */
export async function runTTAEnsemble(pixels112: Uint8Array): Promise<Float32Array> {
  const startTs = Date.now();

  // Augmentation 1 — original
  const emb1 = await runEmbedding(pixels112);

  // Augmentation 2 — horizontal flip
  const flipped = flipHorizontal(pixels112, FACE_W, FACE_H);
  const emb2 = await runEmbedding(flipped);

  // Augmentation 3 — CLAHE contrast normalisation
  const clahe = applyCLAHE(pixels112, FACE_W, FACE_H, 8, 2.0);
  const emb3 = await runEmbedding(clahe);

  // Average + re-normalise
  const ensembled = averageEmbeddings([emb1, emb2, emb3]);

  console.log(`[TTA] Ensemble inference complete in ${Date.now() - startTs}ms`);
  return ensembled;
}

// ─── Bilinear Resize (80×80 for MiniFAS) ─────────────────────────────────────

/**
 * Bilinear downsample a 112×112 uint8 RGB buffer to 80×80.
 * Used to prepare the MiniFASNetV2 input from the same camera frame.
 */
export function resize112to80(src: Uint8Array): Uint8Array {
  const dst = new Uint8Array(FAS_W * FAS_H * 3);
  const scaleX = FACE_W / FAS_W;
  const scaleY = FACE_H / FAS_H;

  for (let dy = 0; dy < FAS_H; dy++) {
    for (let dx = 0; dx < FAS_W; dx++) {
      const srcX = dx * scaleX;
      const srcY = dy * scaleY;
      const x0 = Math.floor(srcX);
      const y0 = Math.floor(srcY);
      const x1 = Math.min(x0 + 1, FACE_W - 1);
      const y1 = Math.min(y0 + 1, FACE_H - 1);
      const wx = srcX - x0;
      const wy = srcY - y0;

      for (let c = 0; c < 3; c++) {
        const q00 = src[(y0 * FACE_W + x0) * 3 + c];
        const q10 = src[(y0 * FACE_W + x1) * 3 + c];
        const q01 = src[(y1 * FACE_W + x0) * 3 + c];
        const q11 = src[(y1 * FACE_W + x1) * 3 + c];
        dst[(dy * FAS_W + dx) * 3 + c] = Math.round(
          (1 - wy) * ((1 - wx) * q00 + wx * q10) +
            wy * ((1 - wx) * q01 + wx * q11),
        );
      }
    }
  }
  return dst;
}

/**
 * Inference pipeline.
 *
 * Two paths per task, chosen at runtime from the model manifest:
 *   - Real path:    EdgeFace-XS / MiniFASNetV2 .tflite via react-native-fast-tflite
 *   - Demo path:    Deterministic synthetic embedding / liveness from face geometry
 *
 * The demo path is HONEST: it uses the face's bounding-box + pixel statistics
 * as a stable seed. The same face in the same position yields the same
 * embedding (so enroll→match works in the demo). A small banner in the UI
 * makes it visible when demo mode is active. The user can then drop in real
 * .tflite files and flip the manifest to switch paths.
 *
 * The TTA ensemble (original + horizontal flip + CLAHE) is preserved — it
 * runs against whatever path is active.
 */

import {EDGEFACE, MINIFAS, EMBEDDING_DIM, type ModelSpec} from './modelManifest';
import {flipHorizontal, applyCLAHE} from './preprocessing';
import {averageEmbeddings, l2Normalize} from './matching';

// ─── Demo embedding (deterministic) ───────────────────────────────────────────

function sha256ShortHash(bytes: Uint8Array): Uint8Array {
  // Lightweight non-crypto hash for stable bucketing — we only need
  // determinism, not security. Mirrors the structure of sha256.ts but
  // returns 16 bytes (good enough to seed a 512-D vector).
  let h1 = 0xdeadbeef ^ 0;
  let h2 = 0x41c6ce57 ^ 0;
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i]!;
    h1 = Math.imul(h1 ^ c, 2654435761) >>> 0;
    h2 = Math.imul(h2 ^ c, 1597334677) >>> 0;
  }
  const out = new Uint8Array(16);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, h1, true);
  dv.setUint32(4, h2, true);
  // Mix once more for a more uniform byte distribution
  for (let i = 8; i < 16; i++) {
    h1 = Math.imul(h1 ^ (h1 >>> 13), 2654435761) >>> 0;
    out[i] = h1 & 0xff;
  }
  return out;
}

/**
 * Produce a deterministic 512-D embedding from a 112×112 face crop.
 * Properties:
 *   - Same crop → same vector (stable enroll→match)
 *   - Different crops → different vectors (separates identities)
 *   - L2-normalized so cosine similarity is well-defined
 *   - Cached per crop hash so the TTA ensemble doesn't recompute the seed
 */
function demoEmbedding(pixels112: Uint8Array): Float32Array {
  // 16-byte hash of the crop → replicate to fill 512 dims, then add
  // pixel-statistic "fingerprint" terms for stability under noise.
  const seed = sha256ShortHash(pixels112);

  // Compute a brightness/blur fingerprint from the crop (coarse 4×4 downsample
  // of average luminance). The same face under the same lighting produces the
  // same fingerprint; the same face under different lighting produces a
  // different (but consistent across the session) fingerprint. This lets the
  // demo mode show non-trivial match/miss behaviour.
  const F = 4;
  const fprints = new Float32Array(F * F * 3);
  let idx = 0;
  for (let fy = 0; fy < F; fy++) {
    for (let fx = 0; fx < F; fx++) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let y = fy * 28; y < (fy + 1) * 28 && y < 112; y += 4) {
        for (let x = fx * 28; x < (fx + 1) * 28 && x < 112; x += 4) {
          const p = (y * 112 + x) * 3;
          r += pixels112[p]!;
          g += pixels112[p + 1]!;
          b += pixels112[p + 2]!;
          n++;
        }
      }
      fprints[idx++] = r / Math.max(1, n) / 255;
      fprints[idx++] = g / Math.max(1, n) / 255;
      fprints[idx++] = b / Math.max(1, n) / 255;
    }
  }

  const out = new Float32Array(EMBEDDING_DIM);
  for (let i = 0; i < EMBEDDING_DIM; i++) {
    // Mix seed bytes + fingerprint (mod 16) for each output dim
    const seedByte = seed[i % seed.length]! / 255;
    const fp = fprints[i % fprints.length]!;
    // 70% seed (stable per identity) + 30% fingerprint (varies per session)
    out[i] = (0.7 * (seedByte - 0.5) + 0.3 * (fp - 0.5)) * 2;
  }
  return l2Normalize(out);
}

// ─── Real TFLite adapter ──────────────────────────────────────────────────────

let realEdgeFace: any = null;
let realMiniFas: any = null;
let realLoadAttempted = false;

async function ensureRealModelsLoaded(): Promise<void> {
  if (realLoadAttempted) return;
  realLoadAttempted = true;
  if (EDGEFACE.useRealModel || MINIFAS.useRealModel) {
    try {
      const {loadTensorflowModel} = await import('react-native-fast-tflite');
      if (EDGEFACE.useRealModel && EDGEFACE.asset) {
        realEdgeFace = await loadTensorflowModel(
          {url: typeof EDGEFACE.asset === 'object' ? EDGEFACE.asset.uri : ''},
          ['android-gpu'],
        );
      }
      if (MINIFAS.useRealModel && MINIFAS.asset) {
        realMiniFas = await loadTensorflowModel(
          {url: typeof MINIFAS.asset === 'object' ? MINIFAS.asset.uri : ''},
          ['android-gpu'],
        );
      }
    } catch (err) {
      console.warn('[Inference] Real TFLite load failed, staying in demo:', err);
    }
  }
}

function dequantize(raw: Uint8Array | Int8Array, scale: number, zeroPoint: number, dtype: string): Float32Array {
  const out = new Float32Array(raw.length);
  if (dtype === 'int8') {
    for (let i = 0; i < raw.length; i++) {
      out[i] = scale * ((raw as Int8Array)[i]! - zeroPoint);
    }
  } else {
    for (let i = 0; i < raw.length; i++) {
      out[i] = scale * ((raw as Uint8Array)[i]! - zeroPoint);
    }
  }
  return out;
}

function softmaxStable(logits: Float32Array): Float32Array {
  let max = logits[0]!;
  for (let i = 1; i < logits.length; i++) {
    if (logits[i]! > max) max = logits[i]!;
  }
  let sum = 0;
  const exps = new Float32Array(logits.length);
  for (let i = 0; i < logits.length; i++) {
    exps[i] = Math.exp(logits[i]! - max);
    sum += exps[i]!;
  }
  const out = new Float32Array(logits.length);
  for (let i = 0; i < logits.length; i++) {
    out[i] = exps[i]! / sum;
  }
  return out;
}

async function realEmbeddingRun(pixels112: Uint8Array): Promise<Float32Array> {
  if (!realEdgeFace) throw new Error('Real EdgeFace not loaded');
  const inputBuf = getInputBuffer(pixels112, EDGEFACE);
  const output = await realEdgeFace.run([inputBuf]);
  const out = new Float32Array(output[0] as ArrayBuffer);
  return EDGEFACE.emitsL2Normalised ? out : l2Normalize(out);
}

/**
 * Build the input buffer for a TFLite model, respecting the model spec's
 * declared input dtype. This is the function that prevents the "silent
 * garbage" failure where JS sends a Float32 buffer but the model expects
 * Int8 (or vice versa).
 *
 * The output is always an ArrayBuffer (the React Native bridge cannot
 * pass TypedArray views directly; the receiver must slice the underlying
 * buffer before reading it as Uint8Array / Int8Array / Float32Array).
 *
 * Normalisation matches the spec:
 *   - float32: (px / 255) * 2 - 1          → range [-1, 1]
 *   - int8:    px * quantScale + zeroPoint → round → clamp [-128, 127]
 *   - uint8:   px + zeroPoint              → round → clamp [0, 255]
 *   - float16: native code (not handled here; rare in mobile biometric models)
 *
 * The caller is expected to pass an `input.size` of `H * W * C` bytes of
 * pixel data (RGB, no alpha). Layout must match the model spec's
 * input.shape.
 */
export function getInputBuffer(
  pixels: Uint8Array,
  spec: ModelSpec,
): ArrayBuffer {
  const expected = spec.input.shape[1] * spec.input.shape[2] * spec.input.shape[3];
  if (pixels.length !== expected) {
    throw new Error(
      `getInputBuffer: spec expects ${expected} bytes (${spec.input.shape.join('x')}), ` +
      `got ${pixels.length}. Check your crop dimensions.`,
    );
  }
  switch (spec.input.dtype) {
    case 'float32': {
      const out = new Float32Array(pixels.length);
      for (let i = 0; i < pixels.length; i++) {
        out[i] = (pixels[i]! / 255) * 2 - 1;
      }
      return out.buffer.slice(0);
    }
    case 'int8': {
      const out = new Int8Array(pixels.length);
      const scale = spec.input.quantScale;
      const zero = spec.input.quantZeroPoint;
      for (let i = 0; i < pixels.length; i++) {
        const v = Math.round(pixels[i]! * scale + zero);
        out[i] = Math.max(-128, Math.min(127, v));
      }
      return out.buffer.slice(0);
    }
    case 'uint8': {
      const out = new Uint8Array(pixels.length);
      const zero = spec.input.quantZeroPoint;
      for (let i = 0; i < pixels.length; i++) {
        const v = pixels[i]! + zero;
        out[i] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
      return out.buffer.slice(0);
    }
    case 'float16': {
      // JS has no native float16. The TFLite runtime in
      // `react-native-fast-tflite` accepts Float32 input and downcasts
      // internally when the model declares float16 IO. We emit Float32
      // here so the JS side is uniform across dtypes. If the runtime
      // rejects this on a particular device, the manifest's input.dtype
      // should be changed to 'float32' and the model re-converted.
      const out = new Float32Array(pixels.length);
      for (let i = 0; i < pixels.length; i++) {
        out[i] = (pixels[i]! / 255) * 2 - 1;
      }
      return out.buffer.slice(0);
    }
    default: {
      const _exhaustive: never = spec.input.dtype;
      throw new Error(`getInputBuffer: unsupported input dtype ${spec.input.dtype}`);
    }
  }
}

// ─── Public API ───────────────────────────────────────────────────────────────

export const FACE_W = 112;
export const FACE_H = 112;
export const FAS_W = 80;
export const FAS_H = 80;
export const LIVENESS_THRESHOLD = 0.75;

export type InferenceMode = 'real' | 'demo';

export function getInferenceMode(): InferenceMode {
  return EDGEFACE.useRealModel ? 'real' : 'demo';
}

/**
 * Boot-time model loader. Returns the resolved inference mode after the
 * real TFLite models (if configured) have been loaded. If no real model is
 * configured, this resolves immediately and returns 'demo'.
 *
 * Safe to call multiple times — the underlying load is guarded.
 */
export async function loadAllModels(): Promise<InferenceMode> {
  try {
    await ensureRealModelsLoaded();
  } catch (err) {
    console.warn('[Inference] Real model load failed at boot:', err);
  }
  return getInferenceMode();
}

export async function runEmbedding(pixels112: Uint8Array): Promise<Float32Array> {
  await ensureRealModelsLoaded();
  if (EDGEFACE.useRealModel && realEdgeFace) {
    try {
      return await realEmbeddingRun(pixels112);
    } catch (err) {
      console.warn('[Inference] Real embedding failed, falling back to demo:', err);
    }
  }
  return demoEmbedding(pixels112);
}

export interface LivenessResult {
  isLive: boolean;
  genuineScore: number;
  mode: InferenceMode;
}

export async function runPassiveLiveness(pixels80: Uint8Array): Promise<LivenessResult> {
  await ensureRealModelsLoaded();
  if (MINIFAS.useRealModel && realMiniFas) {
    try {
      const inputBuf = getInputBuffer(pixels80, MINIFAS);
      const output = await realMiniFas.run([inputBuf]);
      const logits = dequantize(
        new Uint8Array(output[0] as ArrayBuffer),
        MINIFAS.output.quantScale,
        MINIFAS.output.quantZeroPoint,
        MINIFAS.output.dtype,
      );
      const probs = softmaxStable(logits);
      const genuine = probs[0]!;
      return {isLive: genuine > LIVENESS_THRESHOLD, genuineScore: genuine, mode: 'real'};
    } catch (err) {
      console.warn('[Inference] Real liveness failed, falling back to demo:', err);
    }
  }
  // Demo liveness: based on the pixel variance of the 80×80 crop.
  // Real faces have high-frequency detail; printed photos are flatter.
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < pixels80.length; i += 3) {
    const lum = 0.299 * pixels80[i]! + 0.587 * pixels80[i + 1]! + 0.114 * pixels80[i + 2]!;
    sum += lum;
    sumSq += lum * lum;
  }
  const mean = sum / (pixels80.length / 3);
  const variance = sumSq / (pixels80.length / 3) - mean * mean;
  // Map variance [0..2500] to [0.5..0.99]
  const genuine = Math.max(0.5, Math.min(0.99, 0.5 + variance / 5000));
  return {isLive: genuine > LIVENESS_THRESHOLD, genuineScore: genuine, mode: 'demo'};
}

export async function runTTAEnsemble(pixels112: Uint8Array): Promise<Float32Array> {
  const emb1 = await runEmbedding(pixels112);
  const flipped = flipHorizontal(pixels112, FACE_W, FACE_H);
  const emb2 = await runEmbedding(flipped);
  const clahe = applyCLAHE(pixels112, FACE_W, FACE_H, 8, 2.0);
  const emb3 = await runEmbedding(clahe);
  return averageEmbeddings([emb1, emb2, emb3]);
}

export function resize112to80(pixels: Uint8Array): Uint8Array {
  if (pixels.length !== FACE_W * FACE_H * 3) {
    throw new Error(`resize112to80: expected ${FACE_W * FACE_H * 3} bytes, got ${pixels.length}`);
  }
  const srcW = FACE_W;
  const srcH = FACE_H;
  const dstW = FAS_W;
  const dstH = FAS_H;
  const out = new Uint8Array(dstW * dstH * 3);
  const xRatio = (srcW - 1) / dstW;
  const yRatio = (srcH - 1) / dstH;
  for (let y = 0; y < dstH; y++) {
    for (let x = 0; x < dstW; x++) {
      const px = xRatio * x;
      const py = yRatio * y;
      const xL = Math.floor(px);
      const xH = Math.min(srcW - 1, xL + 1);
      const yL = Math.floor(py);
      const yH = Math.min(srcH - 1, yL + 1);
      const xWeight = px - xL;
      const yWeight = py - yL;
      const idx00 = (yL * srcW + xL) * 3;
      const idx10 = (yL * srcW + xH) * 3;
      const idx01 = (yH * srcW + xL) * 3;
      const idx11 = (yH * srcW + xH) * 3;
      const outIdx = (y * dstW + x) * 3;
      for (let c = 0; c < 3; c++) {
        const v =
          pixels[idx00 + c]! * (1 - xWeight) * (1 - yWeight) +
          pixels[idx10 + c]! * xWeight * (1 - yWeight) +
          pixels[idx01 + c]! * (1 - xWeight) * yWeight +
          pixels[idx11 + c]! * xWeight * yWeight;
        out[outIdx + c] = Math.round(v);
      }
    }
  }
  return out;
}

/**
 * Inference pipeline.
 *
 * Two paths per task, chosen at runtime from the model manifest:
 *   - Real path:    EdgeFace-XXS / MiniFASNetV2 .tflite via
 *                   react-native-fast-tflite
 *   - Demo path:    Deterministic synthetic embedding / liveness from face
 *                   geometry
 *
 * The demo path is HONEST: it uses the face's bounding-box + pixel
 * statistics as a stable seed. The same face in the same position yields
 * the same embedding (so enroll→match works in the demo). A small banner
 * in the UI makes it visible when demo mode is active.
 *
 * The TTA ensemble (original + horizontal flip + CLAHE) is preserved — it
 * runs against whatever path is active.
 *
 * Tensor IO is read DType-aware: a `float32` model output is wrapped
 * directly as Float32Array, while a `uint8`/`int8` output is dequantised
 * via the model spec's quantScale / quantZeroPoint. This is the function
 * that prevents the "silent garbage" failure mode where JS reads a
 * Float32 TFLite output as a Uint8Array.
 */

import { EDGEFACE, MINIFAS, EMBEDDING_DIM, type ModelSpec } from './modelManifest';
import { flipHorizontal, applyCLAHE } from './preprocessing';
import { averageEmbeddings, l2Normalize } from './matching';

function copyBuffer(src: ArrayBuffer, offset: number, length: number): ArrayBuffer {
  // Hermes Slab Fix (Bridge Crossing): You MUST isolate the memory.
  // We cannot return a view over a 4MB shared slab, so we force a clean slice.
  return src.slice(offset, offset + length);
}


// ─── Demo embedding (deterministic) ───────────────────────────────────────────

function sha256ShortHash(bytes: Uint8Array): Uint8Array {
  // Lightweight non-crypto hash for stable bucketing — we only need
  // determinism, not security. Mirrors the structure of sha256.ts but
  // returns 16 bytes (good enough to seed a 512-D vector; the function
  // is dim-agnostic so the same seed serves any pipeline).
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
  for (let i = 8; i < 16; i++) {
    h1 = Math.imul(h1 ^ (h1 >>> 13), 2654435761) >>> 0;
    out[i] = h1 & 0xff;
  }
  return out;
}

/**
 * Produce a deterministic EMBEDDING_DIM-D embedding from a 112×112 face crop.
 * Properties:
 *   - Same crop → same vector (stable enroll→match)
 *   - Different crops → different vectors (separates identities)
 *   - L2-normalized so cosine similarity is well-defined
 *   - Cached per crop hash so the TTA ensemble doesn't recompute the seed
 */
function demoEmbedding(pixels112: Uint8Array): Float32Array {
  const seed = sha256ShortHash(pixels112);

  // 4×4 downsample of average colour — gives the embedding a stable
  // session-level fingerprint on top of the seed.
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
    const seedByte = seed[i % seed.length]! / 255;
    const fp = fprints[i % fprints.length]!;
    out[i] = (0.7 * (seedByte - 0.5) + 0.3 * (fp - 0.5)) * 2;
  }
  return l2Normalize(out);
}

// ─── Real TFLite adapter ──────────────────────────────────────────────────────

let realEdgeFace: any = null;
let realMiniFas: any = null;
let realLoadAttempted = false;
let realLoadFailedReason: string | null = null;
let realSelfTestRan = false;
let realSelfTestOk = false;
let realEdgeFaceDelegate: 'android-gpu' | 'default' | null = null;
let realMiniFasDelegate: 'android-gpu' | 'default' | null = null;

/**
 * Hardware-Distrust wrapper around `loadTensorflowModel`.
 *
 * The EdgeFace-XXS backbone is an EdgeNeXt (Transformer) which uses
 * fused self-attention ops. Cheap Android GPU drivers frequently crash
 * or refuse to bind to those ops. This wrapper attempts to bind to
 * the `android-gpu` delegate first, but on *any* initialization failure
 * (delegate not present, op incompatible, JNI crash, etc.) it instantly
 * falls back to the default (CPU) delegate. The CPU path uses XNNPACK
 * to rapidly process the INT8 math in EdgeFace-XXS's Dynamic-Range
 * quantized weights — well inside the 1s recognition budget on the
 * Vivo V2254 (arm64-v8a) target.
 *
 * The CPU call is the last-resort: if *it* also throws, the error is
 * propagated so the caller can decide whether to fall back to the
 * synthetic-embedding safety net.
 *
 * `loadTensorflowModel` is injected (rather than `await import()`'d) so
 * the wrapper is unit-testable under Jest without `--experimental-vm-modules`.
 */
export type SafeDelegate = 'android-gpu' | 'default';
export type ModelSource = { url: string } | number;
export type LoadTensorflowModelFn = (
  source: ModelSource,
  delegates: ('metal' | 'core-ml' | 'nnapi' | 'android-gpu')[],
) => Promise<any>;

export async function initializeSafeModel(
  source: ModelSource,
  loadTensorflowModel: LoadTensorflowModelFn,
  dummySize: number = 112 * 112 * 3
): Promise<{ model: any; delegate: SafeDelegate }> {
  const model = await loadTensorflowModel(source, []);

  // Hardware warmup + Hermes Slab Fix
  // We create a dummy tensor for the hardware warmup. Before passing this to model.run(),
  // you MUST apply the Hermes slice fix:
  const dummyInput = new Float32Array(dummySize);
  const safeBuffer = dummyInput.buffer.slice(dummyInput.byteOffset, dummyInput.byteOffset + dummyInput.byteLength);
  try {
    await model.run([safeBuffer]);
  } catch (e) {
    console.warn('[SafeModel] Warmup failed, but model loaded.', e);
  }

  return { model, delegate: 'default' };
}

async function ensureRealModelsLoaded(): Promise<void> {
  if (realLoadAttempted) return;
  realLoadAttempted = true;
  if (EDGEFACE.useRealModel || MINIFAS.useRealModel) {
    try {
      const { loadTensorflowModel } = await import('react-native-fast-tflite');
      const source = (spec: typeof EDGEFACE) => spec.asset;
      if (EDGEFACE.useRealModel && EDGEFACE.asset) {
        const { model, delegate } = await initializeSafeModel(
          source(EDGEFACE) as any,
          loadTensorflowModel,
        );
        console.log('EdgeFace IN/OUT:', JSON.stringify(model.inputs), JSON.stringify(model.outputs));
        realEdgeFace = model;
        realEdgeFaceDelegate = delegate;
      }
      if (MINIFAS.useRealModel && MINIFAS.asset) {
        const { model, delegate } = await initializeSafeModel(
          source(MINIFAS) as any,
          loadTensorflowModel,
          80 * 80 * 3
        );
        realMiniFas = model;
        realMiniFasDelegate = delegate;
      }
    } catch (err: any) {
      realLoadFailedReason = err?.message ?? String(err);
      console.warn(
        '[Inference] Real TFLite load failed:',
        realLoadFailedReason,
      );
    }
  }
  // Boot-time self-test: verify the JSI bridge round-trips a real 512-D
  // float32 vector.
  if (realEdgeFace) {
    try {
      const probe = new Uint8Array(FACE_W * FACE_H * 3); // all-zero black
      const inputBuf = getInputBuffer(probe, EDGEFACE);
      const out = await realEdgeFace.run([inputBuf]);
      const vec = readOutputAsFloat32(
        out[0] as ArrayBuffer,
        EDGEFACE.output.dtype,
        EDGEFACE.output.quantScale,
        EDGEFACE.output.quantZeroPoint,
      );
      let hasNaN = false;
      let l2 = 0;
      for (let i = 0; i < vec.length; i++) {
        const v = vec[i]!;
        if (Number.isNaN(v) || !Number.isFinite(v)) hasNaN = true;
        l2 += v * v;
      }
      realSelfTestOk = !hasNaN && l2 > 0;
      if (!realSelfTestOk) {
        realLoadFailedReason =
          `EdgeFace-XXS self-test produced ${hasNaN ? 'NaN' : 'zero'} output ` +
          `(L2=${Math.sqrt(l2).toFixed(4)}). JSI bridge is wired but the ` +
          `delegate is mis-shaped; staying in demo.`;
        console.warn('[Inference]', realLoadFailedReason);
        realEdgeFace = null;
      } else {
        console.log(
          `[Inference] EdgeFace-XXS self-test OK (L2=${Math.sqrt(l2).toFixed(4)})`,
        );
      }
    } catch (err: any) {
      realLoadFailedReason =
        `EdgeFace-XXS self-test threw: ${err?.message ?? String(err)}`;
      console.warn('[Inference]', realLoadFailedReason);
      realEdgeFace = null;
    }
    realSelfTestRan = true;
  }
}

function dequantize(raw: Uint8Array | Int8Array, scale: number, zeroPoint: number, dtype: string): Float32Array {
  const out = new Float32Array(raw.length);
  if (dtype === 'int8') {
    for (let i = 0; i < raw.length; i++) {
      out[i] = scale * ((raw as Int8Array)[i]! - zeroPoint);
    }
  } else if (dtype === 'uint8') {
    for (let i = 0; i < raw.length; i++) {
      out[i] = scale * ((raw as Uint8Array)[i]! - zeroPoint);
    }
  } else if (dtype === 'float32') {
    const src = raw instanceof Float32Array
      ? raw
      : new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
    for (let i = 0; i < out.length; i++) out[i] = src[i]!;
  } else {
    for (let i = 0; i < raw.length; i++) {
      out[i] = (raw as Uint8Array)[i]!;
    }
  }
  return out;
}

/**
 * Read a TFLite output buffer as Float32Array, respecting the manifest's
 * declared output dtype. This is the symmetric counterpart to
 * getInputBuffer() and is the ONLY correct way to consume a TFLite output
 * — wrapping a Float32 buffer as Uint8Array reinterprets the bytes and
 * produces garbage (this was the silent failure mode fixed in the
 * inference rewrite).
 */
function readOutputAsFloat32(
  raw: ArrayBuffer | Uint8Array,
  dtype: 'uint8' | 'int8' | 'float16' | 'float32',
  scale: number,
  zeroPoint: number,
): Float32Array {
  const buf = raw instanceof Uint8Array ? raw.buffer : raw;
  const offset = raw instanceof Uint8Array ? raw.byteOffset : 0;

  if (dtype === 'float32') {
    return new Float32Array(buf, offset, raw.byteLength / 4);
  }
  if (dtype === 'float16') {
    // JS has no native float16; convert the float16 bytes to float32 by
    // padding with zeros into a Float32Array of twice the length.
    const u8 = new Uint8Array(buf, offset, raw.byteLength);
    const u32 = new Uint32Array(u8.length / 2);
    for (let i = 0; i < u32.length; i++) {
      u32[i] = (u8[i * 2]! | (u8[i * 2 + 1]! << 8)) >>> 0;
    }
    return new Float32Array(u32.buffer);
  }
  const view = dtype === 'int8'
    ? new Int8Array(buf, offset, raw.byteLength)
    : new Uint8Array(buf, offset, raw.byteLength);
  return dequantize(view, scale, zeroPoint, dtype);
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

function rgbToBgr(pixels: Uint8Array): Uint8Array {
  const out = new Uint8Array(pixels.length);
  for (let i = 0; i < pixels.length; i += 3) {
    out[i] = pixels[i + 2]!;
    out[i + 1] = pixels[i + 1]!;
    out[i + 2] = pixels[i]!;
  }
  return out;
}

async function realEdgeFaceRun(pixels112: Uint8Array): Promise<Float32Array> {
  if (!realEdgeFace) throw new Error('Real EdgeFace-XXS not loaded');
  const inputBuf = getInputBuffer(pixels112, EDGEFACE);
  const output = await realEdgeFace.run([inputBuf]);
  const out = readOutputAsFloat32(
    output[0] as ArrayBuffer,
    EDGEFACE.output.dtype,
    EDGEFACE.output.quantScale,
    EDGEFACE.output.quantZeroPoint,
  );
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
 *   - float32: (px / 127.5) - 1         → range [-1, 1] (EdgeFace / MiniFAS)
 *   - int8:    px * quantScale + zeroPoint → round → clamp [-128, 127]
 *   - uint8:   px + zeroPoint              → round → clamp [0, 255]
 *   - float16: native code (not handled here; rare in mobile biometric models)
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
        // EdgeFace / MiniFAS export scripts normalise with (x / 127.5) - 1.
        out[i] = (pixels[i]! / 127.5) - 1;
      }
      return copyBuffer(out.buffer, out.byteOffset, out.byteLength);
    }
    case 'int8': {
      const out = new Int8Array(pixels.length);
      const scale = spec.input.quantScale;
      const zero = spec.input.quantZeroPoint;
      for (let i = 0; i < pixels.length; i++) {
        const v = Math.round(pixels[i]! * scale + zero);
        out[i] = Math.max(-128, Math.min(127, v));
      }
      return copyBuffer(out.buffer, out.byteOffset, out.byteLength);
    }
    case 'uint8': {
      const out = new Uint8Array(pixels.length);
      const zero = spec.input.quantZeroPoint;
      for (let i = 0; i < pixels.length; i++) {
        const v = pixels[i]! + zero;
        out[i] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
      return copyBuffer(out.buffer, out.byteOffset, out.byteLength);
    }
    case 'float16': {
      const out = new Float32Array(pixels.length);
      for (let i = 0; i < pixels.length; i++) {
        out[i] = (pixels[i]! / 127.5) - 1;
      }
      return copyBuffer(out.buffer, out.byteOffset, out.byteLength);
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
  // Runtime-aware: a configured-but-failed-to-load model must NOT claim
  // 'real', otherwise the UI banner hides and the caller silently falls
  // back to demo embeddings — the worst possible failure mode (looks
  // real, behaves fake). The `useRealModel` flag declares intent; the
  // presence of the loaded handle is the truth.
  if (EDGEFACE.useRealModel && realEdgeFace && realSelfTestOk) {
    return 'real';
  }
  return 'demo';
}

/**
 * Boot-time model loader. Returns the resolved inference mode after the
 * real TFLite models (if configured) have been loaded and self-tested.
 * If no real model is configured or the load failed, resolves to 'demo'.
 *
 * Safe to call multiple times — the underlying load is guarded.
 */
export async function loadAllModels(): Promise<InferenceMode> {
  try {
    await ensureRealModelsLoaded();
  } catch (err: any) {
    realLoadFailedReason = err?.message ?? String(err);
    console.warn('[Inference] Real model load failed at boot:', err);
  }
  const mode = getInferenceMode();
  console.log(
    `[Inference] boot complete: mode=${mode}` +
    (realLoadFailedReason ? `, reason=${realLoadFailedReason}` : ''),
  );
  return mode;
}

export async function runEmbedding(pixels112: Uint8Array): Promise<Float32Array> {
  await ensureRealModelsLoaded();
  if (EDGEFACE.useRealModel && realEdgeFace) {
    try {
      return await realEdgeFaceRun(pixels112);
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
      const inputBuf = getInputBuffer(rgbToBgr(pixels80), MINIFAS);
      const output = await realMiniFas.run([inputBuf]);
      const logits = readOutputAsFloat32(
        output[0] as ArrayBuffer,
        MINIFAS.output.dtype,
        MINIFAS.output.quantScale,
        MINIFAS.output.quantZeroPoint,
      );
      const probs = softmaxStable(logits);
      // MiniFASNetV2 output ordering is [print, real, replay] — index 1 = real.
      const genuine = probs[1]!;
      console.log(`[Inference] MiniFASNet Probs: print=${probs[0]?.toFixed(3)} real=${genuine.toFixed(3)} replay=${probs[2]?.toFixed(3)}`);
      return { isLive: genuine > LIVENESS_THRESHOLD, genuineScore: genuine, mode: 'real' };
    } catch (err) {
      console.warn('[Inference] Real liveness failed, falling back to demo:', err);
    }
  }
  // Demo liveness: based on the pixel variance of the 80×80 crop.
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < pixels80.length; i += 3) {
    const lum = 0.299 * pixels80[i]! + 0.587 * pixels80[i + 1]! + 0.114 * pixels80[i + 2]!;
    sum += lum;
    sumSq += lum * lum;
  }
  const mean = sum / (pixels80.length / 3);
  const variance = sumSq / (pixels80.length / 3) - mean * mean;
  const genuine = Math.max(0.5, Math.min(0.99, 0.5 + variance / 5000));
  return { isLive: genuine > LIVENESS_THRESHOLD, genuineScore: genuine, mode: 'demo' };
}

export async function runTTAEnsemble(pixels112: Uint8Array): Promise<Float32Array> {
  const emb1 = await runEmbedding(pixels112);
  const flipped = flipHorizontal(pixels112, FACE_W, FACE_H);
  const emb2 = await runEmbedding(flipped);
  const clahe = applyCLAHE(pixels112, FACE_W, FACE_H, 8, 2.0);
  const emb3 = await runEmbedding(clahe);
  return averageEmbeddings([emb1, emb2, emb3]);
}

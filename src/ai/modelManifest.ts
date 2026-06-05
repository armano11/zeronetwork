/**
 * Model manifest — single source of truth for input/output tensor metadata
 * of every model in the biometric pipeline.
 *
 * The app reads this manifest before calling any inference. The real
 * EdgeFace-XXS + MiniFASNetV2 .tflite files live in `assets/models/` and
 * are wired in here with their real SHA-256-pinned shapes / dtypes.
 *
 * To swap a model:
 *   1. Drop the new .tflite into `assets/models/`.
 *   2. Update the matching constant below (asset + shape/dtype/quant).
 *   3. No JS code changes are required downstream — the inference and
 *      matching layers are fully dim-agnostic.
 *
 * @see assets/models/README.md for source URLs and SHA-256s.
 */

export type DType = 'uint8' | 'int8' | 'float16' | 'float32';

export interface ModelSpec {
  /** Display name (matches the academic paper or repo). */
  displayName: string;
  /** `require()` handle, resolved by Metro at bundle time. */
  asset: number | {url: string} | null;
  /**
   * Explicit asset URL (e.g. `file:///android_asset/models/foo.tflite`).
   * Preferred over `asset` on Android because `Image.resolveAssetSource`
   * for `.tflite` assets returns a bare relative path that the fast-tflite
   * HybridAssetLoader cannot turn into a `java.net.URL`.
   */

  /** True if a real, correct .tflite file is configured. */
  useRealModel: boolean;
  input: {
    shape: [number, number, number, number]; // [N, H, W, C]
    dtype: DType;
    /** For quantized models — input range scaling. */
    quantScale: number;
    quantZeroPoint: number;
  };
  output: {
    shape: [number, number];
    dtype: DType;
    quantScale: number;
    quantZeroPoint: number;
  };
  /**
   * If true, the model emits L2-normalized embeddings; if false, the
   * consumer must L2-normalize before cosine similarity.
   */
  emitsL2Normalised: boolean;
}

/** Top-level constants so the rest of the app never has to hardcode 512. */
export const EMBEDDING_DIM = 512;
export const FAS_NUM_CLASSES = 3;

/** Index of the "real face" class in MiniFASNetV2's softmax output. */
export const FAS_REAL_CLASS = 1;

/** Indices in MiniFASNetV2's softmax output. */
export const FAS_CLASS_LABELS = ['print', 'real', 'replay'] as const;

/** EdgeFace-XXS (face recognition) — Quantized, static batch.
 *  Source: https://github.com/otroshi/edgeface (PyTorch) → ONNX → TFLite
 *          via the official `ai-edge-torch` / ONNX-to-TFLite converter,
 *          static batch, dynamic-range quantization.
 *  Size:    4,570,664 bytes (~4.4 MB).
 *  Input  [1, 112, 112, 3] float32, RGB, normalised to [-1, 1] (STATIC batch)
 *  Output [1, 512] float32, raw 512-D embedding (not L2-normalised).
 *
 *  This is the dynamic-range quantized variant which reduces the model
 *  weight storage from float32 to int8 while keeping the input/output
 *  tensors as float32. This gives a ~12% smaller APK footprint without
 *  changing the JS-side tensor IO contract.
 *
 *  Loading: `react-native-fast-tflite` accepts either a `require()` number
 *  or a `{url}` object. The `require()` path goes through
 *  `Image.resolveAssetSource` which, on Android release builds, returns a
 *  bare asset name that the native HybridAssetLoader cannot turn into a
 *  `java.net.URL`. We therefore ship the model via the explicit
 *  file:///android_asset/... URLs, which our HybridAssetLoader patch handles.
 *  The models must be physically present in android/app/src/main/assets/models/.
 */
export const EDGEFACE: ModelSpec = {
  displayName: 'EdgeFace-XXS (Quantized, 512-D)',
  asset: {url: 'file:///android_asset/models/edgeface_xxs_quantized.tflite'},
  useRealModel: true,
  input: {
    shape: [1, 112, 112, 3],
    dtype: 'float32',
    quantScale: 1,
    quantZeroPoint: 0,
  },
  output: {
    shape: [1, EMBEDDING_DIM],
    dtype: 'float32',
    quantScale: 1,
    quantZeroPoint: 0,
  },
  emitsL2Normalised: false,
};

/** Backward-compat alias. Older call sites may still import MOBILEFACENET.
 *  Points to the same EdgeFace-XXS spec (the canonical model). */
export const MOBILEFACENET: ModelSpec = EDGEFACE;

/** MiniFASNetV2 (anti-spoof / liveness).
 *  Source: feni-katharotiya/Silent-Face-Anti-Spoofing-TFLite
 *          `2.7_80x80_MiniFASNetV2.tflite`
 *  SHA-256: 9c7d626485a3c2b1106a94b7c8f56e7e8fea5d75ef2a789c82a89c27fa026fb3
 *  Input  [1, 80, 80, 3] float32, BGR, normalised to [-1, 1]
 *  Output [1, 3] float32 — softmax over [print, real, replay]
 *  Loading: see EDGEFACE doc-block; same `file:///android_asset/` URL form. */
export const MINIFAS: ModelSpec = {
  displayName: 'MiniFASNetV2 (FP32, 80×80, 3-class)',
  asset: {url: 'file:///android_asset/models/minifasnet_v2.tflite'},
  useRealModel: true,
  input: {
    shape: [1, 80, 80, 3],
    dtype: 'float32',
    quantScale: 1,
    quantZeroPoint: 0,
  },
  output: {
    shape: [1, FAS_NUM_CLASSES], // [print, real, replay]
    dtype: 'float32',
    quantScale: 1,
    quantZeroPoint: 0,
  },
  emitsL2Normalised: false,
};

export function isAnyRealModelConfigured(): boolean {
  return EDGEFACE.useRealModel || MINIFAS.useRealModel;
}

/**
 * TFLite FlatBuffer magic: bytes 4..7 of the file are the ASCII
 * literal "TFL3". We validate these on every model load so a corrupted
 * asset (e.g. truncated by an aborted download) cannot reach the
 * interpreter and crash the app.
 *
 * @see https://www.tensorflow.org/lite/convert/conversion_to_tflite
 */
export const TFLITE_MAGIC = new Uint8Array([0x54, 0x46, 0x4c, 0x33]); // "TFL3"

export function verifyTfliteMagic(bytes: Uint8Array | ArrayBufferLike | null | undefined): boolean {
  if (!bytes) return false;
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes as ArrayBuffer);
  if (u8.length < 8) return false;
  // TFLite header: bytes 0..3 = file identifier, bytes 4..7 = "TFL3".
  for (let i = 0; i < 4; i++) {
    if (u8[i + 4] !== TFLITE_MAGIC[i]) return false;
  }
  return true;
}

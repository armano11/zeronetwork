/**
 * Model manifest — single source of truth for input/output tensor metadata.
 *
 * The app reads this manifest before calling any inference. If a real
 * EdgeFace-XS or MiniFASNetV2 .tflite file is dropped into assets/models/
 * and the manifest is updated with the right shape/dtype/quant, the rest of
 * the pipeline automatically uses it. If no real model is configured, the
 * app falls back to a deterministic demo embedding that is honest about
 * being a placeholder.
 *
 * To wire in a real model:
 *   1. Run scripts/convert_models.py (PyTorch → ONNX → TFLite INT8) or
 *      scripts/download_mobilefacenet.ps1 (pre-converted MobileFaceNet).
 *   2. Verify the output is at assets/models/edgeface_xs.tflite and that
 *      its SHA-256 is NOT the legacy ImageNet MobileNet hash
 *      C4149E63F56056D9A564CEED1D96A84D7A50D90B0FF1DA01F72AFABE752EF097.
 *   3. Set `EDGEFACE.useRealModel = true` and update input/output shape/
 *      dtype/quant params to match your converted model.
 *   4. Same for `MINIFAS` if you have the real anti-spoof model.
 *   5. No JS code changes are required downstream.
 */

export type DType = 'uint8' | 'int8' | 'float16' | 'float32';

export interface ModelSpec {
  /** Display name (matches the academic paper). */
  displayName: string;
  /** Asset require() handle — resolved by `resolveAsset`. */
  asset: number | {uri: string} | null;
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
   * If true, the model emits L2-normalized embeddings; if false, the consumer
   * must L2-normalize before cosine similarity.
   */
  emitsL2Normalised: boolean;
}

export const EMBEDDING_DIM = 512;

export const EDGEFACE: ModelSpec = {
  displayName: 'EdgeFace-XS (γ=0.6)',
  asset: null,
  useRealModel: false, // <-- flip to true once a real .tflite is dropped in
  input: {
    shape: [1, 112, 112, 3],
    // float16 (weights stored as f16; IO typically left as f32 by the
    // converter for compatibility). The JS-side getInputBuffer() emits
    // Float32 pixels; the TFLite runtime downcasts them on the way in.
    // If the post-conversion Colab output reports a different dtype, paste
    // those values here BEFORE flipping useRealModel = true.
    dtype: 'float16',
    quantScale: 1,
    quantZeroPoint: 0,
  },
  output: {
    shape: [1, EMBEDDING_DIM],
    dtype: 'float16',
    quantScale: 1,
    quantZeroPoint: 0,
  },
  emitsL2Normalised: false,
};

export const MINIFAS: ModelSpec = {
  displayName: 'MiniFASNetV2 (80×80)',
  asset: null,
  useRealModel: false, // <-- flip to true once a real .tflite is dropped in
  input: {
    shape: [1, 80, 80, 3],
    // int8 dynamic range quantization keeps IO as float32 (the
    // converter's default when no inference_input_type is set) and
    // quantizes internal weights/activations to int8. The JS-side
    // getInputBuffer() emits Float32 pixels normalized to [-1, 1] which
    // matches the model's training-time preprocessing. If the post-
    // conversion Colab printout reports a different dtype, paste those
    // values here BEFORE flipping useRealModel = true.
    dtype: 'float32',
    quantScale: 1,
    quantZeroPoint: 0,
  },
  output: {
    shape: [1, 3], // [live, print, replay]
    dtype: 'float32',
    quantScale: 1,
    quantZeroPoint: 0,
  },
  emitsL2Normalised: false,
};

export function isAnyRealModelConfigured(): boolean {
  return EDGEFACE.useRealModel || MINIFAS.useRealModel;
}

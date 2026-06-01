/**
 * TFLite model loader — singleton pattern with resilient delegate fallback.
 *
 * Strategy:
 *   1. Attempt GPU delegate (fastest — uses device GPU/NPU hardware)
 *   2. If GPU fails (budget devices, unsupported chipsets) → retry with CPU delegate
 *   3. Never crash — always degrade gracefully
 *
 * Uses react-native-fast-tflite (JSI, zero-copy ArrayBuffers).
 */

import {loadTensorflowModel, type TensorflowModel} from 'react-native-fast-tflite';
import {Image, Platform} from 'react-native';

let edgeFaceModel: TensorflowModel | null = null;
let miniFasModel: TensorflowModel | null = null;
let modelsReady = false;

/** Delegate actually used after fallback resolution */
let edgeFaceDelegate: 'gpu' | 'cpu' = 'gpu';
let miniFasDelegate: 'gpu' | 'cpu' = 'gpu';

/** Load time telemetry (ms) */
let edgeFaceLoadMs = 0;
let miniFasLoadMs = 0;

/**
 * Resilient model loader — tries GPU delegate first, falls back to CPU.
 * This ensures the app works on every device from flagship to budget.
 */
async function loadWithFallback(
  modelAsset: any,
  label: string,
): Promise<{model: TensorflowModel; delegate: 'gpu' | 'cpu'; loadMs: number}> {
  const t0 = Date.now();

  const asset = Image.resolveAssetSource(modelAsset);
  let uri = asset?.uri ?? '';

  console.log(`[ZNB_FIX_V5] Resolving ${label}. Initial URI: ${uri}`);

  if (Platform.OS === 'android') {
    // On Android, always force-map to the absolute asset path for direct C++ access
    let fileName = 'edgeface_xs_gamma_06';
    if (label.toLowerCase().includes('fas') || label.toLowerCase().includes('minifas') || uri.includes('minifasnet')) {
      fileName = 'minifasnet_v2_int8';
    }
    uri = `file:///android_asset/models/${fileName}.tflite`;
  } else {
    // iOS / fallback logic
    if (uri && !uri.includes(':')) {
      // Determine the exact filename.
      let fileName = uri;
      if (uri.includes('_')) {
        const parts = uri.split('_');
        fileName = parts[parts.length - 1];
      }

      if (fileName.includes('edgeface')) {
        fileName = 'edgeface_xs_gamma_06';
      } else if (fileName.includes('minifasnet')) {
        fileName = 'minifasnet_v2_int8';
      }

      uri = `file:///android_asset/models/${fileName}.tflite`;
    }
  }
  console.log(`[ZNB_FIX_V5] Final URI: ${uri}`);

  // ── Attempt 1: GPU delegate (fastest path) ──────────────────────────────
  try {
    const model = await loadTensorflowModel({url: uri}, ['android-gpu'] as any);
    const loadMs = Date.now() - t0;
    console.log(`[Models] ${label} loaded on GPU delegate in ${loadMs}ms ✓`);
    return {model, delegate: 'gpu', loadMs};
  } catch (gpuErr) {
    console.warn(`[Models] ${label} GPU delegate failed: ${gpuErr}. Falling back to CPU...`);
  }

  // ── Attempt 2: CPU delegate (universal fallback) ────────────────────────
  try {
    const model = await loadTensorflowModel({url: uri}, [] as any);
    const loadMs = Date.now() - t0;
    console.log(`[Models] ${label} loaded on CPU delegate in ${loadMs}ms (fallback) ✓`);
    return {model, delegate: 'cpu', loadMs};
  } catch (cpuErr) {
    throw new Error(`[Models] ${label} failed on both GPU and CPU delegates: ${cpuErr}`);
  }
}

/**
 * Call once at app start (e.g., in App.tsx useEffect).
 * Loads both models with automatic GPU → CPU fallback.
 */
export async function initModels(): Promise<void> {
  if (modelsReady) return;

  console.log('[Models] Initializing AI pipeline...');

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ef = await loadWithFallback(require('../../assets/models/edgeface_xs_gamma_06.tflite'), 'EdgeFace-XS');
  edgeFaceModel = ef.model;
  edgeFaceDelegate = ef.delegate;
  edgeFaceLoadMs = ef.loadMs;

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mf = await loadWithFallback(require('../../assets/models/minifasnet_v2_int8.tflite'), 'MiniFASNetV2');
  miniFasModel = mf.model;
  miniFasDelegate = mf.delegate;
  miniFasLoadMs = mf.loadMs;

  modelsReady = true;
  console.log(`[Models] Pipeline ready — EdgeFace: ${edgeFaceDelegate.toUpperCase()}, MiniFAS: ${miniFasDelegate.toUpperCase()} ✓`);
}

export function getEdgeFaceModel(): TensorflowModel {
  if (!edgeFaceModel) throw new Error('EdgeFace model not initialized. Call initModels() first.');
  return edgeFaceModel;
}

export function getMiniFasModel(): TensorflowModel {
  if (!miniFasModel) throw new Error('MiniFAS model not initialized. Call initModels() first.');
  return miniFasModel;
}

export function areModelsReady(): boolean {
  return modelsReady;
}

/** Telemetry for BenchmarkScreen and documentation */
export function getDelegateInfo(): {
  edgeFace: {delegate: string; loadMs: number};
  miniFas: {delegate: string; loadMs: number};
} {
  return {
    edgeFace: {delegate: edgeFaceDelegate.toUpperCase(), loadMs: edgeFaceLoadMs},
    miniFas: {delegate: miniFasDelegate.toUpperCase(), loadMs: miniFasLoadMs},
  };
}

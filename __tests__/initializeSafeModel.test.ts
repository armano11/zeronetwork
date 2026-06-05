/**
 * initializeSafeModel — "Hardware Distrust" GPU→CPU fallback wrapper.
 *
 * The EdgeFace-XXS model uses an EdgeNeXt (Transformer) backbone. Cheap
 * Android GPU drivers often crash on fused self-attention operations, so
 * this wrapper attempts to bind to the `android-gpu` delegate first and
 * instantly falls back to the default (CPU) delegate on any
 * initialization failure. The CPU path uses XNNPACK to rapidly process
 * the INT8 math in EdgeFace-XXS's quantized weights.
 */
import {initializeSafeModel} from '../src/ai/inference';
import {loadTensorflowModel} from 'react-native-fast-tflite';
import type {ModelSpec} from '../src/ai/modelManifest';

const DUMMY_SPEC: ModelSpec = {
  displayName: 'Test',
  asset: {url: 'file:///android_asset/models/test.tflite'},
  useRealModel: true,
  input: {shape: [1, 4, 4, 3], dtype: 'uint8', quantScale: 1, quantZeroPoint: 0},
  output: {shape: [1, 2], dtype: 'float32', quantScale: 1, quantZeroPoint: 0},
  emitsL2Normalised: false,
};

const loadMock = loadTensorflowModel as unknown as jest.Mock;

beforeEach(() => {
  loadMock.mockReset();
});

describe('initializeSafeModel — Hardware Distrust wrapper', () => {
  it('binds to the android-gpu delegate when the driver accepts it', async () => {
    const gpuModel = {tag: 'gpu', run: jest.fn()};
    loadMock.mockResolvedValueOnce(gpuModel);

    const result = await initializeSafeModel(
      {url: 'file:///android_asset/models/edgeface_xxs_quantized.tflite'},
      loadMock as any,
      DUMMY_SPEC,
    );

    expect(result.delegate).toBe('android-gpu');
    expect(result.model).toBe(gpuModel);
    expect(loadMock).toHaveBeenCalledTimes(1);
    expect(loadMock).toHaveBeenCalledWith(
      {url: 'file:///android_asset/models/edgeface_xxs_quantized.tflite'},
      ['android-gpu'],
    );
  });

  it('falls back to the default (CPU) delegate when GPU init throws', async () => {
    const cpuModel = {tag: 'cpu', run: jest.fn()};
    loadMock
      .mockRejectedValueOnce(new Error('TFLite GPU: Graph is not GPU compatible (fused self-attention)'))
      .mockResolvedValueOnce(cpuModel);

    const result = await initializeSafeModel(
      {url: 'file:///android_asset/models/edgeface_xxs_quantized.tflite'},
      loadMock as any,
      DUMMY_SPEC,
    );

    expect(result.delegate).toBe('default');
    expect(result.model).toBe(cpuModel);
    expect(loadMock).toHaveBeenCalledTimes(2);
    expect(loadMock.mock.calls[0][1]).toEqual(['android-gpu']);
    expect(loadMock.mock.calls[1][1]).toEqual([]);
  });

  it('falls back to CPU when GPU init throws a non-Error (string, undefined, etc.)', async () => {
    const cpuModel = {tag: 'cpu', run: jest.fn()};
    loadMock.mockRejectedValueOnce('boom').mockResolvedValueOnce(cpuModel);

    const result = await initializeSafeModel({url: 'x'}, loadMock as any, DUMMY_SPEC);

    expect(result.delegate).toBe('default');
    expect(result.model).toBe(cpuModel);
    expect(loadMock).toHaveBeenCalledTimes(2);
  });

  it('propagates a CPU-delegate failure (the last-resort must not be swallowed)', async () => {
    loadMock
      .mockRejectedValueOnce(new Error('GPU init failed'))
      .mockRejectedValueOnce(new Error('CPU init failed'));

    await expect(initializeSafeModel({url: 'x'}, loadMock as any, DUMMY_SPEC)).rejects.toThrow(
      'CPU init failed',
    );
    expect(loadMock).toHaveBeenCalledTimes(2);
  });
});

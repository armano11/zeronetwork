// Mock for `react-native-fast-tflite`.
//
// Two distinct models are loaded at runtime — EdgeFace-XXS (512-D) and
// MiniFASNetV2 (3-class) — each with a different `run()` output shape.
// The real `loadTensorflowModel(source, delegates)` returns a fresh
// HybridObject per call, so we hand out a different model handle on every
// invocation and tag the output by requested size.
//
// run() returns `Promise<ArrayBuffer[]>` per the real type signature. The
// inference layer wraps each ArrayBuffer as `new Float32Array(raw)` so
// the bytes we put in here are interpreted as IEEE-754 float32.

function makeFloat32Buffer(values) {
  const ab = new ArrayBuffer(values.length * 4);
  new Float32Array(ab).set(values);
  return ab;
}

function makeModel(outputSize) {
  return {
    run: jest.fn(async _inputs => [makeFloat32Buffer(new Array(outputSize).fill(0.1))]),
    runSync: jest.fn(_inputs => [makeFloat32Buffer(new Array(outputSize).fill(0.1))]),
    inputs: [],
    outputs: [],
    delegates: [],
  };
}

let callCount = 0;
const _loadTensorflowModel = jest.fn(async (source, _delegates) => {
  callCount++;
  // Heuristic: the MiniFAS model file is ~1.7MB, EdgeFace is ~5.1MB. We
  // can't easily read the require() handle in this mock, so we tag by
  // call order: first call = EdgeFace, second call = MiniFAS. This matches
  // the order in src/ai/inference.ts (`ensureRealModelsLoaded`).
  if (callCount === 1) return makeModel(512);
  return makeModel(3);
});

module.exports = {
  loadTensorflowModel: _loadTensorflowModel,
  useTensorflowModel: jest.fn(source => ({state: 'loaded', model: makeModel(512)})),
  __reset: () => {
    callCount = 0;
  },
};

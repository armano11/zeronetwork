// Mock for react-native-vision-camera-resizer (V5 Nitro GPU resizer)
// Replaces the old vision-camera-resize-plugin mock

const mockGpuFrame = {
  getPixelBuffer: jest.fn(() => new Uint8Array(112 * 112 * 3).fill(128)),
  dispose: jest.fn(),
};

const mockResizer = {
  resize: jest.fn(() => mockGpuFrame),
};

module.exports = {
  useResizer: jest.fn(() => ({
    state: 'ready',
    resizer: mockResizer,
    error: undefined,
  })),
  createResizer: jest.fn(() => Promise.resolve(mockResizer)),
};

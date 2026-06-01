module.exports = {
  Camera: {
    requestCameraPermission: jest.fn().mockResolvedValue('granted'),
    getCameraDevice: jest.fn(),
  },
  useCameraDevice: jest.fn(() => ({ id: 'front', position: 'front' })),
  useFrameProcessor: jest.fn(() => () => {}),
  useFrameOutput: jest.fn(() => ({})),
};

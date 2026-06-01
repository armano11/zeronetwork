// Mock for native SecureKeyModule (NativeModules.SecureKeyModule)
// Used by Jest tests — simulates hardware P-256 with deterministic responses

const SecureKeyModule = {
  generateKey: jest.fn().mockResolvedValue('created'),
  sign: jest.fn().mockResolvedValue('bW9ja1NpZ25hdHVyZUJhc2U2NA=='), // base64 mock sig
  verify: jest.fn().mockResolvedValue(true),
  keyExists: jest.fn().mockResolvedValue(true),
  deleteKey: jest.fn().mockResolvedValue(true),
};

jest.mock('react-native', () => {
  const RN = jest.requireActual('react-native');
  return {
    ...RN,
    NativeModules: {
      ...RN.NativeModules,
      SecureKeyModule,
    },
    Platform: { OS: 'android', select: (o) => o.android },
  };
});

module.exports = {};

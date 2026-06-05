// Global setup: polyfill crypto.subtle for Node test environment
const { webcrypto } = require('crypto');
global.crypto = webcrypto;
global.performance = global.performance || require('perf_hooks').performance;

// Mock react-native-gesture-handler to prevent ES module syntax errors in Jest
jest.mock('react-native-gesture-handler', () => {
  const React = require('react');
  return {
    GestureHandlerRootView: ({children}) => React.createElement(React.Fragment, null, children),
    GestureDetector: ({children}) => React.createElement(React.Fragment, null, children),
    Gesture: {
      Pan: () => ({
        onStart: () => {},
        onUpdate: () => {},
        onEnd: () => {},
      }),
    },
  };
});

// Mock uuid library to prevent ES module SyntaxError inside node_modules
jest.mock('uuid', () => ({
  v4: () => 'test-uuid-1234',
}));

// ─── SecureKeyModule (native P-256 hardware key) ──────────────────────────────
// js/src/security/secureKeyNative.ts looks up `NativeModules.SecureKeyModule`
// directly off the real (or RN-jest-mocked) `react-native` import. We add
// the missing module here so any test that touches the security layer works.
//
// The methods must match what secureKeyNative.ts calls — see
// NativeSecureKey interface in that file.
const { NativeModules } = require('react-native');

// Deterministic 65-byte SEC1 uncompressed public key (0x04 prefix, then
// 32-byte X, 32-byte Y). Constant value is fine for unit tests — we're
// only verifying that the bridge is reachable, not the crypto.
const FAKE_PUBKEY_BYTES = new Uint8Array(65);
FAKE_PUBKEY_BYTES[0] = 0x04;
for (let i = 1; i < 65; i++) FAKE_PUBKEY_BYTES[i] = i;

const _pubKeyB64 = Buffer.from(FAKE_PUBKEY_BYTES).toString('base64');
const _sigB64 = Buffer.from(new Uint8Array(72).fill(0xAB)).toString('base64');

NativeModules.SecureKeyModule = {
  loadOrCreateKey: jest.fn(async _userId => ({
    key: _pubKeyB64,
    keyId: 1,
    label: 'Software (test mock)',
  })),
  sign: jest.fn(async (_userId, _payload) => _sigB64),
  exportPublicKey: jest.fn(async _userId => _pubKeyB64),
  isHardwareBacked: jest.fn(async _userId => false),
  hardwareLabel: jest.fn(async () => 'Software (test mock)'),
  deleteKey: jest.fn(async _userId => true),
  getKeyId: jest.fn(async _userId => 1),
};

// Expose the handle so tests can introspect or reset calls.
global.__SECURE_KEY_MODULE_MOCK__ = NativeModules.SecureKeyModule;

module.exports = {
  preset: '@react-native/jest-preset',
  testEnvironment: 'node',
  transform: {
    '^.+\\.(ts|tsx)$': 'babel-jest',
  },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json'],
  testMatch: ['**/__tests__/**/*.test.ts', '**/__tests__/**/*.test.tsx'],
  // Mock native modules that require device hardware
  moduleNameMapper: {
    '@op-engineering/op-sqlite': '<rootDir>/__mocks__/op-sqlite.js',
    'react-native-fast-tflite': '<rootDir>/__mocks__/fast-tflite.js',
    'react-native-keychain': '<rootDir>/__mocks__/keychain.js',
    'react-native-vision-camera': '<rootDir>/__mocks__/vision-camera.js',
    'react-native-vision-camera-resizer': '<rootDir>/__mocks__/resize-plugin.js',
    'react-native-vision-camera-face-detector': '<rootDir>/__mocks__/face-detector.js',
    '@react-native-community/netinfo': '<rootDir>/__mocks__/netinfo.js',
    'react-native-background-fetch': '<rootDir>/__mocks__/background-fetch.js',
    'react-native-gesture-handler': '<rootDir>/__mocks__/gesture-handler.js',
    'react-native-worklets': '<rootDir>/__mocks__/worklets.js',
    '\\.tflite$': '<rootDir>/__mocks__/fileMock.js',
  },
  setupFiles: ['<rootDir>/__mocks__/setup.js'],
  transformIgnorePatterns: [
    'node_modules/(?!(react-native|@react-native|@react-navigation|react-native-gesture-handler|react-native-worklets|react-native-worklets-core)/)',
  ],
};


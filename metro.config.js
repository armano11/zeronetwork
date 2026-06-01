const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

/**
 * Metro configuration — Zero Network Auth System
 * Extended to:
 *   1. Bundle .tflite model files as assets
 *   2. Enable unstable_allowRequireContext for react-native-fast-tflite
 */
const defaultConfig = getDefaultConfig(__dirname);

const config = {
  resolver: {
    // Add .tflite so Metro resolves model files via require()
    assetExts: [...defaultConfig.resolver.assetExts, 'tflite'],
  },
  transformer: {
    // Required by react-native-fast-tflite for JSI model loading
    unstable_allowRequireContext: true,
  },
};

module.exports = mergeConfig(defaultConfig, config);

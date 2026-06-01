const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

/**
 * Metro configuration — Zero Network Auth System
 * Extended to bundle .tflite model files as assets so the
 * `loadTensorflowModel({url})` JSI API in react-native-fast-tflite
 * can resolve them through the asset pipeline.
 *
 * Note: `unstable_allowRequireContext` was removed in Metro 0.80+, so
 * it is no longer set here. react-native-fast-tflite v3 uses the
 * proper spec-object loader and does not need it.
 */
const defaultConfig = getDefaultConfig(__dirname);

const config = {
  resolver: {
    // Add .tflite so Metro resolves model files via require()
    assetExts: [...defaultConfig.resolver.assetExts, 'tflite'],
  },
};

module.exports = mergeConfig(defaultConfig, config);

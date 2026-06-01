module.exports = {
  presets: ['module:@react-native/babel-preset'],
  plugins: [
    // Required for VisionCamera JSI frame processors (runOnJS / worklets)
    'react-native-worklets/plugin',
  ],
};

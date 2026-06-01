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

const React = require('react');
module.exports = {
  GestureHandlerRootView: ({children}) => React.createElement(React.Fragment, null, children),
  GestureDetector: ({children}) => React.createElement(React.Fragment, null, children),
  Gesture: {
    Pan: () => ({
      onStart: () => ({}),
      onUpdate: () => ({}),
      onEnd: () => ({}),
    }),
  },
};

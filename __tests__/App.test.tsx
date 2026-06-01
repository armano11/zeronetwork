/**
 * @format
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import App from '../App';

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

test('renders correctly', async () => {
  let renderer: any;
  await ReactTestRenderer.act(async () => {
    renderer = ReactTestRenderer.create(<App />);
  });

  // Advance timers to allow typewriter animation and transition to complete
  await ReactTestRenderer.act(async () => {
    jest.advanceTimersByTime(5000);
  });

  expect(renderer).toBeDefined();
}, 60000);

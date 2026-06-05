/**
 * TDD: CameraFrameOutputBridge must defer the worklet-bearing subtree
 * (which calls `useFrameOutput`) until the defer() seam resolves.
 *
 * On Android, mounting `useFrameOutput` before
 * `react-native-worklets-core`'s JSI bindings are wired produces a
 * fatal JNI race. The bridge's contract: the worklet runtime is NOT
 * created on first render — only after the production code (or test
 * seam) calls back via the `defer` callback.
 */

import React from 'react';
import {act, create} from 'react-test-renderer';
import {Text} from 'react-native';

const mockUseFrameOutput = jest.fn(() => ({tag: 'frameOutput'}));
jest.mock('react-native-vision-camera', () => ({
  Camera: () => null,
  useCameraDevice: jest.fn(() => ({id: 'front', position: 'front'})),
  useCameraPermission: jest.fn(() => ({
    hasPermission: true,
    requestPermission: jest.fn().mockResolvedValue(undefined),
  })),
  useFrameOutput: mockUseFrameOutput,
  useAsyncRunner: jest.fn(() => ({runAsync: () => true})),
}));
jest.mock('react-native-vision-camera-face-detector', () => ({
  useFaceDetector: jest.fn(() => ({detectFaces: () => []})),
}));
jest.mock('react-native-worklets', () => ({
  runOnJS: (fn: any) => fn,
}));

import {CameraFrameOutputBridge} from '../src/hooks/useCamera';

function Harness({defer}: {defer: any}) {
  return (
    <>
      <CameraFrameOutputBridge
        onFrame={jest.fn()}
        enabled={true}
        onOutput={jest.fn()}
        defer={defer}
      />
      <Text>rendered</Text>
    </>
  );
}

describe('CameraFrameOutputBridge — worklet deferral', () => {
  beforeEach(() => {
    mockUseFrameOutput.mockClear();
  });

  it('does NOT mount useFrameOutput on first render (worklet would crash JSI)', () => {
    let task: (() => void) | null = null;
    const defer = (_t: () => void) => {
      task = _t;
      return {cancel: () => {}};
    };

    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(<Harness defer={defer} />);
    });

    // The task must be queued but not yet run.
    expect(task).not.toBeNull();
    expect(mockUseFrameOutput).not.toHaveBeenCalled();

    act(() => {
      root.unmount();
    });
  });
});

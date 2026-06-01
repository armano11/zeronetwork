/**
 * useCamera — custom hook encapsulating VisionCamera V5 setup,
 * frame processor wiring, face detection, and GPU-accelerated resize.
 *
 * Migration: vision-camera-resize-plugin (V4 CPU) → react-native-vision-camera-resizer (V5 GPU)
 */

import {useEffect, useRef, useState} from 'react';
import {
  Camera as VisionCamera,
  useCameraDevice,
  useFrameOutput,
} from 'react-native-vision-camera';
import { VisionCameraWorkletsProxy } from 'react-native-vision-camera/src/third-party/VisionCameraWorkletsProxy';
const Camera = VisionCamera as any;

console.log('[ZNB_DEBUG] VisionCameraWorkletsProxy keys:', Object.keys(VisionCameraWorkletsProxy));

import {
  useFaceDetector,
  type Face,
} from 'react-native-vision-camera-face-detector';
import {useResizer} from 'react-native-vision-camera-resizer';
import {runOnJS} from 'react-native-worklets';
import {useMemo} from 'react';

export interface CameraFrame {
  pixels112: Uint8Array;   // 112×112 RGB uint8 — EdgeFace-XS input
  face: Face | null;
}

interface UseCameraOptions {
  onFrame: (frame: CameraFrame) => void;
  enabled: boolean;
}

export function useCamera({onFrame, enabled}: UseCameraOptions) {
  const device = useCameraDevice('front');
  const [hasPermission, setHasPermission] = useState(false);
  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;

  useEffect(() => {
    Camera.requestCameraPermission().then((status: string) => {
      setHasPermission(status === 'granted');
    });
  }, []);

  const faceDetector = useFaceDetector({
    performanceMode: 'fast',
    runLandmarks: true,
    runClassifications: true,
    trackingEnabled: true,
  });

  // GPU-accelerated resizer — configured once, reused every frame (V5 API)
  const {resizer} = useResizer({
    width: 112,
    height: 112,
    channelOrder: 'rgb',
    dataType: 'uint8',
    scaleMode: 'cover',
    pixelLayout: 'interleaved', // HWC layout — matches Uint8Array[112*112*3]
  });

  const safeOnFrame = useMemo(() => runOnJS((args: any) => {
    onFrameRef.current(args);
  }), []);

  const frameOutput = useFrameOutput({
    onFrame: (frame: any) => {
      'worklet';
      try {
        if (!enabled) return;
        if (resizer == null) return;
        if (faceDetector == null) return;

        const faces = faceDetector.detectFaces(frame);
        const face = faces.length > 0 ? faces[0] : null;

        // Extract primitives to avoid JSI HostObject serialization crashes across threads
        let plainFace = null;
        if (face) {
          plainFace = {
            bounds: {
              width: face.bounds?.width ?? 0,
              height: face.bounds?.height ?? 0,
            },
            yawAngle: face.yawAngle ?? 0,
            pitchAngle: face.pitchAngle ?? 0,
            smilingProbability: face.smilingProbability ?? 0,
            leftEyeOpenProbability: face.leftEyeOpenProbability ?? 1,
            rightEyeOpenProbability: face.rightEyeOpenProbability ?? 1,
          };
        }

        const resized = resizer.resize(frame);
        const buffer = resized.getPixelBuffer();
        resized.dispose();
        
        // Pass primitive data to JS thread
        safeOnFrame({
          pixels112: new Uint8Array(buffer),
          face: plainFace,
        });

      } finally {
        frame.dispose(); // CRITICAL for V5 GPU Memory
      }
    },
  });

  return {device, hasPermission, frameOutput};
}

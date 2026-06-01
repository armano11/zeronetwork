/**
 * useCamera — Vision Camera v5 (Nitro) + ML Kit face detection.
 *
 * Uses the documented Vision Camera v5 API:
 *   - useCameraDevice('front')   (with a back-camera fallback)
 *   - useCameraPermission() (returns hasPermission + requestPermission)
 *   - useFaceDetector()     (react-native-vision-camera-face-detector v2)
 *   - useFrameOutput({ onFrame(worklet), pixelFormat, targetResolution })
 *   - useAsyncRunner() + runAsync() to extend the Frame's lifetime
 *   - runOnJS() from react-native-worklets
 *
 * CRITICAL FIX vs the prior implementation:
 *   1. useFaceDetector option keys are runLandmarks/runClassifications/
 *      runContours/trackingEnabled — the previous (landmarkMode,
 *      classificationMode, contourMode, tracking) keys are silently dropped
 *      by the native side, so smilingProbability / leftEyeOpenProbability /
 *      rightEyeOpenProbability came back as null and the liveness check
 *      could never complete.
 *   2. The frame crop is now face-bounded (when a face is detected) so the
 *      112×112 face crop is centred on the face, not on the frame centre.
 *      This produces a stable input for the recognition model.
 *   3. Front-camera fallback to back camera — many Android emulators do
 *      not expose a front camera.
 *   4. NV21 / I420 plane handling is uniform: we read plane[0] as Y, and
 *      the UV/VU pair from planes[1] and planes[2] when present. If only
 *      a single chroma plane is exposed, the worklet treats it as
 *      interleaved VU (NV21 layout).
 */

import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  useCameraDevice,
  useCameraPermission,
  useFrameOutput,
  useAsyncRunner,
  type Frame,
  type CameraFrameOutput,
} from 'react-native-vision-camera';
import {useFaceDetector, type Face} from 'react-native-vision-camera-face-detector';
import {runOnJS} from 'react-native-worklets';

export interface PlainFace {
  bounds: {width: number; height: number; x: number; y: number};
  yawAngle: number;
  pitchAngle: number;
  rollAngle: number;
  smilingProbability: number;
  leftEyeOpenProbability: number;
  rightEyeOpenProbability: number;
  trackingId: number;
}

export interface CameraFrame {
  pixels112: Uint8Array;
  face: PlainFace | null;
}

interface UseCameraOptions {
  onFrame: (frame: CameraFrame) => void;
  enabled: boolean;
}

const FACE_OUT = 112;

function toPlainFace(face: Face, frameW: number, frameH: number): PlainFace {
  'worklet';
  let bw = face.bounds?.width ?? 0;
  let bh = face.bounds?.height ?? 0;
  let bx = face.bounds?.x ?? 0;
  let by = face.bounds?.y ?? 0;
  if (bw > 0 && bw <= 1.5) bw *= frameW;
  if (bh > 0 && bh <= 1.5) bh *= frameH;
  if (bx > 0 && bx <= 1.5) bx *= frameW;
  if (by > 0 && by <= 1.5) by *= frameH;
  return {
    bounds: {width: bw, height: bh, x: bx, y: by},
    yawAngle: face.yawAngle ?? 0,
    pitchAngle: face.pitchAngle ?? 0,
    rollAngle: face.rollAngle ?? 0,
    smilingProbability: face.smilingProbability ?? 0,
    leftEyeOpenProbability: face.leftEyeOpenProbability ?? 1,
    rightEyeOpenProbability: face.rightEyeOpenProbability ?? 1,
    trackingId: face.trackingId ?? -1,
  } as PlainFace;
}

export function useCamera({onFrame, enabled}: UseCameraOptions) {
  const frontDevice = useCameraDevice('front');
  const backDevice = useCameraDevice('back');
  const device = frontDevice ?? backDevice ?? null;
  const {hasPermission, requestPermission} = useCameraPermission();
  const [permissionGranted, setPermissionGranted] = useState(false);

  const onFrameRef = useRef(onFrame);
  const enabledRef = useRef(enabled);
  onFrameRef.current = onFrame;
  enabledRef.current = enabled;

  useEffect(() => {
    let cancelled = false;
    if (!hasPermission) {
      requestPermission().then(() => {
        if (!cancelled) setPermissionGranted(true);
      }).catch(() => {
        if (!cancelled) setPermissionGranted(false);
      });
    } else {
      setPermissionGranted(true);
    }
    return () => {
      cancelled = true;
    };
  }, [hasPermission, requestPermission]);

  // ─── FIX: correct option keys for react-native-vision-camera-face-detector v2
  // (booleans, not 'all'/'none' strings — those were the v1 keys that the
  // native side silently dropped, which is why liveness could never complete.)
  const faceDetector = useFaceDetector(
    useMemo(
      () => ({
        performanceMode: 'fast' as const,
        runLandmarks: true,
        runClassifications: true,
        runContours: false,
        trackingEnabled: true,
        minFaceSize: 0.15,
        cameraFacing: 'front' as const,
      }),
      [],
    ),
  );

  const asyncRunner = useAsyncRunner();

  // Stable JS callback for the worklet. Closure captures refs only.
  const handleJsFrame = useCallback((pixelData: ArrayBuffer, face: PlainFace | null) => {
    if (!enabledRef.current) return;
    const pixels112 = new Uint8Array(pixelData);
    onFrameRef.current({pixels112, face});
  }, []);

  const frameOutput: CameraFrameOutput = useFrameOutput({
    targetResolution: {width: 480, height: 360},
    pixelFormat: 'yuv',
    enablePreviewSizedOutputBuffers: true,
    enablePhysicalBufferRotation: true,
    dropFramesWhileBusy: true,
    onFrame(frame: Frame) {
      'worklet';
      if (!frame.isValid) {
        frame.dispose();
        return;
      }
      const W = frame.width;
      const H = frame.height;
      const planes = frame.getPlanes();
      const yBuf = planes && planes.length > 0 ? new Uint8Array(planes[0]!.getPixelBuffer()) : null;
      const yStride = planes && planes.length > 0 ? planes[0]!.bytesPerRow : 0;
      const chromaBuf = planes && planes.length > 1 ? new Uint8Array(planes[1]!.getPixelBuffer()) : null;
      const chromaStride = planes && planes.length > 1 ? planes[1]!.bytesPerRow : 0;
      // If the device only exposes a single chroma plane (NV21), the U and V
      // channels are interleaved with pixel stride 2. Otherwise, planes[2]
      // is the V plane.
      const vBuf = planes && planes.length > 2 ? new Uint8Array(planes[2]!.getPixelBuffer()) : null;
      const vStride = planes && planes.length > 2 ? planes[2]!.bytesPerRow : 0;
      const singleChroma = chromaBuf && !vBuf;
      const uStride = chromaStride;
      const uPS = 1;
      const vPS = singleChroma ? 2 : 1;

      const wasHandled = asyncRunner.runAsync(() => {
        'worklet';
        try {
          if (!frame.isValid) return;
          const faces = faceDetector.detectFaces(frame);
          const plain: PlainFace | null =
            faces.length > 0 ? toPlainFace(faces[0]!, W, H) : null;

          // ─── Face-bounded crop (with centre-crop fallback) ─────────────
          let ox = 0;
          let oy = 0;
          let crop = W < H ? W : H;
          if (plain) {
            const fx = Math.max(0, plain.bounds.x);
            const fy = Math.max(0, plain.bounds.y);
            const fw = Math.max(1, plain.bounds.width);
            const fh = Math.max(1, plain.bounds.height);
            const size = Math.max(fw, fh) * 1.4; // 40% padding around the face
            crop = Math.min(W, H, size);
            ox = Math.max(0, Math.min(W - crop, fx + fw / 2 - crop / 2));
            oy = Math.max(0, Math.min(H - crop, fy + fh / 2 - crop / 2));
          } else {
            ox = (W - crop) >> 1;
            oy = (H - crop) >> 1;
          }
          const sx = crop / FACE_OUT;
          const sy = crop / FACE_OUT;

          const out = new Uint8Array(FACE_OUT * FACE_OUT * 3);
          if (yBuf && chromaBuf) {
            for (let dy = 0; dy < FACE_OUT; dy++) {
              const srcY = Math.min(H - 1, oy + ((dy * sy) | 0));
              const uvY = srcY >> 1;
              for (let dx = 0; dx < FACE_OUT; dx++) {
                const srcX = Math.min(W - 1, ox + ((dx * sx) | 0));
                const uvX = srcX >> 1;
                const yi = srcY * yStride + srcX;
                let ui: number;
                let vi: number;
                if (singleChroma) {
                  // NV21: VU-interleaved in chroma plane, pixel stride 2
                  ui = uvY * chromaStride + uvX * 2 + 1; // U is at offset 1
                  vi = uvY * chromaStride + uvX * 2;     // V is at offset 0
                } else {
                  ui = uvY * uStride + uvX * uPS;
                  vi = uvY * vStride + uvX * vPS;
                }
                const y = (yBuf[yi] ?? 16) - 16;
                const u = ((chromaBuf[ui] ?? (vBuf ? 128 : 128)) - 128);
                const v = ((vBuf ? vBuf[vi] : chromaBuf[vi]) ?? 128) - 128;
                const idx = (dy * FACE_OUT + dx) * 3;
                let r = (298 * y + 409 * v + 128) >> 8;
                let g = (298 * y - 100 * u - 208 * v + 128) >> 8;
                let b = (298 * y + 516 * u + 128) >> 8;
                out[idx] = r < 0 ? 0 : r > 255 ? 255 : r;
                out[idx + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
                out[idx + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
              }
            }
          }
          const ab = (out.buffer as ArrayBuffer).slice(0) as ArrayBuffer;
          runOnJS(handleJsFrame)(ab, plain);
        } catch (e) {
        } finally {
          frame.dispose();
        }
      });
      if (!wasHandled) {
        frame.dispose();
      }
    },
  });

  return {device, hasPermission: permissionGranted, frameOutput};
}

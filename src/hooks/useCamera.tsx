/**
 * useCamera — Vision Camera v5 (Nitro) + ML Kit face detection.
 *
 * The hook has been split into two pieces to dodge a JSI race that crashes
 * the app on first mount of any screen that calls a worklet-bearing hook
 * (e.g. `useFrameOutput` from react-native-vision-camera) before
 * react-native-worklets-core finishes initialising its bindings:
 *
 *   FATAL EXCEPTION: mqt_v_native
 *   [Worklets] Failed to deserialize CustomSerializable.
 *   HybridObject "WorkletQueueFactory" was cached, but the reference
 *   got destroyed!
 *
 * The Vision Camera `useFrameOutput` hook creates its worklet runtime
 * synchronously inside `useMemo` (see useFrameOutput.ts line 167-170:
 * `useMemo(() => VisionCameraWorkletsProxy.createRuntimeForThread(...))`).
 * Because React rules-of-hooks forbid conditionally calling hooks, the
 * only safe deferral is at the *component* level.
 *
 *   - `useCamera`               — thin: device + permission. No worklets.
 *   - `CameraFrameOutputBridge` — the only place `useFrameOutput` is called.
 *                                 Mounts only after `InteractionManager
 *                                 .runAfterInteractions` resolves, by which
 *                                 time react-native-worklets-core's JSI
 *                                 bindings are fully wired.
 *
 * The screen renders `<CameraFrameOutputBridge>` unconditionally; the
 * bridge itself owns the InteractionManager deferral. The screen gates the
 * `<Camera>` mount on `frameOutput !== null`, which is a strictly stronger
 * condition than a separate `isReady` flag (it also proves the worklet
 * actually constructed).
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  memo,
  type ReactElement,
} from 'react';
import {
  InteractionManager,
} from 'react-native';
import {
  useCameraDevice,
  useCameraPermission,
  useFrameOutput,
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
  sharpness: number;
}

export interface CameraFrame {
  pixels112: Uint8Array;
  pixels80: Uint8Array | null;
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
    sharpness: 0,
  } as PlainFace;
}

/**
 * Thin camera hook. Returns the device handle and permission state.
 * Does NOT touch any worklet-bearing Vision Camera API; the
 * `CameraFrameOutputBridge` component owns that.
 */
export function useCamera(opts: UseCameraOptions) {
  const frontDevice = useCameraDevice('front');
  const backDevice = useCameraDevice('back');
  const device = frontDevice ?? backDevice ?? null;
  const {hasPermission, requestPermission} = useCameraPermission();
  const [permissionGranted, setPermissionGranted] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (hasPermission) {
      setPermissionGranted(true);
      return () => {
        cancelled = true;
      };
    }
    setPermissionGranted(false);
    if (opts.enabled) {
      requestPermission()
        .then(granted => {
          if (!cancelled) setPermissionGranted(Boolean(granted));
        })
        .catch(() => {
          if (!cancelled) setPermissionGranted(false);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [hasPermission, opts.enabled, requestPermission]);

  return {device, hasPermission: permissionGranted};
}

export interface CameraFrameOutputBridgeProps {
  onFrame: (frame: CameraFrame) => void;
  enabled: boolean;
  onOutput: (output: CameraFrameOutput | null) => void;
  /**
   * Test seam: the function used to defer worklet-ready until the JS thread
   * has cleared. Defaults to `InteractionManager.runAfterInteractions` in
   * production. Tests inject a synchronous stub that runs the task
   * immediately when they call their drain helper.
   */
  defer?: (task: () => void) => {cancel: () => void};
}

/**
 * Self-contained bridge: owns the `InteractionManager` deferral. The
 * worklet-bearing `useFrameOutput` lives in `CameraFrameOutputInner`,
 * which is only mounted after interactions have settled, so the JSI
 * bindings are fully wired before the worklet runtime is created.
 */
function CameraFrameOutputBridgeImpl({
  onFrame,
  enabled,
  onOutput,
  defer,
}: CameraFrameOutputBridgeProps): ReactElement | null {
  const [isWorkletReady, setIsWorkletReady] = useState(false);

  useEffect(() => {
    const schedule = defer ?? InteractionManager.runAfterInteractions.bind(InteractionManager);
    const task = schedule(() => {
      setIsWorkletReady(true);
    });
    return () => {
      task.cancel();
    };
  }, [defer]);

  if (!isWorkletReady) {
    return null;
  }
  return (
    <CameraFrameOutputInner
      onFrame={onFrame}
      enabled={enabled}
      onOutput={onOutput}
    />
  );
}

/**
 * The worklet-bearing subtree. Only mounted after the bridge's
 * `InteractionManager` deferral resolves, so `useFrameOutput` here is
 * guaranteed to run with `react-native-worklets-core` JSI bindings
 * initialised.
 */
export function CameraFrameOutputInner({
  onFrame,
  enabled,
  onOutput,
}: CameraFrameOutputBridgeProps): ReactElement | null {
  const onFrameRef = useRef(onFrame);
  const enabledRef = useRef(enabled);
  onFrameRef.current = onFrame;
  enabledRef.current = enabled;

  // Sync enabled state into worklet global so the worklet can early-exit
  useEffect(() => {
    // @ts-ignore
    global.enabledWorklet = enabled;
  }, [enabled]);

  const debugCounterRef = useRef(0);
  const handleJsFrame = useCallback((pixels112: Uint8Array, pixels80: Uint8Array | null, face: PlainFace | null) => {
    if (!enabledRef.current) return;

    // Diagnostic: log every 30th frame (~1/sec at 30fps) — DEV only
    debugCounterRef.current++;
    if (__DEV__ && debugCounterRef.current % 30 === 0) {
      if (face) {
        console.log(
          `[CAM_DIAG] face detected | yaw=${face.yawAngle.toFixed(1)} pitch=${face.pitchAngle.toFixed(1)} roll=${face.rollAngle.toFixed(1)} ` +
          `bounds=${face.bounds.width.toFixed(0)}x${face.bounds.height.toFixed(0)} pixels=${pixels112.length}`
        );
      } else {
        console.log(`[CAM_DIAG] NO face | pixels=${pixels112.length}`);
      }
    }

    onFrameRef.current({pixels112, pixels80, face});
  }, []);

  const faceDetector = useFaceDetector(
    useMemo(
      () => ({
        performanceMode: 'fast' as const,
        runLandmarks: false,       // we only need bounds + yaw/pitch; landmarks add 2MB+ models
        runClassifications: true,
        runContours: false,
        trackingEnabled: true,
        minFaceSize: 0.15,
        cameraFacing: 'front' as const,
      }),
      [],
    ),
  );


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

      try {
        const W = frame.width;
        const H = frame.height;
        const faces = faceDetector.detectFaces(frame);

        // Static zero-byte buffer — never allocate per-frame garbage
        // @ts-ignore
        const EMPTY_ARRAY: Uint8Array = global.__emptyArray ?? (global.__emptyArray = new Uint8Array(0));

        // ==========================================
        // GATEKEEPER 1: Is there a face?
        // ==========================================
        if (faces.length === 0) {
          // Telemetry throttled to 10 fps so runOnJS doesn't flood the JS thread
          // @ts-ignore
          const tNow = Date.now();
          // @ts-ignore
          if (!global.lastTelemetryTime) global.lastTelemetryTime = 0;
          // @ts-ignore
          if (tNow - global.lastTelemetryTime < 100) { frame.dispose(); return; }
          // @ts-ignore
          global.lastTelemetryTime = tNow;
          runOnJS(handleJsFrame)(EMPTY_ARRAY, null, null);
          frame.dispose();
          return;
        }

        let largestFace = faces[0]!;
        let maxArea = 0;
        for (let i = 0; i < faces.length; i++) {
          const f = faces[i]!;
          const area = (f.bounds?.width ?? 0) * (f.bounds?.height ?? 0);
          if (area > maxArea) {
            maxArea = area;
            largestFace = f;
          }
        }

        const plain: PlainFace = toPlainFace(largestFace, W, H);

        // ==========================================
        // GATEKEEPER 2: Global Extreme Bounds
        // ==========================================
        if (
          Math.abs(plain.yawAngle) > 60 ||
          Math.abs(plain.pitchAngle) > 60
        ) {
          // Telemetry throttle (10 fps)
          // @ts-ignore
          const tNow = Date.now();
          // @ts-ignore
          if (!global.lastTelemetryTime) global.lastTelemetryTime = 0;
          // @ts-ignore
          if (tNow - global.lastTelemetryTime < 100) { frame.dispose(); return; }
          // @ts-ignore
          global.lastTelemetryTime = tNow;
          runOnJS(handleJsFrame)(EMPTY_ARRAY, null, plain);
          frame.dispose();
          return;
        }

        // ==========================================
        // GATEKEEPER 2.5: The Sniper Scope Cull
        // ==========================================
        const faceCenterX = plain.bounds.x + plain.bounds.width / 2;
        const isCentered = Math.abs(faceCenterX - W / 2) < W * 0.15;
        const isCorrectSize = plain.bounds.width > W * 0.3 && plain.bounds.width < W * 0.7;

        if (!isCentered || !isCorrectSize) {
          // @ts-ignore
          plain.instruction = 'Align face in oval';
          
          // Telemetry throttle
          // @ts-ignore
          const tNow = Date.now();
          // @ts-ignore
          if (!global.lastTelemetryTime) global.lastTelemetryTime = 0;
          // @ts-ignore
          if (tNow - global.lastTelemetryTime < 100) { frame.dispose(); return; }
          // @ts-ignore
          global.lastTelemetryTime = tNow;

          runOnJS(handleJsFrame)(EMPTY_ARRAY, null, plain);
          frame.dispose();
          return;
        }

        // ==========================================
        // GATEKEEPER 3: The Heavy Math Throttle
        // ==========================================
        const now = Date.now();
        // @ts-ignore
        if (!global.lastExtractTime) global.lastExtractTime = 0;
        // @ts-ignore
        if (now - global.lastExtractTime < 300) {
          // Telemetry throttle (10 fps)
          // @ts-ignore
          const tNow = Date.now();
          // @ts-ignore
          if (!global.lastTelemetryTime) global.lastTelemetryTime = 0;
          // @ts-ignore
          if (tNow - global.lastTelemetryTime < 100) { frame.dispose(); return; }
          // @ts-ignore
          global.lastTelemetryTime = tNow;
          runOnJS(handleJsFrame)(EMPTY_ARRAY, null, plain);
          frame.dispose();
          return;
        }
        // @ts-ignore
        global.lastExtractTime = now;

        // ==========================================
        // HEAVY PROCESSING — Face-bounded YUV → RGB crop
        // ==========================================
        const fx = Math.max(0, plain.bounds.x);
        const fy = Math.max(0, plain.bounds.y);
        const fw = Math.max(1, plain.bounds.width);
        const fh = Math.max(1, plain.bounds.height);
        const size = Math.max(fw, fh) * 1.4;
        const crop = Math.floor(Math.min(W, H, size));
        const ox = Math.floor(Math.max(0, Math.min(W - crop, fx + fw / 2 - crop / 2)));
        const oy = Math.floor(Math.max(0, Math.min(H - crop, fy + fh / 2 - crop / 2)));

        const sx = crop / FACE_OUT;
        const sy = crop / FACE_OUT;

        // Bypass sharpness in worklet — quality gate handles it on JS thread
        plain.sharpness = 100;

        // Pre-allocate output buffer once per worklet runtime to avoid GC churn
        // @ts-ignore
        const out: Uint8Array = global.__faceCropBuffer ?? (global.__faceCropBuffer = new Uint8Array(FACE_OUT * FACE_OUT * 3));

        const planes = frame.getPlanes();
        if (!planes || planes.length === 0) {
          // Private format — can't access planes. Send telemetry so UI doesn't freeze.
          runOnJS(handleJsFrame)(EMPTY_ARRAY, null, plain);
          frame.dispose();
          return;
        }

        const yBuf = new Uint8Array(planes[0]!.getPixelBuffer());
        const yStride = planes[0]!.bytesPerRow;
        const chromaBuf = planes.length > 1 ? new Uint8Array(planes[1]!.getPixelBuffer()) : null;
        const chromaStride = planes.length > 1 ? planes[1]!.bytesPerRow : 0;
        const vBuf = planes.length > 2 ? new Uint8Array(planes[2]!.getPixelBuffer()) : null;
        const vStride = planes.length > 2 ? planes[2]!.bytesPerRow : 0;
        const singleChroma = chromaBuf && !vBuf;
        const uStride = chromaStride;
        const uPS = 1;
        const vPS = singleChroma ? 2 : 1;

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
                ui = uvY * chromaStride + uvX * 2 + 1;
                vi = uvY * chromaStride + uvX * 2;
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

        // ==========================================
        // CROP 2: MiniFASNet (2.7x Expanded Bounding Box, BGR format)
        // ==========================================
        const FAS_OUT = 80;
        const fasScale = 2.7;
        let fasCrop = Math.floor(Math.min(W, H, Math.max(fw, fh) * fasScale));
        let fasOx = Math.floor(Math.max(0, Math.min(W - fasCrop, fx + fw / 2 - fasCrop / 2)));
        let fasOy = Math.floor(Math.max(0, Math.min(H - fasCrop, fy + fh / 2 - fasCrop / 2)));

        const fasSx = fasCrop / FAS_OUT;
        const fasSy = fasCrop / FAS_OUT;

        // @ts-ignore
        const fasOut: Uint8Array = global.__fasCropBuffer ?? (global.__fasCropBuffer = new Uint8Array(FAS_OUT * FAS_OUT * 3));

        if (yBuf && chromaBuf) {
          for (let dy = 0; dy < FAS_OUT; dy++) {
            const srcY = Math.min(H - 1, fasOy + ((dy * fasSy) | 0));
            const uvY = srcY >> 1;
            for (let dx = 0; dx < FAS_OUT; dx++) {
              const srcX = Math.min(W - 1, fasOx + ((dx * fasSx) | 0));
              const uvX = srcX >> 1;
              const yi = srcY * yStride + srcX;
              let ui: number;
              let vi: number;
              if (singleChroma) {
                ui = uvY * chromaStride + uvX * 2 + 1;
                vi = uvY * chromaStride + uvX * 2;
              } else {
                ui = uvY * uStride + uvX * uPS;
                vi = uvY * vStride + uvX * vPS;
              }
              const y = (yBuf[yi] ?? 16) - 16;
              const u = ((chromaBuf[ui] ?? (vBuf ? 128 : 128)) - 128);
              const v = ((vBuf ? vBuf[vi] : chromaBuf[vi]) ?? 128) - 128;
              const idx = (dy * FAS_OUT + dx) * 3;
              let r = (298 * y + 409 * v + 128) >> 8;
              let g = (298 * y - 100 * u - 208 * v + 128) >> 8;
              let b = (298 * y + 516 * u + 128) >> 8;
              
              // BGR format required by MiniFASNet
              fasOut[idx] = b < 0 ? 0 : b > 255 ? 255 : b;
              fasOut[idx + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
              fasOut[idx + 2] = r < 0 ? 0 : r > 255 ? 255 : r;
            }
          }
        }

        const ab112 = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
        const ab80 = fasOut.buffer.slice(fasOut.byteOffset, fasOut.byteOffset + fasOut.byteLength);
        runOnJS(handleJsFrame)(new Uint8Array(ab112), new Uint8Array(ab80), plain);
      } catch (e: any) {
        // Avoid runOnJS(console.log) at 30fps on repeated crashes — logs once per second
        // @ts-ignore
        const now = Date.now();
        // @ts-ignore
        if (!global.lastErrorLogTime || now - global.lastErrorLogTime > 1000) {
          // @ts-ignore
          global.lastErrorLogTime = now;
          console.warn('[CAM_ERROR] Worklet crashed: ' + (e?.message ?? String(e)));
        }
      } finally {
        frame.dispose();
      }
    },
  });

  useEffect(() => {
    onOutput(frameOutput);
    return () => {
      onOutput(null);
    };
  }, [frameOutput, onOutput]);

  return null;
}

export const CameraFrameOutputBridge = memo(CameraFrameOutputBridgeImpl);

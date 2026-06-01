/**
 * Biometric Face Quality Telemetry & Feedback
 * ─────────────────────────────────────────────────────────────────────────────
 * Real-time analyzer that checks the face angle, brightness, crop ratio, and
 * motion blur. Provides immediate text/UI visual feedback to the user
 * (e.g. "Move closer," "Too dark," "Turn slightly left") during the
 * liveness check.
 *
 * Thresholds live in `qualityThresholds.ts` (single source of truth).
 */

import {QUALITY_THRESHOLDS} from './qualityThresholds';

export interface TelemetryFeedback {
  shouldCapture: boolean;
  message: string;
  brightnessScore: number;
  blurScore: number;
  pitch: number;
  yaw: number;
  roll: number;
}

export function evaluateQualityTelemetry(
  yaw: number,
  pitch: number,
  roll: number,
  brightness: number,
  blur: number,
  faceWidthRatio: number,
): TelemetryFeedback {
  // Validate inputs: NaN/Garbage → refuse to capture
  if (
    !Number.isFinite(yaw) || !Number.isFinite(pitch) || !Number.isFinite(roll) ||
    !Number.isFinite(brightness) || !Number.isFinite(blur) || !Number.isFinite(faceWidthRatio)
  ) {
    return {
      shouldCapture: false,
      message: 'Hold the device steady',
      brightnessScore: 0,
      blurScore: 0,
      pitch, yaw, roll,
    };
  }

  const T = QUALITY_THRESHOLDS;
  let shouldCapture = true;
  let message = 'Face Aligned. Keep still.';

  if (Math.abs(yaw) > T.maxYawDeg) {
    shouldCapture = false;
    message = yaw > 0 ? 'Turn slightly LEFT' : 'Turn slightly RIGHT';
  } else if (Math.abs(pitch) > T.maxPitchDeg) {
    shouldCapture = false;
    message = pitch > 0 ? 'Lower your chin' : 'Raise your chin';
  } else if (Math.abs(roll) > T.maxRollDeg) {
    shouldCapture = false;
    message = roll > 0 ? 'Tilt your head slightly LEFT' : 'Tilt your head slightly RIGHT';
  } else if (faceWidthRatio < 0.25) {
    shouldCapture = false;
    message = 'Move closer to the camera';
  } else if (brightness < T.brightnessMin) {
    shouldCapture = false;
    message = 'Find a brighter spot';
  } else if (brightness > T.brightnessMax) {
    shouldCapture = false;
    message = 'Too much direct light';
  } else if (blur < T.minSharpness) {
    shouldCapture = false;
    message = 'Hold still. Unblurring…';
  }

  return {
    shouldCapture,
    message,
    brightnessScore: brightness,
    blurScore: blur,
    pitch, yaw, roll,
  };
}

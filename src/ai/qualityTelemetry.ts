/**
 * Biometric Face Quality Telemetry & Feedback
 * ─────────────────────────────────────────────────────────────────────────────
 * Real-time analyzer that checks the face angle, brightness, crop ratio, and
 * motion blur. It provides immediate text-to-speech or UI visual feedback to
 * the user (e.g. "Move closer," "Too dark," "Turn slightly left") during
 * 3D face mesh scan or verification.
 */

export interface TelemetryFeedback {
  shouldCapture: boolean;
  message: string;
  brightnessScore: number;
  blurScore: number;
  pitch: number; // head tilt up/down
  yaw: number;   // head turn left/right
  roll: number;  // head rotation
}

/**
 * Evaluates raw camera face metrics and returns actionable UI instructions.
 */
export function evaluateQualityTelemetry(
  yaw: number,
  pitch: number,
  roll: number,
  brightness: number, // normalized 0 to 1
  blur: number,       // variance of laplacian (higher is sharper)
  faceWidthRatio: number // face width divided by frame width
): TelemetryFeedback {
  // Thresholds
  const MIN_BRIGHTNESS = 0.35;
  const MAX_BRIGHTNESS = 0.90;
  const MIN_SHARPNESS = 15.0; // blur score threshold
  const MIN_FACE_WIDTH_RATIO = 0.25; // face must take at least 25% of frame width
  
  let shouldCapture = true;
  let message = 'Face Aligned. Keep still.';

  // Check head orientation angle
  if (Math.abs(yaw) > 15) {
    shouldCapture = false;
    message = yaw > 0 ? 'Turn slightly left' : 'Turn slightly right';
  } else if (Math.abs(pitch) > 12) {
    shouldCapture = false;
    message = pitch > 0 ? 'Lower your chin' : 'Raise your chin';
  } else if (Math.abs(roll) > 10) {
    shouldCapture = false;
    message = 'Straighten your face';
  }
  // Check face distance / size
  else if (faceWidthRatio < MIN_FACE_WIDTH_RATIO) {
    shouldCapture = false;
    message = 'Move closer to the camera';
  }
  // Check illumination
  else if (brightness < MIN_BRIGHTNESS) {
    shouldCapture = false;
    message = 'Find a brighter spot';
  } else if (brightness > MAX_BRIGHTNESS) {
    shouldCapture = false;
    message = 'Too much direct light';
  }
  // Check focus / blur
  else if (blur < MIN_SHARPNESS) {
    shouldCapture = false;
    message = 'Hold still. Unblurring...';
  }

  return {
    shouldCapture,
    message,
    brightnessScore: brightness,
    blurScore: blur,
    pitch,
    yaw,
    roll
  };
}

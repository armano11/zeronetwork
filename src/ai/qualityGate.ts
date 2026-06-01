/**
 * Enrollment-side quality gate.
 * Runs pure JS checks on face detector outputs before accepting an embedding
 * into the enrolled_users table. Aggressively rejects poor-quality captures.
 */

import {laplacianVariance} from './preprocessing';

// ─── Thresholds ───────────────────────────────────────────────────────────────

const MIN_FACE_SIZE_PX = 100;      // bounding box width & height
const MAX_YAW_DEG = 15;            // head turn left/right
const MAX_PITCH_DEG = 10;          // head tilt up/down
const MIN_SHARPNESS = 50.0;        // Laplacian variance
const MIN_FACE_CONFIDENCE = 0.85;  // face detector confidence

// ─── Types ────────────────────────────────────────────────────────────────────

export type QualityFailReason =
  | 'face_too_small'
  | 'bad_pose_yaw'
  | 'bad_pose_pitch'
  | 'blurry'
  | 'low_confidence'
  | 'no_face';

export interface QualityResult {
  passed: boolean;
  reason?: QualityFailReason;
  /** Human-readable instruction to display to the user */
  message?: string;
  /** 0–100 overall quality score for UI progress bar */
  score?: number;
}

export interface FaceDetectionInput {
  /** Face bounding box dimensions in pixels */
  bounds: {width: number; height: number};
  /** Euler angles from face detector (degrees) */
  yawAngle: number;
  pitchAngle: number;
  /** Face detector confidence [0, 1] */
  confidence: number;
}

// ─── Quality Gate ─────────────────────────────────────────────────────────────

/**
 * Run all quality checks. Returns immediately on first failure.
 *
 * @param face     Face detector output for the current frame
 * @param pixels   112×112 RGB uint8 buffer for sharpness check
 */
export function runQualityGate(
  face: FaceDetectionInput | null,
  pixels: Uint8Array,
): QualityResult {
  if (!face) {
    return {
      passed: false,
      reason: 'no_face',
      message: 'No face detected. Position your face in the frame.',
      score: 0,
    };
  }

  // 1. Confidence check
  if (face.confidence < MIN_FACE_CONFIDENCE) {
    return {
      passed: false,
      reason: 'low_confidence',
      message: 'Face not clearly visible. Ensure good lighting.',
      score: Math.round(face.confidence * 50),
    };
  }

  // 2. Size check
  if (
    face.bounds.width < MIN_FACE_SIZE_PX ||
    face.bounds.height < MIN_FACE_SIZE_PX
  ) {
    return {
      passed: false,
      reason: 'face_too_small',
      message: 'Move closer to the camera.',
      score: 20,
    };
  }

  // 3. Pose — yaw
  if (Math.abs(face.yawAngle) > MAX_YAW_DEG) {
    return {
      passed: false,
      reason: 'bad_pose_yaw',
      message: 'Look straight ahead — do not turn your head.',
      score: 40,
    };
  }

  // 4. Pose — pitch
  if (Math.abs(face.pitchAngle) > MAX_PITCH_DEG) {
    return {
      passed: false,
      reason: 'bad_pose_pitch',
      message: 'Keep your head level — do not tilt up or down.',
      score: 40,
    };
  }

  // 5. Sharpness — Laplacian variance
  const sharpness = laplacianVariance(pixels, 112, 112);
  if (sharpness < MIN_SHARPNESS) {
    return {
      passed: false,
      reason: 'blurry',
      message: 'Image is blurry. Hold the device steady.',
      score: 60,
    };
  }

  // All checks passed
  const qualityScore = Math.min(
    100,
    Math.round(
      50 +
        (1 - Math.abs(face.yawAngle) / MAX_YAW_DEG) * 20 +
        Math.min(sharpness / 200, 1) * 30,
    ),
  );

  return {passed: true, score: qualityScore};
}

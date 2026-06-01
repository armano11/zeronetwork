/**
 * Enrollment-side quality gate.
 * Runs pure JS checks on face detector outputs before accepting an embedding
 * into the enrolled_users table. Aggressively rejects poor-quality captures.
 *
 * Thresholds live in `qualityThresholds.ts` (single source of truth).
 */

import {laplacianVariance} from './preprocessing';
import {QUALITY_THRESHOLDS} from './qualityThresholds';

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
  message?: string;
  score?: number;
}

export interface FaceDetectionInput {
  bounds: {width: number; height: number};
  yawAngle: number;
  pitchAngle: number;
  confidence: number;
}

function enrollmentYawLimits(poseIndex: number): {min: number; max: number} {
  switch (poseIndex) {
    case 1:
      return {min: -50, max: -6};
    case 2:
      return {min: 6, max: 50};
    default:
      return {min: -QUALITY_THRESHOLDS.maxYawDeg, max: QUALITY_THRESHOLDS.maxYawDeg};
  }
}

export function runEnrollmentQualityGate(
  face: FaceDetectionInput | null,
  pixels: Uint8Array,
  poseIndex: number,
): QualityResult {
  return runQualityGate(face, pixels, poseIndex);
}

export function runQualityGate(
  face: FaceDetectionInput | null,
  pixels: Uint8Array,
  poseIndex?: number,
): QualityResult {
  if (!face) {
    return {passed: false, reason: 'no_face', message: 'No face detected. Position your face in the frame.', score: 0};
  }
  if (face.confidence < QUALITY_THRESHOLDS.minFaceConfidence) {
    return {passed: false, reason: 'low_confidence', message: 'Face not clearly visible. Ensure good lighting.', score: Math.round(face.confidence * 50)};
  }
  if (face.bounds.width < QUALITY_THRESHOLDS.minFaceSizePx || face.bounds.height < QUALITY_THRESHOLDS.minFaceSizePx) {
    return {passed: false, reason: 'face_too_small', message: 'Move closer to the camera.', score: 20};
  }
  const yawLimits = poseIndex !== undefined
    ? enrollmentYawLimits(poseIndex)
    : {min: -QUALITY_THRESHOLDS.maxYawDeg, max: QUALITY_THRESHOLDS.maxYawDeg};
  const yaw = face.yawAngle;
  if (yaw < yawLimits.min || yaw > yawLimits.max) {
    const message =
      poseIndex === 1
        ? 'Turn your head slightly to the LEFT.'
        : poseIndex === 2
          ? 'Turn your head slightly to the RIGHT.'
          : 'Look straight ahead — do not turn your head.';
    return {passed: false, reason: 'bad_pose_yaw', message, score: 40};
  }
  if (Math.abs(face.pitchAngle) > QUALITY_THRESHOLDS.maxPitchDeg) {
    return {passed: false, reason: 'bad_pose_pitch', message: 'Keep your head level — do not tilt up or down.', score: 40};
  }
  const sharpness = laplacianVariance(pixels, 112, 112);
  if (sharpness < QUALITY_THRESHOLDS.minSharpness) {
    return {passed: false, reason: 'blurry', message: 'Image is blurry. Hold the device steady.', score: 60};
  }
  const qualityScore = Math.min(
    100,
    Math.round(
      50 +
        (1 - Math.abs(face.yawAngle) / QUALITY_THRESHOLDS.maxYawDeg) * 20 +
        Math.min(sharpness / 200, 1) * 30,
    ),
  );
  return {passed: true, score: qualityScore};
}

/**
 * Enrollment-side quality gate.
 * Runs pure JS checks on face detector outputs before accepting an embedding
 * into the enrolled_users table. Aggressively rejects poor-quality captures.
 *
 * Thresholds live in `qualityThresholds.ts` (single source of truth).
 */

import {QUALITY_THRESHOLDS} from './qualityThresholds';

export type QualityFailReason =
  | 'face_too_small'
  | 'bad_pose_yaw'
  | 'bad_pose_pitch'
  | 'blurry'
  | 'low_confidence'
  | 'no_face'
  | 'telemetry';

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
  sharpness: number;
}

function enrollmentYawLimits(poseIndex: number): {min: number; max: number} {
  switch (poseIndex) {
    case 1:
      // Expects RIGHT yaw for 'Tilt your head slightly right'
      return {min: 6, max: 50};
    case 2:
      // Expects LEFT yaw for 'Tilt your head slightly left'
      return {min: -50, max: -6};
    default:
      return {min: -QUALITY_THRESHOLDS.maxYawDeg, max: QUALITY_THRESHOLDS.maxYawDeg};
  }
}

export function runEnrollmentQualityGate(
  face: FaceDetectionInput | null,
  pixels: Uint8Array,
  poseIndex?: number,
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

  // Telemetry frames don't have pixels, but they DO have face metadata.
  // We will evaluate the pose and bounds to give accurate UI feedback.
  const isTelemetry = pixels.length === 0;
  if (face.bounds.width < QUALITY_THRESHOLDS.minFaceSizePx || face.bounds.height < QUALITY_THRESHOLDS.minFaceSizePx) {
    return {passed: false, reason: 'face_too_small', message: 'Move closer to the camera.', score: 20};
  }
  // 9-bucket enrollment: the bucket engine drives pose diversity.
  // When no poseIndex is given, use wide limits so left/right/corner
  // buckets are actually capturable (bucket thresholds are ±18 yaw;
  // the old default ±15 created an impossible dead zone).
  const yawLimits = poseIndex !== undefined
    ? enrollmentYawLimits(poseIndex)
    : {min: -55, max: 55};
  const yaw = face.yawAngle;
  if (yaw < yawLimits.min || yaw > yawLimits.max) {
    let message = 'Look straight ahead — do not turn your head.';
    if (poseIndex === 1) message = 'Turn your head slightly to the RIGHT.';
    if (poseIndex === 2) message = 'Turn your head slightly to the LEFT.';
    
    return {passed: false, reason: 'bad_pose_yaw', message, score: 40};
  }
  if (Math.abs(face.pitchAngle) > QUALITY_THRESHOLDS.maxPitchDeg) {
    return {passed: false, reason: 'bad_pose_pitch', message: 'Keep your head level — do not tilt up or down.', score: 40};
  }
  const sharpness = face.sharpness;
  if (!isTelemetry && sharpness < QUALITY_THRESHOLDS.minSharpness) {
    return {passed: false, reason: 'blurry', message: `Image is blurry (${sharpness?.toFixed(1)}). Hold steady.`, score: 60};
  }
  
  // If this is a telemetry frame, we evaluated everything else successfully,
  // but we cannot pass the gate because we don't have pixels for the embedding.
  if (isTelemetry) {
    return {passed: false, reason: 'telemetry', message: 'Hold still...', score: 80};
  }
  const qualityScore = Math.min(
    100,
    Math.round(
      50 +
        (1 - Math.abs(face.yawAngle) / QUALITY_THRESHOLDS.maxYawDeg) * 20 +
        Math.min(sharpness / 100, 1) * 30,
    ),
  );
  return {passed: true, score: qualityScore};
}

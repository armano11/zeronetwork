/**
 * Single source of truth for face-quality thresholds.
 *
 * Any drift between the enrollment gate, the live telemetry, and the auth
 * pipeline produces visible bugs (e.g. user passes the live "hold still"
 * message and then immediately fails the enrollment gate). This module is
 * the only place to change these numbers.
 */

export const QUALITY_THRESHOLDS = {
  // ─── Pose ───────────────────────────────────────────────────────────────
  maxYawDeg: 15,
  maxPitchDeg: 25,
  maxRollDeg: 20,

  // ─── Size (in face-detector frame pixels) ──────────────────────────────
  minFaceSizePx: 72,

  // ─── Sharpness (Laplacian variance on 112×112 face crop) ──────────────
  minSharpness: 15,

  // ─── Detector confidence ────────────────────────────────────────────────
  minFaceConfidence: 0.85,

  // ─── Liveness ──────────────────────────────────────────────────────────
  smileThreshold: 0.7,
  smileNeutralThreshold: 0.2,
  blinkClosedThreshold: 0.25,
  blinkOpenThreshold: 0.7,
  nodDeltaDeg: 10,
  nodBaselineStabilityDeg: 1.5,
  nodBaselineSamples: 8,
  livenessTimeoutMs: 15_000,

  // ─── Live capture ──────────────────────────────────────────────────────
  brightnessMin: 0.35,
  brightnessMax: 0.90,

  // ─── Matching ──────────────────────────────────────────────────────────
  similarityThreshold: 0.55,
  marginThreshold: 0.05,
} as const;

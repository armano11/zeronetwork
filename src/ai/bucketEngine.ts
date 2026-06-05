/**
 * 9-Bucket Enrollment Engine
 *
 * Decouples the UI telemetry (30fps illusion) from the ML engine.
 * Only runs an expensive EdgeFace inference when the user's face yaw/pitch
 * enters a bucket that has not yet been filled.
 */

import {averageEmbeddings, l2Normalize} from './matching';

export type Bucket =
  | 'center'
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'top_left'
  | 'top_right'
  | 'bottom_left'
  | 'bottom_right';

export const BUCKETS: Bucket[] = [
  'top_left', 'up', 'top_right',
  'left', 'center', 'right',
  'bottom_left', 'down', 'bottom_right',
];

const BUCKET_COUNT = 9;

/** Angular thresholds (degrees) */
const YAW_LEFT = -18;
const YAW_RIGHT = 18;
const PITCH_UP = -10;
const PITCH_DOWN = 10;

/**
 * Map yaw / pitch angles to a discrete bucket.
 * Yaw  = left (-) ↔ right (+)
 * Pitch = up (-)   ↔ down (+)
 */
export function getBucket(yaw: number, pitch: number): Bucket {
  const h = yaw < YAW_LEFT ? 'left' : yaw > YAW_RIGHT ? 'right' : 'center';
  const v = pitch < PITCH_UP ? 'up' : pitch > PITCH_DOWN ? 'down' : 'center';

  if (h === 'center' && v === 'center') return 'center';
  if (h === 'center' && v === 'up') return 'up';
  if (h === 'center' && v === 'down') return 'down';
  if (h === 'left' && v === 'center') return 'left';
  if (h === 'right' && v === 'center') return 'right';
  if (h === 'left' && v === 'up') return 'top_left';
  if (h === 'right' && v === 'up') return 'top_right';
  if (h === 'left' && v === 'down') return 'bottom_left';
  return 'bottom_right';
}

/**
 * Return the empty bucket whose ideal yaw/pitch is geometrically closest
 * to the user's current pose. This gives active guidance ("Tilt left")
 * rather than a passive "fill all zones" message.
 */
export function findNearestEmptyBucket(
  yaw: number,
  pitch: number,
  filled: Set<Bucket>,
): Bucket | null {
  const ideal: Record<Bucket, {yaw: number; pitch: number}> = {
    center: {yaw: 0, pitch: 0},
    up: {yaw: 0, pitch: -20},
    down: {yaw: 0, pitch: 20},
    left: {yaw: -30, pitch: 0},
    right: {yaw: 30, pitch: 0},
    top_left: {yaw: -25, pitch: -15},
    top_right: {yaw: 25, pitch: -15},
    bottom_left: {yaw: -25, pitch: 15},
    bottom_right: {yaw: 25, pitch: 15},
  };

  let best: Bucket | null = null;
  let bestDist = Infinity;
  for (const b of BUCKETS) {
    if (filled.has(b)) continue;
    const d =
      Math.abs(yaw - ideal[b].yaw) + Math.abs(pitch - ideal[b].pitch);
    if (d < bestDist) {
      bestDist = d;
      best = b;
    }
  }
  return best;
}

export function bucketDisplayName(bucket: Bucket): string {
  return bucket.replace('_', ' ');
}

/** Progress 0–100 based on filled buckets. */
export function bucketProgress(filled: Set<Bucket>): number {
  return Math.round((filled.size / BUCKET_COUNT) * 100);
}

/** Telemetry frame from the C++ worklet (0-byte payload). */
export type TelemetryFrame = {
  yaw: number;
  pitch: number;
  bounds?: {x: number; y: number; width: number; height: number} | null;
  sharpness?: number;
};

/**
 * Enrollment state machine.
 * Thread-safe for React single-threaded JS, but NOT concurrent-safe
 * across multiple inference calls (the global inference lock handles that).
 */
export class EnrollmentBucketState {
  filled = new Set<Bucket>();
  embeddings = new Map<Bucket, Float32Array>();

  /** Last bucket the user was in (to detect transitions). */
  lastBucket: Bucket | null = null;

  /** Timestamp of last heavy capture (ms). */
  lastCaptureTime = 0;

  /** Minimum time between captures (ms). */
  cooldownMs = 800;

  /** If true, we've already fired the 100% fusion and should reject further work. */
  isSealed = false;

  /** Returns true if the user is in an empty bucket and we're past cooldown. */
  shouldCapture(bucket: Bucket): boolean {
    if (this.isSealed) return false;
    if (this.filled.has(bucket)) return false;
    // Cooldown prevents duplicate captures; no need to also check lastBucket
    // because telemetry() updates it every frame and would silently block
    // the heavy path when the user holds still in the same bucket.
    if (Date.now() - this.lastCaptureTime < this.cooldownMs) return false;
    return true;
  }

  /** Mark a bucket as filled after a successful inference. */
  fill(bucket: Bucket, embedding: Float32Array): void {
    if (this.isSealed) return;
    this.filled.add(bucket);
    this.embeddings.set(bucket, embedding);
    this.lastBucket = bucket;
    this.lastCaptureTime = Date.now();
  }

  /** Just track that the user is in this bucket (telemetry only). */
  telemetry(bucket: Bucket): void {
    this.lastBucket = bucket;
  }

  /** 100% fusion: average all 9 embeddings and L2-normalise. */
  fuse(): Float32Array {
    this.isSealed = true;
    const vecs: Float32Array[] = [];
    for (const b of BUCKETS) {
      const emb = this.embeddings.get(b);
      if (emb) vecs.push(emb);
    }
    if (vecs.length === 0) {
      throw new Error('BucketState.fuse: no embeddings captured');
    }
    const avg = averageEmbeddings(vecs);
    return l2Normalize(avg);
  }

  reset(): void {
    this.filled.clear();
    this.embeddings.clear();
    this.lastBucket = null;
    this.lastCaptureTime = 0;
    this.isSealed = false;
  }
}

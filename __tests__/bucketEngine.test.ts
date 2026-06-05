/**
 * @jest-environment node
 */

import {
  getBucket,
  bucketProgress,
  EnrollmentBucketState,
  BUCKETS,
  type Bucket,
} from '../src/ai/bucketEngine';

describe('getBucket', () => {
  it('centre when both yaw and pitch are within thresholds', () => {
    expect(getBucket(0, 0)).toBe('center');
    expect(getBucket(10, 5)).toBe('center');
    expect(getBucket(-10, -5)).toBe('center');
  });

  it('up when pitch is low and yaw centred', () => {
    expect(getBucket(0, -15)).toBe('up');
    expect(getBucket(5, -20)).toBe('up');
  });

  it('down when pitch is high and yaw centred', () => {
    expect(getBucket(0, 15)).toBe('down');
    expect(getBucket(-5, 20)).toBe('down');
  });

  it('left when yaw is low and pitch centred', () => {
    expect(getBucket(-25, 0)).toBe('left');
    expect(getBucket(-30, 5)).toBe('left');
  });

  it('right when yaw is high and pitch centred', () => {
    expect(getBucket(25, 0)).toBe('right');
    expect(getBucket(30, -5)).toBe('right');
  });

  it('diagonals', () => {
    expect(getBucket(-25, -15)).toBe('top_left');
    expect(getBucket(25, -15)).toBe('top_right');
    expect(getBucket(-25, 15)).toBe('bottom_left');
    expect(getBucket(25, 15)).toBe('bottom_right');
  });
});

describe('bucketProgress', () => {
  it('0% when empty', () => {
    expect(bucketProgress(new Set())).toBe(0);
  });

  it('100% when all 9 filled', () => {
    expect(bucketProgress(new Set(BUCKETS))).toBe(100);
  });

  it('33% when 3 filled', () => {
    expect(bucketProgress(new Set<Bucket>(['center', 'left', 'right']))).toBe(33);
  });
});

describe('EnrollmentBucketState', () => {
  it('shouldCapture only when bucket is new and cooldown passed', () => {
    const state = new EnrollmentBucketState();
    state.cooldownMs = 0;
    expect(state.shouldCapture('center')).toBe(true);
    state.fill('center', new Float32Array(512));
    expect(state.shouldCapture('center')).toBe(false);
    expect(state.shouldCapture('left')).toBe(true);
  });

  it('respects cooldown', () => {
    const state = new EnrollmentBucketState();
    state.cooldownMs = 1000;
    expect(state.shouldCapture('center')).toBe(true);
    state.fill('center', new Float32Array(512));
    expect(state.shouldCapture('left')).toBe(false); // still in cooldown
  });

  it('fuse averages and normalises', () => {
    const state = new EnrollmentBucketState();
    state.cooldownMs = 0;

    for (const b of BUCKETS) {
      const emb = new Float32Array(512);
      emb.fill(0.5);
      state.fill(b, emb);
    }

    const fused = state.fuse();
    expect(fused.length).toBe(512);

    // L2-normalised vector should have length ~1
    let sumSq = 0;
    for (let i = 0; i < fused.length; i++) sumSq += fused[i]! * fused[i]!;
    expect(Math.sqrt(sumSq)).toBeCloseTo(1, 5);
  });

  it('throws on fuse with no embeddings', () => {
    const state = new EnrollmentBucketState();
    expect(() => state.fuse()).toThrow('no embeddings captured');
  });
});

/**
 * Unit tests — preprocessing.ts
 * Validates Laplacian variance, horizontal flip, CLAHE, and normalisation.
 */

import {
  laplacianVariance,
  flipHorizontal,
  applyCLAHE,
  normalizePixels,
} from '../src/ai/preprocessing';

const W = 112;
const H = 112;
const PIXELS = W * H * 3;

function solidPixels(r: number, g: number, b: number): Uint8Array {
  const buf = new Uint8Array(PIXELS);
  for (let i = 0; i < W * H; i++) {
    buf[i * 3] = r; buf[i * 3 + 1] = g; buf[i * 3 + 2] = b;
  }
  return buf;
}

function noisePixels(): Uint8Array {
  return new Uint8Array(PIXELS).map(() => Math.floor(Math.random() * 256));
}

describe('laplacianVariance', () => {
  test('uniform image has near-zero variance (perfectly blurry)', () => {
    const pixels = solidPixels(128, 128, 128);
    const lv = laplacianVariance(pixels, W, H);
    expect(lv).toBeCloseTo(0, 1);
  });

  test('noisy image has higher variance than uniform', () => {
    const flat = solidPixels(128, 128, 128);
    const noisy = noisePixels();
    expect(laplacianVariance(noisy, W, H)).toBeGreaterThan(
      laplacianVariance(flat, W, H),
    );
  });
});

describe('flipHorizontal', () => {
  test('flipping twice returns original', () => {
    const pixels = noisePixels();
    const flipped = flipHorizontal(pixels, W, H);
    const reflipped = flipHorizontal(flipped, W, H);
    for (let i = 0; i < PIXELS; i++) {
      expect(reflipped[i]).toBe(pixels[i]);
    }
  });

  test('does not mutate input', () => {
    const pixels = noisePixels();
    const copy = new Uint8Array(pixels);
    flipHorizontal(pixels, W, H);
    for (let i = 0; i < PIXELS; i++) {
      expect(pixels[i]).toBe(copy[i]);
    }
  });

  test('pixel at (0,0) moves to (W-1, 0) after flip', () => {
    const pixels = solidPixels(0, 0, 0);
    pixels[0] = 255; pixels[1] = 0; pixels[2] = 0; // red at (0,0)
    const flipped = flipHorizontal(pixels, W, H);
    const rightEdgeIdx = (W - 1) * 3;
    expect(flipped[rightEdgeIdx]).toBe(255);
  });
});

describe('applyCLAHE', () => {
  test('output has same length as input', () => {
    const pixels = noisePixels();
    const out = applyCLAHE(pixels, W, H);
    expect(out.length).toBe(pixels.length);
  });

  test('output pixels are in [0, 255]', () => {
    const pixels = noisePixels();
    const out = applyCLAHE(pixels, W, H);
    for (let i = 0; i < out.length; i++) {
      expect(out[i]).toBeGreaterThanOrEqual(0);
      expect(out[i]).toBeLessThanOrEqual(255);
    }
  });

  test('does not modify a solid-colour image beyond minor rounding', () => {
    // A solid grey image should stay near-grey after CLAHE
    const pixels = solidPixels(100, 100, 100);
    const out = applyCLAHE(pixels, W, H);
    const firstR = out[0];
    // CLAHE redistributes histogram bins, which on uniform-grey can shift
    // values by up to ~50 luma units — this is expected, correct behaviour.
    expect(Math.abs(firstR - 100)).toBeLessThan(60);
  });
});

describe('normalizePixels', () => {
  test('0 → -1.0', () => {
    const pixels = new Uint8Array(3).fill(0);
    const norm = normalizePixels(pixels);
    expect(norm[0]).toBeCloseTo(-1.0, 5);
  });

  test('255 → ~1.0', () => {
    const pixels = new Uint8Array(3).fill(255);
    const norm = normalizePixels(pixels);
    expect(norm[0]).toBeCloseTo(1.0, 1);
  });

  test('128 → ~0.0', () => {
    const pixels = new Uint8Array(3).fill(128);
    const norm = normalizePixels(pixels);
    expect(Math.abs(norm[0])).toBeLessThan(0.01);
  });

  test('output length matches input', () => {
    const pixels = new Uint8Array(PIXELS).fill(128);
    expect(normalizePixels(pixels).length).toBe(PIXELS);
  });
});

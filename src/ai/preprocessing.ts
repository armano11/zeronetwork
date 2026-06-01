/**
 * Pure JavaScript image preprocessing utilities.
 *
 * - Laplacian variance (sharpness metric for quality gate)
 * - Horizontal flip
 * - CLAHE (Contrast-Limited Adaptive Histogram Equalization) for harsh light
 * - Float32 normalisation for model input
 *
 * All functions operate on flat Uint8Array pixel buffers (HWC RGB layout).
 */

// ─── Laplacian Variance (Sharpness) ──────────────────────────────────────────

/**
 * Computes the variance of the Laplacian of a grayscale image.
 * Higher = sharper. Threshold ≈ 50 for enrollment quality gate.
 */
export function laplacianVariance(
  pixels: Uint8Array,
  width: number,
  height: number,
): number {
  // Guard: need at least a 3×3 frame for the Laplacian kernel to have neighbours.
  if (width < 3 || height < 3 || pixels.length < width * height * 3) {
    return 0;
  }

  // Convert RGB to grayscale first
  const gray = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const r = pixels[i * 3];
    const g = pixels[i * 3 + 1];
    const b = pixels[i * 3 + 2];
    gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }

  // 3×3 Laplacian kernel: [0,1,0],[1,-4,1],[0,1,0]
  const lap = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      lap[idx] =
        gray[(y - 1) * width + x] +
        gray[(y + 1) * width + x] +
        gray[y * width + (x - 1)] +
        gray[y * width + (x + 1)] -
        4 * gray[idx];
    }
  }

  // Variance of Laplacian
  let mean = 0;
  let count = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      mean += lap[y * width + x];
      count++;
    }
  }
  mean /= count;

  let variance = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const d = lap[y * width + x] - mean;
      variance += d * d;
    }
  }
  return variance / count;
}

// ─── Horizontal Flip ──────────────────────────────────────────────────────────

/**
 * Horizontally flips an RGB pixel buffer (HWC layout).
 * Returns a new Uint8Array — does not mutate input.
 */
export function flipHorizontal(
  pixels: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  const flipped = new Uint8Array(pixels.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const srcIdx = (y * width + x) * 3;
      const dstIdx = (y * width + (width - 1 - x)) * 3;
      flipped[dstIdx] = pixels[srcIdx];
      flipped[dstIdx + 1] = pixels[srcIdx + 1];
      flipped[dstIdx + 2] = pixels[srcIdx + 2];
    }
  }
  return flipped;
}

// ─── CLAHE (Contrast-Limited Adaptive Histogram Equalization) ─────────────────

/**
 * Applies CLAHE to an RGB pixel buffer.
 * Operates on the luminance channel (Y of YCbCr) and restores RGB.
 *
 * @param pixels   Flat Uint8Array, HWC RGB, 3 bytes/pixel
 * @param width    Image width
 * @param height   Image height
 * @param tileSize Number of tiles per axis (default: 8 → 8×8 grid)
 * @param clipLimit Clip limit multiplier relative to tile average (default: 2.0)
 */
export function applyCLAHE(
  pixels: Uint8Array,
  width: number,
  height: number,
  tileSize: number = 8,
  clipLimit: number = 2.0,
): Uint8Array {
  const n = width * height;

  // Step 1: RGB → YCbCr
  const Y = new Uint8Array(n);
  const Cb = new Float32Array(n);
  const Cr = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const r = pixels[i * 3];
    const g = pixels[i * 3 + 1];
    const b = pixels[i * 3 + 2];
    Y[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    Cb[i] = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    Cr[i] = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  }

  // Step 2: Build per-tile histograms and LUTs
  const tileW = Math.ceil(width / tileSize);
  const tileH = Math.ceil(height / tileSize);
  const tileArea = Math.max(1, tileW * tileH);
  const clipLimitAbs = Math.max(1, Math.round(clipLimit * tileArea / 256));

  // LUT storage: [tileY][tileX][256]
  const luts: Uint8Array[][] = Array.from({length: tileSize}, () =>
    Array.from({length: tileSize}, () => new Uint8Array(256)),
  );

  for (let ty = 0; ty < tileSize; ty++) {
    for (let tx = 0; tx < tileSize; tx++) {
      const hist = new Int32Array(256);

      const x0 = tx * tileW;
      const y0 = ty * tileH;
      const x1 = Math.min(x0 + tileW, width);
      const y1 = Math.min(y0 + tileH, height);
      const actualArea = (x1 - x0) * (y1 - y0);

      // Guard: empty tile (e.g. tileSize > image dimension). Leave the
      // default identity LUT in place so bilinear interpolation is benign.
      if (actualArea === 0) {
        for (let v = 0; v < 256; v++) luts[ty]![tx]![v] = v;
        continue;
      }

      // Build histogram
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          hist[Y[y * width + x]!]++;
        }
      }

      // Clip and redistribute
      let excess = 0;
      for (let v = 0; v < 256; v++) {
        if (hist[v]! > clipLimitAbs) {
          excess += hist[v]! - clipLimitAbs;
          hist[v] = clipLimitAbs;
        }
      }
      const redistPerBin = Math.floor(excess / 256);
      let residual = excess - redistPerBin * 256;
      for (let v = 0; v < 256; v++) {
        hist[v] = hist[v]! + redistPerBin;
        if (residual > 0) {
          hist[v] = hist[v]! + 1;
          residual--;
        }
      }

      // Build CDF → LUT
      let cdfMin = -1;
      let cdfAcc = 0;
      for (let v = 0; v < 256; v++) {
        cdfAcc += hist[v]!;
        if (cdfMin < 0 && hist[v]! > 0) cdfMin = cdfAcc;
      }
      const safeDenom = Math.max(1, actualArea - Math.max(0, cdfMin));
      const offset = cdfMin < 0 ? 0 : cdfMin;
      let cdf = 0;
      const lut = luts[ty]![tx]!;
      for (let v = 0; v < 256; v++) {
        cdf += hist[v]!;
        lut[v] = Math.round(((cdf - offset) / safeDenom) * 255);
      }
    }
  }

  // Step 3: Bilinear interpolation of tile LUTs
  const Yout = new Uint8Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Map pixel to tile coordinates (fractional)
      const tx = (x / width) * tileSize - 0.5;
      const ty = (y / height) * tileSize - 0.5;

      const tx0 = Math.max(0, Math.floor(tx));
      const ty0 = Math.max(0, Math.floor(ty));
      const tx1 = Math.min(tileSize - 1, tx0 + 1);
      const ty1 = Math.min(tileSize - 1, ty0 + 1);

      const wx = tx - tx0; // fractional weight right
      const wy = ty - ty0; // fractional weight bottom

      const v = Y[y * width + x];

      const q00 = luts[ty0][tx0][v];
      const q10 = luts[ty0][tx1][v];
      const q01 = luts[ty1][tx0][v];
      const q11 = luts[ty1][tx1][v];

      // Bilinear blend
      Yout[y * width + x] = Math.round(
        (1 - wy) * ((1 - wx) * q00 + wx * q10) +
          wy * ((1 - wx) * q01 + wx * q11),
      );
    }
  }

  // Step 4: YCbCr → RGB
  const output = new Uint8Array(pixels.length);
  for (let i = 0; i < n; i++) {
    const y = Yout[i];
    const cb = Cb[i] - 128;
    const cr = Cr[i] - 128;
    output[i * 3] = clamp(Math.round(y + 1.402 * cr));
    output[i * 3 + 1] = clamp(Math.round(y - 0.344136 * cb - 0.714136 * cr));
    output[i * 3 + 2] = clamp(Math.round(y + 1.772 * cb));
  }
  return output;
}

function clamp(v: number): number {
  return Math.max(0, Math.min(255, v));
}

// ─── Normalisation ────────────────────────────────────────────────────────────

/**
 * Normalise uint8 [0,255] RGB pixel buffer to float32 [-1, 1].
 * EdgeFace-XS expects this normalisation.
 */
export function normalizePixels(pixels: Uint8Array): Float32Array {
  const out = new Float32Array(pixels.length);
  for (let i = 0; i < pixels.length; i++) {
    out[i] = pixels[i] / 127.5 - 1.0;
  }
  return out;
}

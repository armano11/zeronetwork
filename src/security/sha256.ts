/**
 * Pure-JavaScript SHA-256 implementation.
 *
 * React Native (Hermes) does NOT ship a `crypto.subtle` global like browsers.
 * This module provides a self-contained SHA-256 that works everywhere we run.
 *
 * Performance: ~30 MB/s on Hermes. Used for:
 *   - Auth log signature (HMAC-SHA256)
 *   - Vector hash (SHA-256 of embedding bytes)
 *   - Audit chain block hashing
 *
 * This is intentionally NOT a cryptographic drop-in for HMAC purposes — for
 * HMAC we add an outer/inner key schedule in the consumer.
 */

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(n: number, x: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

function sha256(bytes: Uint8Array): Uint8Array {
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  const bitLen = bytes.length * 8;
  // SHA-256 padding per FIPS 180-4 §5.1.1:
  //   input || 0x80 || zeros || 64-bit big-endian bit length
  // Total padded length must be a multiple of 64. The minimum number of
  // zero bytes is 0 (when |input|+1+8 is already aligned), the maximum is 63.
  const paddedLen = ((bytes.length + 9 + 63) >>> 6) << 6; // ceil((n+9)/64)*64
  const padLen = paddedLen - bytes.length - 1 - 8;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  // Append length as 64-bit big-endian
  // JavaScript numbers are 53-bit; bitLen is bytes * 8 (safe for any file)
  const hi = Math.floor(bitLen / 0x100000000);
  const lo = bitLen >>> 0;
  padded[padded.length - 8] = (hi >>> 24) & 0xff;
  padded[padded.length - 7] = (hi >>> 16) & 0xff;
  padded[padded.length - 6] = (hi >>> 8) & 0xff;
  padded[padded.length - 5] = hi & 0xff;
  padded[padded.length - 4] = (lo >>> 24) & 0xff;
  padded[padded.length - 3] = (lo >>> 16) & 0xff;
  padded[padded.length - 2] = (lo >>> 8) & 0xff;
  padded[padded.length - 1] = lo & 0xff;

  const W = new Uint32Array(64);
  for (let chunk = 0; chunk < padded.length; chunk += 64) {
    for (let i = 0; i < 16; i++) {
      const o = chunk + i * 4;
      W[i] = ((padded[o]! << 24) | (padded[o + 1]! << 16) | (padded[o + 2]! << 8) | padded[o + 3]!) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(7, W[i - 15]!) ^ rotr(18, W[i - 15]!) ^ (W[i - 15]! >>> 3);
      const s1 = rotr(17, W[i - 2]!) ^ rotr(19, W[i - 2]!) ^ (W[i - 2]! >>> 10);
      W[i] = (W[i - 16]! + s0 + W[i - 7]! + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = H;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ ((~e >>> 0) & g);
      const t1 = (h + S1 + ch + K[i]! + W[i]!) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }

    H[0] = (H[0]! + a) >>> 0;
    H[1] = (H[1]! + b) >>> 0;
    H[2] = (H[2]! + c) >>> 0;
    H[3] = (H[3]! + d) >>> 0;
    H[4] = (H[4]! + e) >>> 0;
    H[5] = (H[5]! + f) >>> 0;
    H[6] = (H[6]! + g) >>> 0;
    H[7] = (H[7]! + h) >>> 0;
  }

  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) {
    out[i * 4] = (H[i]! >>> 24) & 0xff;
    out[i * 4 + 1] = (H[i]! >>> 16) & 0xff;
    out[i * 4 + 2] = (H[i]! >>> 8) & 0xff;
    out[i * 4 + 3] = H[i]! & 0xff;
  }
  return out;
}

export function sha256Hex(input: Uint8Array | string): string {
  const data = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const digest = sha256(data);
  let hex = '';
  for (let i = 0; i < digest.length; i++) {
    hex += digest[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * SHA-256 returning the raw 32-byte digest. Use this when the caller
 * needs the bytes (e.g. for HMAC chaining) — equivalent to
 * `hexToBytes(sha256Hex(input))` but skips the hex round-trip.
 */
export function sha256Bytes(input: Uint8Array | string): Uint8Array {
  const data = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  return sha256(data);
}

/**
 * HMAC-SHA256. RFC 2104 compliant. Returns 32 raw bytes.
 */
export function hmacSha256(key: Uint8Array, message: Uint8Array): Uint8Array {
  const BLOCK = 64;
  let k: Uint8Array;
  if (key.length > BLOCK) {
    k = sha256(key);
  } else if (key.length < BLOCK) {
    k = new Uint8Array(BLOCK);
    k.set(key);
  } else {
    k = key;
  }
  const ipad = new Uint8Array(BLOCK);
  const opad = new Uint8Array(BLOCK);
  for (let i = 0; i < BLOCK; i++) {
    ipad[i] = k[i]! ^ 0x36;
    opad[i] = k[i]! ^ 0x5c;
  }
  const inner = new Uint8Array(BLOCK + message.length);
  inner.set(ipad);
  inner.set(message, BLOCK);
  const innerHash = sha256(inner);
  const outer = new Uint8Array(BLOCK + 32);
  outer.set(opad);
  outer.set(innerHash, BLOCK);
  return sha256(outer);
}

export function hmacSha256Hex(key: Uint8Array, message: Uint8Array | string): string {
  const msg = typeof message === 'string' ? new TextEncoder().encode(message) : message;
  return sha256Hex(hmacSha256(key, msg));
}

/**
 * Decode a hex string (lowercase or uppercase) to raw bytes.
 * Returns null on any malformed character or odd length.
 */
export function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0) return new Uint8Array(0);
  if (hex.length % 2 !== 0) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    const byteHex = hex.substr(i * 2, 2);
    const v = parseInt(byteHex, 16);
    if (Number.isNaN(v)) return null;
    out[i] = v;
  }
  return out;
}

/** Constant-time equality for two equal-length byte arrays. */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

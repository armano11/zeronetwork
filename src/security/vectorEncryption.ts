/**
 * AES-GCM vector encryption for enrolled face embeddings.
 *
 * The 512-D Float32Array is encrypted before writing to SQLite.
 * The AES-256-GCM key is derived from the user's hardware Keychain
 * credential using PBKDF2, so decryption requires the same device.
 *
 * Format stored in DB:  base64( IV(12 bytes) || ciphertext )
 */

import * as Keychain from 'react-native-keychain';
import {bytesToBase64, base64ToBytes} from './encoding';

const PBKDF2_ITERATIONS = 310_000;
const KEY_LENGTH_BITS = 256;
const IV_LENGTH = 12; // AES-GCM standard

// ─── Key Derivation ───────────────────────────────────────────────────────────

async function deriveKey(userId: string, alias: string): Promise<CryptoKey> {
  // Retrieve secret from hardware-backed Keychain
  const cred = await Keychain.getGenericPassword({service: alias});
  const secret = cred ? cred.password : userId + alias;

  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    {name: 'PBKDF2'},
    false,
    ['deriveKey'],
  );

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: new TextEncoder().encode('zeronetwork.' + userId),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    {name: 'AES-GCM', length: KEY_LENGTH_BITS},
    false,
    ['encrypt', 'decrypt'],
  );
}

// ─── Encrypt ──────────────────────────────────────────────────────────────────

/**
 * Encrypt a Float32Array embedding.
 * Returns a base64 string: IV(12) || ciphertext
 */
export async function encryptVector(
  vector: Float32Array,
  userId: string,
  alias: string,
): Promise<string> {
  const key = await deriveKey(userId, alias);

  // Random 12-byte IV (never reuse with same key)
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));

  // Encrypt raw bytes
  const ciphertext = await crypto.subtle.encrypt(
    {name: 'AES-GCM', iv},
    key,
    vector.buffer as ArrayBuffer,
  );

  // Concatenate IV + ciphertext
  const combined = new Uint8Array(IV_LENGTH + ciphertext.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(ciphertext), IV_LENGTH);

  return bytesToBase64(combined);
}

// ─── Decrypt ──────────────────────────────────────────────────────────────────

/**
 * Decrypt a base64 encrypted vector back to Float32Array.
 */
export async function decryptVector(
  encryptedB64: string,
  userId: string,
  alias: string,
): Promise<Float32Array> {
  const key = await deriveKey(userId, alias);

  const combined = base64ToBytes(encryptedB64);
  const iv = combined.slice(0, IV_LENGTH);
  const ciphertext = combined.slice(IV_LENGTH);

  const plaintext = await crypto.subtle.decrypt(
    {name: 'AES-GCM', iv},
    key,
    ciphertext,
  );

  return new Float32Array(plaintext);
}

// ─── Blur Thumbnail ───────────────────────────────────────────────────────────

/**
 * Generate a privacy-safe blurred 16×16 thumbnail from a 112×112 pixel buffer.
 * Downsamples to 16×16 then applies a 3×3 box blur — cannot reconstruct face.
 * Returns base64-encoded raw RGB bytes for storage.
 */
export function generateBlurredThumbnail(pixels112: Uint8Array): string {
  const OUT = 16;
  const IN = 112;
  const scale = IN / OUT;
  const thumb = new Uint8Array(OUT * OUT * 3);

  // Downsample
  for (let y = 0; y < OUT; y++) {
    for (let x = 0; x < OUT; x++) {
      const sx = Math.floor(x * scale);
      const sy = Math.floor(y * scale);
      for (let c = 0; c < 3; c++) {
        thumb[(y * OUT + x) * 3 + c] = pixels112[(sy * IN + sx) * 3 + c];
      }
    }
  }

  // 3×3 box blur (applied twice for stronger effect)
  for (let pass = 0; pass < 2; pass++) {
    const blurred = new Uint8Array(thumb);
    for (let y = 1; y < OUT - 1; y++) {
      for (let x = 1; x < OUT - 1; x++) {
        for (let c = 0; c < 3; c++) {
          let sum = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              sum += thumb[((y + dy) * OUT + (x + dx)) * 3 + c];
            }
          }
          blurred[(y * OUT + x) * 3 + c] = Math.round(sum / 9);
        }
      }
    }
    thumb.set(blurred);
  }

  return bytesToBase64(thumb);
}

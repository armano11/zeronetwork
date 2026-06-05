/**
 * Unit tests — ai/modelManifest.ts (TFLite magic-byte verification)
 *
 * The runtime model loader must refuse to interpret a corrupted .tflite
 * asset. A truncated file (e.g. from an aborted download) would crash
 * the TFLite interpreter deep inside JSI and take the whole app with
 * it. This test pins the magic-byte check.
 */

import {verifyTfliteMagic, TFLITE_MAGIC, EDGEFACE, MINIFAS} from '../src/ai/modelManifest';
import {bytesToHex} from '../src/security/encoding';

function makeTfliteLikeBuffer(payload: Uint8Array): Uint8Array {
  // TFLite header layout (FlatBuffers):
  //   bytes 0..3  — file identifier ("TFL3"-prefixed, usually 0x00 0x00 0x00 0x00)
  //   bytes 4..7  — ASCII literal "TFL3" (this is what we check)
  //   bytes 8+    — payload
  const out = new Uint8Array(8 + payload.length);
  out.set(TFLITE_MAGIC, 4);
  out.set(payload, 8);
  return out;
}

describe('verifyTfliteMagic', () => {
  test('returns true for a well-formed TFLite header', () => {
    const buf = makeTfliteLikeBuffer(new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
    expect(verifyTfliteMagic(buf)).toBe(true);
  });

  test('returns false for missing bytes (truncated file)', () => {
    expect(verifyTfliteMagic(null)).toBe(false);
    expect(verifyTfliteMagic(undefined)).toBe(false);
    expect(verifyTfliteMagic(new Uint8Array(0))).toBe(false);
    expect(verifyTfliteMagic(new Uint8Array(7))).toBe(false);
  });

  test('returns false when the magic bytes are wrong', () => {
    const buf = new Uint8Array(64);
    // Copy a different 4-byte identifier in the slot where TFL3 should be.
    buf[4] = 0x47; // 'G'
    buf[5] = 0x41; // 'A'
    buf[6] = 0x4d; // 'M'
    buf[7] = 0x45; // 'E'
    expect(verifyTfliteMagic(buf)).toBe(false);
  });

  test('accepts an ArrayBuffer (not just a Uint8Array)', () => {
    const u8 = makeTfliteLikeBuffer(new Uint8Array([1, 2, 3]));
    const ab = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
    expect(verifyTfliteMagic(ab)).toBe(true);
  });
});

describe('model manifest sanity', () => {
  test('EDGEFACE input/output dimensions match the spec', () => {
    expect(EDGEFACE.input.shape).toEqual([1, 112, 112, 3]);
    expect(EDGEFACE.output.shape[1]).toBe(512);
    expect(EDGEFACE.input.dtype).toBe('float32');
    expect(EDGEFACE.output.dtype).toBe('float32');
  });

  test('MINIFAS input/output dimensions match the spec', () => {
    expect(MINIFAS.input.shape).toEqual([1, 80, 80, 3]);
    expect(MINIFAS.output.shape[1]).toBe(3);
    expect(MINIFAS.input.dtype).toBe('float32');
    expect(MINIFAS.output.dtype).toBe('float32');
  });

  test('TFLITE_MAGIC is the ASCII bytes "TFL3"', () => {
    expect(bytesToHex(TFLITE_MAGIC)).toBe('54464c33');
    expect(String.fromCharCode(...TFLITE_MAGIC)).toBe('TFL3');
  });
});

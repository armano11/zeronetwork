/**
 * Unit tests — security/encoding.ts
 *
 * Validates hex + base64 round-trips, strict input validation, and the
 * stringToBase64 / base64ToString helpers.
 */

import {
  bytesToHex,
  hexToBytes,
  bytesToBase64,
  base64ToBytes,
  stringToBase64,
  base64ToString,
} from '../src/security/encoding';

describe('hex round-trip', () => {
  test('bytes → hex → bytes preserves the input', () => {
    const original = new Uint8Array([0x00, 0x01, 0x7f, 0x80, 0xff, 0xde, 0xad, 0xbe, 0xef]);
    const hex = bytesToHex(original);
    expect(hex).toBe('00017f80ffdeadbeef');
    const back = hexToBytes(hex);
    expect(Array.from(back)).toEqual(Array.from(original));
  });

  test('empty input round-trips to empty', () => {
    expect(bytesToHex(new Uint8Array(0))).toBe('');
    expect(hexToBytes('').length).toBe(0);
  });

  test('rejects odd-length hex', () => {
    expect(() => hexToBytes('abc')).toThrow(/odd-length/);
  });

  test('rejects non-hex characters', () => {
    expect(() => hexToBytes('zz')).toThrow(/non-hex/);
  });
});

describe('base64 round-trip', () => {
  test('bytes → base64 → bytes preserves the input', () => {
    const original = new Uint8Array(64);
    for (let i = 0; i < 64; i++) original[i] = i;
    const b64 = bytesToBase64(original);
    const back = base64ToBytes(b64);
    expect(Array.from(back)).toEqual(Array.from(original));
  });

  test('handles 1-byte and 2-byte tails (== and = padding)', () => {
    const one = new Uint8Array([0xde]);
    const b64One = bytesToBase64(one);
    expect(b64One.endsWith('==')).toBe(true);
    expect(Array.from(base64ToBytes(b64One))).toEqual([0xde]);

    const two = new Uint8Array([0xde, 0xad]);
    const b64Two = bytesToBase64(two);
    expect(b64Two.endsWith('=')).toBe(true);
    expect(b64Two.endsWith('==')).toBe(false);
    expect(Array.from(base64ToBytes(b64Two))).toEqual([0xde, 0xad]);
  });

  test('rejects invalid base64 characters', () => {
    expect(() => base64ToBytes('hello@world')).toThrow(/invalid character/);
  });

  test('rejects length ≡ 1 (mod 4)', () => {
    expect(() => base64ToBytes('a')).toThrow(/invalid length/);
  });
});

describe('string <-> base64', () => {
  test('round-trips ASCII text', () => {
    const s = 'ZeroNetwork · P-256 ECDSA · SecEnclave';
    expect(base64ToString(stringToBase64(s))).toBe(s);
  });

  test('round-trips unicode (TextEncoder/Decoder)', () => {
    const s = '🔐·मान्यता·通行';
    expect(base64ToString(stringToBase64(s))).toBe(s);
  });
});

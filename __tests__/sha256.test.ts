/**
 * Unit tests — security/sha256.ts
 *
 * The pure-JS SHA-256 implementation is the security-critical primitive
 * for the canonical-payload signature. We pin its outputs against
 * well-known test vectors (FIPS-180 + RFC 6234).
 */

import {sha256Hex, sha256Bytes} from '../src/security/sha256';
import {bytesToHex} from '../src/security/encoding';

describe('sha256Hex', () => {
  test('empty string hashes to e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', () => {
    expect(sha256Hex(new Uint8Array(0))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  test('"abc" hashes to ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', () => {
    expect(sha256Hex(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  test('long input matches NIST test vector', () => {
    // "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"
    const input = new TextEncoder().encode(
      'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
    );
    expect(sha256Hex(input)).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
  });

  test('hash of hash is deterministic', () => {
    const a = new Uint8Array(1024);
    for (let i = 0; i < 1024; i++) a[i] = i & 0xff;
    const h1 = sha256Hex(a);
    const h2 = sha256Hex(a);
    expect(h1).toBe(h2);
    expect(h1.length).toBe(64);
  });
});

describe('sha256Bytes', () => {
  test('sha256Bytes is the byte representation of sha256Hex', () => {
    const input = new TextEncoder().encode('ZeroNetwork');
    const hex = sha256Hex(input);
    const bytes = sha256Bytes(input);
    expect(bytesToHex(bytes)).toBe(hex);
    expect(bytes.length).toBe(32);
  });
});

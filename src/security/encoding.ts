/**
 * Pure Javascript Hex and Base64 encoders/decoders.
 * Replaces dependencies on Node's 'Buffer' and browser 'atob'/'btoa' APIs
 * to ensure 100% compatibility across react-native environments and tests.
 */

// ─── Hex Conversion ──────────────────────────────────────────────────────────

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

export function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.substring(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

// ─── Base64 Conversion ────────────────────────────────────────────────────────

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function bytesToBase64(bytes: Uint8Array): string {
  let result = '';
  let i = 0;
  const l = bytes.length;
  
  for (i = 0; i < l - 2; i += 3) {
    const b0 = bytes[i]!;
    const b1 = bytes[i + 1]!;
    const b2 = bytes[i + 2]!;
    result += BASE64_CHARS.charAt(b0 >> 2);
    result += BASE64_CHARS.charAt(((b0 & 3) << 4) | (b1 >> 4));
    result += BASE64_CHARS.charAt(((b1 & 15) << 2) | (b2 >> 6));
    result += BASE64_CHARS.charAt(b2 & 63);
  }

  if (i < l) {
    const b0 = bytes[i]!;
    result += BASE64_CHARS.charAt(b0 >> 2);
    if (i === l - 1) {
      result += BASE64_CHARS.charAt((b0 & 3) << 4);
      result += '==';
    } else {
      const b1 = bytes[i + 1]!;
      result += BASE64_CHARS.charAt(((b0 & 3) << 4) | (b1 >> 4));
      result += BASE64_CHARS.charAt((b1 & 15) << 2);
      result += '=';
    }
  }

  return result;
}

export function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/=+$/, '');
  const l = clean.length;
  const bytes = new Uint8Array(Math.floor((l * 3) / 4));
  
  let i = 0;
  let p = 0;
  
  for (i = 0; i < l - 3; i += 4) {
    const c0 = BASE64_CHARS.indexOf(clean.charAt(i));
    const c1 = BASE64_CHARS.indexOf(clean.charAt(i + 1));
    const c2 = BASE64_CHARS.indexOf(clean.charAt(i + 2));
    const c3 = BASE64_CHARS.indexOf(clean.charAt(i + 3));
    
    bytes[p++] = (c0 << 2) | (c1 >> 4);
    bytes[p++] = ((c1 & 15) << 4) | (c2 >> 2);
    bytes[p++] = ((c2 & 3) << 6) | c3;
  }

  if (i < l) {
    const c0 = BASE64_CHARS.indexOf(clean.charAt(i));
    const c1 = i + 1 < l ? BASE64_CHARS.indexOf(clean.charAt(i + 1)) : 0;
    bytes[p++] = (c0 << 2) | (c1 >> 4);
    
    if (i + 2 < l) {
      const c2 = BASE64_CHARS.indexOf(clean.charAt(i + 2));
      bytes[p++] = ((c1 & 15) << 4) | (c2 >> 2);
    }
  }

  return bytes;
}

export function stringToBase64(str: string): string {
  const encoder = new TextEncoder();
  return bytesToBase64(encoder.encode(str));
}

export function base64ToString(base64: string): string {
  const decoder = new TextDecoder();
  return decoder.decode(base64ToBytes(base64));
}

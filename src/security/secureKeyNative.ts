/**
 * Native P-256 ECDSA bridge.
 *
 * Architecture (per the hackathon blueprint):
 *   iOS     — SecKeyCreateRandomKey with kSecAttrTokenIDSecureEnclave,
 *             then SecKeyCreateSignature for signing. Private key NEVER
 *             leaves the Secure Enclave.
 *   Android — KeyPairGenerator.getInstance("EC", "AndroidKeyStore") with
 *             KeyGenParameterSpec.setIsStrongBoxBacked(true), then
 *             KeyStore.sign() for signing. Falls back to TEE if StrongBox
 *             unavailable.
 *
 * The JS layer speaks the same surface on both platforms: `loadOrCreateKey`,
 * `sign`, `exportPublicKey`, `getHardwareLabel`. If a real native module is
 * NOT linked (e.g. development build without the Swift / Kotlin source),
 * `isNativeP256Available()` returns false and `loadOrCreateKey` throws —
 * the rest of the app is fail-closed against that.
 *
 * Native modules live at:
 *   ios/ZeroNetwork/SecureKeyModule.swift  (registered in AppDelegate)
 *   android/app/src/main/java/com/zeronetwork/securekey/SecureKeyModule.kt
 *
 * They are bridged via the standard React Native bridge (NativeModules).
 * The module name on both platforms is `SecureKeyModule`.
 */

import {NativeModules, Platform} from 'react-native';
import {base64ToBytes, bytesToBase64, bytesToHex} from './encoding';

export interface P256PublicKey {
  /** SEC1-encoded uncompressed public key (65 bytes starting with 0x04). */
  key: Uint8Array;
  /** Monotonic counter so re-enrollment creates a new keypair. */
  keyId: number;
  /** Human-readable label for UI: 'Secure Enclave' / 'StrongBox' / 'TEE' / 'Software'. */
  label: string;
}

/**
 * Wire-format from the native module. All byte arrays are base64-encoded
 * strings (React Native's bridge cannot pass Uint8Array directly).
 */
interface NativeP256PublicKey {
  key: string;        // base64 SEC1
  keyId: number;
  label: string;
}

interface NativeSecureKey {
  loadOrCreateKey(userId: string): Promise<NativeP256PublicKey>;
  sign(userId: string, payload: string): Promise<string>; // base64 DER
  exportPublicKey(userId: string): Promise<string>; // base64 SEC1
  isHardwareBacked(userId: string): Promise<boolean>;
  hardwareLabel(): Promise<string>;
  deleteKey(userId: string): Promise<boolean>;
  getKeyId(userId: string): Promise<number>;
}

const Native: NativeSecureKey | undefined =
  (NativeModules as any).SecureKeyModule;

export function isNativeP256Available(): boolean {
  return !!Native;
}

export function keystoreAlias(userId: string): string {
  return `com.zeronetwork.p256.${userId}`;
}

export async function loadOrCreateKey(userId: string): Promise<P256PublicKey> {
  if (!Native) {
    throw new Error(
      'Native P-256 module is not linked. Rebuild the app with the native module installed (see docs/SECURITY.md).',
    );
  }
  const result = await Native.loadOrCreateKey(userId);
  return {
    key: base64ToBytesSafe(result.key),
    keyId: result.keyId,
    label: result.label,
  };
}

export async function sign(userId: string, payload: string): Promise<Uint8Array> {
  if (!Native) {
    throw new Error('Native P-256 module is not linked. Cannot sign payload.');
  }
  const sigB64 = await Native.sign(userId, payload);
  return base64ToBytesSafe(sigB64);
}

export async function exportPublicKey(userId: string): Promise<Uint8Array> {
  if (!Native) {
    throw new Error('Native P-256 module is not linked.');
  }
  const keyB64 = await Native.exportPublicKey(userId);
  return base64ToBytesSafe(keyB64);
}

export async function isHardwareBacked(userId: string): Promise<boolean> {
  if (!Native) return false;
  try {
    return await Native.isHardwareBacked(userId);
  } catch {
    return false;
  }
}

export async function hardwareLabel(userId?: string): Promise<string> {
  if (!Native) {
    return Platform.OS === 'ios'
      ? 'iOS Keychain (no P-256 module linked)'
      : 'Android KeyStore (no P-256 module linked)';
  }
  try {
    return await Native.hardwareLabel();
  } catch {
    return 'Unknown';
  }
}

export async function deleteKey(userId: string): Promise<boolean> {
  if (!Native) {
    throw new Error(
      'Native P-256 module is not linked. deleteKey cannot run. (see docs/SECURITY.md)',
    );
  }
  return await Native.deleteKey(userId);
}

export async function getKeyId(userId: string): Promise<number> {
  if (!Native) {
    throw new Error(
      'Native P-256 module is not linked. getKeyId cannot run. (see docs/SECURITY.md)',
    );
  }
  return await Native.getKeyId(userId);
}

function base64ToBytesSafe(b64: string): Uint8Array {
  if (!b64) {
    throw new Error('base64ToBytesSafe: empty input from native module');
  }
  return base64ToBytes(b64);
}

// Re-export commonly used helpers
export {bytesToBase64, bytesToHex};

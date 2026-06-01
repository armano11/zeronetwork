/**
 * Secure storage layer — P-256 ECDSA sign/verify over the canonical payload.
 *
 * Every auth log is signed with the user's hardware-backed P-256 key
 * (Secure Enclave on iOS, StrongBox/TEE on Android). The signature is
 * verified by the Datalake 3.0 server using the public key that ships with
 * the first sync of each user's logs.
 *
 * FAIL-CLOSED: if the native module is missing, or the key cannot be
 * created, or signing throws, this layer propagates the error. Callers
 * must NOT swallow it — an unsigned log row is rejected.
 */

import {
  loadOrCreateKey,
  sign as nativeSign,
  exportPublicKey,
  isHardwareBacked,
  hardwareLabel as nativeHardwareLabel,
  deleteKey as nativeDeleteKey,
  getKeyId,
  keystoreAlias,
} from './secureKeyNative';

// Re-export so existing imports keep working.
export {keystoreAlias};

/**
 * Called during enrollment — generates the user's P-256 keypair in hardware.
 * Idempotent: if the key already exists, returns the existing public key.
 */
export async function storeEnrollmentKey(userId: string): Promise<{
  publicKey: Uint8Array;
  keyId: number;
  isHardwareBacked: boolean;
  label: string;
}> {
  const result = await loadOrCreateKey(userId);
  const hw = await isHardwareBacked(userId);
  return {
    publicKey: result.key,
    keyId: result.keyId,
    isHardwareBacked: hw,
    label: result.label,
  };
}

/**
 * Sign the canonical auth-log payload with the user's P-256 key.
 * Throws on any failure (FAIL-CLOSED).
 */
export async function signAuthLog(
  userId: string,
  payload: string,
): Promise<{signature: Uint8Array; publicKey: Uint8Array; keyId: number}> {
  const signature = await nativeSign(userId, payload);
  const publicKey = await exportPublicKey(userId);
  const keyId = await getKeyId(userId);
  if (signature.length === 0 || publicKey.length === 0) {
    throw new Error('P-256 sign returned empty — hardware key missing?');
  }
  return {signature, publicKey, keyId};
}

export async function deleteEnrollmentKey(userId: string): Promise<void> {
  await nativeDeleteKey(userId);
}

export async function keystoreAvailable(): Promise<boolean> {
  try {
    return await isHardwareBacked('__probe__').catch(() => false);
  } catch {
    return false;
  }
}

export async function hardwareLabel(): Promise<string> {
  return await nativeHardwareLabel();
}

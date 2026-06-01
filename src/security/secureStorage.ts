/**
 * Secure storage layer — unified across iOS and Android.
 *
 * Signing strategy (priority order):
 *   1. Native P-256 (ECDSA, hardware-backed) via SecureKeyModule
 *      - iOS:     Secure Enclave, SecKeyCreateSignature (X9.62 SHA-256)
 *      - Android: Android Keystore + StrongBox, SHA256withECDSA
 *   2. HMAC-SHA256 via SubtleCrypto (JS fallback — simulators / older devices)
 *
 * Enrollment keys use react-native-keychain for biometric-protected storage
 * of the enrollment marker. The 512-D vector itself lives in op-sqlite.
 */

import * as Keychain from 'react-native-keychain';
import {Platform} from 'react-native';
import {
  generateP256Key,
  p256Sign,
  p256DeleteKey,
  isNativeP256Available,
} from './secureKeyNative';
import {bytesToBase64} from './encoding';

// ─── Key Alias ────────────────────────────────────────────────────────────────

const SERVICE_PREFIX = 'com.zeronetwork.auth';

export function keystoreAlias(userId: string): string {
  return `${SERVICE_PREFIX}.${userId}`;
}

// ─── Availability ─────────────────────────────────────────────────────────────

export async function keystoreAvailable(): Promise<boolean> {
  try {
    const biometry = await Keychain.getSupportedBiometryType();
    return biometry !== null;
  } catch {
    return false;
  }
}

// ─── Enrollment Key ───────────────────────────────────────────────────────────

/**
 * Called during enrollment:
 *   1. Generates a hardware P-256 key pair (Secure Enclave / StrongBox)
 *   2. Stores enrollment marker in biometric-protected Keychain
 */
export async function storeEnrollmentKey(
  userId: string,
  enrolledAt: number,
): Promise<void> {
  const alias = keystoreAlias(userId);

  // Step 1: Generate hardware P-256 key pair (idempotent)
  if (isNativeP256Available()) {
    await generateP256Key(alias);
  }

  // Step 2: Generate and store strong cryptographic random secret
  const rand = new Uint8Array(32);
  globalThis.crypto.getRandomValues(rand);
  const cryptoSecret = bytesToBase64(rand);

  await Keychain.setGenericPassword(
    userId,
    cryptoSecret,
    {
      service: alias,
      accessControl:
        Keychain.ACCESS_CONTROL.BIOMETRY_CURRENT_SET,
      accessible: Keychain.ACCESSIBLE.WHEN_PASSCODE_SET_THIS_DEVICE_ONLY,
      securityLevel:
        Platform.OS === 'android'
          ? Keychain.SECURITY_LEVEL.SECURE_HARDWARE
          : undefined,
    },
  );
}

// ─── Sign Auth Log ────────────────────────────────────────────────────────────

/**
 * Signs the auth log payload using:
 *   - ECDSA P-256 (SHA-256) via native hardware module if available
 *   - HMAC-SHA256 via SubtleCrypto as JS fallback
 *
 * @param userId  The authenticated or attempted user ID
 * @param payload String to sign — format: `${idempotencyKey}:${timestamp}`
 * @returns Base64-encoded signature
 */
export async function signAuthLog(
  userId: string,
  payload: string,
): Promise<string> {
  const alias = keystoreAlias(userId);

  // ── Path 1: Native ECDSA P-256 (hardware) ────────────────────────────────
  if (isNativeP256Available()) {
    try {
      const signature = await p256Sign(alias, payload);
      return signature;
    } catch (err) {
      console.warn('[SecureKey] Native P-256 sign failed, falling back to HMAC:', err);
    }
  }

  // ── Path 2: HMAC-SHA256 (JS fallback) ────────────────────────────────────
  return hmacSign(userId, alias, payload);
}

// ─── HMAC-SHA256 Fallback ─────────────────────────────────────────────────────

async function hmacSign(
  userId: string,
  alias: string,
  payload: string,
): Promise<string> {
  try {
    const credentials = await Keychain.getGenericPassword({service: alias});
    if (!credentials) {
      throw new Error('Enrollment credentials missing. Hardware key compromised or lost.');
    }
    const secret = credentials.password + alias;

    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      {name: 'HMAC', hash: 'SHA-256'},
      false,
      ['sign'],
    );
    const sig = await crypto.subtle.sign(
      'HMAC',
      keyMaterial,
      new TextEncoder().encode(payload),
    );
    return bytesToBase64(new Uint8Array(sig));
  } catch (err) {
    console.error('[SecureKey] HMAC fallback also failed:', err);
    return '';
  }
}

// ─── Delete ───────────────────────────────────────────────────────────────────

export async function deleteEnrollmentKey(userId: string): Promise<void> {
  const alias = keystoreAlias(userId);
  if (isNativeP256Available()) {
    await p256DeleteKey(alias).catch(() => {});
  }
  await Keychain.resetGenericPassword({service: alias}).catch(() => {});
}

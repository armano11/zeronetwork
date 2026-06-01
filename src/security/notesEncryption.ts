/**
 * AES-256-GCM encryption for Biometric Dark Vault notes.
 * Keys are derived from the hardware-backed Keychain credential of the user.
 */

import * as Keychain from 'react-native-keychain';
import {keystoreAlias} from './secureStorage';
import {bytesToBase64, base64ToBytes} from './encoding';

const PBKDF2_ITERATIONS = 310_000;
const KEY_LENGTH_BITS = 256;
const IV_LENGTH = 12;

// ─── Key Derivation ───────────────────────────────────────────────────────────

async function deriveNotesKey(userId: string): Promise<CryptoKey> {
  const alias = keystoreAlias(userId);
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
      salt: new TextEncoder().encode('zeronetwork.notes.' + userId),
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

export async function encryptNoteText(
  plaintext: string,
  userId: string,
): Promise<{encryptedTxt: string; iv: string; tag: string}> {
  const key = await deriveNotesKey(userId);
  const ivBytes = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const plaintextBytes = new TextEncoder().encode(plaintext);

  const ciphertext = await crypto.subtle.encrypt(
    {name: 'AES-GCM', iv: ivBytes},
    key,
    plaintextBytes,
  );

  const ciphertextBytes = new Uint8Array(ciphertext);

  const ivB64 = bytesToBase64(ivBytes);
  const ciphertextB64 = bytesToBase64(ciphertextBytes);

  return {
    encryptedTxt: ciphertextB64,
    iv: ivB64,
    tag: 'AES-256-GCM',
  };
}

// ─── Decrypt ──────────────────────────────────────────────────────────────────

export async function decryptNoteText(
  encryptedTxt: string,
  ivB64: string,
  userId: string,
): Promise<string> {
  const key = await deriveNotesKey(userId);

  const ivBytes = base64ToBytes(ivB64);
  const ciphertextBytes = base64ToBytes(encryptedTxt);

  const plaintext = await crypto.subtle.decrypt(
    {name: 'AES-GCM', iv: ivBytes as any},
    key,
    ciphertextBytes as any,
  );

  return new TextDecoder().decode(plaintext);
}

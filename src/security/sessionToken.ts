/**
 * Session Token — short-lived in-memory token issued after successful auth.
 *
 * Format: base64( userId | issuedAt | expiresAt | HMAC-SHA256 )
 * Validity: 8 hours (one full field shift)
 *
 * Used to gate further in-app actions without re-authenticating.
 * Stored in memory only — clears when app restarts.
 */

import {bytesToBase64, base64ToBytes, stringToBase64, base64ToString} from './encoding';

const SESSION_DURATION_MS = 8 * 60 * 60 * 1000; // 8 hours
let hmacSecretCache: string | null = null;

async function getSessionSecret(): Promise<string> {
  if (hmacSecretCache) return hmacSecretCache;
  const rand = new Uint8Array(32);
  globalThis.crypto.getRandomValues(rand);
  hmacSecretCache = bytesToBase64(rand);
  return hmacSecretCache;
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface SessionPayload {
  userId: string;
  userName: string;
  issuedAt: number;
  expiresAt: number;
}

let activeSession: (SessionPayload & {token: string}) | null = null;

// ─── Generate ─────────────────────────────────────────────────────────────────

export async function generateSessionToken(
  userId: string,
  userName: string,
): Promise<string> {
  const issuedAt = Date.now();
  const expiresAt = issuedAt + SESSION_DURATION_MS;

  const payload: SessionPayload = {userId, userName, issuedAt, expiresAt};
  const payloadStr = JSON.stringify(payload);

  // HMAC-SHA256 over payload
  const secret = await getSessionSecret();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret + userId),
    {name: 'HMAC', hash: 'SHA-256'},
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign(
    'HMAC',
    keyMaterial,
    new TextEncoder().encode(payloadStr),
  );
  const sigB64 = bytesToBase64(new Uint8Array(sig));

  // Encode full token
  const token = stringToBase64(
    JSON.stringify({payload: payloadStr, sig: sigB64}),
  );

  // Store in memory
  activeSession = {...payload, token};

  console.log(`[Session] Token issued for ${userName}, expires in 8h`);
  return token;
}

// ─── Validate ─────────────────────────────────────────────────────────────────

export async function validateSessionToken(token: string): Promise<SessionPayload | null> {
  try {
    const {payload: payloadStr, sig: sigB64} = JSON.parse(base64ToString(token));
    const payload: SessionPayload = JSON.parse(payloadStr);

    // Expiry check
    if (Date.now() > payload.expiresAt) {
      console.warn('[Session] Token expired');
      activeSession = null;
      return null;
    }

    // HMAC verification
    const secret = await getSessionSecret();
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret + payload.userId),
      {name: 'HMAC', hash: 'SHA-256'},
      false,
      ['verify'],
    );
    const sigBytes = base64ToBytes(sigB64);
    const valid = await crypto.subtle.verify(
      'HMAC',
      keyMaterial,
      sigBytes as any,
      new TextEncoder().encode(payloadStr),
    );

    if (!valid) {
      console.warn('[Session] Token HMAC invalid — possible tampering');
      return null;
    }

    return payload;
  } catch (err) {
    console.error('[Session] Validation error:', err);
    return null;
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

export function getActiveSession(): SessionPayload | null {
  if (!activeSession) return null;
  if (Date.now() > activeSession.expiresAt) {
    activeSession = null;
    return null;
  }
  return activeSession;
}

export function clearSession(): void {
  activeSession = null;
  console.log('[Session] Cleared');
}

export function sessionExpiresIn(): string {
  if (!activeSession) return 'No session';
  const remaining = activeSession.expiresAt - Date.now();
  if (remaining <= 0) return 'Expired';
  const hours = Math.floor(remaining / 3_600_000);
  const mins = Math.floor((remaining % 3_600_000) / 60_000);
  return `${hours}h ${mins}m remaining`;
}

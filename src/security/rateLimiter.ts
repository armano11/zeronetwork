/**
 * Rate Limiter — brute-force protection for authentication attempts.
 *
 * Rules:
 *   - 3 consecutive failures → 30-second lockout
 *   - 5 consecutive failures → 5-minute lockout
 *   - Success resets the counter
 *
 * State is in-memory (intentionally non-persistent — resets on app restart).
 * For a production system, persist cooldown timestamps to AsyncStorage.
 */

interface LockoutState {
  failCount: number;
  lockedUntil: number; // Unix ms, 0 = not locked
}

const state: LockoutState = {
  failCount: 0,
  lockedUntil: 0,
};

const LOCKOUT_RULES: Array<{afterFails: number; durationMs: number}> = [
  {afterFails: 3, durationMs: 30_000},      // 30s after 3 fails
  {afterFails: 5, durationMs: 300_000},     // 5 min after 5 fails
  {afterFails: 8, durationMs: 1_800_000},   // 30 min after 8 fails
];

// ─── Public API ───────────────────────────────────────────────────────────────

export interface RateLimitCheck {
  allowed: boolean;
  waitMs: number;        // 0 if allowed
  failCount: number;
  message?: string;
}

export function checkRateLimit(): RateLimitCheck {
  const now = Date.now();

  if (state.lockedUntil > now) {
    const waitMs = state.lockedUntil - now;
    return {
      allowed: false,
      waitMs,
      failCount: state.failCount,
      message: `Too many failed attempts. Try again in ${formatWait(waitMs)}.`,
    };
  }

  return {allowed: true, waitMs: 0, failCount: state.failCount};
}

export function recordFailure(): void {
  state.failCount += 1;
  const now = Date.now();

  // Find applicable lockout rule (highest matching threshold)
  const rule = [...LOCKOUT_RULES]
    .reverse()
    .find(r => state.failCount >= r.afterFails);

  if (rule) {
    state.lockedUntil = now + rule.durationMs;
    console.warn(
      `[RateLimit] ${state.failCount} fails → locked for ${rule.durationMs / 1000}s`,
    );
  }
}

export function recordSuccess(): void {
  state.failCount = 0;
  state.lockedUntil = 0;
}

export function getRemainingWaitMs(): number {
  return Math.max(0, state.lockedUntil - Date.now());
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatWait(ms: number): string {
  if (ms < 60_000) return `${Math.ceil(ms / 1000)}s`;
  return `${Math.ceil(ms / 60_000)} min`;
}

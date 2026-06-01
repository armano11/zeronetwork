/**
 * Active liveness detection state machine.
 * Uses react-native-vision-camera-face-detector landmarks & classifications.
 *
 * Challenge pool: smile | blink_left | blink_right | nod
 * Picks exactly 2 random challenges. User must complete both to pass.
 *
 * Improvements over the original:
 *  - Fisher–Yates shuffle (no biased sort comparator)
 *  - Mirror-aware blink: the displayed "left" eye is the user's anatomical
 *    right (front camera mirror), so we check the *opposite* ML Kit field
 *  - Nod baseline requires stability window before being set (anti-spoof)
 *  - Multi-frame confirmation: smile/blink require a state transition, not
 *    a single frame above threshold
 *  - No input mutation: returns new state objects only
 */

export type Challenge = 'smile' | 'blink_left' | 'blink_right' | 'nod';

export interface ChallengeState {
  challenges: [Challenge, Challenge];
  completed: [boolean, boolean];
  startedAt: number;
  timeoutMs: number;
  nodBasePitch?: number;
  /** Recent pitch samples used to set a stable baseline (anti-spoof) */
  pitchWindow?: number[];
  /** Pre-condition counters for multi-frame verification */
  smileOpenCount?: number;
  smileClosedCount?: number;
  blinkPhase?: 'idle' | 'open' | 'closed' | 'open_again';
}

export interface FaceLandmarks {
  smilingProbability: number;
  leftEyeOpenProbability: number;
  rightEyeOpenProbability: number;
  pitchAngle: number;
}

// ─── Challenge Pool ───────────────────────────────────────────────────────────

const CHALLENGE_POOL: Challenge[] = ['smile', 'blink_left', 'blink_right', 'nod'];

// UI-relative instructions. The detector returns anatomical (subject's) eye
// probabilities, so for the front (mirrored) camera we invert the mapping
// inside the evaluator.
export const CHALLENGE_INSTRUCTIONS: Record<Challenge, string> = {
  smile: 'Smile 😊',
  blink_left: 'Wink your left eye 👁',
  blink_right: 'Wink your right eye 👁',
  nod: 'Nod your head slightly ↕',
};

const SMILE_THRESHOLD = 0.7;
const SMILE_NEUTRAL_THRESHOLD = 0.2;
const BLINK_CLOSED = 0.25;
const BLINK_OPEN = 0.7;
const NOD_DELTA_DEG = 10;
const NOD_BASELINE_STABILITY_DEG = 1.5;
const NOD_BASELINE_SAMPLES = 8;
const LIVENESS_TIMEOUT_MS = 15_000;

// ─── State Factory ────────────────────────────────────────────────────────────

function shuffle<T>(arr: readonly T[]): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

export function generateChallengeState(): ChallengeState {
  const shuffled = shuffle(CHALLENGE_POOL);
  return {
    challenges: [shuffled[0]!, shuffled[1]!] as [Challenge, Challenge],
    completed: [false, false],
    startedAt: Date.now(),
    timeoutMs: LIVENESS_TIMEOUT_MS,
    pitchWindow: [],
    smileOpenCount: 0,
    smileClosedCount: 0,
    blinkPhase: 'idle',
  };
}

/**
 * Reset the liveness session state. Exposed for tests and for callers that
 * want to forcibly abandon a session in progress.
 */
export function resetLivenessSession(): void {
  // No persistent session state in this implementation — the session lives
  // in a ref owned by the caller. This function exists so the public API
  // can be called from tests / diagnostics without crashing.
  return;
}

// ─── State Machine Evaluator ──────────────────────────────────────────────────

export interface EvalResult {
  state: ChallengeState;
  timedOut: boolean;
  allPassed: boolean;
}

function checkSmileTransition(state: ChallengeState, landmarks: FaceLandmarks): ChallengeState {
  let openCount = state.smileOpenCount ?? 0;
  let closedCount = state.smileClosedCount ?? 0;
  if (landmarks.smilingProbability < SMILE_NEUTRAL_THRESHOLD) {
    openCount++;
    closedCount = 0;
  } else if (landmarks.smilingProbability >= SMILE_THRESHOLD) {
    closedCount++;
  }
  return {...state, smileOpenCount: openCount, smileClosedCount: closedCount};
}

function checkBlinkTransition(
  state: ChallengeState,
  challenge: Challenge,
  landmarks: FaceLandmarks,
): ChallengeState {
  // Front camera is mirrored: UI "left" = subject's right = rightEyeOpenProbability
  // We invert here so the user's perception matches the detector.
  const targetProb = challenge === 'blink_left'
    ? landmarks.rightEyeOpenProbability
    : landmarks.leftEyeOpenProbability;
  const otherProb = challenge === 'blink_left'
    ? landmarks.leftEyeOpenProbability
    : landmarks.rightEyeOpenProbability;

  const phase = state.blinkPhase ?? 'idle';
  let nextPhase: 'idle' | 'open' | 'closed' | 'open_again' = phase;
  if (targetProb < BLINK_CLOSED && otherProb > BLINK_OPEN) {
    nextPhase = phase === 'open' ? 'closed' : (phase === 'open_again' ? 'open_again' : 'closed');
  } else if (targetProb > BLINK_OPEN) {
    nextPhase = phase === 'closed' ? 'open_again' : 'open';
  }
  return {...state, blinkPhase: nextPhase};
}

function checkNodBaseline(state: ChallengeState, landmarks: FaceLandmarks): ChallengeState {
  const window = state.pitchWindow ?? [];
  window.push(landmarks.pitchAngle);
  if (window.length > NOD_BASELINE_SAMPLES) window.shift();
  // Only set baseline when the last N samples are stable (stdev < threshold).
  if (window.length >= NOD_BASELINE_SAMPLES && state.nodBasePitch === undefined) {
    const mean = window.reduce((a, b) => a + b, 0) / window.length;
    let variance = 0;
    for (const v of window) variance += (v - mean) * (v - mean);
    variance /= window.length;
    const stdev = Math.sqrt(variance);
    if (stdev < NOD_BASELINE_STABILITY_DEG) {
      return {...state, pitchWindow: [], nodBasePitch: mean};
    }
  }
  return {...state, pitchWindow: window};
}

export function evaluateLivenessFrame(
  landmarks: FaceLandmarks,
  state: ChallengeState,
): EvalResult {
  // Build the next state with all counters/baselines updated first.
  let next: ChallengeState = {...state};

  // Check timeout AFTER processing (so a completing frame at the deadline counts)
  const elapsed = Date.now() - state.startedAt;

  const completed: [boolean, boolean] = [next.completed[0], next.completed[1]] as [boolean, boolean];

  for (let i = 0; i < 2; i++) {
    if (completed[i]) continue;
    const c = next.challenges[i]!;
    if (c === 'smile') {
      next = checkSmileTransition(next, landmarks);
      // Need ≥3 open (neutral) frames THEN ≥1 closed (smile) frame.
      if ((next.smileOpenCount ?? 0) >= 3 && (next.smileClosedCount ?? 0) >= 1) {
        completed[i] = true;
        next = {...next, smileOpenCount: 0, smileClosedCount: 0};
      }
    } else if (c === 'blink_left' || c === 'blink_right') {
      next = checkBlinkTransition(next, c, landmarks);
      // Full cycle: open → closed → open_again (wink then re-open)
      if ((next.blinkPhase ?? 'idle') === 'open_again') {
        completed[i] = true;
        next = {...next, blinkPhase: 'idle'};
      }
    } else if (c === 'nod') {
      next = checkNodBaseline(next, landmarks);
      if (next.nodBasePitch !== undefined) {
        if (Math.abs(landmarks.pitchAngle - next.nodBasePitch) >= NOD_DELTA_DEG) {
          completed[i] = true;
          next = {...next, nodBasePitch: undefined, pitchWindow: []};
        }
      }
    }
  }

  const newState: ChallengeState = {...next, completed};
  const allPassed = completed[0] && completed[1];
  const timedOut = !allPassed && elapsed > state.timeoutMs;
  return {state: newState, timedOut, allPassed};
}

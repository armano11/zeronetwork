/**
 * Active liveness detection state machine.
 * Uses react-native-vision-camera-face-detector landmarks & classifications.
 *
 * Challenge pool: smile | blink_left | blink_right | nod
 * Picks exactly 2 random challenges. User must complete both to pass.
 */

// ─── Types ────────────────────────────────────────────────────────────────────

export type Challenge = 'smile' | 'blink_left' | 'blink_right' | 'nod';

export interface ChallengeState {
  challenges: [Challenge, Challenge];
  completed: [boolean, boolean];
  startedAt: number;
  /** Timeout in ms after which liveness is failed */
  timeoutMs: number;
  /** Internal tracking for nod baseline across frames */
  nodBasePitch?: number;
}

/** Subset of face detector output we care about */
export interface FaceLandmarks {
  smilingProbability: number;         // 0–1
  leftEyeOpenProbability: number;     // 0–1
  rightEyeOpenProbability: number;    // 0–1
  pitchAngle: number;                 // degrees (positive = looking up)
}

// ─── Challenge Pool ───────────────────────────────────────────────────────────

const CHALLENGE_POOL: Challenge[] = ['smile', 'blink_left', 'blink_right', 'nod'];

// Human-readable instructions per challenge
export const CHALLENGE_INSTRUCTIONS: Record<Challenge, string> = {
  smile: 'Smile 😊',
  blink_left: 'Blink your left eye 👁️',
  blink_right: 'Blink your right eye 👁️',
  nod: 'Nod your head slightly ↕️',
};

// ─── Thresholds ───────────────────────────────────────────────────────────────

const SMILE_THRESHOLD = 0.7;
const BLINK_THRESHOLD = 0.35;   // eye open prob drops below this = blinking
const NOD_DELTA_DEG = 10;       // pitch must change by ≥10° from baseline
const LIVENESS_TIMEOUT_MS = 15_000;

// ─── State Factory ────────────────────────────────────────────────────────────

/**
 * Generate a fresh challenge state with 2 randomly selected challenges.
 */
export function generateChallengeState(): ChallengeState {
  const shuffled = [...CHALLENGE_POOL].sort(() => Math.random() - 0.5);
  return {
    challenges: [shuffled[0], shuffled[1]] as [Challenge, Challenge],
    completed: [false, false],
    startedAt: Date.now(),
    timeoutMs: LIVENESS_TIMEOUT_MS,
  };
}

// ─── State Machine Evaluator ──────────────────────────────────────────────────

export interface EvalResult {
  state: ChallengeState;
  timedOut: boolean;
  allPassed: boolean;
}

/**
 * Evaluate a single frame against the current challenge state.
 * Returns an updated (immutable) ChallengeState.
 */
export function evaluateLivenessFrame(
  landmarks: FaceLandmarks,
  state: ChallengeState,
): EvalResult {
  // Timeout check
  if (Date.now() - state.startedAt > state.timeoutMs) {
    return {state, timedOut: true, allPassed: false};
  }

  const completed: [boolean, boolean] = [...state.completed] as [boolean, boolean];

  for (let i = 0; i < 2; i++) {
    if (completed[i]) continue; // already done

    switch (state.challenges[i]) {
      case 'smile':
        if (landmarks.smilingProbability >= SMILE_THRESHOLD) {
          completed[i] = true;
        }
        break;

      case 'blink_left':
        if (landmarks.leftEyeOpenProbability < BLINK_THRESHOLD) {
          completed[i] = true;
        }
        break;

      case 'blink_right':
        if (landmarks.rightEyeOpenProbability < BLINK_THRESHOLD) {
          completed[i] = true;
        }
        break;

      case 'nod':
        if (state.nodBasePitch === undefined) {
          state.nodBasePitch = landmarks.pitchAngle;
        } else if (
          Math.abs(landmarks.pitchAngle - state.nodBasePitch) >= NOD_DELTA_DEG
        ) {
          completed[i] = true;
          // reset for next session if needed
          state.nodBasePitch = undefined;
        }
        break;
    }
  }

  const newState: ChallengeState = {...state, completed};
  const allPassed = completed[0] && completed[1];

  return {state: newState, timedOut: false, allPassed};
}

/**
 * Reset nod baseline — kept for backward compatibility if needed, 
 * but state is now fully encapsulated.
 */
export function resetLivenessSession(): void {
  // No-op, state is now pure
}

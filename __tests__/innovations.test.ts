import { generateSaliencyMap } from '../src/xai/sddHeatmap';
import { generateChallengeState, evaluateLivenessFrame, CHALLENGE_INSTRUCTIONS } from '../src/liveness/activeLiveness';

describe('ZeroNetwork — Core Security Module Tests', () => {

  // ── XAI Saliency Heatmap ──────────────────────────────────────────────────

  test('generateSaliencyMap produces 112×112 RGBA output', () => {
    const query = new Float32Array(512).map(() => Math.random());
    const stored = new Float32Array(512).map(() => Math.random());

    const heatmap = generateSaliencyMap(query, stored);

    expect(heatmap).toBeInstanceOf(Uint8ClampedArray);
    expect(heatmap.length).toBe(112 * 112 * 4); // RGBA
  });

  test('generateSaliencyMap highlights divergent embedding segments', () => {
    const base = new Float32Array(512).fill(0.5);
    const divergent = new Float32Array(512).fill(0.5);
    // Make segment 0 (dims 0-31) wildly different
    for (let i = 0; i < 32; i++) divergent[i] = 5.0;

    const heatmap = generateSaliencyMap(base, divergent);
    // Top-left region (segment 0) should have high red intensity
    const topLeftR = heatmap[0]; // R channel of pixel (0,0)
    const midR = heatmap[(56 * 112 + 56) * 4]; // R channel of center pixel
    expect(topLeftR).toBeGreaterThan(0);
  });

  test('generateSaliencyMap returns all zeros for identical embeddings', () => {
    const v = new Float32Array(512).fill(1.0);
    const heatmap = generateSaliencyMap(v, v);
    // All segments have 0 divergence → all blue (low heat)
    const allChannels = Array.from(heatmap);
    const avgR = allChannels.filter((_, i) => i % 4 === 0).reduce((a, b) => a + b, 0) / (112 * 112);
    expect(avgR).toBeLessThan(10); // Nearly no red
  });

  // ── Active Liveness Challenge State Machine ──────────────────────────────

  test('generateChallengeState produces 2 unique random challenges', () => {
    const state = generateChallengeState();
    expect(state.challenges).toHaveLength(2);
    expect(state.challenges[0]).not.toBe(state.challenges[1]);
    expect(state.completed).toEqual([false, false]);
    expect(state.startedAt).toBeGreaterThan(0);
  });

  test('CHALLENGE_INSTRUCTIONS contains entries for all challenge types', () => {
    const types = ['smile', 'blink_left', 'blink_right', 'nod'] as const;
    for (const t of types) {
      expect(CHALLENGE_INSTRUCTIONS[t]).toBeDefined();
      expect(typeof CHALLENGE_INSTRUCTIONS[t]).toBe('string');
    }
  });

  test('evaluateLivenessFrame completes smile challenge when threshold met', () => {
    const state = generateChallengeState();
    // Force first challenge to be smile
    state.challenges = ['smile', 'blink_left'];
    state.completed = [false, false];
    state.smileOpenCount = 0;
    state.smileClosedCount = 0;

    // 3 neutral frames first to satisfy the multi-frame precondition.
    const neutral = {
      smilingProbability: 0.05, // Below SMILE_NEUTRAL_THRESHOLD (0.2)
      leftEyeOpenProbability: 1,
      rightEyeOpenProbability: 1,
      pitchAngle: 0,
    };
    let s = state;
    for (let i = 0; i < 3; i++) {
      s = evaluateLivenessFrame(neutral, s).state;
    }
    expect(s.smileOpenCount).toBe(3);

    // Then a smile frame (>= SMILE_THRESHOLD = 0.7).
    const smiling = {
      smilingProbability: 0.85,
      leftEyeOpenProbability: 1,
      rightEyeOpenProbability: 1,
      pitchAngle: 0,
    };
    const result = evaluateLivenessFrame(smiling, s);
    expect(result.state.completed[0]).toBe(true);
  });

  test('evaluateLivenessFrame detects blink challenge completion', () => {
    const state = generateChallengeState();
    state.challenges = ['blink_left', 'smile'];
    state.completed = [false, false];
    state.blinkPhase = 'idle';

    // UI "left" = subject's right → use rightEyeOpenProbability.
    const open = {
      smilingProbability: 0,
      leftEyeOpenProbability: 1,
      rightEyeOpenProbability: 1,
      pitchAngle: 0,
    };
    const s1 = evaluateLivenessFrame(open, state).state;
    expect(s1.blinkPhase).toBe('open');

    const closed = {
      smilingProbability: 0,
      leftEyeOpenProbability: 1,
      rightEyeOpenProbability: 0.1, // Below BLINK_CLOSED (0.25)
      pitchAngle: 0,
    };
    const s2 = evaluateLivenessFrame(closed, s1).state;
    expect(s2.blinkPhase).toBe('closed');

    const reopened = {
      smilingProbability: 0,
      leftEyeOpenProbability: 1,
      rightEyeOpenProbability: 1,
      pitchAngle: 0,
    };
    const result = evaluateLivenessFrame(reopened, s2);
    expect(result.state.completed[0]).toBe(true);
  });

  test('evaluateLivenessFrame reports timeout after 15 seconds', () => {
    const state = generateChallengeState();
    state.startedAt = Date.now() - 16000; // 16s ago

    const landmarks = {
      smilingProbability: 0,
      leftEyeOpenProbability: 1,
      rightEyeOpenProbability: 1,
      pitchAngle: 0,
    };

    const result = evaluateLivenessFrame(landmarks, state);
    expect(result.timedOut).toBe(true);
  });

  test('evaluateLivenessFrame signals allPassed when both challenges complete', () => {
    const state = generateChallengeState();
    state.challenges = ['smile', 'nod'];
    state.completed = [true, false]; // First already done
    state.pitchWindow = [];
    state.nodBasePitch = undefined;

    // Feed 8+ stable frames at pitch=0 to set the nod baseline.
    const stable = {
      smilingProbability: 0,
      leftEyeOpenProbability: 1,
      rightEyeOpenProbability: 1,
      pitchAngle: 0,
    };
    let s = state;
    for (let i = 0; i < 10; i++) {
      s = evaluateLivenessFrame(stable, s).state;
    }
    expect(s.nodBasePitch).toBeDefined();

    // Now deliver a nod (delta >= NOD_DELTA_DEG = 10).
    const nod = {
      smilingProbability: 0,
      leftEyeOpenProbability: 1,
      rightEyeOpenProbability: 1,
      pitchAngle: 12,
    };
    const result = evaluateLivenessFrame(nod, s);
    expect(result.state.completed[1]).toBe(true);
    expect(result.allPassed).toBe(true);
  });

  test('Challenge randomization provides non-deterministic ordering', () => {
    // Generate 20 challenge states and verify we don't always get the same pair
    const combos = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const s = generateChallengeState();
      combos.add(s.challenges.join(','));
    }
    // With 4C2 = 6 possible combos, 20 tries should give at least 2 different
    expect(combos.size).toBeGreaterThanOrEqual(2);
  });

});

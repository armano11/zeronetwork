/**
 * AuthScreen — Full authentication pipeline.
 * Pipeline: Active Liveness → Passive FAS (MiniFASNetV2) → TTA ×3 Ensemble → Cosine NN Match → P-256 ECDSA Sign.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, SafeAreaView, Animated, Easing, Alert, Platform, StatusBar, Vibration, useWindowDimensions } from 'react-native';
import { Camera, useCameraPermission } from 'react-native-vision-camera';
import { useNavigation, useIsFocused } from '@react-navigation/native';
import { v4 as uuidv4 } from 'uuid';

import { useCamera, CameraFrameOutputBridge } from '../hooks/useCamera';
import type { CameraFrameOutput } from 'react-native-vision-camera';
import { runTTAEnsemble, runPassiveLiveness, type LivenessResult } from '../ai/inference';
import { findBestMatch, findClosestMatch } from '../ai/matching';
import { getAllEnrolledUsers, insertAuthLog, canonicalAuthPayload } from '../database/db';
import { signAuthLog, hardwareLabel } from '../security/secureStorage';
import { generateSaliencyMap } from '../xai/sddHeatmap';
import { generateChallengeState, evaluateLivenessFrame, CHALLENGE_INSTRUCTIONS, type ChallengeState } from '../liveness/activeLiveness';
import { T } from '../theme';
import { ShimmerButton } from '../components/ShimmerButton';

type Phase = 'idle' | 'liveness' | 'processing' | 'success' | 'fail_liveness' | 'fail_spoof' | 'fail_match' | 'locked';

const PHASE_META: Record<Phase, { label: string; color: string; glow: string }> = {
  idle: { label: 'Ready', color: T.purple, glow: T.purpleGlow },
  liveness: { label: 'Liveness Check', color: T.purple, glow: T.purpleGlow },
  processing: { label: 'Verifying…', color: T.purple, glow: T.purpleGlow },
  success: { label: 'Access Granted', color: T.green, glow: T.greenGlow },
  fail_liveness: { label: 'Liveness Failed', color: T.amber, glow: T.amberGlow },
  fail_spoof: { label: 'Spoof Detected', color: T.amber, glow: T.amberGlow },
  fail_match: { label: 'Not Recognised', color: T.red, glow: T.redGlow },
  locked: { label: 'Locked Out', color: T.red, glow: T.redGlow },
};

// ─── Inline rate-limiter (replaces deleted rateLimiter.ts) ────────────────────
const MAX_FAILS = 5;
const LOCKOUT_MS = 30_000;
const failCounter = { count: 0, lockedUntil: 0 };
function checkRateLimit(): { allowed: boolean; waitMs: number } {
  if (Date.now() < failCounter.lockedUntil) {
    return { allowed: false, waitMs: failCounter.lockedUntil - Date.now() };
  }
  return { allowed: true, waitMs: 0 };
}
function recordFailure() {
  failCounter.count += 1;
  if (failCounter.count >= MAX_FAILS) {
    failCounter.lockedUntil = Date.now() + LOCKOUT_MS;
    failCounter.count = 0;
  }
}
function recordSuccess() {
  failCounter.count = 0;
  failCounter.lockedUntil = 0;
}

export default function AuthScreen() {
  const navigation = useNavigation<any>();
  const isFocused = useIsFocused();
  const { hasPermission, requestPermission } = useCameraPermission();
  const { width: SCREEN_W, height: SCREEN_H } = useWindowDimensions();

  // ─── Mount guard — prevents state updates after unmount ─────────────────
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const [phase, setPhase] = useState<Phase>('idle');
  const [hwLabel, setHwLabel] = useState('Hardware key');
  const challengeRef = useRef<ChallengeState | null>(null);
  // Throttled UI tick — triggers re-render at 5Hz max instead of 30fps
  const [uiTick, setUiTick] = useState(0);
  const uiTickTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const challengeLabelRef = useRef('');
  const faceAlignedRef = useRef(false);
  const [matchedName, setMatchedName] = useState('');
  const [score, setScore] = useState(0);
  const [heatmapData, setHeatmapData] = useState<Uint8ClampedArray | null>(null);
  const [lockMsg, setLockMsg] = useState('');
  const [lockCountdown, setLockCountdown] = useState(0);
  const [showHeatmap, setShowHeatmap] = useState(true);
  const ovalGlowAnim = useRef(new Animated.Value(0)).current;
  const prevCompletedCountRef = useRef(0);

  const captureEnabled = useRef(false);
  const isProcessing = useRef(false);
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const glowAnim = useRef(new Animated.Value(0.4)).current;
  const spinAnim = useRef(new Animated.Value(0)).current;
  const scanAnim = useRef(new Animated.Value(0)).current;
  const animatedScoreRef = useRef(new Animated.Value(0)).current;
  const [animatedScoreDisplay, setAnimatedScoreDisplay] = useState(0);
  const lockTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lockIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Subscribe to animated score for display
  useEffect(() => {
    const id = animatedScoreRef.addListener(({ value }) => {
      setAnimatedScoreDisplay(value);
    });
    return () => animatedScoreRef.removeListener(id);
  }, [animatedScoreRef]);

  // Hardware label (async, set on mount)
  useEffect(() => {
    hardwareLabel().then(setHwLabel).catch(() => setHwLabel('Software key'));
  }, []);

  // Liveness pulse
  useEffect(() => {
    if (phase !== 'liveness') return;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulseAnim, { toValue: 1.06, duration: 900, useNativeDriver: true }),
      Animated.timing(pulseAnim, { toValue: 1, duration: 900, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [phase, pulseAnim]);

  // Liveness scan sweep
  useEffect(() => {
    if (phase !== 'liveness') {
      scanAnim.resetAnimation();
      return;
    }
    scanAnim.resetAnimation();
    const ovalH = Math.min(SCREEN_H * 0.5, 320);
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(scanAnim, { toValue: ovalH, duration: 2000, useNativeDriver: true }),
        Animated.timing(scanAnim, { toValue: 0, duration: 2000, useNativeDriver: true }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [phase, scanAnim, SCREEN_H]);

  // Score roll animation on success — native driver via Animated.Value
  useEffect(() => {
    if (phase !== 'success') return;
    animatedScoreRef.resetAnimation();
    const endScore = score * 100;
    const anim = Animated.timing(animatedScoreRef, {
      toValue: endScore,
      duration: 800,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [phase, score, animatedScoreRef]);

  // Glow breathe (always running)
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(glowAnim, { toValue: 1, duration: 1800, useNativeDriver: true }),
      Animated.timing(glowAnim, { toValue: 0.3, duration: 1800, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [glowAnim]);

  // Cleanup UI tick timer when leaving liveness
  useEffect(() => {
    if (phase !== 'liveness') {
      if (uiTickTimerRef.current) {
        clearInterval(uiTickTimerRef.current);
        uiTickTimerRef.current = null;
      }
    }
  }, [phase]);

  // Processing spin
  useEffect(() => {
    if (phase !== 'processing') {
      spinAnim.resetAnimation();
      return;
    }
    const anim = Animated.loop(
      Animated.timing(spinAnim, { toValue: 1, duration: 1200, useNativeDriver: true }),
    );
    anim.start();
    return () => anim.stop();
  }, [phase, spinAnim]);

  // Cleanup all lockout timers on unmount
  useEffect(() => {
    return () => {
      if (lockTimeoutRef.current) clearTimeout(lockTimeoutRef.current);
      if (lockIntervalRef.current) clearInterval(lockIntervalRef.current);
    };
  }, []);

  const startAuth = useCallback(() => {
    const limit = checkRateLimit();
    if (!limit.allowed) {
      const secs = Math.ceil(limit.waitMs / 1000);
      setLockMsg(`Too many failed attempts.\nTry again in`);
      setLockCountdown(secs);
      setPhase('locked');
      Vibration.vibrate([0, 100, 80, 100]);
      if (lockTimeoutRef.current) clearTimeout(lockTimeoutRef.current);
      if (lockIntervalRef.current) clearInterval(lockIntervalRef.current);
      lockIntervalRef.current = setInterval(() => {
        setLockCountdown(prev => {
          if (prev <= 1) {
            if (lockIntervalRef.current) clearInterval(lockIntervalRef.current);
            lockIntervalRef.current = null;
            setPhase('idle');
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
      lockTimeoutRef.current = setTimeout(() => {
        setPhase('idle');
        lockTimeoutRef.current = null;
      }, limit.waitMs);
      return;
    }
    const ch = generateChallengeState();
    challengeRef.current = ch;
    const lbl = CHALLENGE_INSTRUCTIONS[ch.challenges[0]!]!;
    challengeLabelRef.current = lbl;
    prevCompletedCountRef.current = 0;
    captureEnabled.current = true;
    faceAlignedRef.current = false;
    ovalGlowAnim.setValue(0);
    // Start 5Hz UI refresh timer instead of 30fps setState
    if (uiTickTimerRef.current) clearInterval(uiTickTimerRef.current);
    uiTickTimerRef.current = setInterval(() => {
      if (mountedRef.current) setUiTick(t => t + 1);
    }, 200);
    setPhase('liveness');
  }, []);

  const handleFrame = useCallback(async ({ pixels112, pixels80, face }: { pixels112: Uint8Array; pixels80: Uint8Array | null; face: any }) => {
    if (!captureEnabled.current || isProcessing.current) return;
    const challenge = challengeRef.current;
    if (!challenge) return;

    if (!face) {
      challengeLabelRef.current = 'Position your face in the frame';
      faceAlignedRef.current = false;
      return;
    }

    // Quality check: face must be reasonably-sized and frontal.
    const fw = face.bounds?.width ?? 0;
    const fh = face.bounds?.height ?? 0;
    const isCentered = fw > 60 && fh > 60;
    const isFrontal = Math.abs(face.yawAngle ?? 0) < 18 && Math.abs(face.pitchAngle ?? 0) < 12;
    const aligned = !!(isCentered && isFrontal);
    if (aligned !== faceAlignedRef.current) {
      faceAlignedRef.current = aligned;
      Animated.spring(ovalGlowAnim, { toValue: aligned ? 1 : 0, useNativeDriver: false, friction: 4 }).start();
    }

    const faceLandmarks = {
      smilingProbability: face.smilingProbability ?? 0,
      leftEyeOpenProbability: face.leftEyeOpenProbability ?? 1,
      rightEyeOpenProbability: face.rightEyeOpenProbability ?? 1,
      pitchAngle: face.pitchAngle ?? 0,
    };

    const evalRes = evaluateLivenessFrame(faceLandmarks, challenge);
    challengeRef.current = evalRes.state;

    const currentCompleted = (evalRes.state.completed[0] ? 1 : 0) + (evalRes.state.completed[1] ? 1 : 0);
    if (currentCompleted > prevCompletedCountRef.current) {
      Vibration.vibrate(40);
    }
    prevCompletedCountRef.current = currentCompleted;

    if (evalRes.timedOut) {
      recordFailure();
      if (mountedRef.current) setPhase('fail_liveness');
      prevCompletedCountRef.current = 0;
      Vibration.vibrate([0, 100, 80, 100]);
      return;
    }
    if (!evalRes.allPassed) {
      const nextIdx = evalRes.state.completed[0] ? 1 : 0;
      const lbl = CHALLENGE_INSTRUCTIONS[evalRes.state.challenges[nextIdx]!]!;
      challengeLabelRef.current = lbl;
      return;
    }

    // Defensive: ensure we have full pixels before starting the heavy pipeline
    const EXPECTED_BYTES = 112 * 112 * 3;
    if (pixels112.length < EXPECTED_BYTES || !pixels80 || pixels80.length < 80 * 80 * 3) {
      // Liveness passed, but this is a throttled telemetry frame. Wait.
      return;
    }

    prevCompletedCountRef.current = 0;

    isProcessing.current = true;
    captureEnabled.current = false;
    if (mountedRef.current) setPhase('processing');

    try {
      const liveness: LivenessResult = await runPassiveLiveness(pixels80);
      if (!mountedRef.current) return;
      if (!liveness.isLive) {
        recordFailure();
        setPhase('fail_spoof');
        Vibration.vibrate([0, 100, 80, 100]);
        return;
      }

      // Recognition
      const queryEmbedding = await runTTAEnsemble(pixels112);
      if (!mountedRef.current) return;
      const enrolled = await getAllEnrolledUsers();
      if (!mountedRef.current) return;
      const match = findBestMatch(queryEmbedding, enrolled);

      if (!match) {
        recordFailure();
        // XAI heatmap must show the *closest* enrolled user (regardless of
        // whether they passed the threshold), not the arbitrary first
        // enrolled user — that was the misleading "compare against user #0"
        // bug fixed in the heatmap rewrite.
        const closest = findClosestMatch(queryEmbedding, enrolled);
        if (closest) {
          try {
            setHeatmapData(generateSaliencyMap(queryEmbedding, closest.user.vector));
            setScore(closest.score);
          } catch (e) {
            console.warn('[Auth] saliency failed:', e);
            setScore(0);
          }
        } else {
          setScore(0);
        }
        captureEnabled.current = false;
        setPhase('fail_match');
        Vibration.vibrate([0, 100, 80, 100]);
        return;
      }

      // Success — sign canonical payload and insert log
      recordSuccess();
      setMatchedName(match.user.name);
      setScore(match.score);

      const logId = uuidv4();
      const idempotencyKey = uuidv4();
      const now = Date.now();
      const payload = canonicalAuthPayload(
        logId, match.user.user_id, now, 'success', match.score, match.user.vector_hash,
      );

      let signature: Uint8Array;
      let publicKey: Uint8Array;
      let keyId: number;
      try {
        const signed = await signAuthLog(match.user.user_id, payload);
        signature = signed.signature;
        publicKey = signed.publicKey;
        keyId = signed.keyId;
      } catch (signErr: any) {
        console.error('[Auth] P-256 sign failed:', signErr);
        if (!mountedRef.current) return;
        setPhase('fail_match');
        Alert.alert(
          'Hardware key unavailable',
          signErr?.message ??
          'Could not sign the auth log with the hardware P-256 key. Enroll the user again to provision a fresh key.',
        );
        return;
      }

      try {
        await insertAuthLog({
          id: logId,
          user_id: match.user.user_id,
          timestamp: now,
          result: 'success',
          similarity: match.score,
          vector_hash: match.user.vector_hash,
          idempotency_key: idempotencyKey,
          sync_status: 'pending',
          sync_attempts: 0,
          signature,
          public_key: publicKey,
          key_id: keyId,
          created_at: now,
        });
      } catch (e) {
        console.error('[Auth] insertAuthLog failed:', e);
        if (mountedRef.current) {
          Alert.alert(
            'Authentication Log Failed',
            'Identity verified, but the audit log could not be saved. Please retry or check device storage.',
          );
          setPhase('fail_match');
          return;
        }
      }

      if (mountedRef.current) {
        setPhase('success');
        Vibration.vibrate(80);
      }
    } catch (err) {
      console.error('[Auth] Pipeline error:', err);
      recordFailure();
      if (mountedRef.current) {
        setPhase('fail_match');
        Vibration.vibrate([0, 100, 80, 100]);
      }
    } finally {
      isProcessing.current = false;
    }
  }, [ovalGlowAnim]);

  const shouldStream = isFocused && phase === 'liveness';
  const { device, hasPermission: granted } = useCamera({
    onFrame: handleFrame,
    enabled: shouldStream,
  });
  const [frameProcessor, setFrameProcessor] = useState<CameraFrameOutput | null>(null);

  const meta = PHASE_META[phase];

  if (phase === 'liveness' && !granted && !hasPermission) {
    return (
      <SafeAreaView style={s.safe}>
        <Text style={s.permText}>Camera permission required</Text>
        <TouchableOpacity style={s.primaryBtn} onPress={() => requestPermission()}>
          <Text style={s.primaryBtnText}>Grant Permission</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={s.safe}>
      <CameraFrameOutputBridge
        onFrame={handleFrame}
        enabled={shouldStream}
        onOutput={setFrameProcessor}
      />
      <View style={s.header}>
        <TouchableOpacity style={s.backBtn} onPress={() => navigation.goBack()}>
          <Text style={s.backBtnText}>← Back</Text>
        </TouchableOpacity>
        <View style={[s.phaseChip, { borderColor: meta.color + '55', backgroundColor: meta.color + '15' }]}>
          <View style={[s.chipDot, { backgroundColor: meta.color }]} />
          <Text style={[s.phaseChipText, { color: meta.color }]}>{meta.label}</Text>
        </View>
        <TouchableOpacity style={s.cancelBtn} onPress={() => { captureEnabled.current = false; setPhase('idle'); }}>
          <Text style={s.cancelBtnText}>✕</Text>
        </TouchableOpacity>
      </View>



      {phase === 'idle' && (
        <View style={s.centred}>
          <Animated.View style={[s.orb, { opacity: glowAnim, shadowColor: T.purple }]}>
            <Text style={s.orbIcon}>⬡</Text>
          </Animated.View>
          <Text style={s.phaseTitle}>Identity Verification</Text>
          <Text style={s.phaseSub}>Offline · Liveness protected · {hwLabel}</Text>
          <View style={s.featureRow}>
            {['2-Challenge Liveness', 'Anti-Spoof AI', 'TTA ×3 Ensemble', 'P-256 Signed'].map(f => (
              <View key={f} style={s.featureChip}><Text style={s.featureChipText}>{f}</Text></View>
            ))}
          </View>
          <ShimmerButton style={s.primaryBtn} onPress={startAuth}>
            <Text style={s.primaryBtnText}>Begin Authentication</Text>
          </ShimmerButton>
        </View>
      )}

      {phase === 'liveness' && !device && (
        <View style={s.cameraStatus}>
          <Text style={s.cameraStatusTitle}>Camera unavailable</Text>
          <Text style={s.cameraStatusText}>No front or back camera was found on this device.</Text>
          <TouchableOpacity style={s.retryBtn} onPress={() => setPhase('idle')}>
            <Text style={s.retryBtnText}>Back</Text>
          </TouchableOpacity>
        </View>
      )}

      {phase === 'liveness' && device && (
        <View style={s.cameraContainer}>
          {frameProcessor && (
            <Camera
              style={StyleSheet.absoluteFill}
              device={device}
              isActive={shouldStream}
              outputs={[frameProcessor]}
            />
          )}
          {!frameProcessor && (
            <View style={s.cameraStatusOverlay}>
              <Text style={s.cameraStatusTitle}>Initializing camera</Text>
              <Text style={s.cameraStatusText}>Preparing face detection and frame processing...</Text>
            </View>
          )}
          <Animated.View style={[s.ovalOuter, {
            transform: [{ scale: pulseAnim }],
            borderColor: ovalGlowAnim.interpolate({
              inputRange: [0, 1],
              outputRange: [T.purpleGlow, T.greenGlow],
            }),
          }]} />
          <Animated.View style={[s.ovalGuide, {
            overflow: 'hidden',
            borderColor: ovalGlowAnim.interpolate({
              inputRange: [0, 1],
              outputRange: [T.purple, T.green],
            }),
          }]}>
            <Animated.View style={[s.scanLine, {
              transform: [{ translateY: scanAnim }],
              backgroundColor: ovalGlowAnim.interpolate({
                inputRange: [0, 1],
                outputRange: [T.purpleLight, T.green],
              }),
            }]} />
          </Animated.View>
          <Animated.View style={[s.alignBadge, {
            opacity: ovalGlowAnim,
            backgroundColor: T.greenDeep,
            borderColor: T.borderGreen,
          }]}>
            <Text style={s.alignBadgeText}>✓ FACE ALIGNED</Text>
          </Animated.View>
          <View style={s.challengeBar}>
            <View style={s.challengeHeader}>
              <View style={s.challengeIndicator} />
              <Text style={s.challengeEye}>LIVENESS CHALLENGE</Text>
            </View>
            <Text style={s.challengeLabel}>{challengeLabelRef.current}</Text>
            <Text style={s.challengeHint}>Hold still and follow the instruction</Text>
          </View>
        </View>
      )}

      {phase === 'processing' && (
        <View style={s.centred}>
          <Animated.View style={[s.processingRing, {
            transform: [{ rotate: spinAnim.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }],
          }]} />
          <Text style={s.phaseTitle}>Verifying Identity</Text>
          <View style={s.stepsList}>
            {['Passive anti-spoof check', 'TTA × 3 embedding', 'Cosine NN search', 'P-256 sign auth log'].map((step, i) => (
              <View key={i} style={s.stepRow}>
                <View style={s.stepDot} />
                <Text style={s.stepText}>{step}</Text>
              </View>
            ))}
          </View>
        </View>
      )}

      {phase === 'success' && (
        <View style={s.centred}>
          <View style={[s.resultOrb, { backgroundColor: T.greenDeep, shadowColor: T.green }]}>
            <Text style={s.resultOrbIcon}>✓</Text>
          </View>
          <Text style={[s.phaseTitle, { color: T.green }]}>Access Granted</Text>
          <Text style={s.matchName} numberOfLines={1} ellipsizeMode="tail">{matchedName}</Text>
          <View style={[s.scoreBadge, { borderColor: T.borderGreen, backgroundColor: T.greenDeep }]}>
            <Text style={s.scoreLabel}>MATCH SCORE</Text>
            <Text style={[s.scoreValue, { color: T.green }]}>{animatedScoreDisplay.toFixed(1)}%</Text>
          </View>
          <View style={s.infoBadge}>
            <Text style={s.infoText}>{hwLabel} · Logged offline · Pending sync</Text>
          </View>
          <ShimmerButton style={s.primaryBtn} onPress={() => navigation.reset({ index: 0, routes: [{ name: 'Home' }] })}>
            <Text style={s.primaryBtnText}>Return Home</Text>
          </ShimmerButton>
        </View>
      )}

      {phase === 'fail_match' && (
        <View style={s.centred}>
          <View style={[s.resultOrb, { backgroundColor: T.redDeep, shadowColor: T.red }]}>
            <Text style={s.resultOrbIcon}>✕</Text>
          </View>
          <Text style={[s.phaseTitle, { color: T.red }]}>Not Recognised</Text>
          <Text style={s.phaseSub}>Face did not match any enrolled user</Text>
          {heatmapData && (
            <View style={s.heatmapContainer}>
              <View style={s.heatmapToggleRow}>
                <TouchableOpacity
                  style={[s.heatmapToggle, !showHeatmap && s.heatmapToggleActive]}
                  onPress={() => setShowHeatmap(false)}>
                  <Text style={[s.heatmapToggleText, !showHeatmap && s.heatmapToggleTextActive]}>Normal</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[s.heatmapToggle, showHeatmap && s.heatmapToggleActive]}
                  onPress={() => setShowHeatmap(true)}>
                  <Text style={[s.heatmapToggleText, showHeatmap && s.heatmapToggleTextActive]}>AI Heatmap</Text>
                </TouchableOpacity>
              </View>
              {showHeatmap ? (
                <>
                  <Text style={s.heatmapLabel}>XAI — Embedding dimension divergence (brighter = more divergent)</Text>
                  <HeatmapGrid data={heatmapData} />
                </>
              ) : (
                <View style={s.normalViewPlaceholder}>
                  <Text style={s.normalViewText}>Face capture preview unavailable{"\n"}(raw images are never stored)</Text>
                </View>
              )}
            </View>
          )}
          <Text style={s.xaiHint}>Adjust lighting · Remove glasses · Face forward</Text>
          <TouchableOpacity style={s.retryBtn} onPress={() => { setPhase('idle'); setShowHeatmap(true); }}>
            <Text style={s.retryBtnText}>Try Again</Text>
          </TouchableOpacity>
        </View>
      )}

      {phase === 'fail_spoof' && (
        <View style={s.centred}>
          <View style={[s.resultOrb, { backgroundColor: T.amberDeep, shadowColor: T.amber }]}>
            <Text style={[s.resultOrbIcon, { color: T.amber }]}>⊘</Text>
          </View>
          <Text style={[s.phaseTitle, { color: T.amber }]}>Spoof Detected</Text>
          <Text style={s.phaseSub}>Presentation attack detected by anti-spoof AI</Text>
          <TouchableOpacity style={s.retryBtn} onPress={() => setPhase('idle')}>
            <Text style={s.retryBtnText}>Try Again</Text>
          </TouchableOpacity>
        </View>
      )}

      {phase === 'fail_liveness' && (
        <View style={s.centred}>
          <View style={[s.resultOrb, { backgroundColor: T.amberDeep, shadowColor: T.amber }]}>
            <Text style={[s.resultOrbIcon, { color: T.amber }]}>◎</Text>
          </View>
          <Text style={[s.phaseTitle, { color: T.amber }]}>Liveness Failed</Text>
          <Text style={s.phaseSub}>Please complete the challenge as instructed</Text>
          <TouchableOpacity style={s.retryBtn} onPress={() => setPhase('idle')}>
            <Text style={s.retryBtnText}>Try Again</Text>
          </TouchableOpacity>
        </View>
      )}

      {phase === 'locked' && (
        <View style={s.centred}>
          <View style={[s.resultOrb, { backgroundColor: T.redDeep, shadowColor: T.red }]}>
            <Text style={[s.resultOrbIcon, { color: T.red }]}>⬡</Text>
          </View>
          <Text style={[s.phaseTitle, { color: T.red }]}>Device Locked</Text>
          <Text style={s.phaseSub}>{lockMsg}</Text>
          <Text style={[s.phaseSub, { color: T.red, fontSize: 24, fontWeight: '900' }]}>{lockCountdown}s</Text>
        </View>
      )}
    </SafeAreaView>
  );
}

function HeatmapGrid({ data }: { data: Uint8ClampedArray }) {
  const GRID = 4;
  const CELL = 48;
  const cells = [];
  const step = Math.floor(112 / GRID);
  for (let gy = 0; gy < GRID; gy++) {
    for (let gx = 0; gx < GRID; gx++) {
      const px = Math.min(111, gx * step + Math.floor(step / 2));
      const py = Math.min(111, gy * step + Math.floor(step / 2));
      const idx = (py * 112 + px) * 4;
      const r = data[idx] ?? 0;
      const g = data[idx + 1] ?? 0;
      const b = data[idx + 2] ?? 0;
      cells.push(
        <View key={`${gx}-${gy}`} style={{
          width: CELL, height: CELL, borderRadius: 6,
          backgroundColor: `rgb(${r},${g},${b})`,
          borderWidth: 1, borderColor: 'rgba(37, 35, 35, 0.08)',
        }} />,
      );
    }
  }
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', width: CELL * GRID + 12, gap: 3, justifyContent: 'center' }}>
      {cells}
    </View>
  );
}

const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: T.bg, paddingTop: Platform.OS === 'android' ? (StatusBar.currentHeight ?? 0) : 0 },
  permText: { color: T.textSub, textAlign: 'center', marginTop: 40, fontSize: 16 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 14, borderBottomColor: T.border, borderBottomWidth: 1 },
  backBtn: { paddingVertical: 4, paddingHorizontal: 2, minWidth: 60 },
  backBtnText: { color: T.purple, fontSize: 16, fontWeight: '600' },
  cancelBtn: { paddingVertical: 4, paddingHorizontal: 2, minWidth: 60, alignItems: 'flex-end' },
  cancelBtnText: { color: T.textSub, fontSize: 18, fontWeight: '700' },
  phaseChip: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 5 },
  chipDot: { width: 6, height: 6, borderRadius: 3 },
  phaseChipText: { fontSize: 11, fontWeight: '700', letterSpacing: 0.5 },
  centred: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 32, gap: 14 },
  orb: { width: 100, height: 100, borderRadius: 50, backgroundColor: T.purpleDeep, borderColor: T.borderPurple, borderWidth: 1, justifyContent: 'center', alignItems: 'center', marginBottom: 8, shadowOpacity: 0.8, shadowRadius: 30, elevation: 12 },
  orbIcon: { fontSize: 42, color: T.purpleLight },
  resultOrb: { width: 90, height: 90, borderRadius: 45, justifyContent: 'center', alignItems: 'center', marginBottom: 8, shadowOpacity: 0.8, shadowRadius: 24, elevation: 10 },
  resultOrbIcon: { fontSize: 38, color: T.text, fontWeight: '900' },
  processingRing: { width: 80, height: 80, borderRadius: 40, borderWidth: 2, borderColor: T.purple, borderTopColor: 'transparent', marginBottom: 20 },
  phaseTitle: { fontSize: 24, fontWeight: '800', color: T.text, textAlign: 'center', letterSpacing: -0.3 },
  phaseSub: { color: T.textSub, fontSize: 13, textAlign: 'center', lineHeight: 20 },
  matchName: { fontSize: 22, fontWeight: '800', color: T.purpleLight },
  featureRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, justifyContent: 'center' },
  featureChip: { borderColor: T.border, borderWidth: 1, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4, backgroundColor: T.surfaceHigh },
  featureChipText: { color: T.textMuted, fontSize: 10, fontWeight: '600' },
  primaryBtn: { backgroundColor: T.purpleDark, borderRadius: 16, paddingVertical: 15, paddingHorizontal: 40, alignItems: 'center', width: '100%', borderColor: T.borderPurple, borderWidth: 1, shadowColor: T.purple, shadowOpacity: 0.5, shadowRadius: 18, elevation: 8 },
  primaryBtnText: { color: '#fff', fontSize: 17, fontWeight: '700' },
  retryBtn: { borderRadius: 16, paddingVertical: 14, paddingHorizontal: 40, alignItems: 'center', borderColor: T.border, borderWidth: 1, width: '100%' },
  retryBtnText: { color: T.textSub, fontSize: 16, fontWeight: '600' },
  scoreBadge: { borderRadius: 16, padding: 18, alignItems: 'center', borderWidth: 1, width: '100%' },
  scoreLabel: { color: T.textMuted, fontSize: 10, fontWeight: '800', letterSpacing: 2 },
  scoreValue: { fontSize: 36, fontWeight: '900', marginTop: 4, fontFamily: T.mono },
  infoBadge: { backgroundColor: T.surfaceHigh, borderRadius: 12, padding: 12, borderColor: T.border, borderWidth: 1, width: '100%', alignItems: 'center' },
  infoText: { color: T.textMuted, fontSize: 11 },
  stepsList: { gap: 8, width: '100%' },
  stepRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  stepDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: T.purple },
  stepText: { color: T.textSub, fontSize: 13 },
  cameraContainer: { flex: 1, backgroundColor: '#000', position: 'relative' },
  cameraStatus: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 32, backgroundColor: T.bg },
  cameraStatusOverlay: { position: 'absolute', inset: 0, justifyContent: 'center', alignItems: 'center', gap: 10, backgroundColor: '#000' },
  cameraStatusTitle: { color: T.text, fontSize: 18, fontWeight: '800', textAlign: 'center' },
  cameraStatusText: { color: T.textSub, fontSize: 13, textAlign: 'center', lineHeight: 20 },
  ovalOuter: { position: 'absolute', top: '6%', alignSelf: 'center', width: 244, height: 308, borderRadius: 122, borderColor: T.purpleGlow, borderWidth: 8 },
  ovalGuide: { position: 'absolute', top: '8%', alignSelf: 'center', width: 220, height: 280, borderRadius: 110, borderColor: T.purple, borderWidth: 2 },
  scanLine: { width: '100%', height: 3, backgroundColor: T.purpleLight, shadowColor: T.purple, shadowOpacity: 0.9, shadowRadius: 8, elevation: 4 },
  challengeBar: { position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: T.bg + 'F0', padding: 24, alignItems: 'center', gap: 6, borderTopColor: T.border, borderTopWidth: 1 },
  challengeHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  challengeIndicator: { width: 6, height: 6, borderRadius: 3, backgroundColor: T.purple },
  challengeEye: { color: T.purple, fontSize: 9, fontWeight: '800', letterSpacing: 2 },
  challengeLabel: { color: T.text, fontSize: 22, fontWeight: '800' },
  challengeHint: { color: T.textMuted, fontSize: 12 },
  heatmapContainer: { alignItems: 'center', gap: 8, backgroundColor: T.surfaceHigh, borderRadius: 16, padding: 14, borderColor: T.border, borderWidth: 1, width: '100%' },
  heatmapLabel: { color: T.textMuted, fontSize: 10, textAlign: 'center', letterSpacing: 0.5 },
  xaiHint: { color: T.amber, fontSize: 12, textAlign: 'center' },
  heatmapToggleRow: { flexDirection: 'row', gap: 0, borderRadius: 8, overflow: 'hidden', borderColor: T.border, borderWidth: 1, marginBottom: 8 },
  heatmapToggle: { paddingHorizontal: 16, paddingVertical: 8, backgroundColor: T.surface },
  heatmapToggleActive: { backgroundColor: T.purpleDark },
  heatmapToggleText: { color: T.textMuted, fontSize: 11, fontWeight: '700' },
  heatmapToggleTextActive: { color: '#fff' },
  normalViewPlaceholder: { width: 200, height: 200, borderRadius: 12, backgroundColor: T.surface, justifyContent: 'center', alignItems: 'center', borderColor: T.border, borderWidth: 1 },
  normalViewText: { color: T.textMuted, fontSize: 11, textAlign: 'center', lineHeight: 18 },
  alignBadge: { position: 'absolute', top: '2%', alignSelf: 'center', paddingHorizontal: 14, paddingVertical: 6, borderRadius: 20, borderWidth: 1 },
  alignBadgeText: { color: T.green, fontSize: 10, fontWeight: '800', letterSpacing: 1.5 },

});

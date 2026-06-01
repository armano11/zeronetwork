/**
 * AuthScreen — Full authentication pipeline with multi-layer anti-spoofing.
 * Pipeline: Active Liveness → Passive FAS (MiniFASNetV2) → TTA ×3 Ensemble → Cosine NN Match
 */
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {View, Text, TouchableOpacity, StyleSheet, SafeAreaView, Animated, Alert, Platform, StatusBar, Vibration} from 'react-native';
import {Camera as RNCamera} from 'react-native-vision-camera';
const Camera = RNCamera as any;
import {useNavigation} from '@react-navigation/native';

const uuidv4 = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const r = Math.random() * 16 | 0;
  const v = c === 'x' ? r : (r & 0x3 | 0x8);
  return v.toString(16);
});

import {useCamera} from '../hooks/useCamera';
import {runTTAEnsemble, runPassiveLiveness, resize112to80} from '../ai/inference';
import {findBestMatch} from '../ai/matching';
import {getAllEnrolledUsers, insertAuthLog} from '../database/db';
import {signAuthLog} from '../security/secureStorage';
import {generateSaliencyMap} from '../xai/sddHeatmap';
import {generateChallengeState, evaluateLivenessFrame, CHALLENGE_INSTRUCTIONS, type ChallengeState} from '../liveness/activeLiveness';
import {areModelsReady} from '../ai/models';
import {checkRateLimit, recordFailure, recordSuccess} from '../security/rateLimiter';
import {generateSessionToken} from '../security/sessionToken';
import {appendChainBlock} from '../security/auditChain';
import {T} from '../theme';

const AnimatedTouch = Animated.createAnimatedComponent(TouchableOpacity);

type Phase = 'idle' | 'liveness' | 'processing' | 'success' | 'fail_liveness' | 'fail_spoof' | 'fail_match' | 'locked';

// Track previously completed challenge count for micro-haptic tick detection
let prevCompletedCount = 0;

const PHASE_META: Record<Phase, {label: string; color: string; glow: string}> = {
  idle:         {label: 'Ready',           color: T.purple, glow: T.purpleGlow},
  liveness:     {label: 'Liveness Check',  color: T.purple, glow: T.purpleGlow},
  processing:   {label: 'Verifying…',      color: T.purple, glow: T.purpleGlow},
  success:      {label: 'Access Granted',  color: T.green,  glow: T.greenGlow},
  fail_liveness:{label: 'Liveness Failed', color: T.amber,  glow: T.amberGlow},
  fail_spoof:   {label: 'Spoof Detected',  color: T.amber,  glow: T.amberGlow},
  fail_match:   {label: 'Not Recognised',  color: T.red,    glow: T.redGlow},
  locked:       {label: 'Locked Out',      color: T.red,    glow: T.redGlow},
};

export default function AuthScreen() {
  const navigation = useNavigation<any>();
  const [phase, setPhase] = useState<Phase>('idle');
  const [challenge, setChallenge] = useState<ChallengeState | null>(null);
  const [challengeLabel, setChallengeLabel] = useState('');
  const [matchedName, setMatchedName] = useState('');
  const [score, setScore] = useState(0);
  const [heatmapData, setHeatmapData] = useState<Uint8ClampedArray | null>(null);
  const [lockMsg, setLockMsg] = useState('');
  const [faceAligned, setFaceAligned] = useState(false);
  const [showHeatmap, setShowHeatmap] = useState(true);
  const ovalGlowAnim = useRef(new Animated.Value(0)).current;

  const captureEnabled = useRef(false);
  const isProcessing   = useRef(false);
  const pulseAnim      = useRef(new Animated.Value(1)).current;
  const glowAnim       = useRef(new Animated.Value(0.4)).current;
  const spinAnim       = useRef(new Animated.Value(0)).current;
  const scanAnim       = useRef(new Animated.Value(0)).current;
  const borderShimmer  = useRef(new Animated.Value(0)).current;
  const [animatedScore, setAnimatedScore] = useState(0);

  // Button border gradient shimmer
  useEffect(() => {
    Animated.loop(
      Animated.timing(borderShimmer, {
        toValue: 1,
        duration: 3000,
        useNativeDriver: false,
      })
    ).start();
  }, [borderShimmer]);

  const buttonBorderColor = borderShimmer.interpolate({
    inputRange: [0, 0.33, 0.66, 1],
    outputRange: [T.purple, '#A855F7', '#6366F1', T.purple],
  });

  // Liveness pulse
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulseAnim, {toValue: 1.06, duration: 900, useNativeDriver: true}),
      Animated.timing(pulseAnim, {toValue: 1,    duration: 900, useNativeDriver: true}),
    ]));
    if (phase === 'liveness') loop.start(); else loop.stop();
    return () => loop.stop();
  }, [phase, pulseAnim]);

  // Liveness scan sweep animation
  useEffect(() => {
    let animation: Animated.CompositeAnimation | null = null;
    if (phase === 'liveness') {
      scanAnim.setValue(0);
      animation = Animated.loop(
        Animated.sequence([
          Animated.timing(scanAnim, {
            toValue: 280, // Height of the oval guide
            duration: 2000,
            useNativeDriver: true,
          }),
          Animated.timing(scanAnim, {
            toValue: 0,
            duration: 2000,
            useNativeDriver: true,
          }),
        ])
      );
      animation.start();
    } else {
      scanAnim.setValue(0);
    }
    return () => {
      if (animation) animation.stop();
    };
  }, [phase, scanAnim]);

  // Score roll animation on successful match
  useEffect(() => {
    if (phase === 'success') {
      setAnimatedScore(0);
      const start = Date.now();
      const endScore = score * 100;
      const duration = 800; // 800ms
      const timer = setInterval(() => {
        const timePassed = Date.now() - start;
        const progress = Math.min(timePassed / duration, 1);
        const ease = 1 - Math.pow(1 - progress, 3); // easeOutCubic
        setAnimatedScore(ease * endScore);
        if (progress >= 1) clearInterval(timer);
      }, 16);
      return () => clearInterval(timer);
    }
  }, [phase, score]);

  // Glow breathe
  useEffect(() => {
    Animated.loop(Animated.sequence([
      Animated.timing(glowAnim, {toValue: 1,   duration: 1800, useNativeDriver: true}),
      Animated.timing(glowAnim, {toValue: 0.3, duration: 1800, useNativeDriver: true}),
    ])).start();
  }, [glowAnim]);

  // Processing spin
  useEffect(() => {
    if (phase === 'processing') {
      Animated.loop(
        Animated.timing(spinAnim, {toValue: 1, duration: 1200, useNativeDriver: true}),
      ).start();
    } else { spinAnim.setValue(0); }
  }, [phase, spinAnim]);

  const startAuth = useCallback(() => {
    const limit = checkRateLimit();
    if (!limit.allowed) {
      const secs = Math.ceil(limit.waitMs / 1000);
      setLockMsg(`Too many failed attempts.\nTry again in ${secs}s`);
      setPhase('locked');
      Vibration.vibrate([0, 100, 80, 100]); // Dual vibration alert on lockout
      setTimeout(() => setPhase('idle'), limit.waitMs);
      return;
    }
    if (!areModelsReady()) {
      Alert.alert('Loading', 'AI models are still loading. Please wait a moment.');
      return;
    }
    const ch = generateChallengeState();
    setChallenge(ch);
    setChallengeLabel(CHALLENGE_INSTRUCTIONS[ch.challenges[0]]);
    captureEnabled.current = true;
    setPhase('liveness');
  }, []);

  const handleFrame = useCallback(async ({pixels112, face}: {pixels112: Uint8Array; face: any}) => {
    if (!captureEnabled.current || isProcessing.current || !challenge) return;


    if (!face) { setChallengeLabel('Position your face in the frame'); setFaceAligned(false); return; }

    // Dynamic face alignment guide — detect if face is well-centered
    const isCentered = face.bounds && face.bounds.width > 90 && face.bounds.height > 90;
    const isFrontal = Math.abs(face.yawAngle ?? 0) < 18 && Math.abs(face.pitchAngle ?? 0) < 12;
    const aligned = !!(isCentered && isFrontal);
    if (aligned !== faceAligned) {
      setFaceAligned(aligned);
      if (aligned) {
        Animated.spring(ovalGlowAnim, {toValue: 1, useNativeDriver: false, friction: 4}).start();
      } else {
        Animated.timing(ovalGlowAnim, {toValue: 0, duration: 300, useNativeDriver: false}).start();
      }
    }


    const faceLandmarks = {
      smilingProbability:    face.smilingProbability    ?? 0,
      leftEyeOpenProbability:face.leftEyeOpenProbability ?? 1,
      rightEyeOpenProbability:face.rightEyeOpenProbability ?? 1,
      pitchAngle:            face.pitchAngle            ?? 0,
    };

    const evalRes = evaluateLivenessFrame(faceLandmarks, challenge);
    setChallenge(evalRes.state);

    // Micro-haptic tick — fire a short 40ms vibration each time a challenge is individually completed
    const currentCompletedCount = (evalRes.state.completed[0] ? 1 : 0) + (evalRes.state.completed[1] ? 1 : 0);
    if (currentCompletedCount > prevCompletedCount) {
      Vibration.vibrate(40); // Subtle confirmation tick (like Apple Watch crown)
    }
    prevCompletedCount = currentCompletedCount;

    if (evalRes.timedOut) { 
      setPhase('fail_liveness'); 
      prevCompletedCount = 0;
      Vibration.vibrate([0, 100, 80, 100]); // Haptic alarm double buzz on liveness timeout
      return; 
    }
    if (!evalRes.allPassed) {
      const nextIdx = evalRes.state.completed[0] ? 1 : 0;
      setChallengeLabel(CHALLENGE_INSTRUCTIONS[evalRes.state.challenges[nextIdx]]);
      return;
    }
    prevCompletedCount = 0;

    isProcessing.current  = true;
    captureEnabled.current = false;
    setPhase('processing');

    try {
      // ── Step 1: Passive anti-spoof (MiniFASNetV2) ──────────────────────────
      const pixels80 = resize112to80(pixels112);
      const {genuineScore} = await runPassiveLiveness(pixels80);
      if (genuineScore < 0.75) { 
        recordFailure(); 
        setPhase('fail_spoof'); 
        Vibration.vibrate([0, 100, 80, 100]);
        return; 
      }

      // ── Step 2: TTA ×3 Ensemble embedding (EdgeFace-XS) ──────────────────
      const queryEmbedding = await runTTAEnsemble(pixels112);
      const enrolled       = await getAllEnrolledUsers();
      const match          = findBestMatch(queryEmbedding, enrolled);

      if (!match) {
        recordFailure();
        if (enrolled.length > 0) {
          setHeatmapData(generateSaliencyMap(queryEmbedding, enrolled[0].vector));
        }
        setScore(0);
        setPhase('fail_match');
        Vibration.vibrate([0, 100, 80, 100]); // Haptic alarm double buzz on mismatch
        return;
      }

      recordSuccess();
      setMatchedName(match.user.name);
      setScore(match.score);

      const idempotencyKey = uuidv4();
      const payload        = `${idempotencyKey}:${Date.now()}`;
      const signature      = await signAuthLog(match.user.user_id, payload);

      const logId = uuidv4();
      const logData = {
        id: logId,
        user_id: match.user.user_id,
        timestamp: Date.now(),
        result: 'success' as const,
        similarity: match.score,
        vector_hash: match.user.vector_hash,
        idempotency_key: idempotencyKey,
        sync_status: 'pending' as const,
        signature,
      };

      await insertAuthLog(logData);
      try {
        const immutablePayload = {
          id: logData.id,
          user_id: logData.user_id,
          timestamp: logData.timestamp,
          result: logData.result,
          similarity: logData.similarity,
          vector_hash: logData.vector_hash,
          signature: logData.signature,
        };
        await appendChainBlock(logId, JSON.stringify(immutablePayload));
      } catch (chainErr) {
        console.error('[Auth] Failed to append to audit chain:', chainErr);
      }

      await generateSessionToken(match.user.user_id, match.user.name);
      setPhase('success');
      Vibration.vibrate(80); // Quick positive haptic tap on access granted
    } catch (err) {
      console.error('[Auth] Pipeline error:', err);
      recordFailure();
      setPhase('fail_match');
      Vibration.vibrate([0, 100, 80, 100]);
    } finally { isProcessing.current = false; }
  }, [challenge]);

  const {device, hasPermission, frameOutput} = useCamera({
    onFrame: handleFrame,
    enabled: phase === 'liveness',
  });

  const meta = PHASE_META[phase];

  if (!hasPermission) {
    return (
      <SafeAreaView style={s.safe}>
        <Text style={s.permText}>Camera permission required</Text>
        <TouchableOpacity style={s.primaryBtn} onPress={() => Camera.requestCameraPermission()}>
          <Text style={s.primaryBtnText}>Grant Permission</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={s.safe}>
      {/* Header */}
      <View style={s.header}>
        <TouchableOpacity style={s.backBtn} onPress={() => navigation.goBack()}>
          <Text style={s.backBtnText}>← Back</Text>
        </TouchableOpacity>
        <View style={[s.phaseChip, {borderColor: meta.color + '55', backgroundColor: meta.color + '15'}]}>
          <View style={[s.chipDot, {backgroundColor: meta.color}]} />
          <Text style={[s.phaseChipText, {color: meta.color}]}>{meta.label}</Text>
        </View>
        <View style={{width: 60}} />
      </View>

      {/* IDLE */}
      {phase === 'idle' && (
        <View style={s.centred}>
          <Animated.View style={[s.orb, {opacity: glowAnim, shadowColor: T.purple}]}>
            <Text style={s.orbIcon}>⬡</Text>
          </Animated.View>
          <Text style={s.phaseTitle}>Identity Verification</Text>
          <Text style={s.phaseSub}>Offline · Liveness protected · Hardware secured</Text>
          <View style={s.featureRow}>
            {['2-Challenge Liveness', 'Anti-Spoof AI', 'TTA ×3 Ensemble'].map(f => (
              <View key={f} style={s.featureChip}><Text style={s.featureChipText}>{f}</Text></View>
            ))}
          </View>
          <AnimatedTouch style={[s.primaryBtn, {borderColor: buttonBorderColor}]} onPress={startAuth}>
            <Text style={s.primaryBtnText}>Begin Authentication</Text>
          </AnimatedTouch>
        </View>
      )}

      {/* LIVENESS */}
      {phase === 'liveness' && device && (
        <View style={s.cameraContainer}>
          <Camera style={StyleSheet.absoluteFill} device={device} isActive
            outputs={[frameOutput]} />
          {/* Outer glow ring — dynamic alignment feedback */}
          <Animated.View style={[s.ovalOuter, {
            transform: [{scale: pulseAnim}],
            borderColor: ovalGlowAnim.interpolate({
              inputRange: [0, 1],
              outputRange: [T.purpleGlow, T.greenGlow],
            }),
          }]} />
          {/* Oval guide — turns green when face is aligned */}
          <Animated.View style={[s.ovalGuide, {overflow: 'hidden',
            borderColor: ovalGlowAnim.interpolate({
              inputRange: [0, 1],
              outputRange: [T.purple, T.green],
            }),
          }]}>
            <Animated.View style={[s.scanLine, {
              transform: [{translateY: scanAnim}],
              backgroundColor: ovalGlowAnim.interpolate({
                inputRange: [0, 1],
                outputRange: [T.purpleLight, T.green],
              }),
            }]} />
          </Animated.View>
          {/* Alignment status label */}
          <Animated.View style={[s.alignBadge, {
            opacity: ovalGlowAnim,
            backgroundColor: T.greenDeep,
            borderColor: T.borderGreen,
          }]}>
            <Text style={s.alignBadgeText}>✓ FACE ALIGNED</Text>
          </Animated.View>
          {/* Challenge overlay */}
          <View style={s.challengeBar}>
            <View style={s.challengeHeader}>
              <View style={s.challengeIndicator} />
              <Text style={s.challengeEye}>LIVENESS CHALLENGE</Text>
            </View>
            <Text style={s.challengeLabel}>{challengeLabel}</Text>
            <Text style={s.challengeHint}>Hold still and follow the instruction</Text>
          </View>
        </View>
      )}

      {/* PROCESSING */}
      {phase === 'processing' && (
        <View style={s.centred}>
          <Animated.View style={[s.processingRing, {
            transform: [{rotate: spinAnim.interpolate({inputRange:[0,1],outputRange:['0deg','360deg']})}],
          }]} />
          <Text style={s.phaseTitle}>Verifying Identity</Text>
          <View style={s.stepsList}>
            {['Passive anti-spoof check', 'TTA × 3 embedding', 'Cosine NN search'].map((step, i) => (
              <View key={i} style={s.stepRow}>
                <View style={s.stepDot} />
                <Text style={s.stepText}>{step}</Text>
              </View>
            ))}
          </View>
        </View>
      )}

      {/* SUCCESS */}
      {phase === 'success' && (
        <View style={s.centred}>
          <View style={[s.resultOrb, {backgroundColor: T.greenDeep, shadowColor: T.green}]}>
            <Text style={s.resultOrbIcon}>✓</Text>
          </View>
          <Text style={[s.phaseTitle, {color: T.green}]}>Access Granted</Text>
          <Text style={s.matchName}>{matchedName}</Text>
          <View style={[s.scoreBadge, {borderColor: T.borderGreen, backgroundColor: T.greenDeep}]}>
            <Text style={s.scoreLabel}>MATCH SCORE</Text>
            <Text style={[s.scoreValue, {color: T.green}]}>{animatedScore.toFixed(1)}%</Text>
          </View>
          <View style={s.infoBadge}>
            <Text style={s.infoText}>P-256 signed · Logged offline · Session active (8h)</Text>
          </View>
          <AnimatedTouch style={[s.primaryBtn, {borderColor: buttonBorderColor}]} onPress={() => navigation.navigate('Home')}>
            <Text style={s.primaryBtnText}>Return Home</Text>
          </AnimatedTouch>
        </View>
      )}

      {/* FAIL MATCH + Interactive XAI */}
      {phase === 'fail_match' && (
        <View style={s.centred}>
          <View style={[s.resultOrb, {backgroundColor: T.redDeep, shadowColor: T.red}]}>
            <Text style={s.resultOrbIcon}>✕</Text>
          </View>
          <Text style={[s.phaseTitle, {color: T.red}]}>Not Recognised</Text>
          <Text style={s.phaseSub}>Face did not match any enrolled user</Text>
          {heatmapData && (
            <View style={s.heatmapContainer}>
              {/* Interactive toggle between normal view and AI heatmap */}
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
                  <Text style={s.heatmapLabel}>XAI — Mismatch Regions (brighter = more divergent)</Text>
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

      {/* FAIL SPOOF */}
      {phase === 'fail_spoof' && (
        <View style={s.centred}>
          <View style={[s.resultOrb, {backgroundColor: T.amberDeep, shadowColor: T.amber}]}>
            <Text style={[s.resultOrbIcon, {color: T.amber}]}>⊘</Text>
          </View>
          <Text style={[s.phaseTitle, {color: T.amber}]}>Spoof Detected</Text>
          <Text style={s.phaseSub}>Presentation attack detected by MiniFASNetV2</Text>
          <TouchableOpacity style={s.retryBtn} onPress={() => setPhase('idle')}>
            <Text style={s.retryBtnText}>Try Again</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* FAIL LIVENESS */}
      {phase === 'fail_liveness' && (
        <View style={s.centred}>
          <View style={[s.resultOrb, {backgroundColor: T.amberDeep, shadowColor: T.amber}]}>
            <Text style={[s.resultOrbIcon, {color: T.amber}]}>◎</Text>
          </View>
          <Text style={[s.phaseTitle, {color: T.amber}]}>Liveness Failed</Text>
          <Text style={s.phaseSub}>Please complete the challenge as instructed</Text>
          <TouchableOpacity style={s.retryBtn} onPress={() => setPhase('idle')}>
            <Text style={s.retryBtnText}>Try Again</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* LOCKED */}
      {phase === 'locked' && (
        <View style={s.centred}>
          <View style={[s.resultOrb, {backgroundColor: T.redDeep, shadowColor: T.red}]}>
            <Text style={[s.resultOrbIcon, {color: T.red}]}>⬡</Text>
          </View>
          <Text style={[s.phaseTitle, {color: T.red}]}>Device Locked</Text>
          <Text style={s.phaseSub}>{lockMsg}</Text>
        </View>
      )}
    </SafeAreaView>
  );
}

/**
 * Renders the SDD heatmap as a 4×4 grid of colored cells (no Skia image dependency).
 * Each cell maps to one of the 16 embedding segments — brighter red = more divergent.
 */
function HeatmapGrid({data}: {data: Uint8ClampedArray}) {
  const GRID = 4;
  const CELL = 48;
  const cells = [];
  // Sample one pixel per grid cell from the 112×112 RGBA heatmap
  const step = Math.floor(112 / GRID);
  for (let gy = 0; gy < GRID; gy++) {
    for (let gx = 0; gx < GRID; gx++) {
      const px = gx * step + Math.floor(step / 2);
      const py = gy * step + Math.floor(step / 2);
      const idx = (py * 112 + px) * 4;
      const r = data[idx] ?? 0, g = data[idx + 1] ?? 0, b = data[idx + 2] ?? 0;
      cells.push(
        <View key={`${gx}-${gy}`} style={{
          width: CELL, height: CELL, borderRadius: 6,
          backgroundColor: `rgb(${r},${g},${b})`,
          borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)',
        }} />
      );
    }
  }
  return (
    <View style={{flexDirection: 'row', flexWrap: 'wrap', width: CELL * GRID + 12, gap: 3, justifyContent: 'center'}}>
      {cells}
    </View>
  );
}

const s = StyleSheet.create({
  safe:          {flex: 1, backgroundColor: T.bg, paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight : 0},
  permText:      {color: T.textSub, textAlign: 'center', marginTop: 40, fontSize: 16},
  header:        {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 14, borderBottomColor: T.border, borderBottomWidth: 1},
  backBtn:       {paddingVertical: 4, paddingHorizontal: 2},
  backBtnText:   {color: T.purple, fontSize: 16, fontWeight: '600'},
  phaseChip:     {flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: T.r20, paddingHorizontal: 10, paddingVertical: 5},
  chipDot:       {width: 6, height: 6, borderRadius: 3},
  phaseChipText: {fontSize: 11, fontWeight: '700', letterSpacing: 0.5},
  centred:       {flex: 1, justifyContent: 'center', alignItems: 'center', padding: 32, gap: 14},
  // Orb
  orb:           {width: 100, height: 100, borderRadius: 50, backgroundColor: T.purpleDeep, borderColor: T.borderPurple, borderWidth: 1, justifyContent: 'center', alignItems: 'center', marginBottom: 8, shadowOpacity: 0.8, shadowRadius: 30, elevation: 12},
  orbIcon:       {fontSize: 42, color: T.purpleLight},
  resultOrb:     {width: 90, height: 90, borderRadius: 45, justifyContent: 'center', alignItems: 'center', marginBottom: 8, shadowOpacity: 0.8, shadowRadius: 24, elevation: 10},
  resultOrbIcon: {fontSize: 38, color: T.text, fontWeight: '900'},
  processingRing:{width: 80, height: 80, borderRadius: 40, borderWidth: 2, borderColor: T.purple, borderTopColor: 'transparent', marginBottom: 20},
  // Text
  phaseTitle:    {fontSize: 24, fontWeight: '800', color: T.text, textAlign: 'center', letterSpacing: -0.3},
  phaseSub:      {color: T.textSub, fontSize: 13, textAlign: 'center', lineHeight: 20},
  matchName:     {fontSize: 22, fontWeight: '800', color: T.purpleLight},
  // Feature chips
  featureRow:    {flexDirection: 'row', flexWrap: 'wrap', gap: 6, justifyContent: 'center'},
  featureChip:   {borderColor: T.border, borderWidth: 1, borderRadius: T.r8, paddingHorizontal: 8, paddingVertical: 4, backgroundColor: T.surfaceHigh},
  featureChipText:{color: T.textMuted, fontSize: 10, fontWeight: '600'},
  // Buttons
  primaryBtn:    {backgroundColor: T.purpleDark, borderRadius: T.r16, paddingVertical: 15, paddingHorizontal: 40, alignItems: 'center', width: '100%', borderColor: T.borderPurple, borderWidth: 1, shadowColor: T.purple, shadowOpacity: 0.5, shadowRadius: 18, elevation: 8},
  primaryBtnText:{color: '#fff', fontSize: 17, fontWeight: '700'},
  retryBtn:      {borderRadius: T.r16, paddingVertical: 14, paddingHorizontal: 40, alignItems: 'center', borderColor: T.border, borderWidth: 1, width: '100%'},
  retryBtnText:  {color: T.textSub, fontSize: 16, fontWeight: '600'},
  // Scores
  scoreBadge:    {borderRadius: T.r16, padding: 18, alignItems: 'center', borderWidth: 1, width: '100%'},
  scoreLabel:    {color: T.textMuted, fontSize: 10, fontWeight: '800', letterSpacing: 2},
  scoreValue:    {fontSize: 36, fontWeight: '900', marginTop: 4, fontFamily: T.mono},
  infoBadge:     {backgroundColor: T.surfaceHigh, borderRadius: T.r12, padding: 12, borderColor: T.border, borderWidth: 1, width: '100%', alignItems: 'center'},
  infoText:      {color: T.textMuted, fontSize: 11},
  // Steps (processing)
  stepsList:     {gap: 8, width: '100%'},
  stepRow:       {flexDirection: 'row', alignItems: 'center', gap: 10},
  stepDot:       {width: 6, height: 6, borderRadius: 3, backgroundColor: T.purple},
  stepText:      {color: T.textSub, fontSize: 13},
  // Camera
  cameraContainer:{flex: 1, backgroundColor: '#000', position: 'relative'},
  ovalOuter:     {position: 'absolute', top: '6%', alignSelf: 'center', width: 244, height: 308, borderRadius: 122, borderColor: T.purpleGlow, borderWidth: 8},
  ovalGuide:     {position: 'absolute', top: '8%', alignSelf: 'center', width: 220, height: 280, borderRadius: 110, borderColor: T.purple, borderWidth: 2},
  scanLine:      {width: '100%', height: 3, backgroundColor: T.purpleLight, shadowColor: T.purple, shadowOpacity: 0.9, shadowRadius: 8, elevation: 4},
  challengeBar:  {position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: T.bg + 'F0', padding: 24, alignItems: 'center', gap: 6, borderTopColor: T.border, borderTopWidth: 1},
  challengeHeader:{flexDirection: 'row', alignItems: 'center', gap: 6},
  challengeIndicator:{width: 6, height: 6, borderRadius: 3, backgroundColor: T.purple},
  challengeEye:  {color: T.purple, fontSize: 9, fontWeight: '800', letterSpacing: 2},
  challengeLabel:{color: T.text, fontSize: 22, fontWeight: '800'},
  challengeHint: {color: T.textMuted, fontSize: 12},
  // Heatmap
  heatmapContainer:{alignItems: 'center', gap: 8, backgroundColor: T.surfaceHigh, borderRadius: T.r16, padding: 14, borderColor: T.border, borderWidth: 1, width: '100%'},
  heatmapLabel:  {color: T.textMuted, fontSize: 10, textAlign: 'center', letterSpacing: 0.5},
  xaiHint:       {color: T.amber, fontSize: 12, textAlign: 'center'},
  // Interactive heatmap toggle
  heatmapToggleRow: {flexDirection: 'row', gap: 0, borderRadius: T.r8, overflow: 'hidden', borderColor: T.border, borderWidth: 1, marginBottom: 8},
  heatmapToggle:    {paddingHorizontal: 16, paddingVertical: 8, backgroundColor: T.surface},
  heatmapToggleActive: {backgroundColor: T.purpleDark},
  heatmapToggleText: {color: T.textMuted, fontSize: 11, fontWeight: '700'},
  heatmapToggleTextActive: {color: '#fff'},
  normalViewPlaceholder: {width: 200, height: 200, borderRadius: T.r12, backgroundColor: T.surface, justifyContent: 'center', alignItems: 'center', borderColor: T.border, borderWidth: 1},
  normalViewText: {color: T.textMuted, fontSize: 11, textAlign: 'center', lineHeight: 18},
  // Face alignment badge
  alignBadge:    {position: 'absolute', top: '2%', alignSelf: 'center', paddingHorizontal: 14, paddingVertical: 6, borderRadius: T.r20, borderWidth: 1},
  alignBadgeText:{color: T.green, fontSize: 10, fontWeight: '800', letterSpacing: 1.5},
});

/**
 * EnrollmentScreen — 9-Bucket Pose-Grid Enrollment
 *
 * The "Illusion" architecture:
 *   - C++ worklet sends telemetry (yaw, pitch, bounds) at 30fps
 *   - UI updates instantly from telemetry (user feels 30fps responsiveness)
 *   - Heavy EdgeFace RGB inference ONLY runs when the user enters a NEW empty bucket
 *   - Result: ~9 total inferences over a 10-second enrollment window
 *
 * At 100% (all 9 buckets filled) the 9 embeddings are averaged + L2-normalised
 * and stored in the SQLite vault.
 */
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Alert,
  SafeAreaView,
  ActivityIndicator,
  Platform,
  StatusBar,
  KeyboardAvoidingView,
  ScrollView,
  Vibration,
} from 'react-native';
import {Camera, useCameraPermission} from 'react-native-vision-camera';
import {useNavigation, useIsFocused} from '@react-navigation/native';
import {v4 as uuidv4} from 'uuid';

import {useCamera, CameraFrameOutputBridge} from '../hooks/useCamera';
import type {CameraFrameOutput} from 'react-native-vision-camera';
import {runEnrollmentQualityGate, type FaceDetectionInput} from '../ai/qualityGate';
import {runTTAEnsemble} from '../ai/inference';
import {hashVector} from '../ai/matching';
import {enrollUser} from '../database/db';
import {storeEnrollmentKey, hardwareLabel} from '../security/secureStorage';
import {T} from '../theme';
import {ShimmerButton} from '../components/ShimmerButton';
import {BucketProgressUI} from '../components/BucketProgressUI';
import {
  getBucket,
  bucketProgress,
  findNearestEmptyBucket,
  bucketDisplayName,
  EnrollmentBucketState,
  type Bucket,
} from '../ai/bucketEngine';

const MAX_ENROLLMENT_MS = 60_000; // 60s grace — spherical capture needs time to explore all 9 zones
const UI_TICK_MS = 100; // 10Hz React state refresh from refs

type Phase = 'idle' | 'capturing' | 'processing' | 'done' | 'error';

export default function EnrollmentScreen() {
  const navigation = useNavigation<any>();
  const isFocused = useIsFocused();
  const {hasPermission, requestPermission} = useCameraPermission();

  // ─── Mount guard ─────────────────────────────────────────────────────────
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const [phase, setPhase] = useState<Phase>('idle');
  const [name, setName] = useState('');
  const [userId, setUserId] = useState('');
  const [hwLabel, setHwLabel] = useState('Hardware key');

  // Bucket state (ref for logic, state for UI)
  const bucketStateRef = useRef(new EnrollmentBucketState());
  const activeBucketRef = useRef<Bucket | null>(null);
  const qualityMsgRef = useRef('Position your face in the frame');
  const qualityScoreRef = useRef(0);

  const [filledBuckets, setFilledBuckets] = useState<Set<Bucket>>(new Set());
  const [activeBucket, setActiveBucket] = useState<Bucket | null>(null);

  const uiTickTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const enrollmentSnapshot = useRef<{name: string; userId: string} | null>(null);
  const captureEnabled = useRef(false);
  const captureStartedAt = useRef(0);
  const cancelledRef = useRef(false);
  const finalizeScheduled = useRef(false);
  const isCapturing = useRef(false);

  useEffect(() => {
    hardwareLabel().then(setHwLabel).catch(() => setHwLabel('Software key'));
  }, []);

  useEffect(() => {
    return () => { cancelledRef.current = true; };
  }, []);

  const finalizeEnrollment = useCallback(async () => {
    if (finalizeScheduled.current) return;
    finalizeScheduled.current = true;

    const snap = enrollmentSnapshot.current;
    if (!snap) {
      if (mountedRef.current) setPhase('error');
      Alert.alert('Enrollment Failed', 'Lost form snapshot. Please try again.');
      return;
    }

    const state = bucketStateRef.current;
    if (state.filled.size === 0) {
      if (mountedRef.current) setPhase('error');
      Alert.alert('Enrollment Failed', 'No face was captured. Please try again in better lighting.');
      return;
    }

    if (mountedRef.current) setPhase('processing');
    try {
      const avgEmbedding = state.fuse();
      const vecHash = await hashVector(avgEmbedding);
      const uid = snap.userId.trim() || uuidv4();
      const alias = `com.zeronetwork.p256.${uid}`;
      const now = Date.now();

      let hardware: {publicKey: Uint8Array; keyId: number; isHardwareBacked: boolean; label: string};
      try {
        hardware = await storeEnrollmentKey(uid);
      } catch (e: any) {
        throw new Error('Could not provision the hardware-backed P-256 key: ' + (e?.message ?? String(e)));
      }

      await enrollUser({
        id: uuidv4(),
        user_id: uid,
        name: snap.name.trim(),
        vector: avgEmbedding,
        vector_hash: vecHash,
        enrolled_at: now,
        keystore_alias: alias,
      });

      console.log(
        `[Enrollment] ${snap.name} enrolled (buckets=${state.filled.size}/${9}, keyId=${hardware.keyId}, hw=${hardware.isHardwareBacked})`,
      );
      if (mountedRef.current) {
        Vibration.vibrate(60);
        setPhase('done');
      }
    } catch (err: any) {
      console.error('[Enrollment] Finalize error:', err);
      if (mountedRef.current) {
        setPhase('error');
        Alert.alert('Enrollment Failed', err?.message ?? 'Unknown error');
      }
    }
  }, []);

  /**
   * Frame callback from the C++ worklet.
   * Distinguishes:
   *   - Telemetry (pixels112.length === 0) → fast UI path
   *   - Heavy    (pixels112.length > 0)   → ML path, only if bucket is new
   */
  const handleFrame = useCallback(async ({pixels112, face}: {pixels112: Uint8Array; face: any}) => {
    if (cancelledRef.current || !captureEnabled.current) return;

    // ── No face detected ──
    if (!face) {
      qualityMsgRef.current = 'No face detected';
      qualityScoreRef.current = 0;
      activeBucketRef.current = null;
      return;
    }

    const yaw = face.yawAngle ?? 0;
    const pitch = face.pitchAngle ?? 0;
    const bucket = getBucket(yaw, pitch);
    activeBucketRef.current = bucket;

    // ── Telemetry path (30fps illusion) ──
    if (pixels112.length === 0) {
      bucketStateRef.current.telemetry(bucket);
      qualityScoreRef.current = Math.min(100, face.sharpness ?? 0);

      const state = bucketStateRef.current;
      const target = findNearestEmptyBucket(yaw, pitch, state.filled);
      if (state.filled.size === 0) {
        qualityMsgRef.current = 'Look straight ahead to start';
      } else if (target) {
        qualityMsgRef.current = state.filled.has(bucket)
          ? `${bucketDisplayName(bucket)} already captured — try ${bucketDisplayName(target)}`
          : `Hold still — capturing ${bucketDisplayName(bucket)}`;
      } else {
        qualityMsgRef.current = 'All zones captured — finishing…';
      }
      return;
    }

    // ── Heavy path (~3fps) — only capture if bucket is new ──
    if (isCapturing.current) return;

    if (Date.now() - captureStartedAt.current > MAX_ENROLLMENT_MS) {
      captureEnabled.current = false;
      if (mountedRef.current) {
        setPhase('error');
        Alert.alert(
          'Enrollment Timeout',
          `Only ${bucketStateRef.current.filled.size} of 9 face zones were captured. Please try again and follow the on-screen prompts.`,
        );
      }
      return;
    }

    const state = bucketStateRef.current;
    if (!state.shouldCapture(bucket)) {
      // Telemetry already handled above; just skip heavy work
      return;
    }

    // Run quality gate on the heavy frame
    const faceInput: FaceDetectionInput = {
      bounds: {width: face.bounds?.width ?? 0, height: face.bounds?.height ?? 0},
      yawAngle: yaw,
      pitchAngle: pitch,
      confidence: 0.9,
      sharpness: face.sharpness ?? 0,
    };
    const quality = runEnrollmentQualityGate(faceInput, pixels112);
    if (!quality.passed) {
      qualityMsgRef.current = quality.message ?? 'Hold still — checking quality';
      return;
    }

    isCapturing.current = true;
    try {
      const EXPECTED_BYTES = 112 * 112 * 3;
      if (pixels112.length < EXPECTED_BYTES) {
        isCapturing.current = false;
        return;
      }

      const emb = await runTTAEnsemble(pixels112);
      if (cancelledRef.current || !mountedRef.current) return;

      state.fill(bucket, emb);
      setFilledBuckets(new Set(state.filled));

      qualityMsgRef.current = `✓ ${bucket.replace('_', ' ')} captured`;
      Vibration.vibrate(20);

      const pct = bucketProgress(state.filled);
      if (pct >= 100) {
        captureEnabled.current = false;
        await finalizeEnrollment();
      }
    } catch (err) {
      console.error('[Enrollment] Capture error:', err);
      qualityMsgRef.current = 'Capture failed — hold still and retry';
    } finally {
      isCapturing.current = false;
    }
  }, [finalizeEnrollment]);

  const startEnrollment = () => {
    if (!name.trim()) {
      Alert.alert('Name required', "Please enter the user's full name.");
      return;
    }
    bucketStateRef.current.reset();
    setFilledBuckets(new Set());
    setActiveBucket(null);
    finalizeScheduled.current = false;
    enrollmentSnapshot.current = {name, userId};
    captureEnabled.current = true;
    captureStartedAt.current = Date.now();
    qualityMsgRef.current = 'Move your head to fill all 9 zones';
    qualityScoreRef.current = 0;

    if (uiTickTimerRef.current) clearInterval(uiTickTimerRef.current);
    uiTickTimerRef.current = setInterval(() => {
      if (!mountedRef.current) return;
      setActiveBucket(activeBucketRef.current);
    }, UI_TICK_MS);

    setPhase('capturing');
  };

  useEffect(() => {
    if (phase !== 'capturing') {
      if (uiTickTimerRef.current) {
        clearInterval(uiTickTimerRef.current);
        uiTickTimerRef.current = null;
      }
    }
  }, [phase]);

  const shouldStream = isFocused && phase === 'capturing';
  const {device} = useCamera({
    onFrame: handleFrame,
    enabled: shouldStream,
  });
  const [frameProcessor, setFrameProcessor] = useState<CameraFrameOutput | null>(null);

  if (phase === 'capturing' && !hasPermission) {
    return (
      <SafeAreaView style={s.safe}>
        <Text style={s.permText}>Camera permission required.</Text>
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
        <Text style={s.headerTitle}>Enroll User</Text>
        <View style={{width: 60}} />
      </View>

      {phase === 'idle' && (
        <KeyboardAvoidingView style={{flex: 1}} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <ScrollView contentContainerStyle={s.form} keyboardShouldPersistTaps="handled">
            <Text style={s.formEye}>IDENTITY REGISTRATION</Text>
            <Text style={s.formTitle}>Biometric{'\n'}Enrollment</Text>
            <Text style={s.formSub}>
              9-pose spherical capture. Move your head to fill all zones — only 9 total inferences.
            </Text>

            <Text style={s.fieldLabel}>FULL NAME</Text>
            <TextInput
              style={s.input}
              value={name}
              onChangeText={setName}
              placeholder="e.g. Priya Sharma"
              placeholderTextColor={T.textFaint}
              autoCapitalize="words"
            />

            <Text style={s.fieldLabel}>USER ID <Text style={s.fieldHint}>(optional)</Text></Text>
            <TextInput
              style={s.input}
              value={userId}
              onChangeText={setUserId}
              placeholder="Auto-generated if empty"
              placeholderTextColor={T.textFaint}
              autoCapitalize="none"
            />

            <View style={s.securityNote}>
              <Text style={s.securityNoteText}>
                P-256 ECDSA · {hwLabel} · Face data never leaves the device
              </Text>
            </View>

            <ShimmerButton style={s.primaryBtn} onPress={startEnrollment}>
              <Text style={s.primaryBtnText}>Start Enrollment</Text>
            </ShimmerButton>
          </ScrollView>
        </KeyboardAvoidingView>
      )}

      {phase === 'capturing' && (
        <View style={s.cameraContainer}>
          {device && frameProcessor && (
            <Camera
              style={StyleSheet.absoluteFill}
              device={device}
              isActive={shouldStream}
              outputs={[frameProcessor]}
            />
          )}
          {!frameProcessor && (
            <View style={s.cameraStatusOverlay}>
              <ActivityIndicator size="small" color={T.purple} />
              <Text style={s.cameraStatusText}>Initializing camera pipeline...</Text>
            </View>
          )}
          <View style={s.ovalGuide} />
          <View style={s.feedbackBar}>
            <BucketProgressUI filled={filledBuckets} active={activeBucket} />
            <Text style={s.feedbackMsg}>{qualityMsgRef.current}</Text>
            <Text style={s.feedbackCounter}>
              {filledBuckets.size}/9  ·  {bucketProgress(filledBuckets)}%
            </Text>
          </View>
        </View>
      )}

      {phase === 'processing' && (
        <View style={s.centred}>
          <View style={s.processingCard}>
            <ActivityIndicator size="large" color={T.purple} />
            <Text style={s.processingTitle}>Fusing Spherical Template</Text>
            <View style={s.processingSteps}>
              {[
                `Averaging ${filledBuckets.size} bucket embedding${filledBuckets.size === 1 ? '' : 's'}`,
                'L2-normalising fused vector',
                'Generating P-256 keypair in hardware',
                'Sealing public key + alias',
              ].map((step, i) => (
                <View key={i} style={s.processingStep}>
                  <View style={s.processingStepDot} />
                  <Text style={s.processingStepText}>{step}</Text>
                </View>
              ))}
            </View>
          </View>
        </View>
      )}

      {phase === 'done' && (
        <View style={s.centred}>
          <View style={s.successOrb}>
            <Text style={s.successOrbIcon}>✓</Text>
          </View>
          <Text style={s.successTitle}>Enrolled Successfully</Text>
          <Text style={s.successSub}>{name} · hardware-anchored key</Text>
          <View style={s.successBadge}>
            <View style={s.successBadgeDot} />
            <Text style={s.successBadgeText}>{hwLabel} · Face photo never stored</Text>
          </View>
          <ShimmerButton
            style={s.primaryBtn}
            onPress={() => navigation.reset({index: 0, routes: [{name: 'Home'}]})}>
            <Text style={s.primaryBtnText}>Return Home</Text>
          </ShimmerButton>
        </View>
      )}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: T.bg,
    paddingTop: Platform.OS === 'android' ? (StatusBar.currentHeight ?? 0) : 0,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomColor: T.border,
    borderBottomWidth: 1,
  },
  backBtn: {paddingVertical: 4, minWidth: 60},
  backBtnText: {color: T.purple, fontSize: 16, fontWeight: '600'},
  headerTitle: {color: T.text, fontSize: 17, fontWeight: '700'},
  permText: {color: T.textSub, textAlign: 'center', marginTop: 40, fontSize: 16},
  form: {padding: 20, gap: 4},
  formEye: {
    fontSize: 9,
    fontWeight: '800',
    color: T.purple,
    letterSpacing: 3,
    marginBottom: 6,
    marginTop: 8,
  },
  formTitle: {
    fontSize: 26,
    fontWeight: '900',
    color: T.text,
    lineHeight: 32,
    marginBottom: 6,
    letterSpacing: -0.3,
  },
  formSub: {fontSize: 12, color: T.textSub, lineHeight: 18, marginBottom: 16},
  fieldLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: T.textMuted,
    letterSpacing: 2,
    marginTop: 14,
    marginBottom: 6,
  },
  fieldHint: {color: T.textFaint, fontWeight: '500', letterSpacing: 0},
  input: {
    backgroundColor: T.surfaceHigh,
    borderRadius: 12,
    borderColor: T.border,
    borderWidth: 1,
    color: T.text,
    paddingHorizontal: 16,
    paddingVertical: 14,
    fontSize: 16,
  },
  securityNote: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: T.purpleDeep,
    borderRadius: 8,
    padding: 10,
    marginTop: 16,
    borderColor: T.borderPurple,
    borderWidth: 1,
  },
  securityNoteText: {color: T.textMuted, fontSize: 11, flex: 1},
  primaryBtn: {
    backgroundColor: T.purpleDark,
    borderRadius: 16,
    paddingVertical: 16,
    alignItems: 'center',
    marginTop: 16,
    borderColor: T.borderPurple,
    borderWidth: 1,
    shadowColor: T.purple,
    shadowOpacity: 0.5,
    shadowRadius: 16,
    elevation: 8,
  },
  primaryBtnText: {color: '#fff', fontSize: 17, fontWeight: '700'},
  cameraContainer: {flex: 1, position: 'relative', backgroundColor: '#000'},
  cameraStatusOverlay: {
    position: 'absolute',
    inset: 0,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#000',
  },
  cameraStatusText: {color: T.textSub, fontSize: 13, textAlign: 'center', lineHeight: 20},
  ovalGuide: {
    position: 'absolute',
    top: '10%',
    alignSelf: 'center',
    width: 220,
    height: 280,
    borderRadius: 110,
    borderColor: T.purple,
    borderWidth: 2,
  },
  feedbackBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: T.bg + 'F2',
    padding: 20,
    gap: 12,
    borderTopColor: T.border,
    borderTopWidth: 1,
    alignItems: 'center',
  },
  feedbackMsg: {color: T.textSub, fontSize: 13, textAlign: 'center'},
  feedbackCounter: {color: T.textMuted, fontSize: 12, fontWeight: '600'},
  centred: {flex: 1, justifyContent: 'center', alignItems: 'center', padding: 32},
  processingCard: {
    backgroundColor: T.surfaceHigh,
    borderRadius: 24,
    padding: 32,
    alignItems: 'center',
    gap: 16,
    borderColor: T.border,
    borderWidth: 1,
    width: '100%',
  },
  processingTitle: {color: T.text, fontSize: 17, fontWeight: '700', marginTop: 8},
  processingSteps: {gap: 8, width: '100%'},
  processingStep: {flexDirection: 'row', alignItems: 'center', gap: 10},
  processingStepDot: {width: 6, height: 6, borderRadius: 3, backgroundColor: T.purple},
  processingStepText: {color: T.textSub, fontSize: 13, fontFamily: T.mono},
  successOrb: {
    width: 90,
    height: 90,
    borderRadius: 45,
    backgroundColor: T.greenDeep,
    borderColor: T.borderGreen,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 8,
    shadowColor: T.green,
    shadowOpacity: 0.7,
    shadowRadius: 24,
    elevation: 10,
  },
  successOrbIcon: {fontSize: 38, color: T.green, fontWeight: '900'},
  successTitle: {fontSize: 26, fontWeight: '900', color: T.text, marginTop: 4},
  successSub: {color: T.textSub, fontSize: 14, marginBottom: 8},
  successBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: T.greenDeep,
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderColor: T.borderGreen,
    borderWidth: 1,
    marginBottom: 8,
  },
  successBadgeDot: {width: 6, height: 6, borderRadius: 3, backgroundColor: T.green},
  successBadgeText: {color: T.green, fontSize: 11, fontWeight: '600'},
});

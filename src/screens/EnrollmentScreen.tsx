/**
 * EnrollmentScreen — Single-pose enrollment with TTA ensemble.
 * Hardware-backed P-256 key is generated inside the device's secure element
 * (Secure Enclave on iOS, StrongBox on Android) the first time a user
 * enrolls.
 */
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {View, Text, TextInput, TouchableOpacity, StyleSheet, Alert, SafeAreaView, ActivityIndicator, Platform, StatusBar, KeyboardAvoidingView, ScrollView, Vibration} from 'react-native';
import {Camera, useCameraPermission} from 'react-native-vision-camera';
import {useNavigation, useIsFocused} from '@react-navigation/native';
import {v4 as uuidv4} from 'uuid';

import {useCamera} from '../hooks/useCamera';
import {runEnrollmentQualityGate, type FaceDetectionInput} from '../ai/qualityGate';
import {runTTAEnsemble, getInferenceMode} from '../ai/inference';
import {averageEmbeddings, hashVector} from '../ai/matching';
import {enrollUser} from '../database/db';
import {storeEnrollmentKey, hardwareLabel} from '../security/secureStorage';
import {T} from '../theme';
import {ShimmerButton} from '../components/ShimmerButton';

const POSE_LABEL = 'Look straight ahead';

type Phase = 'idle' | 'capturing' | 'processing' | 'done' | 'error';

export default function EnrollmentScreen() {
  const navigation = useNavigation<any>();
  const isFocused = useIsFocused();
  const {hasPermission, requestPermission} = useCameraPermission();

  const [phase, setPhase] = useState<Phase>('idle');
  const [name, setName] = useState('');
  const [userId, setUserId] = useState('');
  const [qualityMsg, setQualityMsg] = useState('Position your face in the frame');
  const [qualityScore, setQualityScore] = useState(0);
  const [hwLabel, setHwLabel] = useState('Hardware key');

  const enrollmentSnapshot = useRef<{name: string; userId: string} | null>(null);
  const capturedEmbeddings = useRef<Float32Array[]>([]);
  const isCapturing        = useRef(false);
  const captureEnabled     = useRef(false);
  const poseTimeoutRef     = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelledRef       = useRef(false);

  useEffect(() => {
    hardwareLabel().then(setHwLabel).catch(() => setHwLabel('Software key'));
  }, []);

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      if (poseTimeoutRef.current) {
        clearTimeout(poseTimeoutRef.current);
        poseTimeoutRef.current = null;
      }
    };
  }, []);

  const finalizeEnrollment = useCallback(async () => {
    const snap = enrollmentSnapshot.current;
    if (!snap) {
      setPhase('error');
      Alert.alert('Enrollment Failed', 'Lost form snapshot. Please try again.');
      return;
    }
    setPhase('processing');
    try {
      const avgEmbedding = averageEmbeddings(capturedEmbeddings.current);
      const vecHash      = await hashVector(avgEmbedding);
      const uid          = snap.userId.trim() || uuidv4();
      const alias        = `com.zeronetwork.p256.${uid}`;
      const now          = Date.now();

      // 1. Generate the user's P-256 keypair in the device's secure element.
      let hardware: {publicKey: Uint8Array; keyId: number; isHardwareBacked: boolean; label: string};
      try {
        hardware = await storeEnrollmentKey(uid);
      } catch (e: any) {
        throw new Error(
          'Could not provision the hardware-backed P-256 key: ' + (e?.message ?? String(e)),
        );
      }

      // 2. Persist the enrolled user.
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
        `[Enrollment] ${snap.name} enrolled (keyId=${hardware.keyId}, hw=${hardware.isHardwareBacked})`,
      );
      Vibration.vibrate(60);
      setPhase('done');
    } catch (err: any) {
      console.error('[Enrollment] Finalize error:', err);
      setPhase('error');
      Alert.alert('Enrollment Failed', err?.message ?? 'Unknown error');
    }
  }, []);

  const handleFrame = useCallback(async ({pixels112, face}: {pixels112: Uint8Array; face: any}) => {
    if (cancelledRef.current || !captureEnabled.current) return;

    const faceInput: FaceDetectionInput | null = face
      ? {
          bounds: {
            width: face.bounds?.width ?? 0,
            height: face.bounds?.height ?? 0,
          },
          yawAngle: face.yawAngle ?? 0,
          pitchAngle: face.pitchAngle ?? 0,
          confidence: 0.9,
        }
      : null;

    const quality = runEnrollmentQualityGate(faceInput, pixels112, 0);
    setQualityScore(quality.score ?? 0);

    if (!captureEnabled.current || isCapturing.current) return;
    if (!quality.passed) {
      setQualityMsg(quality.message ?? 'Adjust your position');
      return;
    }

    setQualityMsg('✓ Hold still — capturing…');
    isCapturing.current = true;

    try {
      const emb = await runTTAEnsemble(pixels112);
      if (cancelledRef.current) return;
      capturedEmbeddings.current.push(emb);

      setQualityMsg('✓ Captured. Now tilt your head slightly right, then back to center.');
      // Cooldown — cancellable on unmount
      if (poseTimeoutRef.current) clearTimeout(poseTimeoutRef.current);
      poseTimeoutRef.current = setTimeout(() => {
        poseTimeoutRef.current = null;
        if (cancelledRef.current) return;
        // Capture a second embedding from a slightly different pose for stability
        setQualityMsg('Now tilt your head slightly left, then back to center.');
      }, 1500);

      // After 4-5 seconds total, finalize with however many embeddings we have
      if (poseTimeoutRef.current) {
        setTimeout(async () => {
          if (cancelledRef.current) return;
          captureEnabled.current = false;
          await finalizeEnrollment();
        }, 4000);
      }
    } catch (err) {
      console.error('[Enrollment] Capture error:', err);
      setQualityMsg('Capture failed — hold still and retry');
    } finally {
      isCapturing.current = false;
    }
  }, [finalizeEnrollment]);

  const startEnrollment = () => {
    if (!name.trim()) { Alert.alert('Name required', "Please enter the user's full name."); return; }
    capturedEmbeddings.current = [];
    setQualityMsg(POSE_LABEL);
    enrollmentSnapshot.current = {name, userId};
    captureEnabled.current = true;
    setPhase('capturing');
  };

  const shouldStream = isFocused && phase === 'capturing';
  const {device, hasPermission: granted, frameOutput: frameProcessor} = useCamera({
    onFrame: handleFrame,
    enabled: shouldStream,
  });

  const inferenceMode = getInferenceMode();

  if (!granted && !hasPermission) {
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
      <View style={s.header}>
        <TouchableOpacity style={s.backBtn} onPress={() => navigation.goBack()}>
          <Text style={s.backBtnText}>← Back</Text>
        </TouchableOpacity>
        <Text style={s.headerTitle}>Enroll User</Text>
        <View style={{width: 60}} />
      </View>

      {inferenceMode === 'demo' && (
        <View style={s.demoBanner}>
          <Text style={s.demoBannerText}>
            DEMO MODE · Synthetic embedding (drop in real EdgeFace-XS .tflite to enable real recognition)
          </Text>
        </View>
      )}

      {phase === 'idle' && (
        <KeyboardAvoidingView style={{flex: 1}} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <ScrollView contentContainerStyle={s.form} keyboardShouldPersistTaps="handled">
            <Text style={s.formEye}>IDENTITY REGISTRATION</Text>
            <Text style={s.formTitle}>Biometric{'\n'}Enrollment</Text>
            <Text style={s.formSub}>
              Two short captures (front + slight tilt) for maximum recognition accuracy.
            </Text>

            <Text style={s.fieldLabel}>FULL NAME</Text>
            <TextInput style={s.input} value={name} onChangeText={setName}
              placeholder="e.g. Priya Sharma" placeholderTextColor={T.textFaint}
              autoCapitalize="words" />

            <Text style={s.fieldLabel}>USER ID <Text style={s.fieldHint}>(optional)</Text></Text>
            <TextInput style={s.input} value={userId} onChangeText={setUserId}
              placeholder="Auto-generated if empty" placeholderTextColor={T.textFaint}
              autoCapitalize="none" />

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

      {phase === 'capturing' && device && (
        <View style={s.cameraContainer}>
          <Camera
            style={StyleSheet.absoluteFill}
            device={device}
            isActive={shouldStream}
            outputs={[frameProcessor]}
          />
          <View style={s.ovalGuide} />
          <View style={s.feedbackBar}>
            <View style={s.feedbackHeader}>
              <Text style={s.feedbackPose}>{POSE_LABEL}</Text>
              <Text style={s.feedbackCounter}>1/2</Text>
            </View>
            <Text style={s.feedbackMsg}>{qualityMsg}</Text>
            <View style={s.progressTrack}>
              <View style={[s.progressFill, {width: `${qualityScore}%`}]} />
            </View>
            <Text style={s.progressLabel}>Quality Score: {qualityScore.toFixed(0)}%</Text>
          </View>
        </View>
      )}

      {phase === 'processing' && (
        <View style={s.centred}>
          <View style={s.processingCard}>
            <ActivityIndicator size="large" color={T.purple} />
            <Text style={s.processingTitle}>Generating Embedding</Text>
            <View style={s.processingSteps}>
              {['Averaging TTA embeddings', 'Generating P-256 keypair in hardware', 'Sealing public key + alias'].map((step, i) => (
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
          <ShimmerButton style={s.primaryBtn} onPress={() => navigation.reset({index: 0, routes: [{name: 'Home'}]})}>
            <Text style={s.primaryBtnText}>Return Home</Text>
          </ShimmerButton>
        </View>
      )}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  safe:        {flex: 1, backgroundColor: T.bg, paddingTop: Platform.OS === 'android' ? (StatusBar.currentHeight ?? 0) : 0},
  header:      {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 14, borderBottomColor: T.border, borderBottomWidth: 1},
  backBtn:     {paddingVertical: 4, minWidth: 60},
  backBtnText: {color: T.purple, fontSize: 16, fontWeight: '600'},
  headerTitle: {color: T.text, fontSize: 17, fontWeight: '700'},
  permText:    {color: T.textSub, textAlign: 'center', marginTop: 40, fontSize: 16},
  form:        {padding: 20, gap: 4},
  formEye:     {fontSize: 9, fontWeight: '800', color: T.purple, letterSpacing: 3, marginBottom: 6, marginTop: 8},
  formTitle:   {fontSize: 26, fontWeight: '900', color: T.text, lineHeight: 32, marginBottom: 6, letterSpacing: -0.3},
  formSub:     {fontSize: 12, color: T.textSub, lineHeight: 18, marginBottom: 16},
  fieldLabel:  {fontSize: 10, fontWeight: '800', color: T.textMuted, letterSpacing: 2, marginTop: 14, marginBottom: 6},
  fieldHint:   {color: T.textFaint, fontWeight: '500', letterSpacing: 0},
  input:       {backgroundColor: T.surfaceHigh, borderRadius: 12, borderColor: T.border, borderWidth: 1, color: T.text, paddingHorizontal: 16, paddingVertical: 14, fontSize: 16},
  securityNote:{flexDirection: 'row', alignItems: 'center', backgroundColor: T.purpleDeep, borderRadius: 8, padding: 10, marginTop: 16, borderColor: T.borderPurple, borderWidth: 1},
  securityNoteText: {color: T.textMuted, fontSize: 11, flex: 1},
  primaryBtn:  {backgroundColor: T.purpleDark, borderRadius: 16, paddingVertical: 16, alignItems: 'center', marginTop: 16, borderColor: T.borderPurple, borderWidth: 1, shadowColor: T.purple, shadowOpacity: 0.5, shadowRadius: 16, elevation: 8},
  primaryBtnText: {color: '#fff', fontSize: 17, fontWeight: '700'},
  cameraContainer: {flex: 1, position: 'relative', backgroundColor: '#000'},
  ovalGuide:       {position: 'absolute', top: '10%', alignSelf: 'center', width: 220, height: 280, borderRadius: 110, borderColor: T.purple, borderWidth: 2},
  feedbackBar:     {position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: T.bg + 'F2', padding: 20, gap: 8, borderTopColor: T.border, borderTopWidth: 1},
  feedbackHeader:  {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center'},
  feedbackPose:    {color: T.text, fontSize: 16, fontWeight: '700'},
  feedbackCounter: {color: T.textMuted, fontSize: 12, fontWeight: '600'},
  feedbackMsg:     {color: T.textSub, fontSize: 13},
  progressTrack:   {width: '100%', height: 4, backgroundColor: T.surfaceHigh, borderRadius: 2},
  progressFill:    {height: 4, backgroundColor: T.purple, borderRadius: 2},
  progressLabel:   {color: T.textMuted, fontSize: 11},
  centred:       {flex: 1, justifyContent: 'center', alignItems: 'center', padding: 32},
  processingCard:{backgroundColor: T.surfaceHigh, borderRadius: 24, padding: 32, alignItems: 'center', gap: 16, borderColor: T.border, borderWidth: 1, width: '100%'},
  processingTitle:{color: T.text, fontSize: 17, fontWeight: '700', marginTop: 8},
  processingSteps:{gap: 8, width: '100%'},
  processingStep: {flexDirection: 'row', alignItems: 'center', gap: 10},
  processingStepDot: {width: 6, height: 6, borderRadius: 3, backgroundColor: T.purple},
  processingStepText:{color: T.textSub, fontSize: 13, fontFamily: T.mono},
  successOrb:      {width: 90, height: 90, borderRadius: 45, backgroundColor: T.greenDeep, borderColor: T.borderGreen, borderWidth: 1, justifyContent: 'center', alignItems: 'center', marginBottom: 8, shadowColor: T.green, shadowOpacity: 0.7, shadowRadius: 24, elevation: 10},
  successOrbIcon:  {fontSize: 38, color: T.green, fontWeight: '900'},
  successTitle:    {fontSize: 26, fontWeight: '900', color: T.text, marginTop: 4},
  successSub:      {color: T.textSub, fontSize: 14, marginBottom: 8},
  successBadge:    {flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: T.greenDeep, borderRadius: 20, paddingHorizontal: 16, paddingVertical: 8, borderColor: T.borderGreen, borderWidth: 1, marginBottom: 8},
  successBadgeDot: {width: 6, height: 6, borderRadius: 3, backgroundColor: T.green},
  successBadgeText:{color: T.green, fontSize: 11, fontWeight: '600'},
  demoBanner:    {backgroundColor: T.amberDeep, paddingVertical: 6, paddingHorizontal: 16, borderBottomColor: T.border, borderBottomWidth: 1, alignItems: 'center'},
  demoBannerText:{color: T.amber, fontSize: 10, fontWeight: '700', letterSpacing: 0.5, textAlign: 'center'},
});

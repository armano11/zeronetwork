/**
 * EnrollmentScreen — Multi-angle (3-pose) enrollment. Premium redesign.
 */
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {View, Text, TextInput, TouchableOpacity, StyleSheet, Alert, SafeAreaView, ActivityIndicator, Animated, Platform, StatusBar} from 'react-native';
import {Camera as RNCamera} from 'react-native-vision-camera';
const Camera = RNCamera as any;
import {useNavigation} from '@react-navigation/native';

const uuidv4 = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const r = Math.random() * 16 | 0;
  const v = c === 'x' ? r : (r & 0x3 | 0x8);
  return v.toString(16);
});

const AnimatedTouch = Animated.createAnimatedComponent(TouchableOpacity);

import {useCamera} from '../hooks/useCamera';
import {runQualityGate, type FaceDetectionInput} from '../ai/qualityGate';
import {runTTAEnsemble} from '../ai/inference';
import {averageEmbeddings, hashVector} from '../ai/matching';
import {enrollUser} from '../database/db';
import {storeEnrollmentKey, keystoreAlias} from '../security/secureStorage';
import {encryptVector, generateBlurredThumbnail} from '../security/vectorEncryption';
import {areModelsReady} from '../ai/models';
import {T} from '../theme';

const POSE_STEPS = [
  {label: 'Look straight ahead', hint: 'Front view',  symbol: '◎'},
  {label: 'Turn slightly LEFT',  hint: 'Left profile', symbol: '◁'},
  {label: 'Turn slightly RIGHT', hint: 'Right profile',symbol: '▷'},
];

type Phase = 'idle' | 'capturing' | 'processing' | 'done' | 'error';

export default function EnrollmentScreen() {
  const navigation = useNavigation<any>();
  const [phase, setPhase]           = useState<Phase>('idle');
  const [name, setName]             = useState('');
  const [userId, setUserId]         = useState('');
  const [poseIndex, setPoseIndex]   = useState(0);
  const [qualityMsg, setQualityMsg] = useState('Position your face in the frame');
  const [qualityScore, setQualityScore] = useState(0);
  const [capturedCount, setCapturedCount] = useState(0);

  const capturedEmbeddings = useRef<Float32Array[]>([]);
  const capturedPixels     = useRef<Uint8Array | null>(null);
  const isCapturing        = useRef(false);
  const captureEnabled     = useRef(false);
  const currentPose        = useRef(0);
  const borderShimmer      = useRef(new Animated.Value(0)).current;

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

  const handleFrame = useCallback(async ({pixels112, face}: {pixels112: Uint8Array; face: any}) => {
    if (!captureEnabled.current || isCapturing.current) return;

    const faceInput: FaceDetectionInput | null = face
      ? {bounds: {width: face.bounds?.width ?? 0, height: face.bounds?.height ?? 0},
         yawAngle: face.yawAngle ?? 0, pitchAngle: face.pitchAngle ?? 0,
         confidence: face.leftEyeOpenProbability !== undefined ? 0.95 : 0.5}
      : null;

    const quality = runQualityGate(faceInput, pixels112);
    setQualityScore(quality.score ?? 0);
    if (!quality.passed) { setQualityMsg(quality.message ?? 'Adjust your position'); return; }

    setQualityMsg('✓ Hold still — capturing…');
    isCapturing.current = true;

    try {
      const emb = await runTTAEnsemble(pixels112);
      capturedEmbeddings.current.push(emb);
      if (!capturedPixels.current) capturedPixels.current = new Uint8Array(pixels112);
      const count = capturedEmbeddings.current.length;
      setCapturedCount(count);

      if (count < POSE_STEPS.length) {
        currentPose.current = count;
        setPoseIndex(count);
        setQualityMsg(POSE_STEPS[count].label);
        setQualityScore(0);
        await new Promise(r => setTimeout(r, 800));
      } else {
        captureEnabled.current = false;
        await finalizeEnrollment();
      }
    } catch (err) {
      console.error('[Enrollment] Capture error:', err);
    } finally { isCapturing.current = false; }
  }, []);

  const finalizeEnrollment = async () => {
    setPhase('processing');
    try {
      const avgEmbedding = averageEmbeddings(capturedEmbeddings.current);
      const vecHash      = await hashVector(avgEmbedding);
      const uid          = userId.trim() || uuidv4();
      const alias        = keystoreAlias(uid);
      const now          = Date.now();

      await storeEnrollmentKey(uid, now);
      const encryptedVec = await encryptVector(avgEmbedding, uid, alias);
      const thumbnail    = capturedPixels.current
        ? generateBlurredThumbnail(capturedPixels.current) : undefined;

      await enrollUser({
        id: uuidv4(), user_id: uid, name: name.trim(),
        vector: avgEmbedding, vector_hash: vecHash,
        enrolled_at: now, keystore_alias: alias, thumbnail_b64: thumbnail,
      });

      console.log(`[Enrollment] ✓ ${name} enrolled with 3-angle TTA average`);
      setPhase('done');
    } catch (err: any) {
      console.error('[Enrollment] Finalize error:', err);
      setPhase('error');
      Alert.alert('Enrollment Failed', err?.message ?? 'Unknown error');
    }
  };

  const startEnrollment = () => {
    if (!name.trim()) { Alert.alert('Name required', "Please enter the user's full name."); return; }
    if (!areModelsReady()) { Alert.alert('Models loading', 'AI models are still loading. Please wait.'); return; }
    capturedEmbeddings.current = [];
    capturedPixels.current     = null;
    currentPose.current        = 0;
    setCapturedCount(0);
    setPoseIndex(0);
    setQualityMsg(POSE_STEPS[0].label);
    captureEnabled.current = true;
    setPhase('capturing');
  };

  const {device, hasPermission, frameOutput} = useCamera({
    onFrame: handleFrame,
    enabled: phase === 'capturing',
  });

  if (!hasPermission) {
    return (
      <SafeAreaView style={s.safe}>
        <Text style={s.permText}>Camera permission required.</Text>
        <TouchableOpacity style={s.primaryBtn} onPress={() => Camera.requestCameraPermission()}>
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

      {/* IDLE — Form */}
      {phase === 'idle' && (
        <View style={s.form}>
          <Text style={s.formEye}>IDENTITY REGISTRATION</Text>
          <Text style={s.formTitle}>3-Angle Biometric{'\n'}Enrollment</Text>
          <Text style={s.formSub}>Three poses captured for maximum recognition accuracy</Text>

          <Text style={s.fieldLabel}>FULL NAME</Text>
          <TextInput style={s.input} value={name} onChangeText={setName}
            placeholder="e.g. Priya Sharma" placeholderTextColor={T.textFaint}
            autoCapitalize="words" />

          <Text style={s.fieldLabel}>USER ID <Text style={s.fieldHint}>(optional)</Text></Text>
          <TextInput style={s.input} value={userId} onChangeText={setUserId}
            placeholder="Auto-generated if empty" placeholderTextColor={T.textFaint}
            autoCapitalize="none" />

          {/* Pose steps preview */}
          <View style={s.stepsRow}>
            {POSE_STEPS.map((step, i) => (
              <View key={i} style={s.stepPreview}>
                <Text style={s.stepPreviewSymbol}>{step.symbol}</Text>
                <Text style={s.stepPreviewHint}>{step.hint}</Text>
              </View>
            ))}
          </View>

          <View style={s.securityNote}>
            <Text style={s.securityNoteText}>
              AES-256-GCM encrypted · Hardware P-256 key · Never stored as photo
            </Text>
          </View>

          <AnimatedTouch style={[s.primaryBtn, {borderColor: buttonBorderColor}]} onPress={startEnrollment}>
            <Text style={s.primaryBtnText}>Start 3-Angle Enrollment</Text>
          </AnimatedTouch>
        </View>
      )}

      {/* CAPTURING — Camera */}
      {phase === 'capturing' && device && (
        <View style={s.cameraContainer}>
          <Camera style={StyleSheet.absoluteFill} device={device} isActive
            outputs={[frameOutput]} />

          {/* Oval guide */}
          <View style={s.ovalGuide} />

          {/* Connected horizontal timeline (Linear-style stepper) */}
          <View style={s.timelineRow}>
            {POSE_STEPS.map((step, i) => (
              <React.Fragment key={i}>
                <View style={[
                  s.timelineDot,
                  i < capturedCount && {backgroundColor: T.green, borderColor: T.green},
                  i === poseIndex   && {backgroundColor: T.purple, borderColor: T.purple, transform: [{scale: 1.1}]},
                ]}>
                  <Text style={[s.timelineDotText, (i < capturedCount || i === poseIndex) && {color: '#fff'}]}>{i + 1}</Text>
                </View>
                {i < POSE_STEPS.length - 1 && (
                  <View style={[
                    s.timelineLine,
                    i < capturedCount && {backgroundColor: T.green},
                  ]} />
                )}
              </React.Fragment>
            ))}
          </View>

          {/* Feedback bar */}
          <View style={s.feedbackBar}>
            <View style={s.feedbackHeader}>
              <Text style={s.feedbackPose}>{POSE_STEPS[poseIndex].label}</Text>
              <Text style={s.feedbackCounter}>{capturedCount + 1}/{POSE_STEPS.length}</Text>
            </View>
            <Text style={s.feedbackMsg}>{qualityMsg}</Text>
            <View style={s.progressTrack}>
              <View style={[s.progressFill, {width: `${qualityScore}%`}]} />
            </View>
            <Text style={s.progressLabel}>Quality Score: {qualityScore.toFixed(0)}%</Text>
          </View>
        </View>
      )}

      {/* PROCESSING */}
      {phase === 'processing' && (
        <View style={s.centred}>
          <View style={s.processingCard}>
            <ActivityIndicator size="large" color={T.purple} />
            <Text style={s.processingTitle}>Generating Embedding</Text>
            <View style={s.processingSteps}>
              {['Averaging 3-angle TTA embeddings', 'AES-256-GCM vector encryption', 'P-256 hardware key generation'].map((step, i) => (
                <View key={i} style={s.processingStep}>
                  <View style={s.processingStepDot} />
                  <Text style={s.processingStepText}>{step}</Text>
                </View>
              ))}
            </View>
          </View>
        </View>
      )}

      {/* DONE */}
      {phase === 'done' && (
        <View style={s.centred}>
          <View style={s.successOrb}>
            <Text style={s.successOrbIcon}>✓</Text>
          </View>
          <Text style={s.successTitle}>Enrolled Successfully</Text>
          <Text style={s.successSub}>{name} · 3 angles captured</Text>
          <View style={s.successBadge}>
            <View style={s.successBadgeDot} />
            <Text style={s.successBadgeText}>Hardware-encrypted · Never stored as photo</Text>
          </View>
          <AnimatedTouch style={[s.primaryBtn, {borderColor: buttonBorderColor}]} onPress={() => navigation.navigate('Home')}>
            <Text style={s.primaryBtnText}>Return Home</Text>
          </AnimatedTouch>
        </View>
      )}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  safe:        {flex: 1, backgroundColor: T.bg, paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight : 0},
  header:      {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 14, borderBottomColor: T.border, borderBottomWidth: 1},
  backBtn:     {paddingVertical: 4},
  backBtnText: {color: T.purple, fontSize: 16, fontWeight: '600'},
  headerTitle: {color: T.text, fontSize: 17, fontWeight: '700'},
  permText:    {color: T.textSub, textAlign: 'center', marginTop: 40, fontSize: 16},

  // Form
  form:        {padding: T.px, gap: 4},
  formEye:     {fontSize: 9, fontWeight: '800', color: T.purple, letterSpacing: 3, marginBottom: 6, marginTop: 8},
  formTitle:   {fontSize: 26, fontWeight: '900', color: T.text, lineHeight: 32, marginBottom: 6, letterSpacing: -0.3},
  formSub:     {fontSize: 12, color: T.textSub, lineHeight: 18, marginBottom: 16},
  fieldLabel:  {fontSize: 10, fontWeight: '800', color: T.textMuted, letterSpacing: 2, marginTop: 14, marginBottom: 6},
  fieldHint:   {color: T.textFaint, fontWeight: '500', letterSpacing: 0},
  input:       {backgroundColor: T.surfaceHigh, borderRadius: T.r12, borderColor: T.border, borderWidth: 1, color: T.text, paddingHorizontal: 16, paddingVertical: 14, fontSize: 16},
  stepsRow:    {flexDirection: 'row', gap: 8, marginTop: 18},
  stepPreview: {flex: 1, backgroundColor: T.surfaceHigh, borderRadius: T.r12, padding: 12, alignItems: 'center', gap: 4, borderColor: T.border, borderWidth: 1},
  stepPreviewSymbol: {fontSize: 22, color: T.purpleLight},
  stepPreviewHint:   {color: T.textMuted, fontSize: 10, fontWeight: '600'},
  securityNote:{flexDirection: 'row', alignItems: 'center', backgroundColor: T.purpleDeep, borderRadius: T.r8, padding: 10, marginTop: 6, borderColor: T.borderPurple, borderWidth: 1},
  securityNoteText: {color: T.textMuted, fontSize: 11, flex: 1},
  primaryBtn:  {backgroundColor: T.purpleDark, borderRadius: T.r16, paddingVertical: 16, alignItems: 'center', marginTop: 16, borderColor: T.borderPurple, borderWidth: 1, shadowColor: T.purple, shadowOpacity: 0.5, shadowRadius: 16, elevation: 8},
  primaryBtnText: {color: '#fff', fontSize: 17, fontWeight: '700'},

  // Camera
  cameraContainer: {flex: 1, position: 'relative', backgroundColor: '#000'},
  ovalGuide:       {position: 'absolute', top: '10%', alignSelf: 'center', width: 220, height: 280, borderRadius: 110, borderColor: T.purple, borderWidth: 2},
  timelineRow:     {position: 'absolute', top: '7%', flexDirection: 'row', alignSelf: 'center', alignItems: 'center', justifyContent: 'center', backgroundColor: T.surfaceHigh, paddingHorizontal: 16, paddingVertical: 10, borderRadius: T.r20, borderColor: T.border, borderWidth: 1},
  timelineDot:     {width: 24, height: 24, borderRadius: 12, backgroundColor: T.surface, borderColor: T.border, borderWidth: 1, justifyContent: 'center', alignItems: 'center'},
  timelineDotText: {color: T.textSub, fontSize: 11, fontWeight: '800', fontFamily: T.mono},
  timelineLine:    {width: 32, height: 2, backgroundColor: T.border, marginHorizontal: 4},
  feedbackBar:     {position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: T.bg + 'F2', padding: 20, gap: 8, borderTopColor: T.border, borderTopWidth: 1},
  feedbackHeader:  {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center'},
  feedbackPose:    {color: T.text, fontSize: 16, fontWeight: '700'},
  feedbackCounter: {color: T.textMuted, fontSize: 12, fontWeight: '600'},
  feedbackMsg:     {color: T.textSub, fontSize: 13},
  progressTrack:   {width: '100%', height: 4, backgroundColor: T.surfaceHigh, borderRadius: 2},
  progressFill:    {height: 4, backgroundColor: T.purple, borderRadius: 2},
  progressLabel:   {color: T.textMuted, fontSize: 11},

  // Processing
  centred:       {flex: 1, justifyContent: 'center', alignItems: 'center', padding: 32},
  processingCard:{backgroundColor: T.surfaceHigh, borderRadius: T.r24, padding: 32, alignItems: 'center', gap: 16, borderColor: T.border, borderWidth: 1, width: '100%'},
  processingTitle:{color: T.text, fontSize: 17, fontWeight: '700', marginTop: 8},
  processingSteps:{gap: 8, width: '100%'},
  processingStep: {flexDirection: 'row', alignItems: 'center', gap: 10},
  processingStepDot: {width: 6, height: 6, borderRadius: 3, backgroundColor: T.purple},
  processingStepText:{color: T.textSub, fontSize: 13, fontFamily: T.mono},

  // Done
  successOrb:      {width: 90, height: 90, borderRadius: 45, backgroundColor: T.greenDeep, borderColor: T.borderGreen, borderWidth: 1, justifyContent: 'center', alignItems: 'center', marginBottom: 8, shadowColor: T.green, shadowOpacity: 0.7, shadowRadius: 24, elevation: 10},
  successOrbIcon:  {fontSize: 38, color: T.green, fontWeight: '900'},
  successTitle:    {fontSize: 26, fontWeight: '900', color: T.text, marginTop: 4},
  successSub:      {color: T.textSub, fontSize: 14, marginBottom: 8},
  successBadge:    {flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: T.greenDeep, borderRadius: T.r20, paddingHorizontal: 16, paddingVertical: 8, borderColor: T.borderGreen, borderWidth: 1, marginBottom: 8},
  successBadgeDot: {width: 6, height: 6, borderRadius: 3, backgroundColor: T.green},
  successBadgeText:{color: T.green, fontSize: 11, fontWeight: '600'},
});

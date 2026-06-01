/**
 * VaultScreen — Secure local notes vault gated by offline biometric face liveness matching.
 * Redesigned with premium cinematic Dark Glass design.
 */

import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  SafeAreaView,
  ScrollView,
  Alert,
  ActivityIndicator,
  Animated,
  Platform,
  StatusBar,
} from 'react-native';
import {Camera as RNCamera} from 'react-native-vision-camera';
const Camera = RNCamera as any;
import {useNavigation} from '@react-navigation/native';

const uuidv4 = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const r = Math.random() * 16 | 0;
  const v = c === 'x' ? r : (r & 0x3 | 0x8);
  return v.toString(16);
});

import {T} from '../theme';
import {useCamera} from '../hooks/useCamera';
import {runQualityGate, type FaceDetectionInput} from '../ai/qualityGate';
import {runTTAEnsemble} from '../ai/inference';
import {cosineSimilarity} from '../ai/matching';
import {getActiveSession, clearSession} from '../security/sessionToken';
import {
  getAllNotesList,
  getEncryptedNote,
  insertEncryptedNote,
  deleteNote,
  emergencyPanicPurgeAll,
  getAllEnrolledUsers,
  type EnrolledUser,
} from '../database/db';
import {encryptNoteText, decryptNoteText} from '../security/notesEncryption';

const AnimatedTouch = Animated.createAnimatedComponent(TouchableOpacity);

export default function VaultScreen() {
  const navigation = useNavigation<any>();
  const session = getActiveSession();

  const [notes, setNotes] = useState<{id: string; title: string; created_at: number}[]>([]);
  const [activeNote, setActiveNote] = useState<{id: string; title: string; content: string} | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);

  // Note creation form state
  const [isCreating, setIsCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  // Camera feedback state
  const [qualityMsg, setQualityMsg] = useState('Position your face in the oval frame');
  const [qualityScore, setQualityScore] = useState(0);

  const isMatching = useRef(false);
  const matchedUserVector = useRef<Float32Array | null>(null);
  const borderShimmer = useRef(new Animated.Value(0)).current;

  // Load notes list and current user vector
  const reloadData = useCallback(async () => {
    if (!session) return;
    const list = await getAllNotesList();
    setNotes(list);

    // Cache the active session user's biometric vector
    const users = await getAllEnrolledUsers();
    const currentUser = users.find((u: EnrolledUser) => u.user_id === session.userId);
    if (currentUser) {
      matchedUserVector.current = currentUser.vector;
    }
  }, [session]);

  useEffect(() => {
    reloadData();
  }, [reloadData]);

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

  // Handle camera frame verification
  const handleFrame = useCallback(async ({pixels112, face}: {pixels112: Uint8Array; face: any}) => {
    if (!isVerifying || isMatching.current || !matchedUserVector.current || !session) return;

    const faceInput: FaceDetectionInput | null = face
      ? {
          bounds: {width: face.bounds?.width ?? 0, height: face.bounds?.height ?? 0},
          yawAngle: face.yawAngle ?? 0,
          pitchAngle: face.pitchAngle ?? 0,
          confidence: face.leftEyeOpenProbability !== undefined ? 0.95 : 0.5,
        }
      : null;

    const quality = runQualityGate(faceInput, pixels112);
    setQualityScore(quality.score ?? 0);
    if (!quality.passed) {
      setQualityMsg(quality.message ?? 'Align face with frame');
      return;
    }

    setQualityMsg('✓ Face detected. Computing secure embedding…');
    isMatching.current = true;

    try {
      // Compute face embedding from current frame
      const queryEmb = await runTTAEnsemble(pixels112);
      const score = cosineSimilarity(queryEmb, matchedUserVector.current);

      if (score >= 0.65) {
        setQualityMsg('✓ Identity Authenticated!');
        setIsVerifying(false);

        // Fetch and decrypt note content
        if (selectedNoteId) {
          const noteData = await getEncryptedNote(selectedNoteId);
          if (noteData) {
            const plainTxt = await decryptNoteText(noteData.encrypted_txt, noteData.iv, session.userId);
            setActiveNote({
              id: noteData.id,
              title: noteData.title,
              content: plainTxt,
            });
          }
        }
      } else {
        setQualityMsg('⚠ Biometric mismatch. Try again.');
        await new Promise(r => setTimeout(r, 1000));
      }
    } catch (err) {
      console.error('[Vault] Verification error:', err);
      setQualityMsg('Error processing. Retrying…');
    } finally {
      isMatching.current = false;
    }
  }, [isVerifying, selectedNoteId, session]);

  const {device, hasPermission, frameOutput} = useCamera({
    onFrame: handleFrame,
    enabled: isVerifying,
  });

  // Start face authentication for a specific note
  const startDecryption = (noteId: string) => {
    if (!matchedUserVector.current) {
      Alert.alert('No enrolled biometrics', 'Could not locate active session user credentials.');
      return;
    }
    setSelectedNoteId(noteId);
    setQualityMsg('Position your face in the oval frame');
    setQualityScore(0);
    setIsVerifying(true);
  };

  // Create new encrypted note
  const handleSaveNote = async () => {
    if (!newTitle.trim() || !newContent.trim()) {
      Alert.alert('Missing Fields', 'Please enter a title and vault content.');
      return;
    }
    if (!session) return;

    setIsSaving(true);
    try {
      const {encryptedTxt, iv, tag} = await encryptNoteText(newContent, session.userId);
      const noteId = uuidv4();

      await insertEncryptedNote({
        id: noteId,
        title: newTitle.trim(),
        encrypted_txt: encryptedTxt,
        iv,
        tag,
        created_at: Date.now(),
      });

      setNewTitle('');
      setNewContent('');
      setIsCreating(false);
      await reloadData();
    } catch (err: any) {
      console.error('[Vault] Encryption failed:', err);
      Alert.alert('Encryption Error', err?.message ?? 'Failed to encrypt note.');
    } finally {
      setIsSaving(false);
    }
  };

  // Delete note
  const handleDeleteNote = async (id: string) => {
    Alert.alert('Delete Vault Note', 'Are you sure you want to permanently erase this secure note?', [
      {text: 'Cancel', style: 'cancel'},
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          await deleteNote(id);
          setActiveNote(null);
          await reloadData();
        },
      },
    ]);
  };

  // Panic Wipe Trigger
  const handlePanicWipe = () => {
    Alert.alert(
      '💣 EMERGENCY PANIC PROTOCOL',
      'This will instantly destroy all AES keys in hardware storage and wipe all enrolled users, database records, and logs completely. This action CANNOT BE UNDONE.',
      [
        {text: 'Cancel', style: 'cancel'},
        {
          text: 'PERFORM PANIC WIPE',
          style: 'destructive',
          onPress: async () => {
            await emergencyPanicPurgeAll();
            clearSession();
            Alert.alert('System Wiped', 'All private keys, local databases, and credentials have been permanently deleted.', [
              {text: 'OK', onPress: () => navigation.navigate('Home')},
            ]);
          },
        },
      ]
    );
  };

  if (!session) {
    return (
      <SafeAreaView style={s.safe}>
        <View style={s.centred}>
          <Text style={s.errorTitle}>Vault Locked</Text>
          <Text style={s.errorSub}>Please authenticate on the home screen to access the Dark Vault.</Text>
          <TouchableOpacity style={s.backBtn} onPress={() => navigation.goBack()}>
            <Text style={s.backBtnText}>Return Home</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={s.safe}>
      <StatusBar barStyle="light-content" backgroundColor={T.bg} />

      {/* Header */}
      <View style={s.header}>
        <TouchableOpacity style={s.backBtn} onPress={() => navigation.goBack()}>
          <Text style={s.backBtnText}>← Back</Text>
        </TouchableOpacity>
        <Text style={s.headerTitle}>Biometric Vault</Text>
        <TouchableOpacity style={s.panicBtn} onPress={handlePanicWipe}>
          <Text style={s.panicBtnText}>💣 PANIC</Text>
        </TouchableOpacity>
      </View>

      <ScrollView style={s.scroll} showsVerticalScrollIndicator={false} contentContainerStyle={{paddingBottom: 40}}>
        {/* Info card */}
        <View style={s.infoCard}>
          <Text style={s.infoEye}>HARDWARE-ENCRYPTED LOCKER</Text>
          <Text style={s.infoTitle}>Secure Vault Secrets</Text>
          <Text style={s.infoSub}>
            Private keys derived in real-time from P-256 hardware secure vaults. Content is decrypted in-memory only and never written raw to disk.
          </Text>
          <TouchableOpacity style={s.createBtn} onPress={() => setIsCreating(true)}>
            <Text style={s.createBtnText}>＋  Create Secure Note</Text>
          </TouchableOpacity>
        </View>

        {/* Notes list */}
        <Text style={s.sectionLabel}>SECURE TEXT ENTRIES</Text>
        {notes.length === 0 ? (
          <View style={s.emptyState}>
            <Text style={s.emptyIcon}>⬡</Text>
            <Text style={s.emptyText}>Vault is currently empty</Text>
            <Text style={s.emptyHint}>Tap "Create Secure Note" to lock your first note.</Text>
          </View>
        ) : (
          notes.map(note => {
            const isUnlocked = activeNote?.id === note.id;
            return (
              <View key={note.id} style={[s.noteCard, isUnlocked && s.noteCardUnlocked]}>
                <View style={s.noteHeader}>
                  <Text style={s.noteTitle}>{note.title}</Text>
                  <Text style={s.noteMeta}>
                    {new Date(note.created_at).toLocaleTimeString('en-US', {hour: '2-digit', minute: '2-digit'})}
                  </Text>
                </View>

                {isUnlocked && activeNote ? (
                  <View style={s.decryptedContentBox}>
                    <Text style={s.decryptedText}>{activeNote.content}</Text>
                    <View style={s.decryptedFooter}>
                      <TouchableOpacity style={s.lockBtn} onPress={() => setActiveNote(null)}>
                        <Text style={s.lockBtnText}>🔒 Re-lock Note</Text>
                      </TouchableOpacity>
                      <TouchableOpacity style={s.deleteBtn} onPress={() => handleDeleteNote(note.id)}>
                        <Text style={s.deleteBtnText}>Erase</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                ) : (
                  <TouchableOpacity style={s.unlockBtn} onPress={() => startDecryption(note.id)}>
                    <Text style={s.unlockBtnText}>👁 Decrypt with Face Scan</Text>
                  </TouchableOpacity>
                )}
              </View>
            );
          })
        )}
      </ScrollView>

      {/* CREATE NOTE MODAL OVERLAY */}
      {isCreating && (
        <View style={[StyleSheet.absoluteFill, s.modalOverlay]}>
          <View style={s.modalCard}>
            <Text style={s.modalLabel}>NEW SECURE NOTE</Text>
            <Text style={s.modalTitle}>Encrypt Secret Payload</Text>

            <TextInput
              style={s.input}
              placeholder="Title (e.g. Master seed phrase)"
              placeholderTextColor={T.textFaint}
              value={newTitle}
              onChangeText={setNewTitle}
            />

            <TextInput
              style={[s.input, s.textArea]}
              placeholder="Secure note contents..."
              placeholderTextColor={T.textFaint}
              multiline
              numberOfLines={6}
              value={newContent}
              onChangeText={setNewContent}
            />

            <View style={s.modalButtons}>
              <TouchableOpacity style={s.cancelBtn} onPress={() => setIsCreating(false)}>
                <Text style={s.cancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <AnimatedTouch
                style={[s.saveBtn, {borderColor: buttonBorderColor}]}
                onPress={handleSaveNote}
                disabled={isSaving}>
                {isSaving ? <ActivityIndicator color="#fff" /> : <Text style={s.saveBtnText}>Encrypt & Save</Text>}
              </AnimatedTouch>
            </View>
          </View>
        </View>
      )}

      {/* LIVENESS AUTH SCANNER OVERLAY */}
      {isVerifying && device && (
        <View style={[StyleSheet.absoluteFill, s.cameraOverlay]}>
          <Camera style={StyleSheet.absoluteFill} device={device} isActive outputs={[frameOutput]} pixelFormat="yuv" />

          {/* Oval guide */}
          <View style={s.ovalGuide} />

          {/* Feedback bar */}
          <View style={s.feedbackBar}>
            <View style={s.feedbackHeader}>
              <Text style={s.feedbackPose}>VERIFYING BIOMETRICS</Text>
              <TouchableOpacity style={s.closeCameraBtn} onPress={() => setIsVerifying(false)}>
                <Text style={s.closeCameraText}>✕ Close</Text>
              </TouchableOpacity>
            </View>
            <Text style={s.feedbackMsg}>{qualityMsg}</Text>
            <View style={s.progressTrack}>
              <View style={[s.progressFill, {width: `${qualityScore}%`}]} />
            </View>
            <Text style={s.progressLabel}>Liveness Score: {qualityScore.toFixed(0)}%</Text>
          </View>
        </View>
      )}
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  safe: {flex: 1, backgroundColor: T.bg, paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight : 0},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomColor: T.border,
    borderBottomWidth: 1,
  },
  backBtn: {paddingVertical: 4},
  backBtnText: {color: T.purple, fontSize: 16, fontWeight: '600'},
  headerTitle: {color: T.text, fontSize: 17, fontWeight: '700'},
  panicBtn: {
    backgroundColor: T.redDeep,
    borderColor: T.borderRed,
    borderWidth: 1,
    borderRadius: T.r12,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  panicBtnText: {color: T.red, fontSize: 11, fontWeight: '900'},
  scroll: {flex: 1, paddingHorizontal: T.px},

  // Info card
  infoCard: {
    backgroundColor: T.surfaceHigh,
    borderRadius: T.r20,
    padding: 18,
    marginTop: 16,
    borderColor: T.border,
    borderWidth: 1,
  },
  infoEye: {fontSize: 9, fontWeight: '800', color: T.purple, letterSpacing: 2, marginBottom: 6},
  infoTitle: {fontSize: 22, fontWeight: '900', color: T.text, marginBottom: 6},
  infoSub: {color: T.textSub, fontSize: 12, lineHeight: 18, marginBottom: 14},
  createBtn: {
    backgroundColor: T.purpleDeep,
    borderColor: T.borderPurple,
    borderWidth: 1,
    borderRadius: T.r16,
    paddingVertical: 12,
    alignItems: 'center',
  },
  createBtnText: {color: T.purpleLight, fontSize: 14, fontWeight: '700'},

  sectionLabel: {
    fontSize: 10,
    fontWeight: '800',
    color: T.textMuted,
    letterSpacing: 2,
    marginTop: 22,
    marginBottom: 10,
  },

  // Empty state
  emptyState: {alignItems: 'center', paddingVertical: 48, gap: 8},
  emptyIcon: {fontSize: 32, color: T.textFaint},
  emptyText: {color: T.textSub, fontSize: 15, fontWeight: '600'},
  emptyHint: {color: T.textMuted, fontSize: 12, textAlign: 'center'},

  // Note Card
  noteCard: {
    backgroundColor: T.surfaceHigh,
    borderRadius: T.r16,
    borderColor: T.border,
    borderWidth: 1,
    padding: 16,
    marginBottom: 10,
    gap: 12,
  },
  noteCardUnlocked: {
    borderColor: T.borderPurple,
    backgroundColor: T.surfaceGlow,
  },
  noteHeader: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center'},
  noteTitle: {color: T.text, fontSize: 15, fontWeight: '700'},
  noteMeta: {color: T.textMuted, fontSize: 11, fontFamily: T.mono},
  unlockBtn: {
    backgroundColor: T.surface,
    borderColor: T.border,
    borderWidth: 1,
    borderRadius: T.r12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  unlockBtnText: {color: T.purpleLight, fontSize: 13, fontWeight: '700'},

  // Decrypted Content
  decryptedContentBox: {
    backgroundColor: '#0D0D14',
    borderRadius: T.r12,
    padding: 14,
    borderColor: T.borderPurple,
    borderWidth: 1,
    gap: 12,
  },
  decryptedText: {
    color: T.green,
    fontFamily: T.mono,
    fontSize: 13,
    lineHeight: 20,
  },
  decryptedFooter: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4},
  lockBtn: {
    borderColor: T.border,
    borderWidth: 1,
    borderRadius: T.r8,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  lockBtnText: {color: T.textSub, fontSize: 12, fontWeight: '600'},
  deleteBtn: {
    backgroundColor: T.redDeep,
    borderColor: T.borderRed,
    borderWidth: 1,
    borderRadius: T.r8,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  deleteBtnText: {color: T.red, fontSize: 12, fontWeight: '600'},

  // Create Modal
  modalOverlay: {
    backgroundColor: 'rgba(7, 7, 12, 0.85)',
    justifyContent: 'center',
    padding: 20,
    zIndex: 100,
  },
  modalCard: {
    backgroundColor: T.surfaceHigh,
    borderRadius: T.r24,
    borderColor: T.border,
    borderWidth: 1,
    padding: 24,
    gap: 16,
  },
  modalLabel: {fontSize: 9, fontWeight: '800', color: T.purple, letterSpacing: 2},
  modalTitle: {fontSize: 22, fontWeight: '900', color: T.text, marginBottom: 4},
  input: {
    backgroundColor: T.bg,
    color: T.text,
    borderColor: T.border,
    borderWidth: 1,
    borderRadius: T.r12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    fontSize: 15,
  },
  textArea: {
    height: 120,
    textAlignVertical: 'top',
  },
  modalButtons: {flexDirection: 'row', gap: 10, marginTop: 8},
  cancelBtn: {
    flex: 1,
    borderColor: T.border,
    borderWidth: 1,
    borderRadius: T.r16,
    paddingVertical: 14,
    alignItems: 'center',
  },
  cancelBtnText: {color: T.textSub, fontSize: 15, fontWeight: '600'},
  saveBtn: {
    flex: 2,
    backgroundColor: T.purpleDark,
    borderRadius: T.r16,
    paddingVertical: 14,
    alignItems: 'center',
    borderWidth: 1,
  },
  saveBtnText: {color: '#fff', fontSize: 15, fontWeight: '700'},

  // Camera verification overlay
  cameraOverlay: {backgroundColor: '#000', zIndex: 200},
  ovalGuide: {
    position: 'absolute',
    top: '12%',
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
    gap: 8,
    borderTopColor: T.border,
    borderTopWidth: 1,
  },
  feedbackHeader: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center'},
  feedbackPose: {color: T.text, fontSize: 15, fontWeight: '800', letterSpacing: 1.5},
  closeCameraBtn: {
    borderColor: T.border,
    borderWidth: 1,
    borderRadius: T.r8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  closeCameraText: {color: T.textSub, fontSize: 11, fontWeight: '700'},
  feedbackMsg: {color: T.textSub, fontSize: 13},
  progressTrack: {width: '100%', height: 4, backgroundColor: T.surfaceHigh, borderRadius: 2},
  progressFill: {height: 4, backgroundColor: T.purple, borderRadius: 2},
  progressLabel: {color: T.textMuted, fontSize: 11},

  // Error block
  centred: {flex: 1, justifyContent: 'center', alignItems: 'center', padding: 32, gap: 12},
  errorTitle: {fontSize: 22, fontWeight: '900', color: T.text},
  errorSub: {color: T.textSub, fontSize: 14, textAlign: 'center', lineHeight: 22, marginBottom: 8},
});

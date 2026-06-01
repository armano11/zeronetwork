/**
 * App root — DB init, AI model load, network listener, background sync.
 * Boot UI: SpaceX-style sequential typewriter sequence (Feature 10).
 */

import React, {useEffect, useRef, useState} from 'react';
import {
  View,
  Text,
  StyleSheet,
  Animated,
  Easing,
  Platform,
  StatusBar,
} from 'react-native';
import {GestureHandlerRootView} from 'react-native-gesture-handler';

import {initDB} from './src/database/db';
import {initModels} from './src/ai/models';
import {startNetworkListener} from './src/sync/networkListener';
import {configureBackgroundSync} from './src/sync/backgroundSync';
import AppNavigator from './src/navigation/AppNavigator';

// ── Boot sequence steps ───────────────────────────────────────────────────────
const BOOT_STEPS = [
  {id: 0, label: 'INIT SECURE STORAGE',    detail: 'op-sqlite · AES-256-GCM vault'},
  {id: 1, label: 'START NETWORK LISTENER', detail: 'background sync · idempotent datalake'},
  {id: 2, label: 'CONFIGURE BACKGROUND SYNC', detail: 'react-native-background-fetch'},
  {id: 3, label: 'LOAD AI MODELS',         detail: 'EdgeFace-XS · MiniFASNetV2 · ONNX'},
  {id: 4, label: 'SYSTEM ONLINE',          detail: 'zero-network · offline biometric auth'},
];

type AppState = 'booting' | 'ready' | 'error';

// ── Typewriter line ───────────────────────────────────────────────────────────
function TypewriterLine({
  text,
  delay,
  color,
  done,
}: {
  text: string;
  delay: number;
  color: string;
  done: boolean;
}) {
  const [displayed, setDisplayed] = useState('');
  const [cursorVisible, setCursorVisible] = useState(true);
  const cursorAnim = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    const timeout = setTimeout(() => {
      let i = 0;
      const interval = setInterval(() => {
        if (i <= text.length) {
          setDisplayed(text.slice(0, i));
          i++;
        } else {
          clearInterval(interval);
        }
      }, 28);
      return () => clearInterval(interval);
    }, delay);
    return () => clearTimeout(timeout);
  }, [text, delay]);

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(cursorAnim, {toValue: 0, duration: 400, useNativeDriver: true}),
        Animated.timing(cursorAnim, {toValue: 1, duration: 400, useNativeDriver: true}),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [cursorAnim]);

  return (
    <Text style={[bs.stepLine, {color}]}>
      {displayed}
      {!done && (
        <Animated.Text style={{opacity: cursorAnim, color}}>█</Animated.Text>
      )}
    </Text>
  );
}

// ── Boot screen ───────────────────────────────────────────────────────────────
function BootScreen({currentStep, error}: {currentStep: number; error: string | null}) {
  const logoScale  = useRef(new Animated.Value(0.7)).current;
  const logoOpacity = useRef(new Animated.Value(0)).current;
  const barWidths  = useRef(BOOT_STEPS.map(() => new Animated.Value(0))).current;
  const onlineOpacity = useRef(new Animated.Value(0)).current;

  // Logo entrance
  useEffect(() => {
    Animated.parallel([
      Animated.spring(logoScale,   {toValue: 1, tension: 60, friction: 8, useNativeDriver: true}),
      Animated.timing(logoOpacity, {toValue: 1, duration: 500, useNativeDriver: true}),
    ]).start();
  }, [logoOpacity, logoScale]);

  // Animate bar on step advance
  useEffect(() => {
    if (currentStep < BOOT_STEPS.length) {
      Animated.timing(barWidths[currentStep], {
        toValue: 1,
        duration: 600,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      }).start();
    }
    if (currentStep >= BOOT_STEPS.length - 1) {
      Animated.timing(onlineOpacity, {
        toValue: 1,
        duration: 800,
        delay: 300,
        useNativeDriver: true,
      }).start();
    }
  }, [currentStep, barWidths, onlineOpacity]);

  return (
    <View style={bs.root}>
      {/* Background grid dots */}
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        {Array.from({length: 14}, (_, i) =>
          Array.from({length: 22}, (_, j) => (
            <View
              key={`${i}-${j}`}
              style={{
                position: 'absolute',
                left: i * 26 + 8,
                top: j * 30 + 8,
                width: 2,
                height: 2,
                borderRadius: 1,
                backgroundColor: 'rgba(139,92,246,0.08)',
              }}
            />
          ))
        )}
      </View>

      {/* Logo glyph */}
      <Animated.View style={[bs.logoWrap, {opacity: logoOpacity, transform: [{scale: logoScale}]}]}>
        <View style={bs.logoRing}>
          <Text style={bs.logoGlyph}>Z</Text>
        </View>
        <Text style={bs.logoTitle}>ZERO NETWORK</Text>
        <Text style={bs.logoSub}>OFFLINE BIOMETRIC AUTHENTICATION</Text>
      </Animated.View>

      {/* Divider */}
      <View style={bs.divider} />

      {/* Boot steps */}
      <View style={bs.stepsContainer}>
        {BOOT_STEPS.map((step, idx) => {
          const isActive  = idx === currentStep;
          const isDone    = idx < currentStep;
          const isFuture  = idx > currentStep;
          const lineColor = isDone ? '#22C55E' : isActive ? '#A78BFA' : '#2D2D3A';

          return (
            <View key={step.id} style={bs.stepRow}>
              {/* Step indicator */}
              <View style={[bs.stepDot, {
                backgroundColor: isDone ? '#22C55E' : isActive ? '#7C3AED' : '#1A1A24',
                borderColor:     isDone ? '#22C55E' : isActive ? '#A78BFA' : '#2D2D3A',
              }]}>
                {isDone
                  ? <Text style={bs.stepDotText}>✓</Text>
                  : isActive
                    ? <Text style={bs.stepDotText}>▶</Text>
                    : <Text style={bs.stepDotFaint}>·</Text>}
              </View>

              <View style={bs.stepContent}>
                {isActive ? (
                  <TypewriterLine
                    text={step.label}
                    delay={100}
                    color={lineColor}
                    done={false}
                  />
                ) : (
                  <Text style={[bs.stepLine, {color: lineColor}]}>
                    {!isFuture && step.label}
                  </Text>
                )}

                {/* Progress bar for active step */}
                {isActive && (
                  <View style={bs.stepBar}>
                    <Animated.View
                      style={[bs.stepBarFill, {
                        width: barWidths[idx].interpolate({
                          inputRange:  [0, 1],
                          outputRange: ['0%', '100%'],
                        }),
                      }]}
                    />
                  </View>
                )}

                {isDone && (
                  <Text style={bs.stepDetail}>{step.detail}</Text>
                )}
              </View>

              {isDone && (
                <Text style={bs.stepOk}>OK</Text>
              )}
            </View>
          );
        })}
      </View>

      {/* Error state */}
      {error && (
        <View style={bs.errorBox}>
          <Text style={bs.errorTitle}>⚠ BOOT FAILURE</Text>
          <Text style={bs.errorMsg}>{error}</Text>
        </View>
      )}

      {/* SYSTEM ONLINE reveal */}
      {currentStep >= BOOT_STEPS.length - 1 && !error && (
        <Animated.View style={[bs.onlineBox, {opacity: onlineOpacity}]}>
          <View style={bs.onlineDot} />
          <Text style={bs.onlineText}>SYSTEM ONLINE</Text>
        </Animated.View>
      )}

      {/* Version footer */}
      <Text style={bs.version}>v1.0.0 · zero-network · P-256 + AES-256-GCM</Text>
    </View>
  );
}

// ── Root component ────────────────────────────────────────────────────────────
export default function App() {
  const [appState,   setAppState]   = useState<AppState>('booting');
  const [bootStep,   setBootStep]   = useState(0);
  const [bootError,  setBootError]  = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        setBootStep(0);
        await initDB();

        setBootStep(1);
        startNetworkListener();

        setBootStep(2);
        await configureBackgroundSync();

        setBootStep(3);
        initModels()
          .then(() => console.log('[Boot] Models ready'))
          .catch(err => console.warn('[Boot] Model load warning:', err));

        setBootStep(4);

        // Brief pause so the "SYSTEM ONLINE" animation is visible
        await new Promise(r => setTimeout(r, 1200));
        setAppState('ready');
      } catch (err: any) {
        console.error('[Boot] Fatal:', err);
        setBootError(err?.message ?? 'Startup failed');
        setAppState('error');
      }
    })();
  }, []);

  if (appState === 'booting' || appState === 'error') {
    return <BootScreen currentStep={bootStep} error={bootError} />;
  }

  return (
    <GestureHandlerRootView style={{flex: 1}}>
      <AppNavigator />
    </GestureHandlerRootView>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────
const PURPLE      = '#7C3AED';
const PURPLE_LIGHT = '#A78BFA';
const GREEN       = '#22C55E';
const TEXT        = '#E8E8F0';
const TEXT_MUTED  = '#52526A';
const TEXT_FAINT  = '#2D2D3A';
const BG          = '#07070C';
const SURFACE     = '#0F0F18';
const BORDER      = '#1E1E2E';
const MONO = 'monospace';

const bs = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: BG,
    justifyContent: 'center',
    paddingHorizontal: 28,
    paddingTop: Platform.OS === 'android' ? (StatusBar.currentHeight ?? 0) + 20 : 40,
    paddingBottom: 40,
  },

  // Logo
  logoWrap: {alignItems: 'center', marginBottom: 32},
  logoRing: {
    width: 72, height: 72, borderRadius: 36,
    borderWidth: 2, borderColor: PURPLE,
    backgroundColor: '#1A0A2E',
    justifyContent: 'center', alignItems: 'center',
    marginBottom: 14,
    shadowColor: PURPLE, shadowOpacity: 0.6, shadowRadius: 24, elevation: 12,
  },
  logoGlyph:  {fontSize: 34, fontWeight: '900', color: PURPLE_LIGHT, letterSpacing: -1},
  logoTitle:  {fontSize: 18, fontWeight: '900', color: TEXT, letterSpacing: 6, marginBottom: 4},
  logoSub:    {fontSize: 9, color: TEXT_MUTED, letterSpacing: 2.5, fontFamily: MONO},

  // Divider
  divider: {height: 1, backgroundColor: BORDER, marginBottom: 24},

  // Steps
  stepsContainer: {gap: 10},
  stepRow:    {flexDirection: 'row', alignItems: 'flex-start', gap: 12},
  stepDot:    {
    width: 24, height: 24, borderRadius: 12,
    borderWidth: 1,
    justifyContent: 'center', alignItems: 'center',
    marginTop: 1,
  },
  stepDotText:  {fontSize: 10, fontWeight: '900', color: '#fff'},
  stepDotFaint: {fontSize: 16, color: TEXT_FAINT},
  stepContent:  {flex: 1},
  stepLine:     {fontSize: 12, fontWeight: '700', fontFamily: MONO, letterSpacing: 0.5},
  stepDetail:   {fontSize: 10, color: TEXT_MUTED, fontFamily: MONO, marginTop: 2},
  stepBar:      {height: 2, backgroundColor: BORDER, borderRadius: 1, marginTop: 6, overflow: 'hidden'},
  stepBarFill:  {height: 2, backgroundColor: PURPLE, borderRadius: 1},
  stepOk:       {fontSize: 10, fontWeight: '900', color: GREEN, fontFamily: MONO, marginTop: 4},

  // Error
  errorBox:   {marginTop: 20, backgroundColor: '#1A0A0A', borderRadius: 12, borderWidth: 1, borderColor: '#4B1A1A', padding: 16},
  errorTitle: {color: '#F87171', fontSize: 13, fontWeight: '800', fontFamily: MONO, marginBottom: 6},
  errorMsg:   {color: '#9CA3AF', fontSize: 12, fontFamily: MONO},

  // SYSTEM ONLINE
  onlineBox:  {flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 28, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: GREEN + '44', backgroundColor: GREEN + '10'},
  onlineDot:  {width: 8, height: 8, borderRadius: 4, backgroundColor: GREEN, shadowColor: GREEN, shadowOpacity: 1, shadowRadius: 8, elevation: 4},
  onlineText: {fontSize: 12, fontWeight: '900', color: GREEN, fontFamily: MONO, letterSpacing: 2},

  // Footer
  version: {position: 'absolute', bottom: 20, alignSelf: 'center', color: TEXT_FAINT, fontSize: 9, fontFamily: MONO, letterSpacing: 1},
});

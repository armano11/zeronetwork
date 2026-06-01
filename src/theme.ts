import {Platform} from 'react-native';

export const T = {
  sans: Platform.select({ios: 'System', android: 'sans-serif-medium'}),
  mono: Platform.select({ios: 'Menlo', android: 'monospace'}),

  // ── Canvas ──────────────────────────────────────────────────────────────────
  bg:          '#09090F',       // deep space black
  surface:     'rgba(20, 20, 35, 0.55)', // frosted glass surface
  surfaceHigh: 'rgba(30, 30, 50, 0.75)', // elevated glass surface
  surfaceGlow: 'rgba(139, 92, 246, 0.08)', // subtle brand glow

  // ── Borders ─────────────────────────────────────────────────────────────────
  border:      'rgba(255,255,255,0.07)',
  borderMed:   'rgba(255,255,255,0.12)',
  borderPurple:'rgba(139,92,246,0.35)',
  borderGreen: 'rgba(16,185,129,0.35)',
  borderAmber: 'rgba(245,158,11,0.35)',
  borderRed:   'rgba(248,113,113,0.35)',

  // ── Brand ───────────────────────────────────────────────────────────────────
  purple:      '#8B5CF6',
  purpleLight: '#A78BFA',
  purpleDark:  '#6D28D9',
  purpleGlow:  'rgba(139,92,246,0.30)',
  purpleDeep:  'rgba(139,92,246,0.12)',

  // ── Semantic ─────────────────────────────────────────────────────────────────
  green:       '#10B981',
  greenGlow:   'rgba(16,185,129,0.25)',
  greenDeep:   'rgba(16,185,129,0.10)',
  amber:       '#F59E0B',
  amberGlow:   'rgba(245,158,11,0.25)',
  amberDeep:   'rgba(245,158,11,0.10)',
  red:         '#F87171',
  redGlow:     'rgba(248,113,113,0.25)',
  redDeep:     'rgba(248,113,113,0.10)',

  // ── Text ────────────────────────────────────────────────────────────────────
  text:        '#F1F5F9',
  textSub:     '#94A3B8',
  textMuted:   '#475569',
  textFaint:   '#2D3748',

  // ── Radius ───────────────────────────────────────────────────────────────────
  r4:  4,
  r8:  8,
  r12: 12,
  r16: 16,
  r20: 20,
  r24: 24,
  r32: 32,

  // ── Spacing ──────────────────────────────────────────────────────────────────
  px: 22,
};

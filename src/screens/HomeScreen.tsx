/**
 * HomeScreen — Entry point with animated sync badge, enrolled users list,
 * session display, and navigation. Premium redesign: cinematic dark + purple glow.
 */
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {View, Text, TouchableOpacity, StyleSheet, SafeAreaView, StatusBar, ScrollView, Animated, Platform} from 'react-native';
import {useNavigation, useFocusEffect} from '@react-navigation/native';
import {getAllEnrolledUsers, getPendingCount, getRecentAuthLogs, type EnrolledUser, type AuthLog} from '../database/db';
import {getActiveSession, sessionExpiresIn} from '../security/sessionToken';
import {T} from '../theme';

const AnimatedTouch = Animated.createAnimatedComponent(TouchableOpacity);

const GridBackground = () => {
  const dots = [];
  for (let i = 0; i < 18; i++) {
    for (let j = 0; j < 12; j++) {
      dots.push(
        <View
          key={`${i}-${j}`}
          style={{
            position: 'absolute',
            left: i * 24 + 14,
            top: j * 22 + 12,
            width: 2,
            height: 2,
            borderRadius: 1,
            backgroundColor: 'rgba(139, 92, 246, 0.12)',
          }}
        />
      );
    }
  }
  return <View style={StyleSheet.absoluteFill}>{dots}</View>;
};

export default function HomeScreen() {
  const navigation = useNavigation<any>();
  const [enrolled, setEnrolled] = useState<EnrolledUser[]>([]);
  const [pendingSync, setPendingSync] = useState(0);
  const [session, setSession] = useState(getActiveSession());
  const [authLogs, setAuthLogs] = useState<AuthLog[]>([]);
  const syncPulse = useRef(new Animated.Value(1)).current;
  const glowAnim  = useRef(new Animated.Value(0.5)).current;
  const borderShimmer = useRef(new Animated.Value(0)).current;

  // Shimmer animation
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

  const refresh = useCallback(async () => {
    try {
      const users = await getAllEnrolledUsers();
      const pending = await getPendingCount();
      const logs = await getRecentAuthLogs(6);
      setEnrolled(users);
      setPendingSync(pending);
      setSession(getActiveSession());
      setAuthLogs(logs);
    } catch (err) {
      console.error('[HomeScreen] Error refreshing dashboard:', err);
    }
  }, []);

  useFocusEffect(useCallback(() => { refresh(); }, [refresh]));

  useEffect(() => {
    if (pendingSync > 0) {
      Animated.loop(Animated.sequence([
        Animated.timing(syncPulse, {toValue: 1.12, duration: 700, useNativeDriver: true}),
        Animated.timing(syncPulse, {toValue: 1, duration: 700, useNativeDriver: true}),
      ])).start();
    } else { syncPulse.setValue(1); }
  }, [pendingSync, syncPulse]);

  useEffect(() => {
    Animated.loop(Animated.sequence([
      Animated.timing(glowAnim, {toValue: 1, duration: 2400, useNativeDriver: true}),
      Animated.timing(glowAnim, {toValue: 0.4, duration: 2400, useNativeDriver: true}),
    ])).start();
  }, [glowAnim]);

  return (
    <SafeAreaView style={s.safe}>
      <StatusBar barStyle="light-content" backgroundColor={T.bg} />

      <View style={s.header}>
        <View>
          <Text style={s.logoText}>ZERO</Text>
          <Text style={s.logoSub}>NETWORK · AUTH</Text>
        </View>
        <View style={s.headerRight}>
          {pendingSync > 0 && (
            <Animated.View style={{transform: [{scale: syncPulse}]}}>
              <TouchableOpacity style={s.syncBadge} onPress={() => navigation.navigate('SyncStatus')}>
                <View style={s.syncDot} />
                <Text style={s.syncBadgeText}>{pendingSync} pending</Text>
              </TouchableOpacity>
            </Animated.View>
          )}
          <TouchableOpacity style={s.iconBtn} onPress={() => navigation.navigate('Benchmark')}>
            <Text style={s.iconBtnText}>⚡</Text>
          </TouchableOpacity>
        </View>
      </View>

      {session && (
        <View style={s.sessionBanner}>
          <View style={s.sessionDot} />
          <View style={{flex: 1}}>
            <Text style={s.sessionName}>{session.userName}</Text>
            <Text style={s.sessionExpiry}>Session active · {sessionExpiresIn()}</Text>
          </View>
          <View style={s.sessionChip}><Text style={s.sessionChipText}>ACTIVE</Text></View>
        </View>
      )}

      <View style={s.hero}>
        <GridBackground />
        <Animated.View style={[s.heroGlow, {opacity: glowAnim}]} />
        <Text style={s.heroEye}>FIELD AUTHENTICATION SYSTEM</Text>
        <Text style={s.heroTitle}>Offline Biometric{'\n'}Identity</Text>
        <Text style={s.heroSub}>Liveness protected · AES-256-GCM · Hardware P-256</Text>
        <AnimatedTouch style={[s.primaryBtn, {borderColor: buttonBorderColor}]} onPress={() => navigation.navigate('Auth')} activeOpacity={0.85}>
          <Text style={s.primaryBtnText}>⬡  Authenticate</Text>
        </AnimatedTouch>
        <TouchableOpacity style={s.secondaryBtn} onPress={() => navigation.navigate('Enroll')} activeOpacity={0.8}>
          <Text style={s.secondaryBtnText}>＋  Enroll New User</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[s.secondaryBtn, {marginTop: 8}]} onPress={() => navigation.navigate('Vault')} activeOpacity={0.8}>
          <Text style={[s.secondaryBtnText, {color: T.purpleLight}]}>🔒  Biometric Dark Vault</Text>
        </TouchableOpacity>
      </View>

      <View style={s.statsRow}>
        <StatCard label="ENROLLED" value={enrolled.length.toString()} accent={T.purple} />
        <StatCard label="PENDING"  value={pendingSync.toString()}      accent={T.amber}  />
        <StatCard label="MODE"     value="OFFLINE"                     accent={T.green}  />
      </View>

      <ScrollView style={s.list} showsVerticalScrollIndicator={false} contentContainerStyle={{paddingBottom: 24}}>
        <Text style={s.sectionLabel}>Enrolled Personnel</Text>
        {enrolled.length === 0 ? (
          <View style={s.emptyState}>
            <Text style={s.emptyIcon}>◈</Text>
            <Text style={s.emptyText}>No users enrolled yet</Text>
            <Text style={s.emptyHint}>Tap "Enroll New User" to begin</Text>
          </View>
        ) : (
          enrolled.map(user => (
            <View key={user.id} style={s.userCard}>
              <View style={s.userAvatarWrap}>
                <View style={s.userAvatar}>
                  <Text style={s.userAvatarTxt}>
                    {user.thumbnail_b64 ? '◈' : user.name.charAt(0).toUpperCase()}
                  </Text>
                </View>
                <View style={s.activeDot} />
              </View>
              <View style={{flex: 1}}>
                <Text style={s.userName}>{user.name}</Text>
                <Text style={s.userMeta}>ID {user.user_id.slice(0, 14)}…</Text>
                <Text style={s.userMeta}>{new Date(user.enrolled_at).toLocaleDateString('en-GB', {day:'2-digit', month:'short', year:'numeric'})}</Text>
              </View>
              <View style={s.userChip}><Text style={s.userChipTxt}>ACTIVE</Text></View>
            </View>
          ))
        )}

        {/* ── Auth Log Feed ── */}
        {authLogs.length > 0 && (
          <>
            <Text style={[s.sectionLabel, {marginTop: 16}]}>Recent Auth Events</Text>
            <View style={s.terminalCard}>
              <View style={s.terminalHeader}>
                <View style={s.terminalDots}>
                  <View style={[s.terminalDot, {backgroundColor: '#FF5F56'}]} />
                  <View style={[s.terminalDot, {backgroundColor: '#FFBD2E'}]} />
                  <View style={[s.terminalDot, {backgroundColor: '#27C93F'}]} />
                </View>
                <Text style={s.terminalTitle}>zero-network · auth.log</Text>
              </View>
              {authLogs.map((log, i) => {
                const isOk  = log.result === 'success';
                const isFas = log.result === 'fail_liveness';
                const resultColor = isOk ? T.green : isFas ? T.amber : T.red;
                const resultSymbol = isOk ? '✓' : isFas ? '⚠' : '✗';
                const ts = new Date(log.timestamp);
                const tsStr = `${ts.getHours().toString().padStart(2,'0')}:${ts.getMinutes().toString().padStart(2,'0')}:${ts.getSeconds().toString().padStart(2,'0')}`;
                const simStr = log.similarity != null ? ` sim=${log.similarity.toFixed(3)}` : '';
                return (
                  <View key={log.id} style={[s.logRow, i < authLogs.length - 1 && s.logRowBorder]}>
                    <Text style={[s.logSymbol, {color: resultColor}]}>{resultSymbol}</Text>
                    <View style={{flex: 1}}>
                      <Text style={s.logLine}>
                        <Text style={s.logTs}>{tsStr} </Text>
                        <Text style={[s.logResult, {color: resultColor}]}>{log.result.toUpperCase()}</Text>
                        <Text style={s.logMeta}>{simStr}  uid={log.user_id.slice(0, 8)}</Text>
                      </Text>
                    </View>
                    <View style={[s.logChip, {borderColor: resultColor + '44', backgroundColor: resultColor + '15'}]}>
                      <Text style={[s.logChipText, {color: resultColor}]}>{log.sync_status}</Text>
                    </View>
                  </View>
                );
              })}
            </View>
          </>
        )}
      </ScrollView>

      <View style={s.footer}>
        <TouchableOpacity style={s.footerBtn} onPress={() => navigation.navigate('SyncStatus')}>
          <Text style={s.footerBtnText}>◉  Sync Status</Text>
        </TouchableOpacity>
        <View style={s.footerDivider} />
        <TouchableOpacity style={s.footerBtn} onPress={() => navigation.navigate('Benchmark')}>
          <Text style={s.footerBtnText}>⚡  Benchmarks</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

function StatCard({label, value, accent}: {label: string; value: string; accent: string}) {
  return (
    <View style={[s.statCard, {borderTopColor: accent, borderTopWidth: 2}]}>
      <Text style={[s.statValue, {color: accent}]}>{value}</Text>
      <Text style={s.statLabel}>{label}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  safe: {flex: 1, backgroundColor: T.bg, paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight : 0},
  header: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: T.px, paddingTop: 14, paddingBottom: 10},
  logoText: {fontSize: 20, fontWeight: '900', color: T.purpleLight, letterSpacing: 6},
  logoSub: {fontSize: 9, color: T.textMuted, letterSpacing: 3, marginTop: -1},
  headerRight: {flexDirection: 'row', gap: 8, alignItems: 'center'},
  syncBadge: {flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: T.amberDeep, borderColor: T.borderAmber, borderWidth: 1, borderRadius: T.r20, paddingHorizontal: 11, paddingVertical: 5},
  syncDot: {width: 6, height: 6, borderRadius: 3, backgroundColor: T.amber},
  syncBadgeText: {color: T.amber, fontSize: 11, fontWeight: '700'},
  iconBtn: {backgroundColor: T.purpleDeep, borderColor: T.borderPurple, borderWidth: 1, borderRadius: T.r20, paddingHorizontal: 10, paddingVertical: 5},
  iconBtnText: {fontSize: 14},
  sessionBanner: {flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: T.px, marginBottom: 4, backgroundColor: T.greenDeep, borderRadius: T.r12, borderColor: T.borderGreen, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 10},
  sessionDot: {width: 8, height: 8, borderRadius: 4, backgroundColor: T.green, shadowColor: T.green, shadowOpacity: 1, shadowRadius: 6, elevation: 4},
  sessionName: {color: T.green, fontSize: 13, fontWeight: '700'},
  sessionExpiry: {color: T.textMuted, fontSize: 11, marginTop: 1},
  sessionChip: {backgroundColor: 'transparent', borderColor: T.borderGreen, borderWidth: 1, borderRadius: T.r4, paddingHorizontal: 5, paddingVertical: 2},
  sessionChipText: {color: T.green, fontSize: 9, fontWeight: '800', letterSpacing: 1.5},
  hero: {paddingHorizontal: T.px, paddingTop: 20, paddingBottom: 16, overflow: 'hidden'},
  heroGlow: {position: 'absolute', top: -80, right: -60, width: 300, height: 300, borderRadius: 150, backgroundColor: T.purpleGlow},
  heroEye: {fontSize: 9, fontWeight: '800', color: T.purple, letterSpacing: 3, marginBottom: 8},
  heroTitle: {fontSize: 30, fontWeight: '900', color: T.text, lineHeight: 36, marginBottom: 8, letterSpacing: -0.5},
  heroSub: {fontSize: 12, color: T.textSub, marginBottom: 20, lineHeight: 18},
  primaryBtn: {backgroundColor: T.purpleDark, borderRadius: T.r16, paddingVertical: 15, alignItems: 'center', marginBottom: 10, borderColor: T.borderPurple, borderWidth: 1, shadowColor: T.purple, shadowOpacity: 0.6, shadowRadius: 20, elevation: 10},
  primaryBtnText: {color: '#fff', fontSize: 17, fontWeight: '700'},
  secondaryBtn: {borderRadius: T.r16, paddingVertical: 14, alignItems: 'center', borderColor: T.border, borderWidth: 1},
  secondaryBtnText: {color: T.textSub, fontSize: 16, fontWeight: '600'},
  statsRow: {flexDirection: 'row', paddingHorizontal: T.px, gap: 8, marginBottom: 6},
  statCard: {flex: 1, backgroundColor: T.surfaceHigh, borderRadius: T.r12, padding: 12, alignItems: 'center', borderColor: T.border, borderWidth: 1},
  statValue: {fontSize: 20, fontWeight: '900', marginBottom: 3, fontFamily: T.mono},
  statLabel: {fontSize: 9, color: T.textMuted, letterSpacing: 1.5, fontWeight: '700'},
  list: {flex: 1, paddingHorizontal: T.px},
  sectionLabel: {fontSize: 10, fontWeight: '800', color: T.textMuted, letterSpacing: 2, textTransform: 'uppercase', marginTop: 8, marginBottom: 10},
  emptyState: {alignItems: 'center', paddingVertical: 48, gap: 8},
  emptyIcon: {fontSize: 36, color: T.textFaint},
  emptyText: {color: T.textSub, fontSize: 16, fontWeight: '600'},
  emptyHint: {color: T.textMuted, fontSize: 12},
  userCard: {flexDirection: 'row', alignItems: 'center', backgroundColor: T.surfaceHigh, borderRadius: T.r16, padding: 14, marginBottom: 8, borderColor: T.border, borderWidth: 1},
  userAvatarWrap: {position: 'relative', marginRight: 14},
  userAvatar: {width: 46, height: 46, borderRadius: 23, backgroundColor: T.purpleDeep, borderColor: T.borderPurple, borderWidth: 1, justifyContent: 'center', alignItems: 'center'},
  userAvatarTxt: {color: T.purpleLight, fontSize: 18, fontWeight: '800'},
  activeDot: {position: 'absolute', bottom: 1, right: 1, width: 10, height: 10, borderRadius: 5, backgroundColor: T.green, borderColor: T.bg, borderWidth: 1.5},
  userName: {color: T.text, fontSize: 15, fontWeight: '700'},
  userMeta: {color: T.textMuted, fontSize: 11, marginTop: 2, fontFamily: T.mono},
  userChip: {borderColor: T.borderGreen, borderWidth: 1, borderRadius: T.r4, paddingHorizontal: 6, paddingVertical: 2, backgroundColor: T.greenDeep},
  userChipTxt: {color: T.green, fontSize: 9, fontWeight: '800', letterSpacing: 1},
  footer: {flexDirection: 'row', alignItems: 'center', paddingHorizontal: T.px, paddingVertical: 10, borderTopColor: T.border, borderTopWidth: 1, backgroundColor: T.surface},
  footerBtn: {flex: 1, alignItems: 'center', paddingVertical: 6},
  footerBtnText: {color: T.textMuted, fontSize: 13, fontWeight: '600'},
  footerDivider: {width: 1, height: 22, backgroundColor: T.border},

  // Terminal log feed
  terminalCard:   {backgroundColor: '#0D0D14', borderRadius: T.r16, borderColor: T.border, borderWidth: 1, overflow: 'hidden', marginBottom: 8},
  terminalHeader: {flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 10, borderBottomColor: T.border, borderBottomWidth: 1, backgroundColor: T.surface},
  terminalDots:   {flexDirection: 'row', gap: 5},
  terminalDot:    {width: 10, height: 10, borderRadius: 5},
  terminalTitle:  {color: T.textMuted, fontSize: 10, fontWeight: '600', fontFamily: T.mono, letterSpacing: 0.5},
  logRow:         {flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 10},
  logRowBorder:   {borderBottomColor: T.border + '55', borderBottomWidth: 1},
  logSymbol:      {fontSize: 13, fontWeight: '900', width: 14, textAlign: 'center'},
  logLine:        {fontSize: 11, fontFamily: T.mono, color: T.textSub, flexWrap: 'wrap'},
  logTs:          {color: T.textFaint},
  logResult:      {fontWeight: '700'},
  logMeta:        {color: T.textMuted},
  logChip:        {borderWidth: 1, borderRadius: T.r4, paddingHorizontal: 5, paddingVertical: 2},
  logChipText:    {fontSize: 8, fontWeight: '800', letterSpacing: 1, fontFamily: T.mono},
});

/**
 * HomeScreen — Entry point with live network state, enrolled users, sync
 * status, and navigation. Real NetInfo state, real hardware label, no
 * fake-session / fake-encryption claims.
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {View, Text, TouchableOpacity, StyleSheet, SafeAreaView, StatusBar, ScrollView, Animated, Platform, useWindowDimensions} from 'react-native';
import {useNavigation, useFocusEffect} from '@react-navigation/native';
import NetInfo, {type NetInfoState} from '@react-native-community/netinfo';
import {getAllEnrolledUsers, getPendingCount, getRecentAuthLogs, type EnrolledUser, type AuthLog} from '../database/db';
import {hardwareLabel} from '../security/secureStorage';
import {getInferenceMode} from '../ai/inference';
import {T} from '../theme';
import {ShimmerButton} from '../components/ShimmerButton';

const GridBackground = React.memo(function GridBackground() {
  const {width: W, height: H} = useWindowDimensions();
  const dots = useMemo(() => {
    const arr: React.ReactNode[] = [];
    const cols = Math.ceil(W / 24) + 1;
    const rows = Math.ceil(H / 22) + 1;
    for (let i = 0; i < cols; i++) {
      for (let j = 0; j < rows; j++) {
        arr.push(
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
          />,
        );
      }
    }
    return arr;
  }, [W, H]);
  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>{dots}</View>;
});

export default function HomeScreen() {
  const navigation = useNavigation<any>();
  const [enrolled, setEnrolled] = useState<EnrolledUser[]>([]);
  const [pendingSync, setPendingSync] = useState(0);
  const [authLogs, setAuthLogs] = useState<AuthLog[]>([]);
  const [net, setNet] = useState<NetInfoState | null>(null);
  const [hwLabel, setHwLabel] = useState('Hardware key');

  const syncPulse = useRef(new Animated.Value(1)).current;
  const glowAnim  = useRef(new Animated.Value(0.5)).current;

  const refresh = useCallback(async () => {
    try {
      const [users, pending, logs] = await Promise.all([
        getAllEnrolledUsers(),
        getPendingCount(),
        getRecentAuthLogs(6),
      ]);
      setEnrolled(users);
      setPendingSync(pending);
      setAuthLogs(logs);
    } catch (err) {
      console.error('[HomeScreen] Error refreshing dashboard:', err);
    }
  }, []);

  useFocusEffect(useCallback(() => { refresh(); }, [refresh]));

  useEffect(() => {
    hardwareLabel().then(setHwLabel).catch(() => setHwLabel('Software key'));
  }, []);

  useEffect(() => {
    const unsub = NetInfo.addEventListener(state => setNet(state));
    NetInfo.fetch().then(setNet);
    return () => unsub();
  }, []);

  useEffect(() => {
    if (pendingSync > 0) {
      const loop = Animated.loop(Animated.sequence([
        Animated.timing(syncPulse, {toValue: 1.12, duration: 700, useNativeDriver: true}),
        Animated.timing(syncPulse, {toValue: 1, duration: 700, useNativeDriver: true}),
      ]));
      loop.start();
      return () => loop.stop();
    } else {
      syncPulse.setValue(1);
      return undefined;
    }
  }, [pendingSync, syncPulse]);

  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(glowAnim, {toValue: 1, duration: 2400, useNativeDriver: true}),
      Animated.timing(glowAnim, {toValue: 0.4, duration: 2400, useNativeDriver: true}),
    ]));
    loop.start();
    return () => loop.stop();
  }, [glowAnim]);

  const isOnline = net?.isConnected === true && net?.isInternetReachable !== false;
  const inferenceMode = getInferenceMode();
  const modeLabel = !isOnline ? 'OFFLINE' : pendingSync > 0 ? 'SYNCING' : 'ONLINE';
  const modeColor = !isOnline ? T.green : pendingSync > 0 ? T.amber : T.purple;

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

      {inferenceMode === 'demo' && (
        <View style={s.demoBanner}>
          <Text style={s.demoBannerText}>
            DEMO MODE · Synthetic embedding · Real TFLite adapter active · drop in EdgeFace-XS .tflite to upgrade
          </Text>
        </View>
      )}

      <View style={s.hero}>
        <GridBackground />
        <Animated.View style={[s.heroGlow, {opacity: glowAnim}]} />
        <Text style={s.heroEye}>FIELD AUTHENTICATION SYSTEM</Text>
        <Text style={s.heroTitle}>Offline Biometric{'\n'}Identity</Text>
        <Text style={s.heroSub}>Liveness protected · {hwLabel} · TTA ×3 ensemble</Text>
        <ShimmerButton style={s.primaryBtn} onPress={() => navigation.navigate('Auth')} activeOpacity={0.85}>
          <Text style={s.primaryBtnText}>⬡  Authenticate</Text>
        </ShimmerButton>
        <TouchableOpacity style={s.secondaryBtn} onPress={() => navigation.navigate('Enroll')} activeOpacity={0.8}>
          <Text style={s.secondaryBtnText}>＋  Enroll New User</Text>
        </TouchableOpacity>
      </View>

      <View style={s.statsRow}>
        <StatCard label="ENROLLED" value={enrolled.length.toString()} accent={T.purple} />
        <StatCard label="PENDING"  value={pendingSync.toString()}      accent={T.amber}  />
        <StatCard label="MODE"     value={modeLabel}                   accent={modeColor} live={pendingSync > 0} />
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
                    {user.name.charAt(0).toUpperCase()}
                  </Text>
                </View>
                <View style={s.activeDot} />
              </View>
              <View style={{flex: 1}}>
                <Text style={s.userName} numberOfLines={1} ellipsizeMode="tail">{user.name}</Text>
                <Text style={s.userMeta} numberOfLines={1}>ID {user.user_id.slice(0, 14)}…</Text>
                <Text style={s.userMeta}>
                  Enrolled {new Date(user.enrolled_at).toLocaleDateString('en-GB', {day:'2-digit', month:'short', year:'numeric'})}
                </Text>
              </View>
              <View style={s.userChip}><Text style={s.userChipTxt}>ACTIVE</Text></View>
            </View>
          ))
        )}

        {authLogs.length > 0 && (
          <>
            <Text style={[s.sectionLabel, {marginTop: 16}]}>Recent Auth Events · {authLogs.length} entries</Text>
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
                const isFas = log.result === 'fail_liveness' || log.result === 'fail_spoof';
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

function StatCard({label, value, accent, live}: {label: string; value: string; accent: string; live?: boolean}) {
  return (
    <View style={[s.statCard, {borderTopColor: accent, borderTopWidth: 2}]}>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: 6}}>
        {live && <View style={[s.liveDot, {backgroundColor: accent, shadowColor: accent}]} />}
        <Text style={[s.statValue, {color: accent}]}>{value}</Text>
      </View>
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
  syncBadge: {flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: T.amberDeep, borderColor: T.borderAmber, borderWidth: 1, borderRadius: 20, paddingHorizontal: 11, paddingVertical: 5},
  syncDot: {width: 6, height: 6, borderRadius: 3, backgroundColor: T.amber},
  syncBadgeText: {color: T.amber, fontSize: 11, fontWeight: '700'},
  iconBtn: {backgroundColor: T.purpleDeep, borderColor: T.borderPurple, borderWidth: 1, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 5},
  iconBtnText: {fontSize: 14},
  hero: {paddingHorizontal: T.px, paddingTop: 20, paddingBottom: 16, overflow: 'hidden'},
  heroGlow: {position: 'absolute', top: -80, right: -60, width: 300, height: 300, borderRadius: 150, backgroundColor: T.purpleGlow},
  heroEye: {fontSize: 9, fontWeight: '800', color: T.purple, letterSpacing: 3, marginBottom: 8},
  heroTitle: {fontSize: 30, fontWeight: '900', color: T.text, lineHeight: 36, marginBottom: 8, letterSpacing: -0.5},
  heroSub: {fontSize: 12, color: T.textSub, marginBottom: 20, lineHeight: 18},
  primaryBtn: {backgroundColor: T.purpleDark, borderRadius: 16, paddingVertical: 15, alignItems: 'center', marginBottom: 10, borderColor: T.borderPurple, borderWidth: 1, shadowColor: T.purple, shadowOpacity: 0.6, shadowRadius: 20, elevation: 10},
  primaryBtnText: {color: '#fff', fontSize: 17, fontWeight: '700'},
  secondaryBtn: {borderRadius: 16, paddingVertical: 14, alignItems: 'center', borderColor: T.border, borderWidth: 1},
  secondaryBtnText: {color: T.textSub, fontSize: 16, fontWeight: '600'},
  statsRow: {flexDirection: 'row', paddingHorizontal: T.px, gap: 8, marginBottom: 6},
  statCard: {flex: 1, backgroundColor: T.surfaceHigh, borderRadius: 12, padding: 12, alignItems: 'center', borderColor: T.border, borderWidth: 1},
  statValue: {fontSize: 18, fontWeight: '900', marginBottom: 3, fontFamily: T.mono},
  statLabel: {fontSize: 9, color: T.textMuted, letterSpacing: 1.5, fontWeight: '700'},
  liveDot: {width: 6, height: 6, borderRadius: 3, shadowOpacity: 1, shadowRadius: 4, elevation: 3},
  list: {flex: 1, paddingHorizontal: T.px},
  sectionLabel: {fontSize: 10, fontWeight: '800', color: T.textMuted, letterSpacing: 2, textTransform: 'uppercase', marginTop: 8, marginBottom: 10},
  emptyState: {alignItems: 'center', paddingVertical: 48, gap: 8},
  emptyIcon: {fontSize: 36, color: T.textFaint},
  emptyText: {color: T.textSub, fontSize: 16, fontWeight: '600'},
  emptyHint: {color: T.textMuted, fontSize: 12},
  userCard: {flexDirection: 'row', alignItems: 'center', backgroundColor: T.surfaceHigh, borderRadius: 16, padding: 14, marginBottom: 8, borderColor: T.border, borderWidth: 1},
  userAvatarWrap: {position: 'relative', marginRight: 14},
  userAvatar: {width: 46, height: 46, borderRadius: 23, backgroundColor: T.purpleDeep, borderColor: T.borderPurple, borderWidth: 1, justifyContent: 'center', alignItems: 'center'},
  userAvatarTxt: {color: T.purpleLight, fontSize: 18, fontWeight: '800'},
  activeDot: {position: 'absolute', bottom: 1, right: 1, width: 10, height: 10, borderRadius: 5, backgroundColor: T.green, borderColor: T.bg, borderWidth: 1.5},
  userName: {color: T.text, fontSize: 15, fontWeight: '700'},
  userMeta: {color: T.textMuted, fontSize: 11, marginTop: 2, fontFamily: T.mono},
  userChip: {borderColor: T.borderGreen, borderWidth: 1, borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2, backgroundColor: T.greenDeep},
  userChipTxt: {color: T.green, fontSize: 9, fontWeight: '800', letterSpacing: 1},
  footer: {flexDirection: 'row', alignItems: 'center', paddingHorizontal: T.px, paddingVertical: 10, borderTopColor: T.border, borderTopWidth: 1, backgroundColor: T.surface},
  footerBtn: {flex: 1, alignItems: 'center', paddingVertical: 6},
  footerBtnText: {color: T.textMuted, fontSize: 13, fontWeight: '600'},
  footerDivider: {width: 1, height: 22, backgroundColor: T.border},
  terminalCard:   {backgroundColor: '#0D0D14', borderRadius: 16, borderColor: T.border, borderWidth: 1, overflow: 'hidden', marginBottom: 8},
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
  logChip:        {borderWidth: 1, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 2},
  logChipText:    {fontSize: 8, fontWeight: '800', letterSpacing: 1, fontFamily: T.mono},
  demoBanner:    {backgroundColor: T.amberDeep, paddingVertical: 6, paddingHorizontal: 16, borderBottomColor: T.border, borderBottomWidth: 1, alignItems: 'center'},
  demoBannerText:{color: T.amber, fontSize: 10, fontWeight: '700', letterSpacing: 0.5, textAlign: 'center'},
});

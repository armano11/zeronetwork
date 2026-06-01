/**
 * SyncStatusScreen — Pending/synced log counts and manual sync. Premium redesign.
 */
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {View, Text, TouchableOpacity, StyleSheet, SafeAreaView, ActivityIndicator, Alert, ScrollView, Animated, Platform, StatusBar} from 'react-native';
import {useFocusEffect, useNavigation} from '@react-navigation/native';
import NetInfo from '@react-native-community/netinfo';
import {getPendingCount} from '../database/db';
import {syncPendingLogs} from '../sync/syncEngine';
import {T} from '../theme';

const AnimatedTouch = Animated.createAnimatedComponent(TouchableOpacity);

const SYNC_STEPS = [
  {num: '1', text: 'Each log carries a unique Idempotency-Key (UUID).'},
  {num: '2', text: "Logs are POST'd to Datalake 3.0 with this key as a header."},
  {num: '3', text: 'The server ignores duplicate keys (returns 409).'},
  {num: '4', text: 'Local rows deleted ONLY after confirmed 200 or 409 response.'},
  {num: '5', text: 'If network drops mid-sync, pending rows survive for next reconnection.'},
];

export default function SyncStatusScreen() {
  const navigation = useNavigation<any>();
  const [pending, setPending]       = useState(0);
  const [isOnline, setIsOnline]     = useState(false);
  const [isSyncing, setIsSyncing]   = useState(false);
  const [lastResult, setLastResult] = useState<string | null>(null);

  const borderShimmer = useRef(new Animated.Value(0)).current;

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
    const count = await getPendingCount();
    setPending(count);
    const net = await NetInfo.fetch();
    setIsOnline(!!(net.isConnected && net.isInternetReachable));
  }, []);

  useFocusEffect(useCallback(() => { refresh(); }, [refresh]));

  const handleManualSync = async () => {
    if (!isOnline) { Alert.alert('Offline', 'No network connection. Connect to sync.'); return; }
    setIsSyncing(true);
    try {
      const {attempted, succeeded, purged} = await syncPendingLogs();
      setLastResult(`Sent ${succeeded}/${attempted} · Purged ${purged}`);
      await refresh();
    } catch (err: any) {
      Alert.alert('Sync Error', err?.message ?? 'Unknown error');
    } finally { setIsSyncing(false); }
  };

  const allSynced = pending === 0;

  return (
    <SafeAreaView style={s.safe}>
      <View style={s.header}>
        <TouchableOpacity style={s.backBtn} onPress={() => navigation.goBack()}>
          <Text style={s.backBtnText}>← Back</Text>
        </TouchableOpacity>
        <Text style={s.headerTitle}>Sync Status</Text>
        <View style={{width: 60}} />
      </View>

      <ScrollView style={s.scroll} showsVerticalScrollIndicator={false} contentContainerStyle={{paddingBottom: 40}}>

        {/* Network Status Banner */}
        <View style={[s.netBanner,
          isOnline
            ? {backgroundColor: T.greenDeep, borderColor: T.borderGreen}
            : {backgroundColor: T.amberDeep, borderColor: T.borderAmber}]}>
          <View style={[s.netIndicator, {backgroundColor: isOnline ? T.green : T.amber,
            shadowColor: isOnline ? T.green : T.amber}]} />
          <View style={{flex: 1}}>
            <Text style={[s.netTitle, {color: isOnline ? T.green : T.amber}]}>
              {isOnline ? 'Network Connected' : 'Offline Mode'}
            </Text>
            <Text style={s.netSub}>
              {isOnline ? 'Ready to sync pending logs to Datalake 3.0' : 'Auth logs queued locally — will sync on reconnection'}
            </Text>
          </View>
        </View>

        {/* Stats Row */}
        <View style={s.statsRow}>
          <StatBox label="PENDING"   value={pending.toString()} accent={pending > 0 ? T.amber : T.green} />
          <StatBox label="PROTOCOL"  value="HTTPS"              accent={T.purple} />
          <StatBox label="STRATEGY"  value="Idempotent"         accent={T.green}  />
        </View>



        {/* Last Sync Result */}
        {lastResult && (
          <View style={s.resultCard}>
            <Text style={s.resultEye}>LAST SYNC RESULT</Text>
            <Text style={s.resultValue}>{lastResult}</Text>
          </View>
        )}

        {/* Sync Button */}
        <AnimatedTouch
          style={[s.syncBtn,
            {borderColor: buttonBorderColor},
            allSynced && {backgroundColor: T.greenDeep, borderColor: T.borderGreen, shadowOpacity: 0},
            (!isOnline || isSyncing) && s.syncBtnDisabled]}
          onPress={handleManualSync}
          disabled={!isOnline || isSyncing}
          activeOpacity={0.85}>
          {isSyncing
            ? <><ActivityIndicator color="#fff" /><Text style={s.syncBtnText}>  Syncing…</Text></>
            : <Text style={[s.syncBtnText, allSynced && {color: T.green}]}>
                {allSynced ? '✓  All Logs Synced' : `◉  Sync ${pending} Log${pending !== 1 ? 's' : ''} Now`}
              </Text>}
        </AnimatedTouch>

        {/* Terminal Log Console */}
        <View style={s.terminalCard}>
          <View style={s.terminalHeader}>
            <View style={s.terminalDots}>
              <View style={[s.terminalDot, {backgroundColor: '#FF5F56'}]} />
              <View style={[s.terminalDot, {backgroundColor: '#FFBD2E'}]} />
              <View style={[s.terminalDot, {backgroundColor: '#27C93F'}]} />
            </View>
            <Text style={s.terminalTitle}>zero-sync --verbose</Text>
          </View>
          <View style={s.terminalBody}>
            <Text style={s.termLine}><Text style={s.termKeyword}>$</Text> zero-sync daemon --init</Text>
            <Text style={s.termLine}><Text style={s.termMeta}>[SYS]</Text> Initializing secure tunnel connection...</Text>
            <Text style={s.termLine}><Text style={s.termMeta}>[SYS]</Text> Datalake: <Text style={s.termString}>"https://datalake.zero.network/v3"</Text></Text>
            <Text style={s.termLine}><Text style={s.termMeta}>[SYS]</Text> Protocol: <Text style={s.termKeyword}>HTTPS/TLS1.3 (ECDHE-ECDSA-AES128-GCM)</Text></Text>
            <Text style={s.termLine}><Text style={s.termMeta}>[SYS]</Text> Mode: <Text style={s.termSuccess}>Idempotent Queue</Text></Text>
            <Text style={s.termLine}><Text style={s.termMeta}>[SYS]</Text> -----------------------------------------</Text>
            <Text style={s.termLine}><Text style={s.termMeta}>[DB]</Text> Loaded <Text style={s.termSuccess}>{pending}</Text> pending authentication logs.</Text>
            {pending > 0 ? (
              <>
                <Text style={s.termLine}><Text style={s.termWarn}>[WARN]</Text> Queue has un-synced payloads. Action required.</Text>
                <Text style={s.termLine}><Text style={s.termMeta}>[TX]</Text> Ready to execute signed batch POST.</Text>
              </>
            ) : (
              <Text style={s.termLine}><Text style={s.termSuccess}>[OK]</Text> Local state matching production datalake. Synced.</Text>
            )}

            <Text style={s.termLine}><Text style={s.termKeyword}>$</Text> tail -n 4 system.log</Text>
            <Text style={s.termLine}><Text style={s.termComment}># Step 1: Logs are signed with device-backed P-256 key</Text></Text>
            <Text style={s.termLine}><Text style={s.termComment}># Step 2: Idempotency-Key UUID is attached to headers</Text></Text>
            <Text style={s.termLine}><Text style={s.termComment}># Step 3: Server ignores duplicates (avoiding double sync)</Text></Text>
            <Text style={s.termLine}><Text style={s.termComment}># Step 4: Local delete only executed on successful sync</Text></Text>
          </View>
        </View>

      </ScrollView>
    </SafeAreaView>
  );
}

function StatBox({label, value, accent}: {label: string; value: string; accent: string}) {
  return (
    <View style={[s.statBox, {borderTopColor: accent, borderTopWidth: 2}]}>
      <Text style={[s.statValue, {color: accent}]}>{value}</Text>
      <Text style={s.statLabel}>{label}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  safe:        {flex: 1, backgroundColor: T.bg, paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight : 0},
  header:      {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 14, borderBottomColor: T.border, borderBottomWidth: 1},
  backBtn:     {paddingVertical: 4},
  backBtnText: {color: T.purple, fontSize: 16, fontWeight: '600'},
  headerTitle: {color: T.text, fontSize: 17, fontWeight: '700'},
  scroll:      {flex: 1, paddingHorizontal: T.px},

  // Network banner
  netBanner:    {flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: T.r16, padding: 16, marginTop: 16, borderWidth: 1},
  netIndicator: {width: 10, height: 10, borderRadius: 5, shadowOpacity: 1, shadowRadius: 8, elevation: 4},
  netTitle:     {fontSize: 14, fontWeight: '700', marginBottom: 2},
  netSub:       {color: T.textSub, fontSize: 12, lineHeight: 18},

  // Stats
  statsRow:  {flexDirection: 'row', gap: 8, marginTop: 12},
  statBox:   {flex: 1, backgroundColor: T.surfaceHigh, borderRadius: T.r12, padding: 12, alignItems: 'center', borderColor: T.border, borderWidth: 1},
  statValue: {fontSize: 14, fontWeight: '900', marginBottom: 4, fontFamily: T.mono},
  statLabel: {fontSize: 9, color: T.textMuted, letterSpacing: 1.5, fontWeight: '700'},

  // Last result
  resultCard:  {backgroundColor: T.surfaceHigh, borderRadius: T.r12, padding: 14, marginTop: 12, borderColor: T.border, borderWidth: 1, gap: 4},
  resultEye:   {fontSize: 9, fontWeight: '800', color: T.textMuted, letterSpacing: 2},
  resultValue: {color: T.text, fontSize: 15, fontWeight: '700'},

  // Sync button
  syncBtn:         {flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8, backgroundColor: T.purpleDark, borderRadius: T.r16, paddingVertical: 16, marginTop: 14, borderColor: T.borderPurple, borderWidth: 1, shadowColor: T.purple, shadowOpacity: 0.5, shadowRadius: 16, elevation: 8},
  syncBtnDisabled: {backgroundColor: T.surfaceHigh, borderColor: T.border, shadowOpacity: 0},
  syncBtnText:     {color: '#fff', fontSize: 16, fontWeight: '700'},

  // Terminal styles
  terminalCard:   {backgroundColor: '#05050A', borderRadius: T.r16, borderWidth: 1, borderColor: T.border, marginTop: 14, overflow: 'hidden', shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 10},
  terminalHeader: {flexDirection: 'row', alignItems: 'center', backgroundColor: '#0B0B12', paddingVertical: 10, paddingHorizontal: 14, borderBottomWidth: 1, borderBottomColor: T.border},
  terminalDots:   {flexDirection: 'row', gap: 6, width: 60},
  terminalDot:    {width: 8, height: 8, borderRadius: 4},
  terminalTitle:  {color: T.textMuted, fontSize: 10, fontWeight: '700', fontFamily: T.mono, flex: 1, textAlign: 'center', marginRight: 60},
  terminalBody:   {padding: 14, gap: 4},
  termLine:       {color: '#D4D4D8', fontSize: 11, fontFamily: T.mono, lineHeight: 18},
  termKeyword:    {color: '#A78BFA', fontWeight: 'bold'},
  termMeta:       {color: '#71717A'},
  termString:     {color: '#34D399'},
  termSuccess:    {color: T.green},
  termWarn:       {color: T.amber},
  termComment:    {color: T.textMuted, fontStyle: 'italic'},
});

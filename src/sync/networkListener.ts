/**
 * Network listener — subscribes to NetInfo and triggers sync
 * whenever the device reconnects to any network.
 *
 * Returns an unsubscribe so React effects can clean it up.
 *
 * `state.isInternetReachable` is `null` on Android until the first probe
 * finishes, so we wait for an explicit `true` before syncing.
 */

import NetInfo, {type NetInfoState} from '@react-native-community/netinfo';
import {syncPendingLogs} from './syncEngine';

let unsubscribe: (() => void) | null = null;
let firstState = true;

export function startNetworkListener(): void {
  if (unsubscribe) return; // already listening
  firstState = true;

  unsubscribe = NetInfo.addEventListener((state: NetInfoState) => {
    // Skip the initial state — we already handle the first real connect in
    // App.tsx. This prevents double-trigger on cold start.
    if (firstState) {
      firstState = false;
      if (state.isConnected && state.isInternetReachable === true) {
        console.log('[NetInfo] Initial online — triggering sync');
        syncPendingLogs().catch(err => console.warn('[NetInfo] Sync error:', err));
      }
      return;
    }

    const online = state.isConnected === true && state.isInternetReachable === true;
    if (online) {
      console.log('[NetInfo] Connected — triggering sync');
      syncPendingLogs().catch(err => console.warn('[NetInfo] Sync error:', err));
    }
  });

  console.log('[NetInfo] Network listener started');
}

export function stopNetworkListener(): void {
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
    console.log('[NetInfo] Network listener stopped');
  }
}

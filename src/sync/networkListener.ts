/**
 * Network listener — subscribes to NetInfo and triggers sync
 * whenever the device reconnects to any network.
 */

import NetInfo, {NetInfoState} from '@react-native-community/netinfo';
import {syncPendingLogs} from './syncEngine';

let unsubscribe: (() => void) | null = null;

export function startNetworkListener(): void {
  if (unsubscribe) return; // already listening

  unsubscribe = NetInfo.addEventListener((state: NetInfoState) => {
    if (state.isConnected && state.isInternetReachable) {
      console.log('[NetInfo] Connected — triggering sync');
      syncPendingLogs().catch(err =>
        console.error('[NetInfo] Sync error:', err),
      );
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

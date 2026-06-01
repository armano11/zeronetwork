/**
 * Background Sync — uses react-native-background-fetch to sync
 * pending auth logs even when the app is backgrounded or closed.
 *
 * iOS:     Silent background app refresh (BGAppRefreshTask)
 * Android: JobScheduler / WorkManager via Headless Task
 *
 * Minimum interval: 15 minutes (OS-enforced floor on both platforms).
 */

import BackgroundFetch from 'react-native-background-fetch';
import {syncPendingLogs} from './syncEngine';

// ─── Configure ────────────────────────────────────────────────────────────────

export async function configureBackgroundSync(): Promise<void> {
  try {
    const status = await BackgroundFetch.configure(
      {
        minimumFetchInterval: 15,   // minutes (OS may defer)
        stopOnTerminate: false,     // continue after app killed (Android)
        startOnBoot: true,          // re-register on device reboot
        enableHeadless: true,       // Android headless task support
        requiredNetworkType: BackgroundFetch.NETWORK_TYPE_ANY,
      },
      async taskId => {
        console.log('[BgSync] Task fired:', taskId);
        try {
          const result = await syncPendingLogs();
          console.log('[BgSync] Sync result:', result);
        } catch (err) {
          console.error('[BgSync] Sync error:', err);
        }
        // CRITICAL: signal task completion to OS
        BackgroundFetch.finish(taskId);
      },
      async taskId => {
        // Timeout handler — OS killed the task, finish immediately
        console.warn('[BgSync] Task timeout:', taskId);
        BackgroundFetch.finish(taskId);
      },
    );

    console.log('[BgSync] Configured, status:', status);
  } catch (err) {
    console.error('[BgSync] Configuration failed:', err);
  }
}

// ─── Headless Task (Android only) ────────────────────────────────────────────

/**
 * Register in index.js BEFORE AppRegistry.registerComponent():
 *
 *   import { headlessTask } from './src/sync/backgroundSync';
 *   BackgroundFetch.registerHeadlessTask(headlessTask);
 */
export const headlessTask = async (event: {taskId: string; timeout: boolean}) => {
  if (event.timeout) {
    BackgroundFetch.finish(event.taskId);
    return;
  }
  try {
    await syncPendingLogs();
  } catch (err) {
    console.error('[BgSync Headless] Error:', err);
  }
  BackgroundFetch.finish(event.taskId);
};

// ─── Manual trigger (for testing) ────────────────────────────────────────────

export async function triggerBackgroundSyncNow(): Promise<void> {
  await BackgroundFetch.scheduleTask({
    taskId: 'com.zeronetwork.sync.manual',
    delay: 0,
    periodic: false,
    requiresNetworkConnectivity: true,
  });
}

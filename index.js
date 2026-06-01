/**
 * @format
 */

import {AppRegistry} from 'react-native';
import BackgroundFetch from 'react-native-background-fetch';
import App from './App';
import {name as appName} from './app.json';
import {headlessTask} from './src/sync/backgroundSync';
import * as Worklets from 'react-native-worklets';

console.log('[ZNB_DEBUG] Worklets module keys:', Object.keys(Worklets));
console.log('[ZNB_DEBUG] createWorkletRuntime exists:', typeof Worklets.createWorkletRuntime);

// Register Android headless task BEFORE AppRegistry
// This allows background sync to run even when the app is terminated
BackgroundFetch.registerHeadlessTask(headlessTask);

AppRegistry.registerComponent(appName, () => App);


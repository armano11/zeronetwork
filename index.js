/**
 * @format
 */

import 'react-native-get-random-values';
import 'react-native-gesture-handler';
import {AppRegistry} from 'react-native';
import App from './App';
import {name as appName} from './app.json';

// Background sync was intentionally removed (not in the hackathon blueprint
// and not needed for the demo). Sync runs on app foreground / reconnection
// via src/sync/networkListener.ts.

AppRegistry.registerComponent(appName, () => App);

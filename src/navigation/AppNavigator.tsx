/**
 * Root navigation stack.
 */

import React from 'react';
import {NavigationContainer} from '@react-navigation/native';
import {createNativeStackNavigator} from '@react-navigation/native-stack';

import HomeScreen from '../screens/HomeScreen';
import EnrollmentScreen from '../screens/EnrollmentScreen';
import AuthScreen from '../screens/AuthScreen';
import SyncStatusScreen from '../screens/SyncStatusScreen';
import BenchmarkScreen from '../screens/BenchmarkScreen';
import VaultScreen from '../screens/VaultScreen';

export type RootStackParamList = {
  Home: undefined;
  Enroll: undefined;
  Auth: undefined;
  SyncStatus: undefined;
  Benchmark: undefined;
  Vault: undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();

export default function AppNavigator() {
  return (
    <NavigationContainer>
      <Stack.Navigator
        initialRouteName="Home"
        screenOptions={{headerShown: false, animation: 'slide_from_right'}}>
        <Stack.Screen name="Home" component={HomeScreen} />
        <Stack.Screen name="Enroll" component={EnrollmentScreen} />
        <Stack.Screen name="Auth" component={AuthScreen} />
        <Stack.Screen name="SyncStatus" component={SyncStatusScreen} />
        <Stack.Screen name="Benchmark" component={BenchmarkScreen} />
        <Stack.Screen name="Vault" component={VaultScreen} />
      </Stack.Navigator>
    </NavigationContainer>
  );
}

package com.zeronetwork.securekey

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

/**
 * Registers the SecureKeyModule with React Native.
 *
 * Wire it into MainApplication.kt by adding `add(SecureKeyPackage())` to the
 * `packageList` argument in `getDefaultReactHost(...)`.
 */
class SecureKeyPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
    return listOf(SecureKeyModule(reactContext))
  }

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
    return emptyList()
  }
}

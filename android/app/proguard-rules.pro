# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# Add any project specific keep options here:

# ── React Native core ──────────────────────────────────────────────
-keep class com.facebook.react.** { *; }
-keep class com.facebook.hermes.** { *; }
-keep class com.facebook.jni.** { *; }

# ── TFLite (react-native-fast-tflite) ─────────────────────────────
-keep class com.tflite.** { *; }
-keep class org.tensorflow.lite.** { *; }
-dontwarn org.tensorflow.lite.**

# ── VisionCamera ───────────────────────────────────────────────────
-keep class com.mrousavy.camera.** { *; }
-keep class com.mrousavy.camera.core.** { *; }
-keep class com.mrousavy.camera.frameprocessors.** { *; }
-dontwarn com.mrousavy.camera.**

# ── Worklets (react-native-worklets / worklets-core) ──────────────
-keep class com.margelo.worklets.** { *; }
-dontwarn com.margelo.worklets.**

# ── op-sqlite ──────────────────────────────────────────────────────
-keep class com.op.sqlite.** { *; }
-dontwarn com.op.sqlite.**

# ── react-native-keychain ─────────────────────────────────────────
-keep class com.oblador.keychain.** { *; }
-dontwarn com.oblador.keychain.**

# ── react-native-gesture-handler ──────────────────────────────────
-keep class com.swmansion.gesturehandler.** { *; }
-dontwarn com.swmansion.gesturehandler.**

# ── react-native-screens ─────────────────────────────────────────
-keep class com.swmansion.rnscreens.** { *; }
-dontwarn com.swmansion.rnscreens.**

# ── react-native-safe-area-context ────────────────────────────────
-keep class com.th3rdwave.safeareacontext.** { *; }
-dontwarn com.th3rdwave.safeareacontext.**

# ── Skia ───────────────────────────────────────────────────────────
-keep class com.shopify.reactnative.skia.** { *; }
-dontwarn com.shopify.reactnative.skia.**

# ── react-native-netinfo ──────────────────────────────────────────
-keep class com.reactnativecommunity.netinfo.** { *; }
-dontwarn com.reactnativecommunity.netinfo.**

# ── react-native-background-fetch ─────────────────────────────────
-keep class com.transistorsoft.rnbackgroundfetch.** { *; }
-keep class com.transistorsoft.tsbackgroundfetch.** { *; }
-dontwarn com.transistorsoft.**

# ── Nitro modules ─────────────────────────────────────────────────
-keep class com.margelo.nitro.** { *; }
-dontwarn com.margelo.nitro.**

# ── Google ML Kit (face detector) ─────────────────────────────────
-keep class com.google.mlkit.** { *; }
-keep class com.google.android.gms.vision.** { *; }
-keep class com.google.android.gms.internal.mlkit_vision_face.** { *; }
-dontwarn com.google.mlkit.**
-keepclassmembers class com.google.mlkit.vision.face.** { *; }

# ── react-native-fast-tflite ──────────────────────────────────────
-keep class com.rnkit.fasttflite.** { *; }
-keep class org.tensorflow.lite.gpu.** { *; }
-dontwarn org.tensorflow.lite.gpu.**

# ── react-native-nitro-image ──────────────────────────────────────
-keep class com.margelo.nitro.image.** { *; }
-dontwarn com.margelo.nitro.image.**

# ── Keep JavaScript interfaces (JSI) ──────────────────────────────
-keepclassmembers class * {
    @com.facebook.react.bridge.ReactMethod *;
}
-keepclassmembers class * {
    @com.facebook.react.uimanager.annotations.ReactProp *;
}

# ── SecureKey custom native module (P-256) ────────────────────────
# The class is reflectively instantiated by ReactPackage, so R8 must
# preserve its name and members.
-keep class com.zeronetwork.securekey.** { *; }
-dontwarn com.zeronetwork.securekey.**

# MainApplication is reflectively instantiated by the Android framework.
-keep class com.zeronetwork.MainApplication { *; }

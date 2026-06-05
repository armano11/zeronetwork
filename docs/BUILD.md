# Build & Native Module Integration

This document covers the manual native-side steps that must be done on
the build machine. None of these are done by `npm install` or `pod
install` — they require opening the platform IDE or editing the
`.pbxproj` by hand.

---

## iOS — Register `SecureKeyModule.swift` + `SecureKeyModule.m`

The Swift source and the Objective-C bridge live at:

```
ios/ZeroNetwork/SecureKeyModule.swift
ios/ZeroNetwork/SecureKeyModule.m
```

They are NOT yet registered in the Xcode project file
(`ios/ZeroNetwork.xcodeproj/project.pbxproj`). Without registration,
the iOS build will compile, the app will boot, and the JS layer will
see `NativeModules.SecureKeyModule === undefined` — which is
fail-closed. `loadOrCreateKey` throws, every enrollment fails, no
auth log can be signed.

### Steps (one-time, on the build machine)

1. Open `ios/ZeroNetwork.xcworkspace` in Xcode (NOT `.xcodeproj` —
   the workspace is required because CocoaPods generates it).
2. In the project navigator, right-click the `ZeroNetwork` group
   (the yellow folder, not the blue parent).
3. **Add Files to "ZeroNetwork"…** → select both
   `SecureKeyModule.swift` and `SecureKeyModule.m`.
4. Confirm "Copy items if needed" is UNCHECKED (the files are
   already in the right place on disk).
5. Confirm "Added folders: Create groups" is selected.
6. Click **Add**.

Xcode will:
- Add both files to the `ZeroNetwork` target's **Compile Sources**
  build phase.
- Generate a synthetic bridging header on first Swift compile
  (`ZeroNetwork-Bridging-Header.h`) — accept the prompt.

If Xcode does NOT prompt for a bridging header, create one manually:

```objc
// ios/ZeroNetwork/ZeroNetwork-Bridging-Header.h
#import <React/RCTBridgeModule.h>
```

And set **Build Settings → Swift Compiler – General → Objective-C
Bridging Header** to `ZeroNetwork/ZeroNetwork-Bridging-Header.h`.

### Verify

```sh
# After rebuilding, in the iOS simulator:
node -e 'console.log(require("ios/ZeroNetwork/SecureKeyModule.swift"))'
# (this won't actually run — it's just to remind you the file exists)

# Better: in the booted app, open the Enrollment screen.
# The status line should read "Secure Enclave" (not "iOS Keychain (no P-256 module linked)").
```

---

## iOS — Privacy Manifest

`ios/ZeroNetwork/PrivacyInfo.xcprivacy` is currently minimal. Add
these entries before shipping to the App Store (Apple's
2024-05-01 deadline required this for any app using ML Kit):

```xml
<key>NSPrivacyAccessedAPITypes</key>
<array>
  <dict>
    <key>NSPrivacyAccessedAPIType</key>
    <string>NSPrivacyAccessedAPICategoryUserDefaults</string>
    <key>NSPrivacyAccessedAPITypeReasons</key>
    <array>
      <string>CA92.1</string>  <!-- App functionality -->
    </array>
  </dict>
  <dict>
    <key>NSPrivacyAccessedAPIType</key>
    <string>NSPrivacyAccessedAPICategoryFileTimestamp</string>
    <key>NSPrivacyAccessedAPITypeReasons</key>
    <array>
      <string>C617.1</string>  <!-- Display to user -->
    </array>
  </dict>
  <dict>
    <key>NSPrivacyAccessedAPIType</key>
    <string>NSPrivacyAccessedAPICategoryDiskSpace</string>
    <key>NSPrivacyAccessedAPITypeReasons</key>
    <array>
      <string>E174.1</string>  <!-- App functionality -->
    </array>
  </dict>
</array>
```

The `react-native-vision-camera-face-detector` ML Kit integration
triggers the `NSPrivacyAccessedAPICategoryUserDefaults` rule. If
Apple's static analyser rejects the upload, add the
`NSPrivacyTracking` and `NSPrivacyCollectedDataTypes` blocks too.

---

## Android — already wired

- `SecureKeyModule.kt` and `SecureKeyPackage.kt` are referenced
  from `MainApplication.kt`'s `getPackages()` override.
- The AndroidManifest declares `CAMERA`, `USE_BIOMETRIC`,
  `FOREGROUND_SERVICE_DATA_SYNC`, and `POST_NOTIFICATIONS`.
- `build.gradle` (app) already excludes the `.tflite` files from
  the AAPT `res` step (they're loaded via mmap, not as Android
  resources) and marks them `noCompress`.
- `abiFilters "arm64-v8a", "x86_64"` matches the target device
  (arm64) plus the Android Studio emulator (x86_64).

No further action required on the Android side. Rebuild and ship.

---

## Models — runtime integrity check

The app verifies the TFLite magic bytes (`TFL3` at file offset 4)
on every model load. A truncated or corrupted `.tflite` (e.g. from
an aborted download) cannot reach the interpreter.

If the magic check fails, `getInferenceMode()` returns `'demo'`
and the UI shows the yellow "DEMO MODE" banner. The app does NOT
crash.

The expected SHA-256 hashes are in `assets/models/README.md` and
should be re-verified by `scripts/convert_models.py --verify`
before each release.

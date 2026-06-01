# Security & Native Module Wiring

This document covers everything that has to be true **outside the
JavaScript layer** for ZeroNetwork to actually be a hardware-backed
P-256 biometric system. If any section below is not satisfied, the JS
fails-closed (refuses to insert unsigned auth logs) — but the user
experience is broken, so we document the fix here.

---

## 1. Native P-256 ECDSA modules

The React Native bridge is a **thin proxy** over two platform-native
implementations of the same surface:

| Method              | iOS (Secure Enclave)                                  | Android (AndroidKeyStore)        |
|---------------------|-------------------------------------------------------|----------------------------------|
| `loadOrCreateKey`   | `SecKeyCreateRandomKey` with `kSecAttrTokenIDSecureEnclave` | `KeyPairGenerator("EC", "AndroidKeyStore")` |
| `sign`              | `SecKeyCreateSignature(..., .ecdsaSignatureMessageX962SHA256)` | `Signature.getInstance("SHA256withECDSA")` |
| `exportPublicKey`   | SEC1-encoded via `SecKeyCopyExternalRepresentation`   | SEC1 from SPKI (strip 0x04 + 65B) |
| `isHardwareBacked`  | `kSecAttrTokenIDSecureEnclave` present                | `packageManager.hasSystemFeature("android.hardware.strongbox")` |
| `hardwareLabel`     | "Secure Enclave" / "Software (Simulator)"             | "TEE (AndroidKeyStore)" / "StrongBox" |
| `deleteKey`         | `SecItemDelete` with the per-user keychain query      | `KeyStore.deleteEntry(alias)`    |
| `getKeyId`          | `UserDefaults` integer keyed on userId                 | `SharedPreferences` integer      |

Both modules export under the **same** RN name: `SecureKeyModule`. The
JS side calls `NativeModules.SecureKeyModule.{method}(...)`.

---

## 2. iOS — Xcode wiring (the most common silent failure)

The `.swift` and `.m` files must be **members of the Xcode target's
Compile Sources build phase**, otherwise the bridge does not register
and `NativeModules.SecureKeyModule` is `undefined`. Metro will not
catch this — only a clean Xcode build will.

### 2.1 Add the files to the target

1. Open the workspace, **not** the project:
   ```
   open ios/ZeroNetwork.xcworkspace
   ```
2. In the Project Navigator, right-click the `ZeroNetwork` group →
   **Add Files to "ZeroNetwork"…** → select BOTH:
   - `ios/ZeroNetwork/SecureKeyModule.swift`
   - `ios/ZeroNetwork/SecureKeyModule.m`
3. In the dialog, tick **"Add to target: ZeroNetwork"** and confirm
   **"Copy items if needed"** is OFF (they are already in the project
   tree).
4. Select the `ZeroNetwork` target → **Build Phases** → **Compile
   Sources** → confirm both files appear. If they do not, drag them
   in from the Project Navigator.

### 2.2 Verify the bridging header

Xcode auto-prompts you to create one when you add a `.swift` file to an
Objective-C project. Confirm:

- **Build Settings** → **Objective-C Bridging Header** =
  `ZeroNetwork/ZeroNetwork-Bridging-Header.h`
- The header `#import <React/RCTBridgeModule.h>`

### 2.3 Verify `@objc` on every method

If any method is missing the `@objc` decorator, it is invisible to the
RN bridge and the JS call will fail with
`undefined is not a function` (which looks like a JS bug, not a native
one). Confirm the seven methods in
`ios/ZeroNetwork/SecureKeyModule.swift` all have:

```swift
@objc func loadOrCreateKey(_ userId: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock)
@objc func sign(_ userId: String, payload: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock)
@objc func exportPublicKey(_ userId: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock)
@objc func isHardwareBacked(_ userId: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock)
@objc func hardwareLabel(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock)
@objc func deleteKey(_ userId: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock)
@objc func getKeyId(_ userId: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock)
```

### 2.4 iOS Simulator fallback

`Secure Enclave` is **not** available in the iOS Simulator. The Swift
module detects `targetEnvironment(simulator)` and falls back to a
software-backed key with the label `Software (iOS Simulator — no
Secure Enclave)`. This is a transparent fallback for dev — on a real
device the key is in the Secure Enclave.

### 2.5 Verify the build

```bash
cd ios && xcodebuild -workspace ZeroNetwork.xcworkspace \
    -scheme ZeroNetwork -configuration Debug -sdk iphonesimulator \
    -derivedDataPath build clean build | xcbeautify
```

Watch for `Compiling SecureKeyModule.swift` and
`Compiling SecureKeyModule.m` in the log.

---

## 3. Android — Gradle wiring

### 3.1 File location

```
android/app/src/main/java/com/zeronetwork/securekey/
    SecureKeyModule.kt
    SecureKeyPackage.kt
```

### 3.2 Register the package

`MainApplication.kt` (or `MainApplication.java`) must register the
package in `getPackages()`:

```kotlin
override fun getPackages(): List<ReactPackage> =
    PackageList(this).packages.apply {
        add(SecureKeyPackage())
    }
```

### 3.3 StrongBox is OFF by default — and why

The previous version of `SecureKeyModule.kt` called
`setIsStrongBoxBacked(true)` inside a `try` block. **This is unsafe on
many real devices.**

The failure mode is: on a device with a missing or broken StrongBox
HAL, `setIsStrongBoxBacked(true)` does not raise a clean Java
exception. It triggers a fatal hardware-level `KeyStoreException`
deep in the `keystore2` daemon that is not catchable from Java, and
the entire app process is killed instantly. A crash during enrollment
on the user's only device means they cannot enroll at all, and the
only recovery is `adb uninstall com.zeronetwork`.

The current module **never** calls `setIsStrongBoxBacked(true)`
unless the constant `STRONGBOX_ENABLED = true` is flipped at compile
time AND the device advertises the feature. By default, all keys
are generated in the AndroidKeyStore, which is **TEE-backed** on
every Android 6+ device with a Trusted Execution Environment —
virtually every shipping phone since 2018. The `hardwareLabel()`
method returns `TEE (AndroidKeyStore)` in this case, which is still
a true hardware-backed key and counts for the hackathon rubric.

If you want to opt in to StrongBox on a known-good device (Pixel 3+):

1. Confirm the device actually has working StrongBox hardware:
   ```bash
   adb shell pm list features | grep strongbox
   ```
   If the result is `feature:android.hardware.strongbox`, the
   feature bit is set. Note: this can return `true` on devices where
   the underlying StrongBox HAL is broken. There is no public
   `PackageManager` API to verify it works without trying to use it.
2. Flip `STRONGBOX_ENABLED = true` in `SecureKeyModule.kt`.
3. Rebuild and test on that specific device. If the app crashes
   during enrollment, flip it back to `false`.

### 3.4 aaptOptions — required for mmap'd `.tflite`

`android/app/build.gradle` must include:

```gradle
android {
    …
    aaptOptions {
        noCompress "tflite"
        noCompress "lite"
    }
}
```

This lets `react-native-fast-tflite` `mmap()` the model file directly
from the APK. Without it, the model is decompressed to disk on first
load, which is ~10× slower and doubles the resident memory.

### 3.5 Verify the build

```bash
cd android && ./gradlew clean
cd .. && npx react-native run-android
```

In logcat, look for:
```
SecureKeyModule    I  loadOrCreateKey called for userId=…
```

---

## 4. Database schema migration

The `auth_logs` table includes the columns `public_key`, `key_id`,
`signature`, and `created_at` (plus the original blueprint columns).
On dev builds, `src/database/schema.ts` opens with
`DROP TABLE IF EXISTS auth_logs;` and `DROP TABLE IF EXISTS enrolled_users;`
before the `CREATE TABLE` statements.

**This is destructive.** It is the right choice for a hackathon where
enrolled users can be re-registered in 30 seconds, but it is NOT a
production migration strategy.

### Production migration plan (TODO before any real release)

Replace the `DROP TABLE` statements with a versioned migration:

```sql
PRAGMA user_version = 1;
-- On boot, read user_version, run migrations, then write back the
-- new version. The first migration is the blueprint's auth_logs
-- schema; subsequent migrations add columns without destructive
-- resets.
```

For now (dev only): re-enrollment after every build is the intended
flow.

---

## 5. TFLite dtype alignment

The conversion script (`scripts/convert_models.py`) defaults to
**float32** for the EdgeFace-XS model, matching
`src/ai/modelManifest.ts` (`EDGEFACE.input.dtype = 'float32'`).
After conversion, the script prints the **actual** input/output
dtype of the model so the developer can verify the match.

### The silent-garbage failure mode

If you change the conversion to `int8` (smaller model, ~4× faster)
and forget to update `modelManifest.ts`, the JS-side
`getInputBuffer()` will still emit float32 pixels. The TFLite
runtime will accept the buffer (no type error) and produce an
embedding, but the embedding will be **garbage** because the
quantization parameters (scale, zero-point) are wrong for a float32
input.

Symptoms:
- App appears to work (no errors, no crashes)
- Authentication fails for **every** user
- `auth_logs` accumulates `result=fail_match` rows with similarity
  values that hover near 0 regardless of the face

The fix is always:
1. Run `python scripts/convert_models.py --quant float32` (the
   default) — OR
2. Update `modelManifest.ts` to match the dtype you converted to,
   and update `getInputBuffer()` (it already handles float32,
   int8, uint8, float16 — but the quantization parameters in the
   manifest are what determine the conversion).

The script prints the truth after conversion. Paste those values
into the manifest. No surprises.

---

## 6. Verification checklist (before shipping)

1. [ ] `npx tsc --noEmit` passes with 0 errors
2. [ ] Boot screen shows `STEP 2: DETECT HARDWARE P-256 → OK` (not
       `Native module NOT linked`)
3. [ ] The boot screen does **not** show the red
       `⛔ NATIVE P-256 MODULE NOT LINKED` banner
4. [ ] `HomeScreen` shows `Hardware: Secure Enclave` (iOS device) or
       `Hardware: TEE (AndroidKeyStore)` / `StrongBox` (Android)
5. [ ] `assets/models/edgeface_xs.tflite` exists, is **not** the
       legacy hash `c4149e63f56056d9a564ceed1d96a84d7a50d90b0ff1da01f72afabe752ef097`,
       and its dtype matches the manifest
6. [ ] Enroll a user, then authenticate as the same user, then
       `sqlite3`-inspect the device database and confirm `auth_logs`
       has a row with non-null `signature BLOB`, `public_key` of
       exactly 65 bytes (SEC1 uncompressed), and `key_id = 0`
7. [ ] Airplane mode the device → enroll still works, auth still
       works, `sync_status` rows are `pending`
8. [ ] Reconnect → `sync_status` flips to `synced` within a few
       seconds, Datalake 3.0 receives the JSON with `signature`
       field

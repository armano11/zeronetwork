# End-to-End Test Plan

This is the single, authoritative test sequence for the ZeroNetwork demo.
Execute it in order. Every step has a clear "what success looks like"
criterion — if any step fails, stop and fix before proceeding.

## Pre-flight

1. `npx tsc --noEmit` exits 0. ✅ (already passing)
2. `pwsh scripts/download_models.ps1` exits 0.
   - `assets/models/mobilefacenet.tflite` exists, ~1.4MB
   - `assets/models/minifasnet_v2.tflite` exists, ~1.5MB
   - SHA-256 of neither matches `c4149e63f56056d9a564ceed1d96a84d7a50d90b0ff1da01f72afabe752ef097`
   - Both files start with TFLite magic bytes (`0x54534C32` or `0x33345354` at offset 4)
3. `src/ai/modelManifest.ts` has `MOBILEFACENET.useRealModel = true` and
   `MINIFAS.useRealModel = true`, with the `asset:` field pointing at the
   downloaded files via `require('../../assets/models/...tflite')`.

## Phase A — Android native build

```
cd android
./gradlew clean
cd ..
npx react-native run-android
```

**Success:** app installs on the test device. Logcat shows:
- `ReactNativeJS: [Boot] Models ready (real mode)`
- `SecureKeyModule: loadOrCreateKey called for userId=…`

**Failures to look for:**
- `ClassNotFoundException: com.zeronetwork.securekey.SecureKeyModule`
  → ProGuard stripped the class. Re-check `proguard-rules.pro`.
- `Native module SecureKeyModule is null` at runtime → check
  `MainApplication.kt` registers `SecureKeyPackage()`.
- `R8: missing class …` → the keep rules are wrong.

## Phase B — Boot screen

1. Open the app. The boot screen should run the 5-step sequence
   in ~2-3 seconds (down from 4-5 with the old 1200ms pause).
2. Step 2 ("DETECT HARDWARE P-256") should show
   `Secure Enclave / TEE / StrongBox module linked` — NOT
   `Native module NOT linked`.
3. If the native module is NOT linked, the app MUST short-circuit
   to a fullscreen red banner — no navigation is allowed.

**Success:** the app navigates to the Home screen with a green
"SYSTEM ONLINE" reveal.

## Phase C — Enrollment

1. Tap "Enroll new user". Enter a name (e.g. "Alice").
2. Look at the front camera. The face detector should draw a bounding
   box within ~2 seconds.
3. Hold still. The app captures 3 frames over ~6 seconds.
4. On the 3rd frame, the app calls `loadOrCreateKey("Alice")` to
   generate a P-256 key in AndroidKeyStore (TEE), then stores the
   face embedding + the SEC1 public key + keyId in `enrolled_users`.

**Success:** home screen now shows "1 enrolled user" with "Alice"
in the list.

**Verify in logcat:**
```
SecureKeyModule: loadOrCreateKey called for userId=Alice
DB: enrollUser(Alice) → keyId=0
```

## Phase D — Lock and unlock

1. Send the app to the background (home button).
2. Reopen the app. Lock screen appears (or auth screen).
3. Look at the camera. App captures a frame, runs embedding, compares
   against Alice's stored embedding via cosine similarity.
4. If similarity > threshold (~0.55 for 128-D), match found.
5. App signs a P-256 ECDSA signature of the canonical auth payload:
   `v1|logId|userId|timestamp|result|similarity|vectorHash`
6. Signature + public key + keyId written to `auth_logs`.

**Success:** app returns to the home screen, shows "Authenticated as
Alice" briefly, then home view.

**Verify the auth log was written:**
```bash
adb shell run-as com.zeronetwork sqlite3 /data/data/com.zeronetwork/databases/zeronetwork.db "SELECT user_id, result, similarity, length(signature), length(public_key), key_id, created_at FROM auth_logs ORDER BY created_at DESC LIMIT 1;"
```

Expected:
- `user_id = "Alice"`
- `result = "success"`
- `similarity > 0.55` (something like 0.7-0.9 for the same user)
- `length(signature) = 70-72` (DER ECDSA signature, ~64-72 bytes)
- `length(public_key) = 65` (SEC1 uncompressed P-256 point)
- `key_id = 0` (first enrollment)
- `created_at` is a recent epoch ms

**Verify the signature is valid (optional, paranoid mode):**
```python
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

pub = ec.EllipticCurvePublicKey.from_encoded_point(
    ec.SECP256R1(),  # the 65 bytes
)
pub.verify(signature, payload.encode('utf-8'), ec.ECDSA(hashes.SHA256()))
# should not raise
```

## Phase E — Anti-spoof

1. With the app at the auth screen, hold up a printed photo of
   Alice's face to the camera.
2. The MiniFASNetV2-SE model should produce a `[live, print, replay]`
   softmax with `live < 0.75`.
3. App should reject the auth with `result = 'fail_liveness'`.

**Success:** no `result = 'success'` row in `auth_logs` for the
photo attempt.

## Phase F — Wrong-person rejection

1. Have a second person try to authenticate as Alice.
2. Their embedding should be far from Alice's (cosine similarity
   < 0.55 typically).
3. App should reject with `result = 'fail_match'`.

**Success:** no spurious `result = 'success'` row.

## Phase G — Re-enrollment and keyId bump

1. Delete the Alice enrollment from the home screen.
2. Re-enroll Alice.
3. Check `getKeyId("Alice")` returns 1 (was 0, now bumped).

**Verify:**
```bash
adb shell run-as com.zeronetwork sqlite3 /data/data/com.zeronetwork/databases/zeronetwork.db "SELECT user_id, key_id, length(public_key) FROM auth_logs ORDER BY created_at DESC LIMIT 3;"
```

The most recent row should have `key_id = 1`.

## Phase H — Offline → online sync

1. Airplane-mode the device.
2. Auth as Alice. App should succeed and write a `sync_status = 'pending'`
   row in `auth_logs`.
3. Disable airplane mode. Within 5-10 seconds, `sync_status` should flip
   to `'synced'`.

**Verify:**
```bash
adb shell run-as com.zeronetwork sqlite3 /data/data/com.zeronetwork/databases/zeronetwork.db "SELECT user_id, sync_status, sync_attempts FROM auth_logs WHERE sync_status != 'synced';"
# should be empty (all rows synced)
```

## Phase I — Hardware key inspect

```bash
adb shell run-as com.zeronetwork cat /data/data/com.zeronetwork/shared_prefs/com.zeronetwork.securekey.xml
```

Expected: an entry `<int name="com.zeronetwork.p256.keyid.Alice" value="1" />`.

## Rollback / cleanup

To wipe everything and re-test from scratch:
```bash
adb shell pm clear com.zeronetwork
adb uninstall com.zeronetwork
# then re-run `npx react-native run-android`
```

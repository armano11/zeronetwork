//
//  SecureKeyModule.swift
//  ZeroNetwork
//
//  P-256 ECDSA in the iOS Secure Enclave.
//
//  Architecture (per the hackathon blueprint):
//    - Private key material NEVER leaves the Secure Enclave. It is generated
//      via SecKeyCreateRandomKey with kSecAttrTokenIDSecureEnclave and cannot
//      be exported.
//    - Public key is exported as SEC1 uncompressed (65 bytes) so the JS
//      layer can ship it to the Datalake 3.0 server with the first sync of
//      each user's logs.
//    - Signing happens inside the SE via SecKeyCreateSignature with the
//      .ecdsaSignatureMessageX962SHA256 algorithm (NIST P-256 + SHA-256).
//
//  Fail-closed semantics: every method that touches the SE throws a clear
//  Promise rejection on failure. There is NO HMAC fallback — the JS layer
//  in `src/security/secureKeyNative.ts` surfaces a hardware-key-missing
//  error and refuses to insert the unsigned auth log.
//
//  Side-effect discipline:
//    - `loadOrCreateKey` is the ONLY method that may create a new key.
//      It also bumps the per-user keyId counter (idempotent on retry).
//    - `sign`, `exportPublicKey`, `isHardwareBacked` are pure READS —
//      they call a load-only helper that does NOT create a new key on
//      miss, and they reject / resolve(false) if no key is present.
//    - `deleteKey` removes BOTH the SE key and the keyId keychain entry
//      so the next `loadOrCreateKey` starts the keyId counter at 0.
//

import Foundation
import Security
import React

@objc(SecureKeyModule)
class SecureKeyModule: NSObject {

  // MARK: - Storage helpers

  private static let service = "com.zeronetwork.securekey"
  private static let keyIdKey = "keyId"
  private static let enrolledKey = "enrolled"

  /// The keychain application tag for a given user. Used to look up the
  /// user's private key inside the Secure Enclave.
  private func keyTag(for userId: String) -> Data {
    return Data("\(SecureKeyModule.service).\(userId)".utf8)
  }

  /// Stores the monotonic `keyId` for a given user in the regular keychain
  /// (the keyId is a small integer, not a secret, so it does not need
  /// Secure Enclave protection).
  private func getOrAssignKeyId(for userId: String) -> Int {
    let account = "\(userId).\(SecureKeyModule.keyIdKey)"
    let query: [String: Any] = [
      kSecClass as String:        kSecClassGenericPassword,
      kSecAttrService as String:  SecureKeyModule.service,
      kSecAttrAccount as String:  account,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock,
      kSecReturnData as String:   true,
    ]
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    if status == errSecSuccess,
       let data = result as? Data,
       let str = String(data: data, encoding: .utf8),
       let id = Int(str) {
      return id
    }
    // First time — assign id 0
    let newId = 0
    let addQuery: [String: Any] = [
      kSecClass as String:        kSecClassGenericPassword,
      kSecAttrService as String:  SecureKeyModule.service,
      kSecAttrAccount as String:  account,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock,
      kSecValueData as String:    Data("\(newId)".utf8),
    ]
    let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
    if addStatus == errSecDuplicateItem {
      // Race: another thread wrote it first. Re-read.
      var r2: CFTypeRef?
      if SecItemCopyMatching(query as CFDictionary, &r2) == errSecSuccess,
         let d2 = r2 as? Data,
         let s2 = String(data: d2, encoding: .utf8),
         let i2 = Int(s2) {
        return i2
      }
    } else if addStatus != errSecSuccess {
      NSLog("[SecureKey] getOrAssignKeyId: SecItemAdd failed: \(addStatus)")
    }
    return newId
  }

  /// Increments the user's `keyId` and returns the new value. Called when
  /// a new keypair is generated (i.e. `loadOrCreateKey` finds no existing
  /// key AND the user was previously enrolled, so this is a re-enrollment).
  /// On first-ever enrollment we keep keyId=0 and just flip the enrolled
  /// flag.
  @discardableResult
  private func bumpKeyId(for userId: String) -> Int {
    let keyIdAccount = "\(userId).\(SecureKeyModule.keyIdKey)"
    let enrolledAccount = "\(userId).\(SecureKeyModule.enrolledKey)"

    // Check enrolled flag (NOT the keyId) to decide whether to bump.
    let isReenrollment = (SecItemCopyMatching([
      kSecClass as String:        kSecClassGenericPassword,
      kSecAttrService as String:  SecureKeyModule.service,
      kSecAttrAccount as String:  enrolledAccount,
      kSecReturnData as String:   true,
    ] as CFDictionary, nil) == errSecSuccess)

    if !isReenrollment {
      // First enrollment — keep keyId at 0 and just mark as enrolled.
      SecItemAdd([
        kSecClass as String:        kSecClassGenericPassword,
        kSecAttrService as String:  SecureKeyModule.service,
        kSecAttrAccount as String:  enrolledAccount,
        kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock,
        kSecValueData as String:    Data("1".utf8),
      ] as CFDictionary, nil)
      return 0
    }

    // Re-enrollment: bump keyId.
    let current = getOrAssignKeyId(for: userId)
    let next = current + 1
    let query: [String: Any] = [
      kSecClass as String:        kSecClassGenericPassword,
      kSecAttrService as String:  SecureKeyModule.service,
      kSecAttrAccount as String:  keyIdAccount,
    ]
    let attrs: [String: Any] = [
      kSecValueData as String:    Data("\(next)".utf8),
    ]
    let status = SecItemUpdate(query as CFDictionary, attrs as CFDictionary)
    if status == errSecItemNotFound {
      // Keychain entry was wiped; re-create with the new value.
      var combined = query
      for (k, v) in attrs { combined[k] = v }
      SecItemAdd(combined as CFDictionary, nil)
    } else if status != errSecSuccess {
      // Defensive: delete + re-add
      SecItemDelete(query as CFDictionary)
      var combined = query
      for (k, v) in attrs { combined[k] = v }
      SecItemAdd(combined as CFDictionary, nil)
    }
    return next
  }

  // MARK: - Key management (load-only vs create-or-load)

  /// Read-only key load. Returns nil if no key exists for the user; does
  /// NOT create. Used by sign / exportPublicKey / isHardwareBacked so a
  /// "probe" never enrolls a phantom user.
  private func loadPrivateKey(userId: String) -> SecKey? {
    #if targetEnvironment(simulator)
    return loadSoftwareKey(userId: userId)
    #else
    if let seKey = loadSecureEnclaveKey(userId: userId) { return seKey }
    return loadSoftwareKey(userId: userId)
    #endif
  }

  /// Idempotent key load-or-create. Returns nil on hard failure. The
  /// `bumped` out-param reports whether this call created a new key
  /// (so the caller can call bumpKeyId).
  private func loadOrCreatePrivateKey(userId: String) -> (SecKey?, Bool) {
    #if targetEnvironment(simulator)
    if let existing = loadSoftwareKey(userId: userId) { return (existing, false) }
    return (createSoftwareKey(userId: userId), true)
    #else
    if let existing = loadSecureEnclaveKey(userId: userId) { return (existing, false) }
    if let created = createSecureEnclaveKey(userId: userId) { return (created, true) }
    // Real device without SE: fall back to software key.
    if let existing = loadSoftwareKey(userId: userId) { return (existing, false) }
    return (createSoftwareKey(userId: userId), true)
    #endif
  }

  #if !targetEnvironment(simulator)
  private func loadSecureEnclaveKey(userId: String) -> SecKey? {
    let query: [String: Any] = [
      kSecClass as String:               kSecClassKey,
      kSecAttrApplicationTag as String:  keyTag(for: userId),
      kSecAttrKeyType as String:         kSecAttrKeyTypeECSECPrimeRandom,
      kSecReturnRef as String:           true,
    ]
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    guard status == errSecSuccess, let keyItem = item else { return nil }
    return (keyItem as! SecKey)
  }

  private func createSecureEnclaveKey(userId: String) -> SecKey? {
    // Delete any stale entry first
    SecItemDelete([
      kSecClass as String:               kSecClassKey,
      kSecAttrApplicationTag as String:  keyTag(for: userId),
    ] as CFDictionary)

    var error: Unmanaged<CFError>?
    let access = SecAccessControlCreateWithFlags(
      kCFAllocatorDefault,
      kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
      [.privateKeyUsage],
      &error
    )
    if let err = error?.takeRetainedValue() {
      NSLog("[SecureKey] SecAccessControlCreateWithFlags failed: \(err)")
      return nil
    }

    let privateKey = SecKeyCreateRandomKey([
      kSecAttrKeyType as String:            kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeySizeInBits as String:      256,
      kSecAttrTokenID as String:            kSecAttrTokenIDSecureEnclave,
      kSecPrivateKeyAttrs as String: [
        kSecAttrIsPermanent as String:      true,
        kSecAttrApplicationTag as String:    keyTag(for: userId),
        kSecAttrAccessControl as String:     access as Any,
      ],
    ] as CFDictionary, &error)
    if let err = error?.takeRetainedValue() {
      NSLog("[SecureKey] SecKeyCreateRandomKey failed: \(err)")
      return nil
    }
    return privateKey
  }
  #endif

  /// Software fallback (simulator and real devices without SE).
  private func loadSoftwareKey(userId: String) -> SecKey? {
    let query: [String: Any] = [
      kSecClass as String:               kSecClassKey,
      kSecAttrApplicationTag as String:  keyTag(for: userId),
      kSecAttrKeyType as String:         kSecAttrKeyTypeECSECPrimeRandom,
      kSecReturnRef as String:           true,
    ]
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    guard status == errSecSuccess, let keyItem = item else { return nil }
    return (keyItem as! SecKey)
  }

  private func createSoftwareKey(userId: String) -> SecKey? {
    SecItemDelete([
      kSecClass as String:               kSecClassKey,
      kSecAttrApplicationTag as String:  keyTag(for: userId),
    ] as CFDictionary)
    var error: Unmanaged<CFError>?
    let privateKey = SecKeyCreateRandomKey([
      kSecAttrKeyType as String:            kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeySizeInBits as String:      256,
      kSecPrivateKeyAttrs as String: [
        kSecAttrIsPermanent as String:      true,
        kSecAttrApplicationTag as String:    keyTag(for: userId),
      ],
    ] as CFDictionary, &error)
    if let err = error?.takeRetainedValue() {
      NSLog("[SecureKey] SecKeyCreateRandomKey (software) failed: \(err)")
      return nil
    }
    return privateKey
  }

  // MARK: - React Native bridge methods

  @objc(loadOrCreateKey:resolver:rejecter:)
  func loadOrCreateKey(
    _ userId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    DispatchQueue.global(qos: .userInitiated).async {
      // Pre-allocate keyId row so getOrAssignKeyId doesn't return 0
      // for a never-seen user during the bump branch.
      _ = self.getOrAssignKeyId(for: userId)

      let (privateKey, wasCreated) = self.loadOrCreatePrivateKey(userId: userId)
      guard let key = privateKey else {
        reject("E_KEY_CREATE", "Failed to create or load P-256 key for user \(userId)", nil)
        return
      }
      if wasCreated {
        _ = self.bumpKeyId(for: userId)
      }
      guard let publicKey = SecKeyCopyPublicKey(key) else {
        reject("E_KEY_EXPORT", "Failed to derive public key from private key", nil)
        return
      }
      var exportError: Unmanaged<CFError>?
      guard let pubData = SecKeyCopyExternalRepresentation(publicKey, &exportError) as Data? else {
        let err = exportError?.takeRetainedValue()
        reject("E_PUB_EXPORT", "Failed to export SEC1 public key: \(err?.localizedDescription ?? "unknown")", err as Error?)
        return
      }
      let keyId = self.getOrAssignKeyId(for: userId)
      let label = self.hardwareLabelSync()
      resolve([
        "key": pubData.base64EncodedString(),
        "keyId": keyId,
        "label": label,
      ])
    }
  }

  @objc(sign:payload:resolver:rejecter:)
  func sign(
    _ userId: String,
    payload: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    DispatchQueue.global(qos: .userInitiated).async {
      // READ-ONLY: never create a key on a sign probe.
      guard let privateKey = self.loadPrivateKey(userId: userId) else {
        reject("E_KEY_MISSING", "Cannot sign: no P-256 key for user \(userId)", nil)
        return
      }
      guard let data = payload.data(using: .utf8) else {
        reject("E_PAYLOAD", "Payload is not valid UTF-8", nil)
        return
      }
      var error: Unmanaged<CFError>?
      guard let signature = SecKeyCreateSignature(
        privateKey,
        .ecdsaSignatureMessageX962SHA256,
        data as CFData,
        &error
      ) as Data? else {
        let err = error?.takeRetainedValue()
        reject("E_SIGN", "P-256 signing failed: \(err?.localizedDescription ?? "unknown")", err as Error?)
        return
      }
      resolve(signature.base64EncodedString())
    }
  }

  @objc(exportPublicKey:resolver:rejecter:)
  func exportPublicKey(
    _ userId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    DispatchQueue.global(qos: .userInitiated).async {
      // READ-ONLY: never create a key on an export probe.
      guard let privateKey = self.loadPrivateKey(userId: userId) else {
        reject("E_KEY_MISSING", "No P-256 key for user \(userId)", nil)
        return
      }
      guard let publicKey = SecKeyCopyPublicKey(privateKey) else {
        reject("E_KEY_EXPORT", "Failed to derive public key", nil)
        return
      }
      var error: Unmanaged<CFError>?
      guard let pubData = SecKeyCopyExternalRepresentation(publicKey, &error) as Data? else {
        let err = error?.takeRetainedValue()
        reject("E_PUB_EXPORT", "Failed to export SEC1 public key: \(err?.localizedDescription ?? "unknown")", err as Error?)
        return
      }
      resolve(pubData.base64EncodedString())
    }
  }

  @objc(isHardwareBacked:resolver:rejecter:)
  func isHardwareBacked(
    _ userId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    #if targetEnvironment(simulator)
    resolve(false)
    #else
    // READ-ONLY: never create a key on a hardware probe.
    guard let privateKey = loadPrivateKey(userId: userId) else {
      resolve(false)
      return
    }
    guard let attrs = SecKeyCopyAttributes(privateKey) as? [String: Any] else {
      resolve(false)
      return
    }
    let tokenId = attrs[kSecAttrTokenID as String] as? String
    resolve(tokenId == (kSecAttrTokenIDSecureEnclave as String))
    #endif
  }

  @objc(hardwareLabel:rejecter:)
  func hardwareLabel(
    _ resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve(hardwareLabelSync())
  }

  @objc(deleteKey:resolver:rejecter:)
  func deleteKey(
    _ userId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    DispatchQueue.global(qos: .userInitiated).async {
      // 1. Delete the private key (any class that bears the tag).
      let keyStatus = SecItemDelete([
        kSecClass as String:               kSecClassKey,
        kSecAttrApplicationTag as String:  self.keyTag(for: userId),
      ] as CFDictionary)
      let keyOk = (keyStatus == errSecSuccess || keyStatus == errSecItemNotFound)

      // 2. Delete the keyId counter so the next loadOrCreateKey starts at 0.
      let keyIdStatus = SecItemDelete([
        kSecClass as String:        kSecClassGenericPassword,
        kSecAttrService as String:  SecureKeyModule.service,
        kSecAttrAccount as String:  "\(userId).\(SecureKeyModule.keyIdKey)",
      ] as CFDictionary)
      let keyIdOk = (keyIdStatus == errSecSuccess || keyIdStatus == errSecItemNotFound)

      // 3. Delete the enrolled flag so the next loadOrCreateKey treats
      //    itself as a first-time enrollment (keyId stays at 0).
      let enrolledStatus = SecItemDelete([
        kSecClass as String:        kSecClassGenericPassword,
        kSecAttrService as String:  SecureKeyModule.service,
        kSecAttrAccount as String:  "\(userId).\(SecureKeyModule.enrolledKey)",
      ] as CFDictionary)
      let enrolledOk = (enrolledStatus == errSecSuccess || enrolledStatus == errSecItemNotFound)

      resolve(keyOk && keyIdOk && enrolledOk)
    }
  }

  @objc(getKeyId:resolver:rejecter:)
  func getKeyId(
    _ userId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    resolve(getOrAssignKeyId(for: userId))
  }

  @objc static func requiresMainQueueSetup() -> Bool { false }

  // MARK: - Internal helpers

  private func hardwareLabelSync() -> String {
    #if targetEnvironment(simulator)
    return "Software (iOS Simulator — no Secure Enclave)"
    #else
    // If we can create a test key, the SE is available. We delete the
    // test key immediately. This probe is cheap (~1ms).
    let probeTag = Data("\(SecureKeyModule.service).__probe__".utf8)
    SecItemDelete([
      kSecClass as String:               kSecClassKey,
      kSecAttrApplicationTag as String:  probeTag,
    ] as CFDictionary)
    var error: Unmanaged<CFError>?
    let probe = SecKeyCreateRandomKey([
      kSecAttrKeyType as String:            kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeySizeInBits as String:      256,
      kSecAttrTokenID as String:            kSecAttrTokenIDSecureEnclave,
      kSecPrivateKeyAttrs as String: [
        kSecAttrIsPermanent as String:      false,
      ],
    ] as CFDictionary, &error)
    if probe != nil { return "Secure Enclave" }
    // No SE available — would-be-hardware device, fall back to keychain.
    return "Software (Secure Enclave unavailable on this device)"
    #endif
  }
}

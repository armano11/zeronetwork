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

import Foundation
import Security
import React

@objc(SecureKeyModule)
class SecureKeyModule: NSObject {

  // MARK: - Storage helpers

  private static let service = "com.zeronetwork.securekey"
  private static let keyIdKey = "keyId"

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
      kSecReturnData as String:   true,
    ]
    var result: CFTypeRef?
    if SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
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
      kSecValueData as String:    Data("\(newId)".utf8),
    ]
    SecItemAdd(addQuery as CFDictionary, nil)
    return newId
  }

  /// Increments the user's `keyId`. Called when a new keypair is generated
  /// (i.e. `loadOrCreateKey` finds no existing key).
  @discardableResult
  private func bumpKeyId(for userId: String) -> Int {
    let account = "\(userId).\(SecureKeyModule.keyIdKey)"
    let current = getOrAssignKeyId(for: userId)
    let next = current + 1
    let query: [String: Any] = [
      kSecClass as String:        kSecClassGenericPassword,
      kSecAttrService as String:  SecureKeyModule.service,
      kSecAttrAccount as String:  account,
    ]
    let attrs: [String: Any] = [
      kSecValueData as String:    Data("\(next)".utf8),
    ]
    SecItemUpdate(query as CFDictionary, attrs as CFDictionary)
    return next
  }

  // MARK: - Key management

  /// Returns the user's private key from the Secure Enclave. Creates one
  /// if none exists.
  private func loadOrCreatePrivateKey(userId: String) -> SecKey? {
    #if targetEnvironment(simulator)
    // Secure Enclave is not available in the iOS simulator. We fall back
    // to a software key (regular keychain). The JS layer surfaces a banner
    // making this visible.
    return loadOrCreateSoftwareKey(userId: userId)
    #else
    if let existing = loadSecureEnclaveKey(userId: userId) {
      return existing
    }
    return createSecureEnclaveKey(userId: userId)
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
      kSecAttrApplicationTag as String: keyTag(for: userId),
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

  /// Software fallback (simulator only). Real devices always use the
  /// Secure Enclave path above.
  private func loadOrCreateSoftwareKey(userId: String) -> SecKey? {
    if let existing = loadSoftwareKey(userId: userId) {
      return existing
    }
    return createSoftwareKey(userId: userId)
  }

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
      kSecAttrApplicationTag as String: keyTag(for: userId),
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
      // Create-if-missing. Track keyId bumps.
      let _ = self.getOrAssignKeyId(for: userId)  // ensure row exists
      guard let privateKey = self.loadOrCreatePrivateKey(userId: userId) else {
        reject("E_KEY_CREATE", "Failed to create or load P-256 key for user \(userId)", nil)
        return
      }
      guard let publicKey = SecKeyCopyPublicKey(privateKey) else {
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
      guard let privateKey = self.loadOrCreatePrivateKey(userId: userId) else {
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
      guard let privateKey = self.loadOrCreatePrivateKey(userId: userId) else {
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
    // We detect hardware backing by inspecting the key's `kSecAttrTokenID`.
    guard let privateKey = loadOrCreatePrivateKey(userId: userId) else {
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
    let status = SecItemDelete([
      kSecAttrApplicationTag as String: keyTag(for: userId),
    ] as CFDictionary)
    resolve(status == errSecSuccess || status == errSecItemNotFound)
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
    SecItemDelete([kSecAttrApplicationTag as String: probeTag] as CFDictionary)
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
    // No SE available — would-be-hardware device, fall back to keychain
    return "Keychain (Secure Enclave unavailable on this device)"
    #endif
  }
}

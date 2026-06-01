/* ZeroNetwork-Bridging-Header.h
 *
 * Objective-C / Swift bridging header.
 * This file exposes Objective-C APIs to Swift, and is required for
 * RCT_EXTERN_MODULE to link SecureKeyModule.swift to the RN bridge.
 *
 * HOW TO ADD IN XCODE:
 *   1. Open ios/ZeroNetwork.xcworkspace in Xcode (after pod install)
 *   2. Select the ZeroNetwork target → Build Settings
 *   3. Search for "Objective-C Bridging Header"
 *   4. Set the value to:  ZeroNetwork/ZeroNetwork-Bridging-Header.h
 *   5. Clean build folder (⇧⌘K) and rebuild
 */

#import <React/RCTBridgeModule.h>
#import <React/RCTViewManager.h>
#import <React/RCTEventEmitter.h>

//
//  SecureKeyModule.m
//  ZeroNetwork
//
//  Objective-C bridge that exposes the Swift SecureKeyModule to the React
//  Native runtime via RCT_EXTERN_MODULE.
//
//  This file must be added to the Xcode project (Build Phases → Compile
//  Sources). In RN 0.85+ with the New Architecture, this same bridge also
//  works for the old-bridge native module API.
//

#import <React/RCTBridgeModule.h>

@interface RCT_EXTERN_MODULE(SecureKeyModule, NSObject)

RCT_EXTERN_METHOD(loadOrCreateKey:(NSString *)userId
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(sign:(NSString *)userId
                  payload:(NSString *)payload
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(exportPublicKey:(NSString *)userId
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(isHardwareBacked:(NSString *)userId
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(hardwareLabel:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(deleteKey:(NSString *)userId
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

RCT_EXTERN_METHOD(getKeyId:(NSString *)userId
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

@end

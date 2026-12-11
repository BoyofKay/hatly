import 'dart:async';

import 'package:firebase_app_check/firebase_app_check.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart' show kReleaseMode;
import 'package:flutter_riverpod/flutter_riverpod.dart';

/// SMS codes sent by Google Firebase (PD-034, owner decisions 2026-12-11).
///
/// The app asks Firebase to text a 6-digit code to the number, the customer types it (Android often reads it by itself), and the
/// app gets Google's signed proof (a Firebase ID token). Only that proof is sent to Hatly, which checks it on the server. The app
/// signs out of Firebase straight away: Firebase is used to prove the number, never as the customer's Hatly account.
sealed class PhoneCodeStart {
  const PhoneCodeStart();
}

/// A code was texted; [verificationId] goes with the typed code to [PhoneCodeService.confirm].
class PhoneCodeSent extends PhoneCodeStart {
  const PhoneCodeSent(this.verificationId, this.resendToken);
  final String verificationId;
  final int? resendToken;
}

/// Android read the SMS by itself: the proof is ready and no code has to be typed.
class PhoneCodeAutoVerified extends PhoneCodeStart {
  const PhoneCodeAutoVerified(this.idToken);
  final String idToken;
}

/// Why a code could not be sent or confirmed. [code] is mapped to text in the UI (see auth_error_messages.dart).
///  - `SMS_UNAVAILABLE`: Firebase is not set up in this build, or the service refused (the request form is offered instead).
///  - `SMS_CODE_WRONG`, `SMS_CODE_EXPIRED`, `SMS_TOO_MANY`, `SMS_FAILED`.
class PhoneCodeException implements Exception {
  const PhoneCodeException(this.code);
  final String code;

  /// Whether the app should offer the request form instead (SMS cannot work right now).
  bool get useRequestForm =>
      code == 'SMS_UNAVAILABLE' ||
      code == 'SMS_TOO_MANY' ||
      code == 'SMS_FAILED';

  @override
  String toString() => 'PhoneCodeException($code)';
}

/// Waits before "Send the code again" (owner brief): 60 seconds, then 120, then 300 for every later resend.
int resendWaitSeconds(int codesSentSoFar) {
  if (codesSentSoFar <= 1) return 60;
  if (codesSentSoFar == 2) return 120;
  return 300;
}

abstract class PhoneCodeService {
  /// Texts a code to [e164] (`+20…`). [languageCode] sets the SMS language (`ar` or `en`). Pass the last [resendToken] to resend.
  Future<PhoneCodeStart> sendCode(String e164,
      {required String languageCode, int? resendToken});

  /// The code the customer typed -> Google's signed proof.
  Future<String> confirm(String verificationId, String smsCode);
}

class FirebasePhoneCodeService implements PhoneCodeService {
  FirebasePhoneCodeService({this.timeout = const Duration(seconds: 60)});

  final Duration timeout;

  static bool _appCheckStarted = false;

  Future<FirebaseAuth> _auth() async {
    try {
      if (Firebase.apps.isEmpty) await Firebase.initializeApp();
      await _startAppCheck();
      return FirebaseAuth.instance;
    } catch (_) {
      // No google-services.json / GoogleService-Info.plist in this build.
      throw const PhoneCodeException('SMS_UNAVAILABLE');
    }
  }

  /// App Check (owner brief): Google checks the request comes from our real app (Play Integrity on Android, App Attest on iPhone)
  /// before it sends an SMS, which stops SMS-pumping fraud. Debug builds use the debug provider (its token is added in the console).
  /// Started on first use, never at app start, so a build without Firebase still opens normally.
  static Future<void> _startAppCheck() async {
    if (_appCheckStarted) return;
    _appCheckStarted = true;
    try {
      await FirebaseAppCheck.instance.activate(
        androidProvider: kReleaseMode
            ? AndroidProvider.playIntegrity
            : AndroidProvider.debug,
        appleProvider: kReleaseMode
            ? AppleProvider.appAttestWithDeviceCheckFallback
            : AppleProvider.debug,
      );
    } catch (_) {
      // Not enforced yet in the console, or not set up: Firebase still sends codes until enforcement is switched on.
    }
  }

  Future<String> _proofAndSignOut(
      FirebaseAuth auth, PhoneAuthCredential credential) async {
    try {
      final result = await auth.signInWithCredential(credential);
      final token = await result.user?.getIdToken(true);
      if (token == null) throw const PhoneCodeException('SMS_FAILED');
      return token;
    } on FirebaseAuthException catch (e) {
      throw PhoneCodeException(_map(e.code));
    } finally {
      try {
        await auth.signOut();
      } catch (_) {}
    }
  }

  static String _map(String firebaseCode) {
    switch (firebaseCode) {
      case 'invalid-verification-code':
        return 'SMS_CODE_WRONG';
      case 'session-expired':
      case 'code-expired':
        return 'SMS_CODE_EXPIRED';
      case 'too-many-requests':
      case 'quota-exceeded':
        return 'SMS_TOO_MANY';
      case 'app-not-authorized':
      case 'operation-not-allowed':
      case 'missing-client-identifier':
      case 'captcha-check-failed':
        return 'SMS_UNAVAILABLE';
      default:
        return 'SMS_FAILED';
    }
  }

  @override
  Future<PhoneCodeStart> sendCode(String e164,
      {required String languageCode, int? resendToken}) async {
    final auth = await _auth();
    try {
      await auth.setLanguageCode(languageCode == 'en' ? 'en' : 'ar');
    } catch (_) {}
    final done = Completer<PhoneCodeStart>();
    try {
      await auth.verifyPhoneNumber(
        phoneNumber: e164,
        timeout: timeout,
        forceResendingToken: resendToken,
        verificationCompleted: (credential) async {
          if (done.isCompleted)
            return; // the code screen is already showing; the typed code still works
          try {
            done.complete(PhoneCodeAutoVerified(
                await _proofAndSignOut(auth, credential)));
          } catch (e) {
            if (!done.isCompleted) done.completeError(e);
          }
        },
        verificationFailed: (e) {
          if (!done.isCompleted)
            done.completeError(PhoneCodeException(_map(e.code)));
        },
        codeSent: (verificationId, token) {
          if (!done.isCompleted)
            done.complete(PhoneCodeSent(verificationId, token));
        },
        codeAutoRetrievalTimeout: (_) {},
      );
    } on FirebaseAuthException catch (e) {
      throw PhoneCodeException(_map(e.code));
    } on PhoneCodeException {
      rethrow;
    } catch (_) {
      throw const PhoneCodeException('SMS_UNAVAILABLE');
    }
    return done.future.timeout(timeout + const Duration(seconds: 30),
        onTimeout: () => throw const PhoneCodeException('SMS_FAILED'));
  }

  @override
  Future<String> confirm(String verificationId, String smsCode) async {
    final auth = await _auth();
    return _proofAndSignOut(
        auth,
        PhoneAuthProvider.credential(
            verificationId: verificationId, smsCode: smsCode.trim()));
  }
}

final phoneCodeServiceProvider =
    Provider<PhoneCodeService>((ref) => FirebasePhoneCodeService());

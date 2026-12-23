import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_crashlytics/firebase_crashlytics.dart';
import 'package:flutter/foundation.dart';

import 'error_reporting.dart';

/// Crash reports (owner 2026-12-23): Firebase Crashlytics, free, in the Firebase project the app already uses for push. Release
/// builds only. Every uncaught Dart error already ends in [ErrorReporting.sink]; this points that sink at Crashlytics, and native
/// crashes are caught by the Crashlytics SDK itself. No user id, name or phone is ever attached, and long digit runs and e-mail
/// addresses are blanked out of error text before it leaves the phone (request URLs and bodies can carry them). If Firebase is not
/// configured for this build (no google-services file), nothing changes and errors stay local, exactly as before.
class CrashReports {
  CrashReports._();

  static Future<void> start({required String app, String environment = 'production'}) async {
    if (!kReleaseMode) return;
    try {
      if (Firebase.apps.isEmpty) await Firebase.initializeApp();
      final crashlytics = FirebaseCrashlytics.instance;
      await crashlytics.setCrashlyticsCollectionEnabled(true);
      await crashlytics.setCustomKey('app', app);
      await crashlytics.setCustomKey('environment', environment);
      ErrorReporting.sink = (Object error, StackTrace? stack, {required String source}) {
        crashlytics.recordError(RedactedError.of(error), stack, reason: source);
      };
    } catch (_) {
      // Firebase not configured for this build: keep the default (local-only) sink.
    }
  }
}

/// The error's type and text with phone-like numbers and e-mail addresses blanked, at most 1000 characters.
class RedactedError {
  RedactedError._(this._text);

  final String _text;

  static final _digits = RegExp(r'\+?\d[\d\s\-]{6,}\d');
  static final _email = RegExp(r'[\w.+\-]+@[\w\-]+\.[\w.\-]+');

  static RedactedError of(Object error) {
    var text = '${error.runtimeType}: $error'.replaceAll(_email, '<email>').replaceAll(_digits, '<number>');
    if (text.length > 1000) text = text.substring(0, 1000);
    return RedactedError._(text);
  }

  @override
  String toString() => _text;
}

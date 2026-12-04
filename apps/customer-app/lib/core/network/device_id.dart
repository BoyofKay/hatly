import 'dart:io' show Platform;

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

/// The phone's app device id (Android: `Settings.Secure.ANDROID_ID`), sent as `x-hatly-device` so the server can give one
/// "new customer" deal per phone (owner decision 2026-12-04). Null where it is not available (tests, other platforms); the server then
/// simply does not offer device-checked deals.
class DeviceId {
  DeviceId._();

  static const _channel = MethodChannel('hatly/apps');
  static Future<String?>? _value;

  static Future<String?> value() => _value ??= _read();

  static Future<String?> _read() async {
    // Only the Android app answers; under `flutter test` there is no platform side (and no real phone to identify).
    if (kIsWeb ||
        !Platform.isAndroid ||
        Platform.environment.containsKey('FLUTTER_TEST')) return null;
    try {
      final id = await _channel.invokeMethod<String>('deviceId');
      return (id != null && id.length >= 8) ? id : null;
    } catch (_) {
      return null;
    }
  }
}

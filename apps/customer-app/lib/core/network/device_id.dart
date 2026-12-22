import 'dart:math';
import 'dart:io' show Platform;

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// The phone's app device id (Android: `Settings.Secure.ANDROID_ID`; iPhone: a random id kept in the Keychain), sent as `x-hatly-device` so the server can give one
/// "new customer" deal per phone (owner decision 2026-12-04). Null where it is not available (tests, other platforms); the server then
/// simply does not offer device-checked deals.
class DeviceId {
  DeviceId._();

  static const _channel = MethodChannel('hatly/apps');
  static Future<String?>? _value;

  static Future<String?> value() => _value ??= _read();

  static Future<String?> _read() async {
    if (kIsWeb || Platform.environment.containsKey('FLUTTER_TEST')) return null;
    if (Platform.isIOS) return _iosId();
    // Android answers with Settings.Secure.ANDROID_ID (stays the same when the app is reinstalled).
    if (!Platform.isAndroid) return null;
    try {
      final id = await _channel.invokeMethod<String>('deviceId');
      return (id != null && id.length >= 8) ? id : null;
    } catch (_) {
      return null;
    }
  }

  /// iPhone (owner 2026-12-22): Apple gives apps no fixed phone id, so the app makes a random one once and keeps it in the iPhone's
  /// Keychain, "this device only": it stays when the app is deleted and installed again, and it is never copied to another iPhone by a
  /// backup. One voucher per phone then works on iPhones too.
  static const _iosKey = 'hatly_device_id_v1';

  static Future<String?> _iosId() async {
    const storage = FlutterSecureStorage(
        iOptions: IOSOptions(
            accessibility: KeychainAccessibility.first_unlock_this_device,
            synchronizable: false));
    try {
      final saved = await storage.read(key: _iosKey);
      if (saved != null && saved.length >= 16) return 'ios-$saved';
      final r = Random.secure();
      final made =
          List.generate(16, (_) => r.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
      await storage.write(key: _iosKey, value: made);
      return 'ios-$made';
    } catch (_) {
      return null;
    }
  }
}

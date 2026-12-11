import 'dart:io' show Platform;

import 'package:package_info_plus/package_info_plus.dart';

/// Owner 2026-12-11: which customer app channel this is, sent to the server as `x-hatly-app: customer-ios/52` so Admin → Settings
/// can put one channel (e.g. the iPhone app published through a provider) under maintenance, require an update, move it to a
/// replacement app or switch it off, without touching the other one. The channel is fixed when the app is built
/// (`--dart-define=HATLY_APP_ID=…`, set by the iOS workflow) and otherwise follows the platform. It is not a secret and not proof of
/// identity: the server enforces every business rule regardless of it.
class AppIdentity {
  AppIdentity._();

  static const _override = String.fromEnvironment('HATLY_APP_ID');

  static String get channel => _override.isNotEmpty
      ? _override
      : (Platform.isIOS ? 'customer-ios' : 'customer-android');

  /// `ios` or `android`, as the server's status call expects.
  static String get platform =>
      channel.startsWith('customer-ios') ? 'ios' : 'android';

  static Future<int?>? _build;

  /// This app's own build number (the number after "+"), read once; null when it cannot be read (tests, unusual platforms).
  static Future<int?> build() => _build ??= () async {
        try {
          final info = await PackageInfo.fromPlatform();
          final b = int.tryParse(info.buildNumber);
          _known = b != null && b > 0 ? b : null;
          return _known;
        } catch (_) {
          return null;
        }
      }();

  static int? _known;

  /// The header value once the build is known, without waiting (requests never wait on it; the read starts at the first call).
  /// Null until then, so the very first requests of a launch go without it and are never blocked.
  static String? get headerNow {
    build();
    return _known == null ? null : '$channel/$_known';
  }

  /// The header value, or null when the build is unknown (then nothing is sent and nothing is blocked).
  static Future<String?> header() async {
    final b = await build();
    return b == null ? null : '$channel/$b';
  }
}

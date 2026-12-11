import 'dart:convert' show jsonDecode;
import 'dart:io' show Platform;

import 'package:dio/dio.dart';
import 'package:in_app_update/in_app_update.dart' as play;
import 'package:package_info_plus/package_info_plus.dart';
import 'package:url_launcher/url_launcher.dart';

/// A newer version of this app waiting in the phone's own store.
class StoreUpdate {
  const StoreUpdate({required this.version, this.storeUrl});

  /// Identifies the waiting version (Play: its version code; App Store: its version text), so "Remind me later" only snoozes it.
  final String version;

  /// The App Store page (iPhone). Null on Android, where Google Play updates the app inside it.
  final String? storeUrl;
}

/// Owner decision 2026-12-11: "with each update, encourage the users to update their app … a new version is available (Update now,
/// Remind me later). I don't have to define which version, and the link." So the app asks the store it came from — Google Play on
/// Android, the App Store on iPhone — instead of a version number or link set on the server. Nothing to configure for a release.
/// Any failure (side-loaded QA app, no Play services, offline, not published yet) means "no update": it never shows an error.
abstract class StoreUpdateChecker {
  Future<StoreUpdate?> check();

  /// Starts the update: Google Play's own update screen on Android, the App Store page on iPhone.
  Future<void> update(StoreUpdate update);

  /// Opens this app's page in the store (used by the "please update" full screen).
  Future<void> openStore();

  static StoreUpdateChecker forPlatform() =>
      Platform.isIOS ? AppStoreChecker() : PlayStoreChecker();
}

class PlayStoreChecker implements StoreUpdateChecker {
  @override
  Future<StoreUpdate?> check() async {
    try {
      final info = await play.InAppUpdate.checkForUpdate();
      if (info.updateAvailability != play.UpdateAvailability.updateAvailable) {
        return null;
      }
      return StoreUpdate(version: '${info.availableVersionCode ?? 0}');
    } catch (_) {
      return null; // not installed from Google Play (QA), or Play unavailable
    }
  }

  @override
  Future<void> update(StoreUpdate update) async {
    try {
      final result = await play.InAppUpdate.performImmediateUpdate();
      if (result != play.AppUpdateResult.inAppUpdateFailed) return;
    } catch (_) {
      // fall back to the store page
    }
    await openStore();
  }

  @override
  Future<void> openStore() async {
    final id = (await PackageInfo.fromPlatform()).packageName;
    await launchUrl(
        Uri.parse('https://play.google.com/store/apps/details?id=$id'),
        mode: LaunchMode.externalApplication);
  }
}

class AppStoreChecker implements StoreUpdateChecker {
  AppStoreChecker({Dio? dio})
      : _dio = dio ??
            Dio(BaseOptions(
                connectTimeout: const Duration(seconds: 8),
                receiveTimeout: const Duration(seconds: 8)));
  final Dio _dio;
  String? _pageUrl;

  /// Apple's public lookup for this app (no key; Egypt store first, then the default store).
  Future<Map<String, dynamic>?> _lookup() async {
    final bundleId = (await PackageInfo.fromPlatform()).packageName;
    for (final country in const ['eg', null]) {
      try {
        final res = await _dio.get<dynamic>('https://itunes.apple.com/lookup',
            queryParameters: {
              'bundleId': bundleId,
              if (country != null) 'country': country,
            });
        // Apple answers as text/javascript, so Dio hands back a String.
        final data = res.data is String ? jsonDecode(res.data as String) : res.data;
        final results = data is Map ? data['results'] : null;
        if (results is List && results.isNotEmpty && results.first is Map) {
          return Map<String, dynamic>.from(results.first as Map);
        }
      } catch (_) {
        // try the next store
      }
    }
    return null;
  }

  @override
  Future<StoreUpdate?> check() async {
    try {
      final found = await _lookup();
      final latest = found?['version'];
      final url = found?['trackViewUrl'];
      if (latest is! String || url is! String || !isAppStorePage(url)) {
        return null;
      }
      _pageUrl = url;
      final installed = (await PackageInfo.fromPlatform()).version;
      return isNewerVersion(latest, installed)
          ? StoreUpdate(version: latest, storeUrl: url)
          : null;
    } catch (_) {
      return null;
    }
  }

  @override
  Future<void> update(StoreUpdate update) async {
    final url = update.storeUrl ?? _pageUrl;
    if (isAppStorePage(url)) {
      await launchUrl(Uri.parse(url!), mode: LaunchMode.externalApplication);
    }
  }

  @override
  Future<void> openStore() async {
    final url = _pageUrl ?? (await _lookup())?['trackViewUrl'];
    if (url is String && isAppStorePage(url)) {
      await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
    }
  }
}

/// Only Apple's own app pages are opened (a tampered lookup answer must not send customers anywhere else).
bool isAppStorePage(Object? url) {
  if (url is! String) return false;
  final u = Uri.tryParse(url);
  return u != null &&
      u.scheme == 'https' &&
      (u.host == 'apps.apple.com' || u.host == 'itunes.apple.com') &&
      RegExp(r'/id\d+').hasMatch(u.path);
}

/// "1.12.1" > "1.12.0"; parts compared as numbers, missing parts count as 0, anything unreadable is "not newer".
bool isNewerVersion(String store, String installed) {
  List<int>? parts(String v) {
    final out = <int>[];
    for (final p in v.trim().split('+').first.split('.')) {
      final n = int.tryParse(p);
      if (n == null) return null;
      out.add(n);
    }
    return out.isEmpty ? null : out;
  }

  final a = parts(store), b = parts(installed);
  if (a == null || b == null) return false;
  for (var i = 0; i < (a.length > b.length ? a.length : b.length); i++) {
    final x = i < a.length ? a[i] : 0, y = i < b.length ? b[i] : 0;
    if (x != y) return x > y;
  }
  return false;
}

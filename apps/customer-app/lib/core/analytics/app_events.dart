import 'dart:async';
import 'dart:math';

import 'package:dio/dio.dart';
import 'package:flutter/widgets.dart';

/// Journey events (owner 2026-12-23, analytics plan phase 2, kept on Hatly's own server): what customers open and do before they
/// order, so Admin → Insights can show where they leave. Analytics only — no business rule reads these.
///
/// What is sent: an event name from a fixed list, the screen's route PATTERN (e.g. `/vendors/:id`, never the address or text on it),
/// and only ids and whole numbers (store/product/order id, quantity, amounts). Never names, phones, addresses or typed text: the
/// server also drops anything not on its own list. A "visit" (session) is a random id made on launch and again after 30 minutes
/// in the background. Events wait in memory and go in small batches every 20 seconds and when the app is put in the background;
/// if sending fails 3 times the batch is dropped. Nothing here can block or slow a screen: every call returns at once.
class AppEvents {
  AppEvents._();

  static final AppEvents instance = AppEvents._();

  static const _batch = 50;
  static const _maxQueued = 300;
  static const _newVisitAfter = Duration(minutes: 30);

  Dio? _dio;
  bool Function() _signedIn = () => false;
  String _session = _newId();
  DateTime? _backgroundSince;
  final List<Map<String, Object?>> _queue = [];
  Timer? _timer;
  AppLifecycleListener? _lifecycle;
  bool _sending = false;
  int _failures = 0;
  String? _lastScreen;

  /// Starts sending. Called once from the app root; until then [log] only queues (tests never attach).
  void attach({required Dio dio, required bool Function() signedIn}) {
    if (_dio != null) return;
    _dio = dio;
    _signedIn = signedIn;
    _timer = Timer.periodic(const Duration(seconds: 20), (_) => flush());
    _lifecycle = AppLifecycleListener(
      onPause: () {
        _backgroundSince = DateTime.now();
        flush();
      },
      onResume: () {
        final since = _backgroundSince;
        _backgroundSince = null;
        if (since != null && DateTime.now().difference(since) >= _newVisitAfter) {
          _session = _newId();
          _lastScreen = null;
          log('app_open', props: {'source': 'resume'});
        }
      },
    );
    log('app_open', props: {'source': 'cold'});
  }

  /// Records one event. [props] values must be ids (String) or whole numbers (int).
  void log(String name, {String? screen, Map<String, Object?>? props}) {
    final clean = <String, Object>{};
    props?.forEach((k, v) {
      if (v is String && v.isNotEmpty) clean[k] = v;
      if (v is int) clean[k] = v;
    });
    if (_queue.length >= _maxQueued) _queue.removeAt(0);
    _queue.add({
      'name': name,
      'sessionId': _session,
      'at': DateTime.now().toUtc().toIso8601String(),
      if (screen != null) 'screen': screen,
      if (clean.isNotEmpty) 'props': clean,
    });
    if (_queue.length >= 20) flush();
  }

  /// A screen was shown: [pattern] is the route pattern (`/vendors/:id`); repeated reports of the same screen are ignored.
  void screen(String pattern, {Map<String, String> params = const {}}) {
    if (pattern == _lastScreen) return;
    _lastScreen = pattern;
    log('screen_view', screen: pattern);
    switch (pattern) {
      case '/vendors/:id':
        log('store_view', screen: pattern, props: {'vendorBranchId': params['id']});
      case '/products/:id':
        log('product_view', screen: pattern, props: {'productId': params['id']});
      case '/catalog-products/:id':
        log('product_view', screen: pattern, props: {'source': 'catalog'});
      case '/checkout':
        log('checkout_view', screen: pattern);
    }
  }

  Future<void> flush() async {
    final dio = _dio;
    if (dio == null || _sending || _queue.isEmpty) return;
    _sending = true;
    final batch = _queue.take(_batch).toList();
    try {
      await dio.post(_signedIn() ? '/me/app-events' : '/app-events', data: {'events': batch});
      _queue.removeRange(0, min(batch.length, _queue.length));
      _failures = 0;
    } catch (_) {
      if (++_failures >= 3) {
        _queue.removeRange(0, min(batch.length, _queue.length));
        _failures = 0;
      }
    } finally {
      _sending = false;
    }
  }

  @visibleForTesting
  List<Map<String, Object?>> get queued => List.unmodifiable(_queue);

  @visibleForTesting
  void resetForTest() {
    _timer?.cancel();
    _lifecycle?.dispose();
    _timer = null;
    _lifecycle = null;
    _dio = null;
    _queue.clear();
    _lastScreen = null;
    _failures = 0;
    _session = _newId();
  }

  static String _newId() {
    final r = Random.secure();
    final b = List<int>.generate(16, (_) => r.nextInt(256));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    final h = b.map((x) => x.toRadixString(16).padLeft(2, '0')).join();
    return '${h.substring(0, 8)}-${h.substring(8, 12)}-${h.substring(12, 16)}-${h.substring(16, 20)}-${h.substring(20)}';
  }
}

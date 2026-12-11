import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/core/localization/l10n/app_localizations.dart';
import 'package:hatly_customer/core/network/api_client.dart';
import 'package:hatly_customer/core/storage/token_storage.dart';
import 'package:hatly_customer/core/update/app_status_screen.dart';
import 'package:hatly_customer/core/update/app_update_gate.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Owner 2026-12-11: each customer app channel can be put under maintenance, required to update, moved to a replacement app or
/// switched off from Admin → Settings; the app shows one full screen and never signs the customer out.

Widget _wrap(Widget child, {Locale locale = const Locale('en'), List<Override> overrides = const []}) => ProviderScope(
      overrides: overrides,
      child: MaterialApp(
        locale: locale,
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: child,
      ),
    );

AppUpdateInfo _info(String status, {String? replacementUrl, String? en, String? ar, String? support}) => AppUpdateInfo(
      latestBuild: null,
      updateUrl: 'https://apps.apple.com/app/id1',
      status: status,
      replacementUrl: replacementUrl,
      messageEn: en,
      messageAr: ar,
      supportWhatsapp: support,
    );

class _Tokens extends TokenStorage {
  int clears = 0;
  @override
  Future<String?> get accessToken async => 'a';
  @override
  Future<String?> get refreshToken async => 'r';
  @override
  Future<void> clear() async => clears++;
}

class _Refuse implements HttpClientAdapter {
  _Refuse(this.status, this.code);
  final int status;
  final String code;
  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? s, Future<void>? c) async =>
      ResponseBody.fromString('{"error":{"details":{"code":"$code"}}}', status,
          headers: {Headers.contentTypeHeader: [Headers.jsonContentType]});
  @override
  void close({bool force = false}) {}
}

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
    AppUpdateGate.resetForTest();
  });

  group('AppUpdateInfo.fromJson', () {
    test('iPhone without an App Store link: no update link (no Google Play on an iPhone)', () {
      final i = AppUpdateInfo.fromJson({'latestBuild': 60, 'status': 'ACTIVE'}, platform: 'ios');
      expect(i.updateUrl, isNull);
      expect(i.blocking, isFalse);
    });
    test('Android keeps the Google Play page; older servers (no status) mean ACTIVE', () {
      final i = AppUpdateInfo.fromJson({'latestBuild': 60});
      expect(i.updateUrl, AppUpdateInfo.playUrl);
      expect(i.status, 'ACTIVE');
    });
    test('blocking states, links only over https, message only when both languages are set', () {
      final i = AppUpdateInfo.fromJson({
        'status': 'REVOKED',
        'replacementUrl': 'http://apps.apple.com/x',
        'message': {'en': 'Hi'},
      }, platform: 'ios');
      expect(i.blocking, isTrue);
      expect(i.replacementUrl, isNull);
      expect(i.messageFor(const Locale('en')), isNull);
      for (final s in ['MAINTENANCE', 'UPDATE_REQUIRED', 'MIGRATION_REQUIRED', 'REVOKED']) {
        expect(_info(s).blocking, isTrue, reason: s);
      }
      expect(_info('MIGRATION_RECOMMENDED').blocking, isFalse);
    });
  });

  group('AppStatusScreen', () {
    testWidgets('maintenance: title, body, Try again — no store link', (t) async {
      await t.pumpWidget(_wrap(AppStatusScreen(info: _info('MAINTENANCE'), onRetry: () {})));
      expect(find.text('Hatly is under maintenance'), findsOneWidget);
      expect(find.byKey(const Key('app-status-link')), findsNothing);
      expect(find.byKey(const Key('app-status-retry')), findsOneWidget);
    });

    testWidgets('move to the new app: reassurance + "Get the new app"; Arabic RTL', (t) async {
      final info = _info('MIGRATION_REQUIRED', replacementUrl: 'https://apps.apple.com/app/id2', support: '+201000000000');
      await t.pumpWidget(_wrap(AppStatusScreen(info: info, onRetry: () {})));
      expect(find.text('Hatly has a new app'), findsOneWidget);
      expect(find.textContaining('same phone number'), findsOneWidget);
      expect(find.text('Get the new app'), findsOneWidget);
      expect(find.byKey(const Key('app-status-support')), findsOneWidget);
      await t.pumpWidget(_wrap(AppStatusScreen(info: info, onRetry: () {}), locale: const Locale('ar')));
      expect(find.text('تطبيق هاتلي الجديد متاح'), findsOneWidget);
      expect(Directionality.of(t.element(find.byKey(const Key('app-status-body')))), TextDirection.rtl);
    });

    testWidgets('switched off with no replacement: "no longer available"; the admin message wins when given', (t) async {
      await t.pumpWidget(_wrap(AppStatusScreen(info: _info('REVOKED'), onRetry: () {})));
      expect(find.text('This app is no longer available'), findsOneWidget);
      await t.pumpWidget(_wrap(AppStatusScreen(info: _info('REVOKED', en: 'Custom EN', ar: 'نص'), onRetry: () {})));
      expect(find.text('Custom EN'), findsOneWidget);
    });
  });

  group('AppStatusBarrier', () {
    testWidgets('a blocking state replaces the app', (t) async {
      await t.pumpWidget(_wrap(const AppStatusBarrier(child: Text('the app')),
          overrides: [appUpdateInfoProvider.overrideWith((ref) async => _info('REVOKED'))]));
      await t.pumpAndSettle();
      expect(find.text('the app'), findsNothing);
      expect(find.byKey(const Key('app-status-REVOKED')), findsOneWidget);
    });

    testWidgets('ACTIVE shows the app', (t) async {
      await t.pumpWidget(_wrap(const AppStatusBarrier(child: Text('the app')),
          overrides: [appUpdateInfoProvider.overrideWith((ref) async => _info('ACTIVE'))]));
      await t.pumpAndSettle();
      expect(find.text('the app'), findsOneWidget);
    });

    testWidgets('the status call failing (offline, older server) shows the app normally', (t) async {
      await t.pumpWidget(_wrap(const AppStatusBarrier(child: Text('the app')),
          overrides: [appUpdateInfoProvider.overrideWith((ref) async => throw Exception('offline'))]));
      await t.pumpAndSettle();
      expect(find.text('the app'), findsOneWidget);
    });
  });

  testWidgets('move recommended: "Hatly has a new app" can be postponed', (t) async {
    await t.pumpWidget(_wrap(const Scaffold(body: AppUpdateGate()), overrides: [
      appUpdateInfoProvider.overrideWith((ref) async =>
          _info('MIGRATION_RECOMMENDED', replacementUrl: 'https://apps.apple.com/app/id2')),
      installedBuildProvider.overrideWith((ref) async => 52),
    ]));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('app-new-app-dialog')), findsOneWidget);
    await t.tap(find.byKey(const Key('app-new-app-later')));
    await t.pumpAndSettle();
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getInt(AppUpdateGate.migrationSnoozeKey), isNotNull);
  });

  test('a request refused for this app channel calls onAppBlocked and never signs the customer out', () async {
    for (final r in [(426, 'APP_REVOKED'), (503, 'APP_MAINTENANCE'), (426, 'APP_UPDATE_REQUIRED')]) {
      var blocked = 0;
      final tokens = _Tokens();
      final client = ApiClient(baseUrl: 'https://api.test', tokenStorage: tokens, onAppBlocked: () => blocked++);
      client.dio.httpClientAdapter = _Refuse(r.$1, r.$2);
      await expectLater(client.dio.get('/orders'), throwsA(isA<DioException>()));
      expect(blocked, 1, reason: r.$2);
      expect(tokens.clears, 0);
    }
    // An ordinary 503 (server restarting) is not an app block.
    var blocked = 0;
    final client = ApiClient(baseUrl: 'https://api.test', tokenStorage: _Tokens(), onAppBlocked: () => blocked++);
    client.dio.httpClientAdapter = _Refuse(503, 'UNAVAILABLE');
    await expectLater(client.dio.get('/orders'), throwsA(isA<DioException>()));
    expect(blocked, 0);
  });
}

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/core/localization/l10n/app_localizations.dart';
import 'package:hatly_customer/core/update/app_update_gate.dart';
import 'package:hatly_customer/core/update/store_update.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Owner decision 2026-12-11: the app asks the phone's own store whether a newer version is waiting — nothing set per release.
class _FakeStore implements StoreUpdateChecker {
  _FakeStore(this.waiting);
  final String? waiting;
  int updates = 0;
  @override
  Future<StoreUpdate?> check() async =>
      waiting == null ? null : StoreUpdate(version: waiting!);
  @override
  Future<void> update(StoreUpdate update) async => updates++;
  @override
  Future<void> openStore() async {}
}

Widget _app(_FakeStore store) => ProviderScope(
      overrides: [
        appUpdateInfoProvider.overrideWith((ref) async => const AppUpdateInfo()),
        storeUpdateCheckerProvider.overrideWithValue(store),
      ],
      child: const MaterialApp(
        locale: Locale('en'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: Scaffold(body: AppUpdateGate()),
      ),
    );

void main() {
  setUp(() {
    SharedPreferences.setMockInitialValues({});
    AppUpdateGate.resetForTest();
  });

  testWidgets('the store has a newer version: Update now / Remind me later; Update now starts the store update', (t) async {
    final store = _FakeStore('1.13.0');
    await t.pumpWidget(_app(store));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('app-update-dialog')), findsOneWidget);
    expect(find.text('Update now'), findsOneWidget);
    expect(find.text('Remind me later'), findsOneWidget);
    await t.tap(find.byKey(const Key('app-update-now')));
    await t.pumpAndSettle();
    expect(store.updates, 1);
  });

  testWidgets('Remind me later hides it for this version, a newer one asks again', (t) async {
    await t.pumpWidget(_app(_FakeStore('1.13.0')));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('app-update-later')));
    await t.pumpAndSettle();
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString(AppUpdateGate.snoozeKey), startsWith('1.13.0@'));

    AppUpdateGate.resetForTest();
    await t.pumpWidget(const SizedBox());
    await t.pumpWidget(_app(_FakeStore('1.13.0')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('app-update-dialog')), findsNothing);

    AppUpdateGate.resetForTest();
    await t.pumpWidget(const SizedBox());
    await t.pumpWidget(_app(_FakeStore('1.14.0')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('app-update-dialog')), findsOneWidget);
  });

  testWidgets('nothing newer in the store (or the store cannot be asked): nothing', (t) async {
    await t.pumpWidget(_app(_FakeStore(null)));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('app-update-dialog')), findsNothing);
  });

  test('version comparison', () {
    expect(isNewerVersion('1.12.1', '1.12.0'), isTrue);
    expect(isNewerVersion('1.13', '1.12.9'), isTrue);
    expect(isNewerVersion('2.0.0', '1.99.99'), isTrue);
    expect(isNewerVersion('1.12.0', '1.12.0'), isFalse);
    expect(isNewerVersion('1.12.0', '1.12.0+53'), isFalse);
    expect(isNewerVersion('1.11.9', '1.12.0'), isFalse);
    expect(isNewerVersion('beta', '1.0.0'), isFalse);
  });
}

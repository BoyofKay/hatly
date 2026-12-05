import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/core/localization/l10n/app_localizations.dart';
import 'package:hatly_customer/core/update/app_update_gate.dart';
import 'package:shared_preferences/shared_preferences.dart';

Widget _app({int? latest, int installed = 41}) => ProviderScope(
      overrides: [
        appUpdateInfoProvider.overrideWith((ref) async => AppUpdateInfo(
            latestBuild: latest, updateUrl: AppUpdateInfo.playUrl)),
        installedBuildProvider.overrideWith((ref) async => installed),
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

  testWidgets('older build: shows Update now / Remind me later', (t) async {
    await t.pumpWidget(_app(latest: 42));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('app-update-dialog')), findsOneWidget);
    expect(find.text('Update now'), findsOneWidget);
    expect(find.text('Remind me later'), findsOneWidget);
  });

  testWidgets('Remind me later hides it for this version, a newer one asks again', (t) async {
    await t.pumpWidget(_app(latest: 42));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('app-update-later')));
    await t.pumpAndSettle();
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString(AppUpdateGate.snoozeKey), startsWith('42@'));

    AppUpdateGate.resetForTest();
    await t.pumpWidget(const SizedBox());
    await t.pumpWidget(_app(latest: 42));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('app-update-dialog')), findsNothing);

    AppUpdateGate.resetForTest();
    await t.pumpWidget(const SizedBox());
    await t.pumpWidget(_app(latest: 43));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('app-update-dialog')), findsOneWidget);
  });

  testWidgets('up to date or no latest set: nothing', (t) async {
    await t.pumpWidget(_app(latest: 41));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('app-update-dialog')), findsNothing);
    AppUpdateGate.resetForTest();
    await t.pumpWidget(const SizedBox());
    await t.pumpWidget(_app(latest: null));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('app-update-dialog')), findsNothing);
  });
}

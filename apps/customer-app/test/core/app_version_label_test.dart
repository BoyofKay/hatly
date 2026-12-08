import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:hatly_customer/core/app_version/app_version_label.dart';
import 'package:hatly_customer/core/localization/l10n/app_localizations.dart';

Widget _host(Locale locale) => ProviderScope(
      child: MaterialApp(
        locale: locale,
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: const Scaffold(body: Center(child: AppVersionLabel())),
      ),
    );

void main() {
  for (final c in [
    (const Locale('en'), 'Version'),
    (const Locale('ar'), 'الإصدار')
  ]) {
    testWidgets(
        'shows the installed version in ${c.$1.languageCode} (owner request 2026-12-08)',
        (tester) async {
      PackageInfo.setMockInitialValues(
          appName: 'Hatly',
          packageName: 'dev.hatly.customer',
          version: '1.6.0',
          buildNumber: '43',
          buildSignature: '');
      await tester.pumpWidget(_host(c.$1));
      await tester.pumpAndSettle();
      final text =
          tester.widget<Text>(find.byKey(const Key('app-version'))).data!;
      expect(text, startsWith(c.$2));
      expect(text, contains('1.6.0 (43)'));
      expect(text, isNot(contains('QA')));
    });
  }

  testWidgets('the QA app says QA', (tester) async {
    PackageInfo.setMockInitialValues(
        appName: 'Hatly QA',
        packageName: 'dev.hatly.customer.qa',
        version: '1.6.0',
        buildNumber: '43',
        buildSignature: '');
    await tester.pumpWidget(_host(const Locale('en')));
    await tester.pumpAndSettle();
    expect(find.textContaining('1.6.0 (43) · QA'), findsOneWidget);
  });
}

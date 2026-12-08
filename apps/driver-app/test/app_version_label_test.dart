import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:hatly_driver/shared_widgets/app_version_label.dart';

Widget _host() => const ProviderScope(
    child: MaterialApp(home: Scaffold(body: Center(child: AppVersionLabel()))));

void main() {
  testWidgets(
      'shows the installed version and build number (owner request 2026-12-08)',
      (tester) async {
    PackageInfo.setMockInitialValues(
        appName: 'Hatly Driver',
        packageName: 'com.hatly.driver',
        version: '1.3.0',
        buildNumber: '32',
        buildSignature: '');
    await tester.pumpWidget(_host());
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('app-version')), findsOneWidget);
    expect(find.textContaining('1.3.0 (32)'), findsOneWidget);
  });

  testWidgets('the QA app says QA', (tester) async {
    PackageInfo.setMockInitialValues(
        appName: 'Hatly Driver QA',
        packageName: 'com.hatly.driver.qa',
        version: '1.3.0',
        buildNumber: '32',
        buildSignature: '');
    await tester.pumpWidget(_host());
    await tester.pumpAndSettle();
    expect(find.textContaining('1.3.0 (32) · QA'), findsOneWidget);
  });
}

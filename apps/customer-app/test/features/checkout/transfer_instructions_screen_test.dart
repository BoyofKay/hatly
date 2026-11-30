import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/features/checkout/data/checkout_providers.dart';
import 'package:hatly_customer/features/checkout/data/manual_transfer_api.dart';
import 'package:hatly_customer/features/checkout/presentation/transfer_instructions_screen.dart';
import 'package:url_launcher_platform_interface/link.dart';
import 'package:url_launcher_platform_interface/url_launcher_platform_interface.dart';

import '../../support/test_app.dart';

/// Polish pass regression coverage for TransferInstructionsScreen — a
/// screen that previously had no test coverage at all. Covers the two
/// real behaviour changes made in this pass: the error state gaining a
/// retry action, and the "Send Proof" button gaining an in-flight guard
/// against a fast double-tap.
class _FakeManualTransferApi implements ManualTransferApi {
  _FakeManualTransferApi({this.getConfigImpl});

  Future<ManualTransferConfig> Function()? getConfigImpl;
  int getConfigCalls = 0;
  int claimCalls = 0;
  Completer<void>? claimGate;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);

  @override
  Future<ManualTransferConfig> getConfig() {
    getConfigCalls++;
    return (getConfigImpl ?? () async => _defaultConfig())();
  }

  final List<String?> changes = [];

  @override
  Future<void> changePaymentMethod(
          String orderId, String? electronicMethod) async =>
      changes.add(electronicMethod);

  @override
  Future<void> claimTransfer(String orderId) async {
    claimCalls++;
    if (claimGate != null) await claimGate!.future;
  }
}

ManualTransferConfig _defaultConfig() => const ManualTransferConfig(
      destination: ManualTransferDestination(
        label: 'InstaPay',
        phoneOrAccountNumber: '01000000000',
      ),
      whatsappNumber: '+201000000000',
    );

/// Fakes the platform side of `url_launcher` — this screen calls
/// `openWhatsAppWithMessage` (which calls `launchUrl` from url_launcher)
/// directly rather than through an injectable provider, so the only way
/// to observe/gate it in a widget test is faking the platform interface.
class _FakeUrlLauncherPlatform extends UrlLauncherPlatform {
  int launchCalls = 0;
  Completer<void>? gate;

  @override
  LinkDelegate? get linkDelegate => null;

  @override
  Future<bool> launchUrl(String url, LaunchOptions options) async {
    launchCalls++;
    if (gate != null) await gate!.future;
    return true;
  }
}

Future<void> _pump(WidgetTester tester, _FakeManualTransferApi api) async {
  await tester.pumpWidget(hatlyTestApp(
    const TransferInstructionsScreen(
      orderId: 'o-1',
      totalMinor: 10000,
      paymentMethodLabel: 'InstaPay',
      orderNumber: 'HT-100001',
    ),
    locale: const Locale('en'),
    overrides: [
      manualTransferApiProvider.overrideWithValue(api),
    ],
  ));
  await tester.pumpAndSettle();
}

void main() {
  late UrlLauncherPlatform originalPlatform;

  setUp(() {
    originalPlatform = UrlLauncherPlatform.instance;
  });

  tearDown(() {
    UrlLauncherPlatform.instance = originalPlatform;
  });

  testWidgets(
      'error state offers a working retry (Polish pass: was a dead end)',
      (tester) async {
    var shouldFail = true;
    final api = _FakeManualTransferApi(getConfigImpl: () async {
      if (shouldFail) throw Exception('network down');
      return _defaultConfig();
    });
    await _pump(tester, api);

    expect(api.getConfigCalls, 1);
    expect(find.byIcon(Icons.error_outline), findsOneWidget);
    expect(find.text('Retry'), findsOneWidget);

    shouldFail = false;
    await tester.tap(find.text('Retry'));
    await tester.pumpAndSettle();

    expect(api.getConfigCalls, 2);
    // The real destination content is now showing — the error state is gone.
    expect(find.text('01000000000'),
        findsOneWidget); // owner UAT 2026-11-28: the number card shows only the number
  });

  testWidgets(
      'owner UAT 2026-11-28: "I\'ve sent the transfer" tells Hatly once (double tap guarded), does not open WhatsApp, then locks',
      (tester) async {
    final fakeLauncher = _FakeUrlLauncherPlatform();
    UrlLauncherPlatform.instance = fakeLauncher;
    tester.view.physicalSize = const Size(400, 2400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final api = _FakeManualTransferApi()..claimGate = Completer<void>();
    await _pump(tester, api);

    final sent = find.byKey(const Key('transfer-step3-sent'));
    await tester.ensureVisible(sent);
    await tester.pumpAndSettle();
    await tester.tap(sent);
    await tester.tap(sent);
    await tester.pump();
    api.claimGate!.complete();
    await tester.pumpAndSettle();

    expect(api.claimCalls, 1);
    expect(fakeLauncher.launchCalls, 0);
    expect(find.text('Sent to Hatly for confirmation'), findsOneWidget);
    expect(tester.widget<ButtonStyleButton>(sent).onPressed, isNull);
  });

  testWidgets(
      'step 1 opens WhatsApp once on a double tap and never marks the transfer as sent',
      (tester) async {
    final fakeLauncher = _FakeUrlLauncherPlatform()..gate = Completer<void>();
    UrlLauncherPlatform.instance = fakeLauncher;
    final api = _FakeManualTransferApi();
    await _pump(tester, api);
    final wa = find.byKey(const Key('transfer-step1-whatsapp'));
    await tester.tap(wa);
    await tester.tap(wa);
    await tester.pump();
    fakeLauncher.gate!.complete();
    await tester.pumpAndSettle();
    expect(fakeLauncher.launchCalls, 1);
    expect(api.claimCalls, 0);
  });

  testWidgets(
      'the chosen app is shown big; "Change payment method" offers the other apps and cash on delivery',
      (tester) async {
    final api = _FakeManualTransferApi(
        getConfigImpl: () async => const ManualTransferConfig(
              destination: ManualTransferDestination(
                  label: 'Hatly', phoneOrAccountNumber: '01000000000'),
              whatsappNumber: '+201000000000',
              electronicMethods: ['INSTAPAY', 'VODAFONE_CASH'],
            ));
    await tester.pumpWidget(hatlyTestApp(
      const TransferInstructionsScreen(
          orderId: 'o-1',
          totalMinor: 10000,
          paymentMethodLabel: 'InstaPay',
          orderNumber: 'HT-100001',
          paymentMethodCode: 'INSTAPAY'),
      locale: const Locale('en'),
      overrides: [manualTransferApiProvider.overrideWithValue(api)],
    ));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('transfer-open-app')), findsOneWidget);
    await tester.tap(find.byKey(const Key('transfer-change-method')));
    await tester.pumpAndSettle();
    expect(
        find.byKey(const Key('transfer-method-VODAFONE_CASH')), findsOneWidget);
    expect(find.byKey(const Key('transfer-method-INSTAPAY')),
        findsNothing); // the current one is not offered again
    expect(find.byKey(const Key('transfer-method-COD')), findsOneWidget);
    await tester.tap(find.byKey(const Key('transfer-method-VODAFONE_CASH')));
    await tester.pumpAndSettle();
    expect(api.changes, ['VODAFONE_CASH']);
  });

  testWidgets(
      'owner UAT 2026-11-28 (MT-01 point 2): the number shown is the chosen app\'s own Hatly number',
      (tester) async {
    final api = _FakeManualTransferApi(
        getConfigImpl: () async => const ManualTransferConfig(
              destination: ManualTransferDestination(
                  label: 'Hatly', phoneOrAccountNumber: '01000000000'),
              whatsappNumber: '+201000000000',
              electronicMethods: ['INSTAPAY', 'VODAFONE_CASH'],
              methodNumbers: {
                'INSTAPAY': '01111111111',
                'VODAFONE_CASH': '01022222222'
              },
            ));
    tester.view.physicalSize = const Size(400, 2400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(hatlyTestApp(
      const TransferInstructionsScreen(
          orderId: 'o-1',
          totalMinor: 10000,
          paymentMethodLabel: 'Vodafone Cash',
          orderNumber: 'HT-100001',
          paymentMethodCode: 'VODAFONE_CASH'),
      locale: const Locale('en'),
      overrides: [manualTransferApiProvider.overrideWithValue(api)],
    ));
    await tester.pumpAndSettle();
    expect(find.text('01022222222'), findsOneWidget);
    expect(find.text('01000000000'), findsNothing);
    // the big app icon sits in step 2, below the number (not at the top of the page)
    expect(
        tester.getTopLeft(find.byKey(const Key('transfer-open-app'))).dy,
        greaterThan(
            tester.getTopLeft(find.byKey(const Key('transfer-number'))).dy));
    expect(
        tester.getTopLeft(find.byKey(const Key('transfer-open-app'))).dy,
        greaterThan(tester
            .getTopLeft(find.byKey(const Key('transfer-step1-whatsapp')))
            .dy));
  });
}

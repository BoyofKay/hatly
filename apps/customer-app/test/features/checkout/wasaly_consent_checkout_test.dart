import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:hatly_customer/core/network/api_exception.dart';
import 'package:hatly_customer/features/cart/data/cart_providers.dart';
import 'package:hatly_customer/features/checkout/data/checkout_controller.dart';
import 'package:hatly_customer/features/checkout/presentation/checkout_screen.dart';
import 'package:hatly_customer/features/orders/data/orders_providers.dart';

import '../../support/checkout_fakes.dart';
import '../../support/checkout_fixtures.dart';
import '../../support/router_test_app.dart';
import 'hatly_service_pending_checkout_test.dart' show wasallyQuoteJson;

/// F-17 (owner 2026-12-10): a Wasaly request is placed only after the customer ticks every group of the conditions. The text
/// is fetched from the server each time; the order carries the accepted version and groups. Server side: backend e2e 186.
class _Harness {
  final checkout = FakeCheckoutApi();
  final orders = FakeOrdersApi();
  final cartApi = FakeCartApi();
  final visited = <String>[];
}

Future<_Harness> _pump(WidgetTester tester, _Harness h,
    {Locale locale = const Locale('ar')}) async {
  tester.view.physicalSize = const Size(390 * 3, 2600 * 3);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(hatlyRouterApp(
    initialLocation: '/checkout',
    locale: locale,
    overrides: [
      checkoutApiProvider.overrideWithValue(h.checkout),
      ordersApiProvider.overrideWithValue(h.orders),
      cartApiProvider.overrideWithValue(h.cartApi),
    ],
    routes: [
      GoRoute(path: '/', builder: (c, s) => const Scaffold(body: Text('home'))),
      GoRoute(path: '/checkout', builder: (c, s) => const CheckoutScreen()),
      probeRoute('/checkout/address'),
      GoRoute(
          path: '/checkout/success/:orderId',
          builder: (c, s) {
            h.visited.add(s.uri.toString());
            return Scaffold(body: Text('success ${s.pathParameters['orderId']}'));
          }),
    ],
  ));
  await tester.pumpAndSettle();
  return h;
}

Future<void> _tapConfirm(WidgetTester tester) async {
  await tester.ensureVisible(find.byKey(const Key('checkout-confirm')));
  await tester.tap(find.byKey(const Key('checkout-confirm')));
  await tester.pumpAndSettle();
}

bool _acceptEnabled(WidgetTester tester) =>
    tester
        .widget<ElevatedButton>(find.byKey(const Key('wasaly-consent-accept')))
        .onPressed !=
    null;

void main() {
  // The installed app's version (no platform plugin in widget tests).
  setUp(() => PackageInfo.setMockInitialValues(
      appName: 'Hatly',
      packageName: 'com.hatly.customer',
      version: '1.8.0',
      buildNumber: '45',
      buildSignature: '',
      installerStore: null));
  _Harness wasaly() => _Harness()
    ..cartApi.cart = wasallyCart()
    ..checkout.respond = (_) => wasallyQuoteJson();

  testWidgets(
      'Arabic: the conditions open on confirm; "I agree" stays off until the one box is ticked; the order carries the consent',
      (tester) async {
    final h = await _pump(tester, wasaly());
    await _tapConfirm(tester);

    expect(find.byKey(const Key('wasaly-consent-title')), findsOneWidget);
    expect(find.text('قبل توصيل طلبك'), findsOneWidget);
    expect(find.text('الفلوس'), findsOneWidget);
    expect(h.orders.consentFetches, 1);
    expect(h.orders.created, isEmpty);
    expect(_acceptEnabled(tester), isFalse);

    // every group is shown as a heading + text (no box of its own); ONE box accepts them all (owner 2026-12-12)
    expect(find.byKey(const Key('wasaly-consent-MONEY_VALUABLES')), findsOneWidget);
    expect(find.byKey(const Key('wasaly-consent-RESPONSIBILITY')), findsOneWidget);
    expect(find.byType(CheckboxListTile), findsOneWidget);
    expect(find.text('أوافق على الشروط والأحكام'), findsOneWidget);
    await tester.tap(find.byKey(const Key('wasaly-consent-all')));
    await tester.pump();
    expect(_acceptEnabled(tester), isTrue);
    await tester.tap(find.byKey(const Key('wasaly-consent-all')));
    await tester.pump();
    expect(_acceptEnabled(tester), isFalse, reason: 'unticking turns "I agree" off again');
    await tester.tap(find.byKey(const Key('wasaly-consent-all')));
    await tester.pump();

    await tester.tap(find.byKey(const Key('wasaly-consent-accept')));
    await tester.pumpAndSettle();

    expect(h.orders.created, hasLength(1));
    final sent = h.orders.created.single.toJson(includeToken: true)['wasalyConsent'] as Map;
    expect(sent['version'], 'wasaly-consent-v1');
    expect(sent['acceptedGroups'], ['MONEY_VALUABLES', 'RESPONSIBILITY']);
    expect(sent['locale'], 'ar');
    expect(sent['appVersion'], '1.8.0+45');
    expect(sent['platform'], isNotNull);
    expect(h.visited, ['/checkout/success/order-1']);
  });

  testWidgets('closing the conditions places nothing; the next confirm fetches them fresh', (tester) async {
    final h = await _pump(tester, wasaly(), locale: const Locale('en'));
    await _tapConfirm(tester);
    expect(find.text('Before we deliver your item'), findsOneWidget);
    await tester.tapAt(const Offset(10, 10)); // outside the sheet
    await tester.pumpAndSettle();
    expect(h.orders.created, isEmpty);
    await _tapConfirm(tester);
    expect(h.orders.consentFetches, 2);
  });

  testWidgets('an ordinary store order is placed without the conditions', (tester) async {
    final h = await _pump(tester, _Harness()..checkout.respond = (_) => quoteJson());
    await _tapConfirm(tester);
    expect(find.byKey(const Key('wasaly-consent-title')), findsNothing);
    expect(h.orders.consentFetches, 0);
    expect(h.orders.created, hasLength(1));
    expect(h.orders.created.single.toJson(includeToken: true).containsKey('wasalyConsent'), isFalse);
  });

  testWidgets('updated conditions (server refuses the old version): a clear message, and the next try shows the new text',
      (tester) async {
    final h = wasaly()
      ..orders.failWith = const ApiException(
          code: 'BAD_REQUEST',
          message: 'outdated',
          statusCode: 400,
          details: {'code': 'WASALY_CONSENT_OUTDATED'});
    await _pump(tester, h);
    await _tapConfirm(tester);
    await tester.tap(find.byKey(const Key('wasaly-consent-all')));
    await tester.pump();
    await tester.tap(find.byKey(const Key('wasaly-consent-accept')));
    await tester.pumpAndSettle();
    expect(find.text('شروط «وصّلي لمكان» اتحدّثت. اقراها ووافق عليها تاني.'), findsOneWidget);
  });
}

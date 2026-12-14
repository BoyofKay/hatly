import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hatly_customer/features/cart/data/cart_providers.dart';
import 'package:hatly_customer/features/checkout/data/checkout_controller.dart';
import 'package:hatly_customer/features/checkout/presentation/checkout_screen.dart';
import 'package:hatly_customer/features/orders/data/orders_providers.dart';

import '../../support/checkout_fakes.dart';
import '../../support/checkout_fixtures.dart';
import '../../support/router_test_app.dart';
import 'hatly_service_pending_checkout_test.dart'
    show pendingQuoteJson, wasallyQuoteJson;

/// Owner 2026-12-13 (B): checkout clean-up for Hatly / Wasaly requests.
Map<String, dynamic> _end(String label, String source, double lat) =>
    {'latitude': lat, 'longitude': 31.2, 'label': label, 'source': source};

Future<void> _pump(WidgetTester tester, Map<String, dynamic> quote) async {
  tester.view.physicalSize = const Size(390 * 3, 2600 * 3);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  final checkout = FakeCheckoutApi()..respond = (_) => quote;
  await tester.pumpWidget(hatlyRouterApp(
    initialLocation: '/checkout',
    locale: const Locale('en'),
    overrides: [
      checkoutApiProvider.overrideWithValue(checkout),
      ordersApiProvider.overrideWithValue(FakeOrdersApi()),
      cartApiProvider.overrideWithValue(FakeCartApi()),
    ],
    routes: [
      GoRoute(path: '/', builder: (c, s) => const Scaffold(body: Text('home'))),
      GoRoute(path: '/checkout', builder: (c, s) => const CheckoutScreen()),
      probeRoute('/checkout/address'),
    ],
  ));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('Wasaly: the "To" can be changed at checkout', (tester) async {
    final q = wasallyQuoteJson();
    (q['delivery'] as Map)['service'] = 'WASALLY';
    (q['delivery'] as Map)['route'] = {
      'origin': _end('Home', 'ADDRESS', 30.1),
      'destination': _end("Mama's house", 'CUSTOMER', 30.2),
    };
    await _pump(tester, q);
    expect(find.byKey(const Key('checkout-route')), findsOneWidget);
    expect(find.byKey(const Key('route-destination-change')), findsOneWidget);
  });

  testWidgets(
      'Hatly with no usable address: only "select your delivery address" — the default points are hidden',
      (tester) async {
    final q = pendingQuoteJson();
    q['address'] = {'addressId': null, 'snapshot': null};
    (q['delivery'] as Map)['service'] = 'HATLY';
    (q['delivery'] as Map)['route'] = {
      'origin': _end('Hatly default pickup', 'DEFAULT', 30.1),
      'destination': _end('Hatly default drop-off', 'DEFAULT', 30.2),
    };
    await _pump(tester, q);
    expect(find.byKey(const Key('checkout-route')), findsNothing);
  });

  testWidgets(
      'PD-046 Hatly from a place: the normal Delivery Address card, no From/To route',
      (tester) async {
    final q = pendingQuoteJson();
    (q['delivery'] as Map)['service'] = 'HATLY';
    (q['delivery'] as Map)['route'] = {
      'origin': _end('Hatly default pickup', 'DEFAULT', 30.1),
      'destination': _end('Home', 'ADDRESS', 30.2),
    };
    await _pump(tester, q);
    expect(find.byKey(const Key('checkout-route')), findsNothing);
    expect(find.byKey(const Key('checkout-address-card')), findsOneWidget);
  });

  testWidgets(
      'a store request (From = the store) keeps its route; From is not changeable',
      (tester) async {
    final q = pendingQuoteJson();
    (q['delivery'] as Map)['service'] = 'HATLY';
    (q['delivery'] as Map)['route'] = {
      'origin': _end('Corner bakery', 'CUSTOMER', 30.1),
      'destination': _end('Home', 'ADDRESS', 30.2),
    };
    await _pump(tester, q);
    expect(find.byKey(const Key('checkout-route')), findsOneWidget);
    expect(find.byKey(const Key('route-origin-change')), findsNothing);
  });
}

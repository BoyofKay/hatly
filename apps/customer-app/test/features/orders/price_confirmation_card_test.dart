import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hatly_customer/features/orders/data/orders_api.dart';
import 'package:hatly_customer/features/orders/data/orders_providers.dart';
import 'package:hatly_customer/features/orders/domain/order_details.dart';
import 'package:hatly_customer/features/orders/presentation/price_confirmation_card.dart';

import '../../support/order_fixtures.dart';
import '../../support/router_test_app.dart';

/// VN-09 (owner 2026-11-28): Hatly prices the request; the customer accepts it in time (the order continues) or declines (cancelled).
class _Api implements OrdersApi {
  final calls = <String>[];

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);

  @override
  Future<void> acceptPrice(String orderId) async =>
      calls.add('accept:$orderId');

  @override
  Future<void> declinePrice(String orderId) async =>
      calls.add('decline:$orderId');

  @override
  Future<OrderDetails> getOrderDetails(String orderId) async =>
      _order('AWAITING_CUSTOMER');
}

OrderDetails _order(String status) {
  final json = orderDetailsJson(canCancel: true);
  json['totalMinor'] = 36000;
  json['priceConfirmation'] = {
    'status': status,
    'dueAt': DateTime.now()
        .add(const Duration(minutes: 9))
        .toUtc()
        .toIso8601String(),
    'confirmedAt': null
  };
  return OrderDetails.fromJson(json);
}

Future<_Api> _pump(WidgetTester tester, OrderDetails order) async {
  final api = _Api();
  await tester.pumpWidget(hatlyRouterApp(
    locale: const Locale('en'),
    overrides: [ordersApiProvider.overrideWithValue(api)],
    routes: [
      GoRoute(
          path: '/',
          builder: (c, s) => Scaffold(
              body: SingleChildScrollView(
                  child: PriceConfirmationCard(order: order))))
    ],
  ));
  await tester.pump();
  return api;
}

void main() {
  testWidgets('the price, the time left and Accept: accepting sends it once',
      (tester) async {
    final api = await _pump(tester, _order('AWAITING_CUSTOMER'));
    expect(find.byKey(const Key('order-price-confirmation')), findsOneWidget);
    expect(find.textContaining('Time left: 0'), findsOneWidget);
    await tester.tap(find.byKey(const Key('order-price-accept')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(api.calls, ['accept:${_order('AWAITING_CUSTOMER').id}']);
  });

  testWidgets(
      'declining asks first; confirming declines (the order is cancelled by the server)',
      (tester) async {
    final api = await _pump(tester, _order('AWAITING_CUSTOMER'));
    await tester.tap(find.byKey(const Key('order-price-decline')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(api.calls, isEmpty);
    await tester.tap(find.byKey(const Key('order-price-decline-confirm')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(api.calls.single, startsWith('decline:'));
  });

  testWidgets('while Hatly is still pricing, there is nothing to accept yet',
      (tester) async {
    await _pump(tester, _order('PRICING'));
    expect(find.byKey(const Key('order-price-pricing')), findsOneWidget);
    expect(find.byKey(const Key('order-price-accept')), findsNothing);
  });
}

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hatly_customer/features/orders/data/orders_api.dart';
import 'package:hatly_customer/features/orders/data/orders_providers.dart';
import 'package:hatly_customer/features/orders/domain/order_details.dart';
import 'package:hatly_customer/features/orders/presentation/order_status_label.dart';
import 'package:hatly_customer/features/orders/presentation/price_notice_card.dart';

import '../../support/order_fixtures.dart';
import '../../support/router_test_app.dart';

/// PD-037 (owner 2026-12-12): price acceptance off — same card, no timer, no decline, acknowledging is optional.
class _Api implements OrdersApi {
  final calls = <String>[];

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);

  @override
  Future<void> acknowledgePrice(String orderId) async =>
      calls.add('ack:$orderId');

  @override
  Future<OrderDetails> getOrderDetails(String orderId) async =>
      _order('ACKNOWLEDGED');
}

OrderDetails _order(String status) {
  final json = orderDetailsJson(canCancel: true);
  json['totalMinor'] = 36000;
  json['priceConfirmation'] = null;
  json['priceNotice'] = {
    'status': status,
    'readyAt': status == 'PRICING'
        ? null
        : DateTime.now().toUtc().toIso8601String(),
    'acknowledgedAt': status == 'ACKNOWLEDGED'
        ? DateTime.now().toUtc().toIso8601String()
        : null,
  };
  return OrderDetails.fromJson(json);
}

Future<_Api> _pump(WidgetTester tester, OrderDetails order,
    {Locale locale = const Locale('en')}) async {
  final api = _Api();
  await tester.pumpWidget(hatlyRouterApp(
    locale: locale,
    overrides: [ordersApiProvider.overrideWithValue(api)],
    routes: [
      GoRoute(
          path: '/',
          builder: (c, s) => Scaffold(
              body:
                  SingleChildScrollView(child: PriceNoticeCard(order: order))))
    ],
  ));
  await tester.pump();
  return api;
}

void main() {
  testWidgets('the price with an optional Acknowledge, no timer, no decline',
      (tester) async {
    final api = await _pump(tester, _order('PRICE_SET'));
    expect(find.byKey(const Key('order-price-notice')), findsOneWidget);
    expect(find.textContaining('Time left'), findsNothing);
    expect(find.byKey(const Key('order-price-decline')), findsNothing);
    expect(find.textContaining("you don't need to do anything"), findsOneWidget);
    await tester.tap(find.byKey(const Key('order-price-acknowledge')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(api.calls, ['ack:${_order('PRICE_SET').id}']);
  });

  testWidgets('once acknowledged, the button is replaced by a note',
      (tester) async {
    await _pump(tester, _order('ACKNOWLEDGED'));
    expect(find.byKey(const Key('order-price-acknowledge')), findsNothing);
    expect(find.byKey(const Key('order-price-notice-acknowledged')),
        findsOneWidget);
  });

  testWidgets('while Hatly prices it, the order continues (no button)',
      (tester) async {
    await _pump(tester, _order('PRICING'));
    expect(find.byKey(const Key('order-price-notice-pricing')), findsOneWidget);
    expect(find.byKey(const Key('order-price-acknowledge')), findsNothing);
  });

  testWidgets('Arabic wording shows', (tester) async {
    await _pump(tester, _order('PRICE_SET'), locale: const Locale('ar'));
    expect(find.text('تأكيد الاطّلاع على السعر'), findsOneWidget);
  });

  testWidgets('older orders parse without priceNotice; timeline label exists',
      (tester) async {
    final json = orderDetailsJson(canCancel: true);
    expect(OrderDetails.fromJson(json).priceNotice, isNull);
    await tester.pumpWidget(hatlyRouterApp(
      locale: const Locale('en'),
      routes: [
        GoRoute(
            path: '/',
            builder: (c, s) =>
                Text(orderStatusLabel(c, 'PRICE_ACKNOWLEDGED')))
      ],
    ));
    await tester.pump();
    expect(find.text('You acknowledged the price'), findsOneWidget);
  });
}

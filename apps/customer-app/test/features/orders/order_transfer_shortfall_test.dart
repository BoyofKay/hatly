import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hatly_customer/features/checkout/data/checkout_providers.dart';
import 'package:hatly_customer/features/checkout/data/manual_transfer_api.dart';
import 'package:hatly_customer/features/orders/data/orders_providers.dart';
import 'package:hatly_customer/features/orders/presentation/order_details_screen.dart';
import 'package:hatly_customer/features/ratings/data/rating_api.dart';
import 'package:hatly_customer/features/ratings/data/rating_providers.dart';
import 'package:hatly_customer/features/support/data/support_contact_api.dart';
import 'package:hatly_customer/features/support/data/support_providers.dart';

import '../../support/order_fixtures.dart';
import '../../support/orders_fakes.dart';
import '../../support/router_test_app.dart';

class _TransferApi implements ManualTransferApi {
  final calls = <String>[];
  @override
  Future<int> sendRest(String orderId) async {
    calls.add('send-rest');
    return 6000;
  }

  @override
  Future<void> restAsCash(String orderId) async => calls.add('cash');

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

/// F-06 (owner 2026-12-10): a rejected transfer asks the customer to send the rest, pay it in cash, or cancel.
void main() {
  Map<String, dynamic> shortJson({int received = 4000}) {
    final json = orderDetailsJson(
        paymentMethod: 'MANUAL_TRANSFER',
        electronicMethod: 'INSTAPAY',
        paymentStatus: 'AWAITING_CUSTOMER',
        awaiting: true);
    (json['payment'] as Map<String, dynamic>).addAll({
      'rejectionCode': received > 0 ? 'WRONG_AMOUNT' : 'NO_TRANSFER',
      'receivedMinor': received,
      'amountToSendMinor': 10000 - received,
    });
    return json;
  }

  Future<(List<String>, _TransferApi)> pump(WidgetTester tester, Map<String, dynamic> json, String lang) async {
    tester.view.physicalSize = const Size(390 * 3, 4000 * 3);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    final visited = <String>[];
    final api = _TransferApi();
    await tester.pumpWidget(hatlyRouterApp(
      locale: Locale(lang),
      overrides: [
        ordersApiProvider.overrideWithValue(FakeOrdersReadApi(details: json)),
        manualTransferApiProvider.overrideWithValue(api),
        orderRatingStateProvider.overrideWith(
            (ref, id) => Future<OrderRatingState>.error(Exception('none'))),
        supportContactProvider.overrideWith((ref) async =>
            const SupportContact(whatsappNumber: '+201104949903')),
      ],
      routes: [
        GoRoute(path: '/', builder: (c, s) => const OrderDetailsScreen(orderId: orderId)),
        probeRoute('/checkout/transfer/:orderId', visited: visited),
      ],
    ));
    await tester.pumpAndSettle();
    return (visited, api);
  }

  for (final lang in ['ar', 'en']) {
    testWidgets('a short transfer shows the choices; "send the rest" opens the transfer steps ($lang)', (tester) async {
      final (visited, api) = await pump(tester, shortJson(), lang);
      expect(find.byKey(const Key('order-transfer-shortfall')), findsOneWidget);
      expect(find.byKey(const Key('order-transfer-needed')), findsNothing);
      expect(find.byKey(const Key('order-transfer-rest-cash')), findsOneWidget);
      await tester.tap(find.byKey(const Key('order-transfer-send-rest')));
      await tester.pumpAndSettle();
      expect(api.calls, ['send-rest']);
      expect(visited.last, '/checkout/transfer/$orderId?m=INSTAPAY');
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('"pay the rest in cash" asks first, then converts', (tester) async {
    final (_, api) = await pump(tester, shortJson(received: 0), 'en');
    await tester.tap(find.byKey(const Key('order-transfer-rest-cash')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('order-transfer-cash-confirm')), findsOneWidget);
    await tester.tap(find.byKey(const Key('order-transfer-cash-yes')));
    await tester.pumpAndSettle();
    expect(api.calls, ['cash']);
  });
}

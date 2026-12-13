import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_driver/features/deliveries/domain/delivery.dart';

import 'delivery_detail_screen_test.dart' show pump;

/// PD-039 (owner 2026-12-13): orders Operations create outside the app carry a label and show what to buy / deliver in the order details.
void main() {
  Delivery order(String? kind) => Delivery(
        id: 'delivery-1',
        orderId: 'order-1',
        orderStatus: 'ASSIGNED_TO_DRIVER',
        acknowledgedAt: DateTime(2026, 12, 13),
        fulfillmentType: 'DELIVERY',
        paymentMethod: 'COD',
        totalMinor: 2500,
        amountDueMinor: 2500,
        customerName: '',
        customerPhone: '01000000099',
        deliveryAddress: const DeliveryAddress(
            line1: 'Main St', latitude: 30.1, longitude: 31.2),
        externalKind: kind,
        segments: const [
          DeliverySegment(
              id: 's1',
              groupType: 'AD_HOC_SERVICE',
              status: 'READY_FOR_PICKUP',
              adHocPlaceNameSnapshot: 'Corner shop',
              items: [
                DeliverySegmentItem(
                    id: 'i1',
                    quantity: 1,
                    optionsSnapshot: [],
                    imageUrlsSnapshot: [],
                    freeTextDescriptionSnapshot: 'A parcel'),
              ]),
        ],
      );

  test('externalKind is read from the delivery JSON (absent = an app order)', () {
    final base = {
      'id': 'd',
      'orderId': 'o',
      'orderStatus': 'ON_THE_WAY',
      'fulfillmentType': 'DELIVERY',
      'paymentMethod': 'COD',
      'totalMinor': 100,
      'customerName': '',
      'customerPhone': null,
      'deliveryAddress': {'line1': 'x', 'latitude': 30.1, 'longitude': 31.2},
      'segments': [],
    };
    expect(Delivery.fromJson(base).externalKind, isNull);
    final ext = Delivery.fromJson({...base, 'externalKind': 'EXTERNAL'});
    expect(ext.isExternalOrder, isTrue);
    expect(Delivery.fromJson({...base, 'externalKind': 'DIRECT'}).isDirectOrder,
        isTrue);
  });

  testWidgets(
      'an External order shows its label and what to deliver, with no money note',
      (tester) async {
    await pump(tester, order('EXTERNAL'));
    expect(find.byKey(const Key('external-kind-EXTERNAL')), findsOneWidget);
    expect(find.text('External order'), findsOneWidget);
    expect(find.byKey(const Key('external-description')), findsOneWidget);
    expect(find.textContaining('What to deliver'), findsOneWidget);
    expect(find.textContaining('External order x'), findsNothing); // the item line shows the request, not the order type
    expect(find.textContaining('collect only the delivery fee'), findsNothing);
    expect(find.text('—'), findsOneWidget); // no contact name given
  });

  testWidgets('a Direct order shows its label and what to buy',
      (tester) async {
    await pump(tester, order('DIRECT'));
    expect(find.text('Direct order'), findsOneWidget);
    expect(find.textContaining('What to buy'), findsOneWidget);
  });

  testWidgets('an app order shows no label', (tester) async {
    await pump(tester, order(null));
    expect(find.byKey(const Key('external-kind-EXTERNAL')), findsNothing);
    expect(find.byKey(const Key('external-kind-DIRECT')), findsNothing);
    expect(find.byKey(const Key('external-description')), findsNothing);
  });
}

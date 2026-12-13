import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_driver/features/deliveries/domain/delivery.dart';

import 'delivery_detail_screen_test.dart' show pump;

/// PD-039 (owner 2026-12-13): orders Operations create outside the app carry a label, and an External order tells the driver that only
/// the delivery fee is Hatly's.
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
        segments: [
          DeliverySegment(
              id: 's1',
              groupType: 'AD_HOC_SERVICE',
              status: 'READY_FOR_PICKUP',
              adHocPlaceNameSnapshot: 'Corner shop',
              items: [
                DeliverySegmentItem(
                    id: 'i1',
                    quantity: 1,
                    optionsSnapshot: const [],
                    imageUrlsSnapshot: const [],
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

  testWidgets('an External order shows its label and the money note',
      (tester) async {
    await pump(tester, order('EXTERNAL'));
    expect(find.byKey(const Key('external-kind-EXTERNAL')), findsOneWidget);
    expect(find.text('External order'), findsOneWidget);
    expect(find.byKey(const Key('external-money-note')), findsOneWidget);
    expect(find.text('—'), findsOneWidget); // no contact name given
  });

  testWidgets('a Direct order shows its label and no external money note',
      (tester) async {
    await pump(tester, order('DIRECT'));
    expect(find.text('Direct order'), findsOneWidget);
    expect(find.byKey(const Key('external-money-note')), findsNothing);
  });

  testWidgets('an app order shows no label', (tester) async {
    await pump(tester, order(null));
    expect(find.byKey(const Key('external-kind-EXTERNAL')), findsNothing);
    expect(find.byKey(const Key('external-kind-DIRECT')), findsNothing);
  });
}

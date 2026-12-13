import 'dart:convert';
import 'dart:typed_data';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_driver/features/deliveries/data/driver_api.dart';
import 'package:hatly_driver/features/deliveries/data/driver_providers.dart';
import 'package:hatly_driver/features/deliveries/domain/delivery.dart';
import 'package:hatly_driver/features/earnings/domain/earnings.dart';
import 'package:hatly_driver/features/deliveries/presentation/delivery_detail_screen.dart';

/// A fake of the real `DriverApi` — no real Dio/ApiClient/secure-storage plumbing needed for these
/// widget tests, since `DeliveryDetailScreen` only ever calls it through `driverApiProvider`.
class FakeDriverApi implements DriverApi {
  @override
  Future<bool?> getOnlineStatus() async => null;
  FakeDriverApi(this._delivery);

  Delivery _delivery;
  final List<
      (
        String status,
        DriverFailedDeliveryReason? reason,
        String? proofPhotoUrl,
        String? recipientName
      )> statusCalls = [];
  final List<(String deliveryId, int cashReceivedMinor)> cashRemainderCalls =
      [];
  String uploadedPhotoUrl = 'https://hatly.example/uploads/proof.jpg';
  Object? uploadPhotoError;

  @override
  Future<Delivery> getDelivery(String id) async => _delivery;

  final List<String> pickUpStoreCalls = [];
  Delivery Function()? afterPickUpStore;

  @override
  Future<int> pickUpStore(String deliveryId, String segmentId) async {
    pickUpStoreCalls.add(segmentId);
    if (afterPickUpStore != null) _delivery = afterPickUpStore!();
    return _delivery.storesLeftToPickUp;
  }

  final List<String> acknowledgeCalls = [];
  Delivery Function()? afterAcknowledge;
  String? operationsPhone = '+201000000777';

  @override
  Future<Delivery> acknowledgeDelivery(String id) async {
    acknowledgeCalls.add(id);
    if (afterAcknowledge != null) _delivery = afterAcknowledge!();
    return _delivery;
  }

  @override
  Future<String?> getOperationsPhone() async => operationsPhone;

  @override
  Future<DriverEarnings> getEarnings() async => throw UnimplementedError();

  @override
  Future<TransactionsPage> getTransactions(
          {int page = 1, int limit = 20}) async =>
      throw UnimplementedError();

  @override
  Future<T> retryTransient<T>(Future<T> Function() op,
          {int attempts = 3,
          Duration pause = const Duration(milliseconds: 800)}) =>
      op();

  @override
  Future<List<Delivery>> listDeliveries() async => [_delivery];

  @override
  Future<void> updateDeliveryStatus(
    String deliveryId,
    String status, {
    DriverFailedDeliveryReason? failureReason,
    String? proofPhotoUrl,
    String? recipientName,
  }) async {
    statusCalls.add((status, failureReason, proofPhotoUrl, recipientName));
  }

  @override
  Future<void> setOnlineStatus(bool isOnline) async {}

  @override
  Future<void> updateLocation(
      {required double latitude, required double longitude}) async {}

  @override
  Future<void> recordWeight(String orderItemId, int weightGrams) async {}

  @override
  Future<void> recordPurchaseAmount(
      String orderItemId, int amountMinor) async {}

  @override
  Future<String> uploadProofPhoto(List<int> bytes, String filename) async {
    if (uploadPhotoError != null) throw uploadPhotoError!;
    return uploadedPhotoUrl;
  }

  /// F-17: pickup photos sent, by part; [afterPickupPhoto] replaces the delivery (the server now has the photo).
  final List<(String segmentId, String photoUrl)> pickupPhotoCalls = [];
  Delivery Function()? afterPickupPhoto;

  @override
  Future<int> addPickupPhoto(
      String deliveryId, String segmentId, String photoUrl) async {
    pickupPhotoCalls.add((segmentId, photoUrl));
    if (afterPickupPhoto != null) _delivery = afterPickupPhoto!();
    return pickupPhotoCalls.where((c) => c.$1 == segmentId).length;
  }

  @override
  Future<void> submitCashRemainder(
      String deliveryId, int cashReceivedMinor) async {
    cashRemainderCalls.add((deliveryId, cashReceivedMinor));
  }
}

/// A fixed, fake camera capture — no `image_picker` platform channel exists in widget tests.
/// A real, minimal 1x1 PNG (not arbitrary bytes) so `Image.memory`'s preview actually decodes.
final _fakePhotoBytes = base64Decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=');
Future<({Uint8List bytes, String filename})?> _fakePickPhoto() async =>
    (bytes: _fakePhotoBytes, filename: 'proof.jpg');

Delivery _codDelivery(
    {int totalMinor = 10000,
    int? amountDueMinor = 4000,
    String paymentMethod = 'COD'}) {
  return Delivery(
    id: 'delivery-1',
    orderId: 'order-1',
    orderStatus: 'ON_THE_WAY',
    fulfillmentType: 'DELIVERY',
    paymentMethod: paymentMethod,
    totalMinor: totalMinor,
    amountDueMinor: amountDueMinor,
    customerName: 'Jane Customer',
    customerPhone: '+201000000099',
    deliveryAddress: const DeliveryAddress(
        line1: '12 Market St', latitude: 30.1, longitude: 31.2),
    segments: const [],
  );
}

Future<FakeDriverApi> pump(WidgetTester tester, Delivery delivery) async {
  final fakeApi = FakeDriverApi(delivery);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        driverApiProvider.overrideWithValue(fakeApi),
        proofOfDeliveryPhotoPickerProvider.overrideWithValue(_fakePickPhoto),
      ],
      child: const MaterialApp(
          home: DeliveryDetailScreen(deliveryId: 'delivery-1')),
    ),
  );
  await tester.pumpAndSettle();
  return fakeApi;
}

DeliverySegment _store(String id, String name,
        {int? payStoreMinor, DateTime? pickedUpAt, String status = 'READY'}) =>
    DeliverySegment(
      id: id,
      groupType: 'CATALOG',
      status: status,
      vendorBranchName: name,
      items: const [],
      payStoreMinor: payStoreMinor,
      pickedUpAt: pickedUpAt,
    );

Delivery _twoStores(
        {String status = 'ASSIGNED_TO_DRIVER',
        bool firstPicked = false,
        bool bothPicked = false}) =>
    Delivery(
      id: 'delivery-1',
      orderId: 'order-1',
      orderStatus: status,
      fulfillmentType: 'DELIVERY',
      paymentMethod: 'COD',
      totalMinor: 30000,
      amountDueMinor: 25000,
      customerName: 'Jane Customer',
      deliveryAddress: const DeliveryAddress(line1: '12 Market St'),
      acknowledgedAt: DateTime(2026, 12, 7, 10),
      segments: [
        _store('s1', 'Store One',
            payStoreMinor: 18000,
            pickedUpAt:
                firstPicked || bothPicked ? DateTime(2026, 12, 7, 11) : null),
        _store('s2', 'Store Two',
            payStoreMinor: 9000,
            pickedUpAt: bothPicked ? DateTime(2026, 12, 7, 11, 10) : null),
      ],
      collectFromCustomerMinor: 25000,
      payStoresTotalMinor: 27000,
      walletPaidMinor: 5000,
    );

/// F-17: a one-part Wasaly order, assigned and acknowledged; [photos] = the pickup photos the server already has.
Delivery _wasaly({List<String> photos = const [], bool required = true}) =>
    Delivery(
      id: 'delivery-1',
      orderId: 'order-1',
      orderStatus: 'ASSIGNED_TO_DRIVER',
      fulfillmentType: 'DELIVERY',
      paymentMethod: 'COD',
      totalMinor: 2250,
      amountDueMinor: 2250,
      customerName: 'Jane Customer',
      deliveryAddress: const DeliveryAddress(line1: '12 Market St'),
      acknowledgedAt: DateTime(2026, 12, 10, 10),
      segments: [
        DeliverySegment(
          id: 'w1',
          groupType: 'AD_HOC_SERVICE',
          status: 'READY_FOR_PICKUP',
          adHocPlaceNameSnapshot: "Mom's house",
          adHocServiceTypeSnapshot: 'DELIVER_TO_PLACE',
          items: const [],
          pickupPhotoRequired: required,
          pickupPhotoUrls: photos,
        ),
      ],
    );

void wasalyPickupPhotoTests() {
  group('F-17 Wasaly pickup photo', () {
    setUp(() {
      final binding = TestWidgetsFlutterBinding.ensureInitialized();
      binding.platformDispatcher.views.first.physicalSize =
          const Size(1080, 4800);
      binding.platformDispatcher.views.first.devicePixelRatio = 2;
    });
    tearDown(() {
      final binding = TestWidgetsFlutterBinding.ensureInitialized();
      binding.platformDispatcher.views.first.resetPhysicalSize();
      binding.platformDispatcher.views.first.resetDevicePixelRatio();
    });

    testWidgets(
        'no photo yet: "Picked Up" is greyed out and never opens the camera; "Take picture(s)" on the card saves one and enables it',
        (tester) async {
      final api = await pump(tester, _wasaly());
      expect(
          find.text(
              'Take at least one picture of the item. "Picked Up" is enabled after that.'),
          findsOneWidget);
      final button = find.ancestor(
          of: find.text('Picked Up'), matching: find.byType(FilledButton));
      expect(tester.widget<FilledButton>(button).onPressed, isNull);
      await tester.tap(find.text('Picked Up'), warnIfMissed: false);
      await tester.pumpAndSettle();
      expect(api.pickupPhotoCalls, isEmpty);
      expect(api.statusCalls, isEmpty);

      api.afterPickupPhoto =
          () => _wasaly(photos: ['https://hatly.example/uploads/proof.jpg']);
      await tester.tap(find.text('Take picture(s)'));
      await tester.pumpAndSettle();
      expect(api.pickupPhotoCalls,
          [('w1', 'https://hatly.example/uploads/proof.jpg')]);
      expect(api.statusCalls, isEmpty, reason: 'the photo never marks pickup by itself');
      expect(tester.widget<FilledButton>(button).onPressed, isNotNull);
      await tester.tap(find.text('Picked Up'));
      await tester.pumpAndSettle();
      expect(api.statusCalls.map((c) => c.$1), ['PICKED_UP']);
    });

    testWidgets('the photo cannot be saved: a message, and "Picked Up" stays off',
        (tester) async {
      final api = await pump(tester, _wasaly());
      api.uploadPhotoError = DioException(
          requestOptions: RequestOptions(path: '/uploads'),
          response: Response(
              requestOptions: RequestOptions(path: '/uploads'),
              statusCode: 400,
              data: {'message': 'The photo is too large.'}));
      await tester.tap(find.text('Take picture(s)'));
      await tester.pumpAndSettle();
      expect(api.pickupPhotoCalls, isEmpty);
      expect(api.statusCalls, isEmpty);
      expect(find.text('The photo is too large.'), findsOneWidget);
    });

    testWidgets(
        'a photo already taken: the card shows the count and "Picked Up" goes straight through',
        (tester) async {
      final api = await pump(
          tester, _wasaly(photos: ['https://hatly.example/uploads/a.jpg']));
      expect(find.text('Item photos: 1'), findsOneWidget);
      expect(find.text('Add another photo'), findsOneWidget);
      await tester.tap(find.text('Picked Up'));
      await tester.pumpAndSettle();
      expect(api.pickupPhotoCalls, isEmpty);
      expect(api.statusCalls.map((c) => c.$1), ['PICKED_UP']);
    });

    testWidgets('an extra photo can be added from the card', (tester) async {
      final api = await pump(
          tester, _wasaly(photos: ['https://hatly.example/uploads/a.jpg']));
      await tester.tap(find.byKey(const Key('pickup-photo-w1')));
      await tester.pumpAndSettle();
      expect(api.pickupPhotoCalls.single.$1, 'w1');
      expect(api.statusCalls, isEmpty);
    });

    testWidgets('a store order (no photo needed) shows no photo step',
        (tester) async {
      final api = await pump(tester, _wasaly(required: false));
      expect(find.byKey(const Key('pickup-photo-section-w1')), findsNothing);
      await tester.tap(find.text('Picked Up'));
      await tester.pumpAndSettle();
      expect(api.pickupPhotoCalls, isEmpty);
      expect(api.statusCalls.map((c) => c.$1), ['PICKED_UP']);
    });
  });
}

void main() {
  ackTests();
  wasalyPickupPhotoTests();
  group('PD-027 per-store pickup and amounts', () {
    setUp(() {
      final binding = TestWidgetsFlutterBinding.ensureInitialized();
      binding.platformDispatcher.views.first.physicalSize =
          const Size(1080, 4800);
      binding.platformDispatcher.views.first.devicePixelRatio = 2;
    });
    tearDown(() {
      final binding = TestWidgetsFlutterBinding.ensureInitialized();
      binding.platformDispatcher.views.first.resetPhysicalSize();
      binding.platformDispatcher.views.first.resetDevicePixelRatio();
    });
    testWidgets(
        'a two-store order offers a Picked up button per store and no order-level Picked Up',
        (tester) async {
      final api = await pump(tester, _twoStores());
      expect(find.text('Picked Up'), findsNothing);
      expect(find.byKey(const Key('pick-up-store-s1')), findsOneWidget);
      expect(find.byKey(const Key('pick-up-store-s2')), findsOneWidget);
      expect(find.byKey(const Key('stores-left')), findsOneWidget);
      api.afterPickUpStore = () => _twoStores(firstPicked: true);
      await tester.ensureVisible(find.byKey(const Key('pick-up-store-s1')));
      await tester.tap(find.byKey(const Key('pick-up-store-s1')));
      await tester.pumpAndSettle();
      expect(api.pickUpStoreCalls, ['s1']);
      expect(find.byKey(const Key('store-picked-up-s1')), findsOneWidget);
      expect(find.byKey(const Key('pick-up-store-s2')), findsOneWidget);
      expect(find.text('On The Way'), findsNothing);
    });

    testWidgets(
        'while store two still prepares, only the ready store can be picked up',
        (tester) async {
      final d = _twoStores(status: 'PREPARING');
      await pump(
          tester,
          Delivery(
            id: d.id,
            orderId: d.orderId,
            orderStatus: 'PREPARING',
            fulfillmentType: d.fulfillmentType,
            paymentMethod: d.paymentMethod,
            totalMinor: d.totalMinor,
            customerName: d.customerName,
            deliveryAddress: d.deliveryAddress,
            acknowledgedAt: d.acknowledgedAt,
            segments: [
              _store('s1', 'Store One',
                  payStoreMinor: 18000, status: 'READY_FOR_PICKUP'),
              _store('s2', 'Store Two',
                  payStoreMinor: 9000, status: 'PREPARING'),
            ],
          ));
      expect(find.byKey(const Key('pick-up-store-s1')), findsOneWidget);
      expect(find.byKey(const Key('pick-up-store-s2')), findsNothing);
      expect(find.text('Picked Up'), findsNothing);
    });

    testWidgets(
        'after the last store the order is picked up and On The Way appears',
        (tester) async {
      await pump(tester, _twoStores(status: 'PICKED_UP', bothPicked: true));
      expect(find.text('On The Way'), findsOneWidget);
      // Owner UAT 2026-12-10: picked up but not yet on the way — still no "Failed Delivery".
      expect(find.text('Failed Delivery'), findsNothing);
      expect(find.byKey(const Key('pick-up-store-s1')), findsNothing);
      expect(find.byKey(const Key('stores-left')), findsNothing);
    });

    testWidgets('a single-store order keeps the order-level Picked Up',
        (tester) async {
      final d = _twoStores();
      await pump(
          tester,
          Delivery(
            id: d.id,
            orderId: d.orderId,
            orderStatus: d.orderStatus,
            fulfillmentType: d.fulfillmentType,
            paymentMethod: d.paymentMethod,
            totalMinor: d.totalMinor,
            customerName: d.customerName,
            deliveryAddress: d.deliveryAddress,
            acknowledgedAt: d.acknowledgedAt,
            segments: [
              d.segments.first,
              _store('s3', 'Gone', status: 'CANCELLED')
            ],
          ));
      expect(find.text('Picked Up'), findsOneWidget);
      expect(find.byKey(const Key('pick-up-store-s1')), findsNothing);
      // Owner UAT 2026-12-10: no "Failed Delivery" before the driver is on the way.
      expect(find.text('Failed Delivery'), findsNothing);
    });

    testWidgets(
        'PD-042: a Hatly request with no price says "No price" for the store and collects the delivery fee',
        (tester) async {
      await pump(
          tester,
          Delivery(
            id: 'delivery-1',
            orderId: 'order-1',
            orderStatus: 'ASSIGNED_TO_DRIVER',
            fulfillmentType: 'DELIVERY',
            paymentMethod: 'COD',
            totalMinor: 1500,
            amountDueMinor: 1500,
            customerName: 'Jane Customer',
            deliveryAddress: const DeliveryAddress(line1: '12 Market St'),
            acknowledgedAt: DateTime(2026, 12, 7, 10),
            segments: [_store('s1', 'Corner Shop')],
            collectFromCustomerMinor: 1500,
            payStoresTotalMinor: 0,
            priceMissing: true,
          ));
      expect(find.byKey(const Key('money-pay-store-no-price')), findsOneWidget);
      expect(find.text('No price'), findsOneWidget);
      expect(find.text('Collect from the customer (delivery fee)'),
          findsOneWidget);
      // owner 2026-12-13: no explanatory sentence — the money box says it all
      expect(find.textContaining('pay the store yourself'), findsNothing);
    });

    testWidgets(
        'shows what to pay each store, the total, and what to collect from the customer',
        (tester) async {
      await pump(tester, _twoStores());
      expect(find.byKey(const Key('money-box')), findsOneWidget);
      expect(find.byKey(const Key('money-pay-stores')), findsOneWidget);
      expect(find.byKey(const Key('money-collect')), findsOneWidget);
      expect(find.byKey(const Key('money-wallet')), findsOneWidget);
      expect(find.byKey(const Key('pay-store-s1')), findsOneWidget);
      expect(find.byKey(const Key('pay-store-s2')), findsOneWidget);
    });

    testWidgets('a prepaid order says there is nothing to collect',
        (tester) async {
      final d = _twoStores();
      await pump(
          tester,
          Delivery(
            id: d.id,
            orderId: d.orderId,
            orderStatus: d.orderStatus,
            fulfillmentType: d.fulfillmentType,
            paymentMethod: 'ELECTRONIC',
            totalMinor: d.totalMinor,
            customerName: d.customerName,
            deliveryAddress: d.deliveryAddress,
            acknowledgedAt: d.acknowledgedAt,
            segments: d.segments,
            collectFromCustomerMinor: 0,
            payStoresTotalMinor: 27000,
          ));
      expect(find.textContaining('Nothing to collect'), findsOneWidget);
    });
  });
  testWidgets(
      'early dispatch: an order still being prepared shows "head to the store", can be acknowledged, and offers no Picked up yet',
      (tester) async {
    final d = _codDelivery();
    await pump(
        tester,
        Delivery(
          id: d.id,
          orderId: d.orderId,
          orderStatus: 'PREPARING',
          fulfillmentType: d.fulfillmentType,
          paymentMethod: d.paymentMethod,
          totalMinor: d.totalMinor,
          amountDueMinor: d.amountDueMinor,
          customerName: d.customerName,
          customerPhone: d.customerPhone,
          deliveryAddress: d.deliveryAddress,
          segments: const [],
        ));
    expect(find.byKey(const Key('being-prepared-note')), findsOneWidget);
    expect(find.text('Picked Up'), findsNothing);
    expect(find.textContaining('head to the store'), findsWidgets);
  });
  group('Driver Core + Dispatch Foundation milestone', () {
    testWidgets(
        'COD: shows "Amount to collect" using amountDueMinor, distinct from Total',
        (tester) async {
      await pump(tester, _codDelivery(totalMinor: 10000, amountDueMinor: 4000));

      expect(find.textContaining('Total: 100.00'), findsOneWidget);
      expect(find.textContaining('Amount to collect: 40.00'), findsOneWidget);
    });

    testWidgets(
        'a Manual Transfer delivery (already paid before dispatch) shows no amount-to-collect line',
        (tester) async {
      await pump(tester,
          _codDelivery(paymentMethod: 'MANUAL_TRANSFER', amountDueMinor: 4000));

      expect(find.textContaining('Amount to collect'), findsNothing);
    });

    testWidgets(
        'COD with no amountDueMinor (legacy order) shows no amount-to-collect line rather than throwing',
        (tester) async {
      await pump(tester, _codDelivery(amountDueMinor: null));

      expect(find.textContaining('Amount to collect'), findsNothing);
    });

    testWidgets(
        'Failed Delivery opens a reason picker; selecting one submits that exact controlled reason',
        (tester) async {
      final api = await pump(tester, _codDelivery());

      await tester.tap(find.text('Failed Delivery'));
      await tester.pumpAndSettle();

      // The picker shows every controlled reason, never free text.
      for (final r in DriverFailedDeliveryReason.values) {
        expect(find.text(r.label), findsOneWidget);
      }

      await tester
          .tap(find.text(DriverFailedDeliveryReason.customerUnreachable.label));
      await tester.pumpAndSettle();

      expect(api.statusCalls, [
        (
          'FAILED_DELIVERY',
          DriverFailedDeliveryReason.customerUnreachable,
          null,
          null
        )
      ]);
    });

    testWidgets(
        'on the way: "Failed Delivery" sits next to "Delivered" (owner UAT 2026-12-10)',
        (tester) async {
      await pump(tester, _codDelivery());
      expect(find.text('Delivered'), findsOneWidget);
      expect(find.text('Failed Delivery'), findsOneWidget);
    });

    testWidgets(
        'dismissing the reason picker without a selection submits nothing',
        (tester) async {
      final api = await pump(tester, _codDelivery());

      await tester.tap(find.text('Failed Delivery'));
      await tester.pumpAndSettle();
      // Tap outside the dialog to dismiss it without choosing a reason.
      await tester.tapAt(const Offset(5, 5));
      await tester.pumpAndSettle();

      expect(api.statusCalls, isEmpty);
    });
  });

  group('M4 — Proof of Delivery', () {
    testWidgets(
        'Delivered opens the Proof of Delivery sheet instead of submitting immediately (a non-collection delivery, no Cash Collection step)',
        (tester) async {
      final api =
          await pump(tester, _codDelivery(paymentMethod: 'MANUAL_TRANSFER'));

      await tester.tap(find.text('Delivered'));
      await tester.pumpAndSettle();

      expect(find.text('Proof of Delivery'), findsOneWidget);
      expect(api.statusCalls,
          isEmpty); // no submission until the sheet is confirmed
    });

    testWidgets(
        'owner decision 2026-11-13: the photo is OPTIONAL — Confirm is enabled at once and submits DELIVERED with no photo',
        (tester) async {
      final api =
          await pump(tester, _codDelivery(paymentMethod: 'MANUAL_TRANSFER'));

      await tester.tap(find.text('Delivered'));
      await tester.pumpAndSettle();

      expect(find.byKey(const Key('pod-photo-optional')), findsOneWidget);
      expect(
          tester
              .widget<FilledButton>(find.byKey(const Key('pod-confirm')))
              .onPressed,
          isNotNull);
      await tester.tap(find.byKey(const Key('pod-confirm')));
      await tester.pumpAndSettle();

      expect(api.statusCalls, [('DELIVERED', null, null, null)]);
    });

    testWidgets(
        'confirming with an uploaded photo submits DELIVERED with that exact photo URL and no recipient name when left blank',
        (tester) async {
      final api =
          await pump(tester, _codDelivery(paymentMethod: 'MANUAL_TRANSFER'));
      api.uploadedPhotoUrl = 'https://hatly.example/uploads/real-proof.jpg';

      await tester.tap(find.text('Delivered'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('pod-pick-photo')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('pod-confirm')));
      await tester.pumpAndSettle();

      expect(api.statusCalls, [
        (
          'DELIVERED',
          null,
          'https://hatly.example/uploads/real-proof.jpg',
          null
        )
      ]);
    });

    testWidgets(
        'a recipient name, when entered, is included in the DELIVERED submission',
        (tester) async {
      final api =
          await pump(tester, _codDelivery(paymentMethod: 'MANUAL_TRANSFER'));

      await tester.tap(find.text('Delivered'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('pod-pick-photo')));
      await tester.pumpAndSettle();
      await tester.enterText(
          find.byKey(const Key('pod-recipient-name')), 'Ahmed');
      await tester.tap(find.byKey(const Key('pod-confirm')));
      await tester.pumpAndSettle();

      expect(api.statusCalls.single.$4, 'Ahmed');
    });

    testWidgets(
        'CRITICAL: cancelling the Proof of Delivery sheet submits nothing — the delivery status is left completely untouched',
        (tester) async {
      final api =
          await pump(tester, _codDelivery(paymentMethod: 'MANUAL_TRANSFER'));

      await tester.tap(find.text('Delivered'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('pod-pick-photo')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('pod-cancel')));
      await tester.pumpAndSettle();

      expect(api.statusCalls, isEmpty);
    });

    testWidgets(
        'an upload failure shows an error; the driver can still confirm WITHOUT the photo (the failed one is never attached)',
        (tester) async {
      final api =
          await pump(tester, _codDelivery(paymentMethod: 'MANUAL_TRANSFER'));
      api.uploadPhotoError = Exception('network error');

      await tester.tap(find.text('Delivered'));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('pod-pick-photo')));
      await tester.pumpAndSettle();

      expect(find.textContaining('Could not upload'), findsOneWidget);
      expect(
          api.statusCalls, isEmpty); // nothing submitted by the failure itself
      await tester.tap(find.byKey(const Key('pod-confirm')));
      await tester.pumpAndSettle();
      expect(api.statusCalls, [('DELIVERED', null, null, null)]);
    });
  });

  group('M4 — Cash Collection (COD/PAY_AT_DELIVERY over-collection)', () {
    testWidgets(
        'COD: Delivered opens Cash Collection FIRST, pre-filled with the amount due',
        (tester) async {
      await pump(tester, _codDelivery(amountDueMinor: 4000));

      await tester.tap(find.text('Delivered'));
      await tester.pumpAndSettle();

      expect(find.text('Cash Collection'), findsOneWidget);
      expect(find.text('Proof of Delivery'), findsNothing); // not shown yet
      final field = tester
          .widget<TextField>(find.byKey(const Key('cash-received-input')));
      expect(field.controller!.text, '40.00');
    });

    testWidgets(
        'nothing left to collect (amount due 0): no Cash Collection step, straight to Proof of Delivery (owner test 2026-12-10)',
        (tester) async {
      final api = await pump(tester, _codDelivery(amountDueMinor: 0));

      await tester.tap(find.text('Delivered'));
      await tester.pumpAndSettle();

      expect(find.text('Cash Collection'), findsNothing);
      expect(find.text('Proof of Delivery'), findsOneWidget);
      expect(api.cashRemainderCalls, isEmpty);
    });

    testWidgets(
        'exact cash: confirming proceeds straight to Proof of Delivery with no cash-remainder submission',
        (tester) async {
      final api = await pump(tester, _codDelivery(amountDueMinor: 4000));

      await tester.tap(find.text('Delivered'));
      await tester.pumpAndSettle();
      await tester.tap(find
          .byKey(const Key('cash-confirm'))); // unchanged 40.00 == amount due
      await tester.pumpAndSettle();

      expect(api.cashRemainderCalls, isEmpty);
      expect(find.text('Proof of Delivery'), findsOneWidget);
    });

    testWidgets(
        'CRITICAL: overpayment submits a cash-remainder claim with the exact change in minor units BEFORE Proof of Delivery, then still requires a photo to complete DELIVERED',
        (tester) async {
      final api = await pump(tester, _codDelivery(amountDueMinor: 4000));
      api.uploadedPhotoUrl = 'https://hatly.example/uploads/real-proof.jpg';

      await tester.tap(find.text('Delivered'));
      await tester.pumpAndSettle();
      await tester.enterText(
          find.byKey(const Key('cash-received-input')), '50.00');
      await tester.pumpAndSettle();
      expect(find.text('Change to record: 10.00'), findsOneWidget);
      await tester.tap(find.byKey(const Key('cash-confirm')));
      await tester.pumpAndSettle();

      // The backend itself computes the remainder from the FULL cash received minus
      // amountDueMinor (see DriverCashRemainderService.submit) — the app sends the
      // full amount actually received (50.00 => 5000 minor units), never a
      // pre-subtracted "change" figure.
      expect(api.cashRemainderCalls, [('delivery-1', 5000)]);
      expect(api.statusCalls, isEmpty); // Proof of Delivery still required
      expect(find.text('Proof of Delivery'), findsOneWidget);

      await tester.tap(find.byKey(const Key('pod-pick-photo')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('pod-confirm')));
      await tester.pumpAndSettle();

      expect(api.statusCalls, [
        (
          'DELIVERED',
          null,
          'https://hatly.example/uploads/real-proof.jpg',
          null
        )
      ]);
    });

    testWidgets(
        'CRITICAL: cancelling Cash Collection aborts the whole flow — no cash-remainder call, no Proof of Delivery, no status change',
        (tester) async {
      final api = await pump(tester, _codDelivery(amountDueMinor: 4000));

      await tester.tap(find.text('Delivered'));
      await tester.pumpAndSettle();
      await tester.enterText(
          find.byKey(const Key('cash-received-input')), '50.00');
      await tester.tap(find.byKey(const Key('cash-cancel')));
      await tester.pumpAndSettle();

      expect(api.cashRemainderCalls, isEmpty);
      expect(find.text('Proof of Delivery'), findsNothing);
      expect(api.statusCalls, isEmpty);
    });

    testWidgets(
        'entering less than the amount due shows a validation error and does not proceed to Proof of Delivery',
        (tester) async {
      final api = await pump(tester, _codDelivery(amountDueMinor: 4000));

      await tester.tap(find.text('Delivered'));
      await tester.pumpAndSettle();
      await tester.enterText(
          find.byKey(const Key('cash-received-input')), '30.00');
      await tester.tap(find.byKey(const Key('cash-confirm')));
      await tester.pumpAndSettle();

      expect(find.text('Cash received cannot be less than the amount due.'),
          findsOneWidget);
      expect(api.cashRemainderCalls, isEmpty);
      expect(find.text('Proof of Delivery'), findsNothing);
      expect(api.statusCalls, isEmpty);
    });

    testWidgets(
        'a Manual Transfer delivery (already paid, nothing to collect) skips Cash Collection entirely and goes straight to Proof of Delivery',
        (tester) async {
      await pump(tester,
          _codDelivery(paymentMethod: 'MANUAL_TRANSFER', amountDueMinor: 4000));

      await tester.tap(find.text('Delivered'));
      await tester.pumpAndSettle();

      expect(find.text('Cash Collection'), findsNothing);
      expect(find.text('Proof of Delivery'), findsOneWidget);
    });
  });
}

Delivery _assigned({DateTime? acknowledgedAt, DateTime? acceptDeadlineAt}) {
  return Delivery(
    id: 'delivery-1',
    orderId: 'order-1',
    orderStatus: 'ASSIGNED_TO_DRIVER',
    fulfillmentType: 'DELIVERY',
    paymentMethod: 'COD',
    totalMinor: 10000,
    amountDueMinor: 10000,
    customerName: 'Jane Customer',
    customerPhone: '+201000000099',
    deliveryAddress: const DeliveryAddress(
        line1: '12 Market St', latitude: 30.1, longitude: 31.2),
    acceptDeadlineAt:
        acceptDeadlineAt ?? DateTime.now().add(const Duration(minutes: 5)),
    acknowledgedAt: acknowledgedAt,
    segments: const [],
  );
}

void ackTests() {
  group('R16 acknowledgement', () {
    testWidgets(
        'an unacknowledged assignment offers ONLY "I\'ve seen this order", with the deadline and Call Operations',
        (tester) async {
      await pump(tester, _assigned());
      expect(find.byKey(const Key('acknowledge-button')), findsOneWidget);
      expect(find.byKey(const Key('action-bar')),
          findsNothing); // no Picked-up step before the acknowledgement
      expect(find.byKey(const Key('acknowledge-deadline')), findsOneWidget);
      expect(find.textContaining('Confirm by'), findsOneWidget);
      expect(find.byKey(const Key('call-operations')), findsOneWidget);
      expect(find.textContaining('Reject'), findsNothing);
      expect(find.textContaining('Decline'), findsNothing);
    });

    testWidgets('tapping it acknowledges once, then the normal steps appear',
        (tester) async {
      final api = await pump(tester, _assigned());
      api.afterAcknowledge = () => _assigned(acknowledgedAt: DateTime.now());
      await tester.tap(find.byKey(const Key('acknowledge-button')));
      await tester.pumpAndSettle();
      expect(api.acknowledgeCalls, ['delivery-1']);
      expect(find.byKey(const Key('acknowledge-button')), findsNothing);
      expect(find.byKey(const Key('acknowledged-at')), findsOneWidget);
      expect(find.byKey(const Key('action-bar')), findsOneWidget);
    });

    testWidgets(
        'an overdue confirmation says Operations were told (nothing is taken away)',
        (tester) async {
      await pump(
          tester,
          _assigned(
              acceptDeadlineAt:
                  DateTime.now().subtract(const Duration(minutes: 1))));
      expect(find.textContaining('Operations have been told'), findsOneWidget);
      expect(find.byKey(const Key('acknowledge-button')), findsOneWidget);
    });

    testWidgets(
        'no Operations number configured: the call button is hidden, the advice stays',
        (tester) async {
      final fakeApi = FakeDriverApi(_assigned())..operationsPhone = null;
      await tester.pumpWidget(ProviderScope(
        overrides: [
          driverApiProvider.overrideWithValue(fakeApi),
          proofOfDeliveryPhotoPickerProvider.overrideWithValue(_fakePickPhoto)
        ],
        child: const MaterialApp(
            home: DeliveryDetailScreen(deliveryId: 'delivery-1')),
      ));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('call-operations')), findsNothing);
      expect(find.textContaining('Call Operations'), findsWidgets);
    });

    testWidgets('an order already picked up shows no acknowledgement card',
        (tester) async {
      await pump(tester, _codDelivery());
      expect(find.byKey(const Key('acknowledgement-card')), findsNothing);
    });
  });
}

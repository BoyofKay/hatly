import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hatly_customer/core/location/device_location_service.dart';
import 'package:hatly_customer/core/network/api_exception.dart';
import 'package:hatly_customer/features/addresses/data/addresses_api.dart';
import 'package:hatly_customer/features/addresses/data/addresses_providers.dart';
import 'package:hatly_customer/features/addresses/domain/delivery_zone.dart';
import 'package:hatly_customer/features/addresses/domain/saved_address.dart';
import 'package:hatly_customer/features/addresses/domain/service_area.dart';
import 'package:hatly_customer/features/addresses/presentation/add_address_screen.dart';
import 'package:hatly_customer/features/addresses/presentation/map_point_screen.dart';
import 'package:hatly_customer/features/cart/data/cart_providers.dart';
import 'package:hatly_customer/features/checkout/data/checkout_controller.dart';
import 'package:hatly_customer/features/checkout/presentation/checkout_screen.dart';
import 'package:hatly_customer/features/orders/data/orders_providers.dart';

import '../../support/checkout_fakes.dart';
import '../../support/router_test_app.dart';
import '../../support/test_app.dart';

/// PD-035 (owner, 2026-12-12): the map pin and the neighborhood are checked against each other. "Use my location" suggests the
/// nearest neighborhood; a pin clearly nearer another neighborhood asks "Switch or keep?" (a suggestion only, never a block).

const _zoneA = DeliveryZone(
  id: 'zone-1',
  name: 'Abu Naseeb',
  nameAr: 'أبو نصيب',
  city: 'Belbeis',
  cityAr: 'بلبيس',
  governorate: 'Sharqia',
  governorateAr: 'الشرقية',
  deliveryFeeMinor: 1500,
);
const _zoneB = DeliveryZone(
  id: 'zone-2',
  name: 'Second Area',
  nameAr: 'منطقة تانية',
  city: 'Belbeis',
  cityAr: 'بلبيس',
  governorate: 'Sharqia',
  governorateAr: 'الشرقية',
  deliveryFeeMinor: 2000,
);

class _Api implements AddressesApi {
  final created = <AddressInput>[];
  final checks = <({double lat, double lng, String? zoneId})>[];

  /// The neighborhood nearest the pin, as the server would say.
  DeliveryZone nearest = _zoneB;

  /// The status the server gives for the pin against the chosen neighborhood.
  String status = 'MISMATCH';

  /// Fails the next save once with the server's "pin nearer another neighborhood" answer.
  bool failNextSaveWithMismatch = false;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);

  @override
  Future<List<SavedAddress>> getAddresses() async => const [];

  @override
  Future<AddressCapabilities> getCapabilities() async =>
      const AddressCapabilities(manualAvailable: true, gpsAvailable: true);

  @override
  Future<List<DeliveryZone>> getDeliveryZones() async => const [_zoneA, _zoneB];

  @override
  Future<String?> reverseGeocode(double latitude, double longitude) async =>
      null;

  @override
  Future<({DeliveryZone? nearest, PinCheckResult? check})?> checkPin(
      double latitude, double longitude,
      {String? deliveryZoneId}) async {
    checks.add((lat: latitude, lng: longitude, zoneId: deliveryZoneId));
    return (
      nearest: nearest,
      check: deliveryZoneId == null
          ? null
          : PinCheckResult(
              status: deliveryZoneId == nearest.id ? 'OK' : status,
              ownDistanceMeters: 900,
              suggestedZone: deliveryZoneId == nearest.id ? null : nearest),
    );
  }

  @override
  Future<SavedAddress> createAddress(AddressInput input) async {
    if (failNextSaveWithMismatch) {
      failNextSaveWithMismatch = false;
      throw ApiException(
          code: 'CONFLICT',
          message: 'pin',
          statusCode: 409,
          details: {
            'code': 'PIN_NEIGHBORHOOD_MISMATCH',
            'suggestedZone': {
              'id': _zoneB.id,
              'name': _zoneB.name,
              'nameAr': _zoneB.nameAr,
            },
          });
    }
    created.add(input);
    return SavedAddress(
        id: 'new-1',
        mode: input.mode,
        line1: input.line1 ?? '',
        latitude: input.latitude,
        longitude: input.longitude,
        deliveryZoneId: input.deliveryZoneId);
  }
}

class _AnswerApi implements AddressesApi {
  final answers = <({String id, String? switchTo})>[];
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
  @override
  Future<SavedAddress> answerPinCheck(String addressId,
      {String? switchToZoneId}) async {
    answers.add((id: addressId, switchTo: switchToZoneId));
    return SavedAddress(id: addressId, line1: 'x', pinConfirmed: true);
  }
}

class _Here implements DeviceLocationService {
  _Here({this.off = false});
  final bool off;
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
  @override
  Future<DeviceLocationResult> getCurrentLocation() async {
    if (off) {
      throw const LocationUnavailableException(
          'off', LocationUnavailableReason.servicesDisabled);
    }
    return const DeviceLocationResult(latitude: 30.4, longitude: 31.5);
  }
}

Future<_Api> _pump(WidgetTester tester,
    {_Api? api, bool locationOff = false}) async {
  final fake = api ?? _Api();
  tester.view.physicalSize = const Size(390 * 3, 3000 * 3);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(hatlyRouterApp(
    locale: const Locale('ar'),
    overrides: [
      addressesApiProvider.overrideWithValue(fake),
      deviceLocationServiceProvider
          .overrideWithValue(_Here(off: locationOff)),
    ],
    routes: [
      GoRoute(
        path: '/',
        builder: (c, s) => Scaffold(
          body: Center(
            child: ElevatedButton(
              key: const Key('open'),
              onPressed: () => c.push<SavedAddress>('/form'),
              child: const Text('open'),
            ),
          ),
        ),
      ),
      GoRoute(
        path: '/form',
        builder: (c, s) => const AddAddressScreen(mapEnabled: false),
      ),
    ],
  ));
  await tester.pumpAndSettle();
  await tester.tap(find.byKey(const Key('open')));
  await tester.pumpAndSettle();
  return fake;
}

Future<void> _tap(WidgetTester tester, String key) async {
  await tester.ensureVisible(find.byKey(Key(key)));
  await tester.tap(find.byKey(Key(key)));
  await tester.pumpAndSettle();
}

Future<void> _selectZone(WidgetTester tester, String nameAr) async {
  await _tap(tester, 'address-zone-field');
  await tester.tap(find.text(nameAr).last);
  await tester.pumpAndSettle();
}

Future<void> _line1(WidgetTester tester) async {
  await tester.ensureVisible(find.byKey(const Key('address-line1')));
  await tester.enterText(
      find.byKey(const Key('address-line1')), 'شارع الجمهورية، منزل 3');
}

void main() {
  testWidgets(
      '"Use my location" with no neighborhood yet: the nearest one is chosen for the customer and saved with CHECK',
      (tester) async {
    final api = await _pump(tester);
    await _tap(tester, 'address-use-my-location');
    expect(api.checks.single.zoneId, isNull);
    expect(find.byKey(const Key('address-zone-from-pin')), findsOneWidget);
    expect(find.byKey(const Key('pin-check-dialog')), findsNothing);
    await _line1(tester);
    await _tap(tester, 'address-save');
    final json = api.created.single.toJson();
    expect(json['deliveryZoneId'], 'zone-2');
    expect(json['latitude'], 30.4);
    expect(json['pinDecision'], 'CHECK');
  });

  testWidgets(
      'neighborhood first, pin nearer another: "Switch or keep?" — Switch changes the neighborhood',
      (tester) async {
    final api = await _pump(tester);
    await _selectZone(tester, 'أبو نصيب');
    await _tap(tester, 'address-use-my-location');
    expect(api.checks.last.zoneId, 'zone-1');
    expect(find.byKey(const Key('pin-check-dialog')), findsOneWidget);
    await _tap(tester, 'pin-check-switch');
    expect(find.byKey(const Key('pin-check-dialog')), findsNothing);
    await _line1(tester);
    await _tap(tester, 'address-save');
    final json = api.created.single.toJson();
    expect(json['deliveryZoneId'], 'zone-2');
    expect(json['pinDecision'], 'CHECK');
  });

  testWidgets('"Keep" saves both as chosen and is not asked again',
      (tester) async {
    final api = await _pump(tester);
    await _selectZone(tester, 'أبو نصيب');
    await _tap(tester, 'address-use-my-location');
    await _tap(tester, 'pin-check-keep');
    await _line1(tester);
    await _tap(tester, 'address-save');
    expect(find.byKey(const Key('pin-check-dialog')), findsNothing);
    final json = api.created.single.toJson();
    expect(json['deliveryZoneId'], 'zone-1');
    expect(json['pinDecision'], 'KEEP');
  });

  testWidgets('a pin that matches its neighborhood asks nothing',
      (tester) async {
    final api = _Api()..nearest = _zoneA;
    await _pump(tester, api: api);
    await _selectZone(tester, 'أبو نصيب');
    await _tap(tester, 'address-use-my-location');
    expect(find.byKey(const Key('pin-check-dialog')), findsNothing);
    await _line1(tester);
    await _tap(tester, 'address-save');
    expect(api.created.single.toJson()['pinDecision'], 'CHECK');
  });

  testWidgets(
      'the server finds a mismatch on save: the question is asked, then the address is saved with the answer',
      (tester) async {
    final api = _Api()
      ..nearest = _zoneA
      ..failNextSaveWithMismatch = true;
    await _pump(tester, api: api);
    await _selectZone(tester, 'أبو نصيب');
    await _tap(tester, 'address-use-my-location');
    await _line1(tester);
    await _tap(tester, 'address-save');
    expect(api.created, isEmpty);
    expect(find.byKey(const Key('pin-check-dialog')), findsOneWidget);
    await _tap(tester, 'pin-check-keep');
    expect(api.created.single.toJson()['pinDecision'], 'KEEP');
  });

  testWidgets(
      'location turned off: the customer is told why and offered the settings; nothing is blocked',
      (tester) async {
    final api = await _pump(tester, locationOff: true);
    await _tap(tester, 'address-use-my-location');
    expect(find.byKey(const Key('address-location-error')), findsOneWidget);
    expect(find.byKey(const Key('address-location-open-location-settings')),
        findsOneWidget);
    expect(api.checks, isEmpty);
    await _selectZone(tester, 'أبو نصيب');
    await _line1(tester);
    await _tap(tester, 'address-save');
    expect(api.created, hasLength(1));
  });

  testWidgets('no pin: no check and no pinDecision is sent', (tester) async {
    final api = await _pump(tester);
    await _selectZone(tester, 'أبو نصيب');
    await _line1(tester);
    await _tap(tester, 'address-save');
    expect(api.checks, isEmpty);
    expect(api.created.single.toJson().containsKey('pinDecision'), isFalse);
  });

  group('map: an untouched suggested pin cannot be confirmed', () {
    const area = ServiceAreaCircle(
        id: 'a',
        name: 'Belbeis',
        centerLatitude: 30.42,
        centerLongitude: 31.56,
        radiusMeters: 20000);
    Widget app(Widget child) =>
        hatlyTestApp(child, locale: const Locale('en'), overrides: [
          serviceAreasProvider.overrideWith((ref) async => const [area]),
        ]);

    testWidgets('opened at the neighborhood centre: confirm waits for a move',
        (tester) async {
      await tester.pumpWidget(app(const MapPointScreen(
          latitude: 30.42,
          longitude: 31.56,
          showTiles: false,
          requireMove: true,
          startIsSuggestion: true)));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('map-point-blocker')), findsOneWidget);
      expect(
          tester
              .widget<ElevatedButton>(
                  find.byKey(const Key('map-point-confirm')))
              .onPressed,
          isNull);
    });

    testWidgets('an existing pin is already placed and can be confirmed',
        (tester) async {
      await tester.pumpWidget(app(const MapPointScreen(
          latitude: 30.42,
          longitude: 31.56,
          showTiles: false,
          requireMove: true)));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('map-point-blocker')), findsNothing);
    });
  });

  group('checkout: an address saved before the check is asked about once',
      () {
    const oldAddress = SavedAddress(
      id: 'addr-1',
      line1: 'شارع قديم',
      latitude: 30.4,
      longitude: 31.5,
      deliveryZoneId: 'zone-1',
      deliveryZone: _zoneA,
      pinCheck: PinCheckResult(
          status: 'MISMATCH', ownDistanceMeters: 900, suggestedZone: _zoneB),
    );

    Future<_AnswerApi> pumpCheckout(WidgetTester tester,
        {SavedAddress address = oldAddress}) async {
      final api = _AnswerApi();
      tester.view.physicalSize = const Size(390 * 3, 2600 * 3);
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(hatlyRouterApp(
        initialLocation: '/checkout',
        locale: const Locale('ar'),
        overrides: [
          checkoutApiProvider.overrideWithValue(FakeCheckoutApi()),
          ordersApiProvider.overrideWithValue(FakeOrdersApi()),
          cartApiProvider.overrideWithValue(FakeCartApi()),
          addressesApiProvider.overrideWithValue(api),
          savedAddressesProvider.overrideWith((ref) async => [address]),
        ],
        routes: [
          GoRoute(path: '/', builder: (c, s) => const Scaffold()),
          GoRoute(
              path: '/checkout', builder: (c, s) => const CheckoutScreen()),
        ],
      ));
      await tester.pumpAndSettle();
      return api;
    }

    testWidgets('Switch: the suggested neighborhood is saved for the address',
        (tester) async {
      final api = await pumpCheckout(tester);
      expect(find.byKey(const Key('pin-check-dialog')), findsOneWidget);
      expect(find.byKey(const Key('pin-check-move')), findsNothing);
      await tester.tap(find.byKey(const Key('pin-check-switch')));
      await tester.pumpAndSettle();
      expect(api.answers.single, (id: 'addr-1', switchTo: 'zone-2'));
      expect(find.byKey(const Key('pin-check-dialog')), findsNothing);
    });

    testWidgets('an address that needs no answer is not asked about',
        (tester) async {
      final api = await pumpCheckout(tester,
          address: const SavedAddress(
              id: 'addr-1', line1: 'شارع', deliveryZoneId: 'zone-1'));
      expect(find.byKey(const Key('pin-check-dialog')), findsNothing);
      expect(api.answers, isEmpty);
    });
  });
}

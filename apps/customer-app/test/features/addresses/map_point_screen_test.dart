import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/core/location/device_location_service.dart';
import 'package:hatly_customer/features/addresses/data/addresses_api.dart';
import 'package:hatly_customer/features/addresses/data/addresses_providers.dart';
import 'package:hatly_customer/features/addresses/domain/service_area.dart';
import 'package:hatly_customer/features/addresses/presentation/address_pin_picker.dart';
import 'package:hatly_customer/features/addresses/presentation/map_point_screen.dart';
import 'package:latlong2/latlong.dart';

import '../../support/test_app.dart';

/// Owner UAT 2026-11-27 (ML-03): the place is chosen on a map; outside the served area, or the same place as the other end, it cannot
/// be confirmed.
class _Api implements AddressesApi {
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
  @override
  Future<List<({double latitude, double longitude, String label})>>
      searchPlaces(String query) async => const [
            (
              latitude: 30.43,
              longitude: 31.57,
              label: 'El Salam Street, Belbeis'
            ),
            (
              latitude: 30.44,
              longitude: 31.58,
              label: 'El Salam Mosque, Belbeis'
            ),
          ];
}

class _Here implements DeviceLocationService {
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
  @override
  Future<DeviceLocationResult> getCurrentLocation() async =>
      const DeviceLocationResult(latitude: 30.421, longitude: 31.561);
}

void main() {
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

  test('inside / outside the served areas; an unknown list never blocks', () {
    expect(insideServiceAreas(const [area], 30.42, 31.56), isTrue);
    expect(insideServiceAreas(const [area], 31.2, 29.9), isFalse);
    expect(insideServiceAreas(const [], 31.2, 29.9), isTrue);
  });

  testWidgets('a point inside the area can be confirmed', (tester) async {
    await tester.pumpWidget(app(const MapPointScreen(
        latitude: 30.42, longitude: 31.56, showTiles: false)));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('map-point-blocker')), findsNothing);
    expect(
        tester
            .widget<ElevatedButton>(find.byKey(const Key('map-point-confirm')))
            .onPressed,
        isNotNull);
  });

  testWidgets('outside the area: confirm is off and the reason is shown',
      (tester) async {
    await tester.pumpWidget(app(const MapPointScreen(
        latitude: 31.2, longitude: 29.9, showTiles: false)));
    await tester.pumpAndSettle();
    expect(find.text('This place is outside the area Hatly serves.'),
        findsOneWidget);
    expect(
        tester
            .widget<ElevatedButton>(find.byKey(const Key('map-point-confirm')))
            .onPressed,
        isNull);
  });

  testWidgets('the same place as the other end cannot be confirmed',
      (tester) async {
    await tester.pumpWidget(app(const MapPointScreen(
        latitude: 30.42,
        longitude: 31.56,
        avoid: LatLng(30.4201, 31.5601),
        showTiles: false)));
    await tester.pumpAndSettle();
    expect(find.textContaining('same place as the other end'), findsOneWidget);
    expect(
        tester
            .widget<ElevatedButton>(find.byKey(const Key('map-point-confirm')))
            .onPressed,
        isNull);
  });

  testWidgets(
      'owner UAT 2026-11-28 (ML-06): search lists the matching places; choosing one moves the pin there',
      (tester) async {
    await tester.pumpWidget(hatlyTestApp(
        const MapPointScreen(
            latitude: 30.42, longitude: 31.56, showTiles: false),
        locale: const Locale('en'),
        overrides: [
          serviceAreasProvider.overrideWith((ref) async => const [area]),
          addressesApiProvider.overrideWithValue(_Api()),
        ]));
    await tester.pumpAndSettle();
    await tester.enterText(
        find.byKey(const Key('map-point-search')), 'El Salam');
    await tester.tap(find.byKey(const Key('map-point-search-go')));
    await tester.pumpAndSettle();
    expect(find.text('El Salam Street, Belbeis'), findsOneWidget);
    expect(find.text('El Salam Mosque, Belbeis'), findsOneWidget);
    await tester.tap(find.byKey(const Key('map-point-result-1')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('map-point-results')), findsNothing);
  });

  testWidgets(
      'owner UAT 2026-11-28 (ML-06): a new place opens with a blue dot where the phone is',
      (tester) async {
    await tester.pumpWidget(hatlyTestApp(const MapPointScreen(showTiles: false),
        locale: const Locale('en'),
        overrides: [
          serviceAreasProvider.overrideWith((ref) async => const [area]),
          deviceLocationServiceProvider.overrideWithValue(_Here()),
        ]));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('map-point-me')), findsOneWidget);
    expect(find.byKey(const Key('map-point-my-location')), findsOneWidget);
  });

  testWidgets(
      'owner UAT 2026-11-28 (ML-03): the picker offers ONE button, "Select a location on the map" (outlined)',
      (tester) async {
    await tester.pumpWidget(hatlyTestApp(
        SingleChildScrollView(
            child: AddressPinPicker(mapEnabled: false, onChanged: (_, __) {})),
        locale: const Locale('en')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('address-pick-on-map')), findsOneWidget);
    expect(find.byType(OutlinedButton), findsOneWidget);
    expect(find.byType(ElevatedButton), findsNothing);
    expect(find.byKey(const Key('address-search-field')), findsNothing);
    expect(find.byKey(const Key('address-use-current-location')), findsNothing);
  });
}

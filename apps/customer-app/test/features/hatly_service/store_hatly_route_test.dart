import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/features/hatly_service/domain/store_hatly_route.dart';

void main() {
  test('the empty-store link carries the store name and location', () {
    final link = Uri.parse(storeHatlyServiceRoute(
        placeName: 'فرن الناصية & Co', latitude: 30.61, longitude: 31.49));
    expect(link.path, '/hatly-service');
    expect(link.queryParameters['entry'], 'store');
    final origin = storeOriginFromQuery(link.queryParameters['place'],
        link.queryParameters['lat'], link.queryParameters['lng']);
    expect(origin!.label, 'فرن الناصية & Co');
    expect(origin.latitude, 30.61);
    expect(origin.longitude, 31.49);
  });

  test('a missing or unusable point is never guessed', () {
    expect(storeOriginFromQuery('Store', null, '31'), isNull);
    expect(storeOriginFromQuery('Store', 'abc', '31'), isNull);
    expect(storeOriginFromQuery('Store', '0', '0'), isNull);
    expect(storeOriginFromQuery('Store', '95', '31'), isNull);
    expect(storeOriginFromQuery('  ', '30', '31'), isNull);
    expect(storeOriginFromQuery('Store', 'NaN', '31'), isNull);
  });
}

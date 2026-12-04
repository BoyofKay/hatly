import 'route_endpoint.dart';

/// Owner 2026-12-05: Hatly Service asked from a store with no items listed is treated like that store's own "Hatly Service"
/// bubble — the customer is not asked where from and where to. From is the store's own location; To is the customer's
/// delivery address (changeable at checkout).
String storeHatlyServiceRoute(
        {required String placeName,
        required double latitude,
        required double longitude}) =>
    Uri(path: '/hatly-service', queryParameters: {
      'entry': 'store',
      'place': placeName,
      'lat': latitude.toString(),
      'lng': longitude.toString(),
    }).toString();

/// The store's location carried by [storeHatlyServiceRoute]. Null when any part is missing or not a real point — the screen then
/// falls back to the ordinary Hatly (buy from a place) form, where the customer chooses the ends; a coordinate is never guessed.
RouteEndpoint? storeOriginFromQuery(String? place, String? lat, String? lng) {
  final name = place?.trim() ?? '';
  final latitude = double.tryParse(lat ?? '');
  final longitude = double.tryParse(lng ?? '');
  if (name.isEmpty || latitude == null || longitude == null) return null;
  if (!latitude.isFinite || !longitude.isFinite) return null;
  if (latitude.abs() > 90 || longitude.abs() > 180) return null;
  if (latitude == 0 && longitude == 0) return null;
  return RouteEndpoint(latitude: latitude, longitude: longitude, label: name);
}

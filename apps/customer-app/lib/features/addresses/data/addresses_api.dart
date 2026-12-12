import '../domain/service_area.dart';
import '../../../core/network/api_client.dart';
import '../../../core/network/api_exception.dart';
import '../domain/delivery_zone.dart';
import '../domain/saved_address.dart';

/// Calls the real `/addresses` endpoints implemented in this same
/// phase (addresses.controller.ts / addresses.service.ts).
class AddressesApi {
  AddressesApi(this._client);

  final ApiClient _client;

  Future<List<SavedAddress>> getAddresses() {
    return _client.request(
      (dio) => dio.get('/addresses'),
      (data) => (data['data'] as List)
          .map((e) => SavedAddress.fromJson(e as Map<String, dynamic>))
          .toList(),
    );
  }

  Future<SavedAddress> createAddress(AddressInput input) {
    return _client.request(
      (dio) => dio.post('/addresses', data: input.toJson()),
      (data) => SavedAddress.fromJson(data['data'] as Map<String, dynamic>),
    );
  }

  /// `GET /addresses/capabilities` — which of the two address methods can be offered right now. A backend that predates the methods
  /// answers 404: the app then keeps the legacy single form and offers no GPS.
  Future<AddressCapabilities> getCapabilities() async {
    try {
      return await _client.request(
        (dio) => dio.get('/addresses/capabilities'),
        (data) =>
            AddressCapabilities.fromJson(data['data'] as Map<String, dynamic>),
      );
    } on ApiException catch (e) {
      if (e.code == 'NOT_FOUND' || e.statusCode == 404) {
        return AddressCapabilities.legacyBackend;
      }
      rethrow;
    }
  }

  /// `GET /delivery-zones` — the active zones the customer can choose from (PD-009). Never hardcoded in the app.
  Future<List<DeliveryZone>> getDeliveryZones() {
    return _client.request(
      (dio) => dio.get('/delivery-zones'),
      (data) => (data['data'] as List)
          .map((e) => DeliveryZone.fromJson(e as Map<String, dynamic>))
          .toList(),
    );
  }

  /// Makes an address the default WITHOUT resending its other fields — so it also works for an address saved before zones
  /// existed (the server only accepts zone-less edits of the label / default flag).
  Future<SavedAddress> setDefaultAddress(String addressId) {
    return _client.request(
      (dio) => dio.patch('/addresses/$addressId', data: {'isDefault': true}),
      (data) => SavedAddress.fromJson(data['data'] as Map<String, dynamic>),
    );
  }

  Future<void> deactivateAddress(String addressId) {
    return _client.request<void>(
      (dio) => dio.delete('/addresses/$addressId'),
      (data) {},
    );
  }

  /// `PATCH /addresses/:id` — partial update; ownership is enforced server-side. The zone is always sent; the pin only when
  /// the customer set one (or explicitly removed it) — never a fabricated default.
  Future<SavedAddress> updateAddress(String addressId, AddressInput input) {
    return _client.request(
      (dio) => dio.patch('/addresses/$addressId', data: input.toJson()),
      (data) => SavedAddress.fromJson(data['data'] as Map<String, dynamic>),
    );
  }

  /// PD-035 `POST /addresses/pin-check`: the nearest neighborhood to a pin, and — with [deliveryZoneId] — whether the pin agrees with it.
  /// Null when the server predates the check (404): the app then simply skips the suggestion.
  Future<({DeliveryZone? nearest, PinCheckResult? check})?> checkPin(
      double latitude, double longitude,
      {String? deliveryZoneId}) async {
    try {
      return await _client.request(
        (dio) => dio.post('/addresses/pin-check', data: {
          'latitude': latitude,
          'longitude': longitude,
          if (deliveryZoneId != null) 'deliveryZoneId': deliveryZoneId,
        }),
        (data) {
          final d = data['data'] as Map<String, dynamic>;
          final n = d['nearestZone'];
          final c = d['check'];
          return (
            nearest: n is Map<String, dynamic> ? DeliveryZone.fromJson(n) : null,
            check: c is Map<String, dynamic> ? PinCheckResult.fromJson(c) : null,
          );
        },
      );
    } on ApiException catch (e) {
      if (e.code == 'NOT_FOUND' || e.statusCode == 404) return null;
      rethrow;
    }
  }

  /// PD-035: the customer's answer to "Switch or keep?" for a saved address — switch to [switchToZoneId], or keep both.
  Future<SavedAddress> answerPinCheck(String addressId,
      {String? switchToZoneId}) {
    return _client.request(
      (dio) => dio.patch('/addresses/$addressId', data: {
        if (switchToZoneId != null) 'deliveryZoneId': switchToZoneId,
        // The customer answered (switch or keep): either way their choice is final, so the server does not ask again.
        'pinDecision': 'KEEP',
      }),
      (data) => SavedAddress.fromJson(data['data'] as Map<String, dynamic>),
    );
  }

  /// Assistive reverse geocoding through the server (the map key never ships in the app for this). Null = no suggestion —
  /// the customer types the address themselves; this never blocks anything.
  Future<String?> reverseGeocode(double latitude, double longitude) {
    return _client.request(
      (dio) => dio.get('/geo/reverse',
          queryParameters: {'latitude': latitude, 'longitude': longitude}),
      (data) =>
          (data['data'] as Map<String, dynamic>)['formattedAddress'] as String?,
    );
  }

  /// A point from a Google Maps / Apple Maps link the customer copied (short share links included — the server opens them).
  /// Null = no location in that link.
  Future<({double latitude, double longitude})?> pointFromMapsLink(String url) {
    return _client.request(
      (dio) => dio.get('/geo/maps-link', queryParameters: {'url': url}),
      (data) {
        final point = data['data'];
        if (point is! Map) return null;
        return (
          latitude: (point['latitude'] as num).toDouble(),
          longitude: (point['longitude'] as num).toDouble()
        );
      },
    );
  }

  /// Assistive forward geocoding: where a typed address is. Null = nothing found. The result only moves the pin — the
  /// customer confirms the final position.
  Future<({double latitude, double longitude})?> searchAddress(String query) {
    return _client.request(
      (dio) => dio.get('/geo/search', queryParameters: {'q': query}),
      (data) {
        final point = data['data'];
        if (point is! Map) return null;
        return (
          latitude: (point['latitude'] as num).toDouble(),
          longitude: (point['longitude'] as num).toDouble(),
        );
      },
    );
  }

  /// Several matching places with a readable name, for the map's search list (owner UAT 2026-11-28, ML-06). Empty = nothing found.
  Future<List<({double latitude, double longitude, String label})>>
      searchPlaces(String query) {
    return _client.request(
      (dio) => dio.get('/geo/places', queryParameters: {'q': query}),
      (data) {
        final rows = data['data'];
        if (rows is! List) return const [];
        return [
          for (final r in rows)
            if (r is Map && r['latitude'] is num && r['longitude'] is num)
              (
                latitude: (r['latitude'] as num).toDouble(),
                longitude: (r['longitude'] as num).toDouble(),
                label: '${r['label'] ?? ''}'
              ),
        ];
      },
    );
  }

  /// The active service areas (owner UAT 2026-11-27) — for drawing on the map and checking a point before it is used.
  Future<List<ServiceAreaCircle>> getServiceAreas() {
    return _client.request(
      (dio) => dio.get('/geo/service-areas'),
      (data) => ((data['data'] as List?) ?? const [])
          .map((e) => ServiceAreaCircle.fromJson(e as Map<String, dynamic>))
          .toList(),
    );
  }
}

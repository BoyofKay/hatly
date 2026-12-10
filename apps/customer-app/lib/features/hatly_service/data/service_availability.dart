import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/network/api_client.dart';
import '../../../core/network/providers.dart';

/// Owner 2026-12-10: which customer services are open now, as switched in Admin → Settings. A closed service is shown greyed out like
/// a closed store. The server refuses a closed service on its own, so when this cannot be read the app shows everything as open.
class ServiceAvailability {
  const ServiceAvailability({
    required this.hatlyService,
    required this.wasaly,
    required this.storeCustomRequests,
  });

  /// "هاتلي من مكان" (buy from a place), also a store's "Order with Hatly Service" card.
  final bool hatlyService;

  /// "وصّلي لمكان" (deliver to a place).
  final bool wasaly;

  /// The Hatly bubble on a store's page (custom items at a store).
  final bool storeCustomRequests;

  static const allOpen = ServiceAvailability(
      hatlyService: true, wasaly: true, storeCustomRequests: true);

  factory ServiceAvailability.fromJson(Map<String, dynamic> json) =>
      ServiceAvailability(
        hatlyService: json['hatlyService'] != false,
        wasaly: json['wasaly'] != false,
        storeCustomRequests: json['storeCustomRequests'] != false,
      );
}

class ServiceAvailabilityApi {
  ServiceAvailabilityApi(this._client);
  final ApiClient _client;

  Future<ServiceAvailability> get() async {
    try {
      return await _client.request(
        (dio) => dio.get('/app-updates/services'),
        (data) => ServiceAvailability.fromJson(
            data['data'] as Map<String, dynamic>),
      );
    } catch (_) {
      return ServiceAvailability.allOpen;
    }
  }
}

final serviceAvailabilityApiProvider = Provider<ServiceAvailabilityApi>(
    (ref) => ServiceAvailabilityApi(ref.watch(apiClientProvider)));

/// Read fresh each time a screen that shows a service opens (auto-dispose).
final serviceAvailabilityProvider =
    FutureProvider.autoDispose<ServiceAvailability>(
        (ref) => ref.watch(serviceAvailabilityApiProvider).get());

/// The current value, or "all open" while it loads.
ServiceAvailability watchServiceAvailability(WidgetRef ref) =>
    ref.watch(serviceAvailabilityProvider).valueOrNull ??
    ServiceAvailability.allOpen;

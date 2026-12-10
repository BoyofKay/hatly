import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/providers.dart';
import '../../cart/data/cart_providers.dart';
import '../domain/deal.dart';
import '../domain/voucher_history.dart';

/// Customer deals and vouchers (owner decisions 2026-12-04). Failures surface as ApiException (with the server's error code).
class PromotionsApi {
  PromotionsApi(this._ref);
  final Ref _ref;

  List<T> _list<T>(dynamic data, T Function(Map<String, dynamic>) f) =>
      (((data as Map?)?['data'] as List?) ?? const [])
          .map((e) => f(e as Map<String, dynamic>))
          .toList();

  Future<List<Voucher>> vouchers() => _ref.read(apiClientProvider).request(
      (dio) => dio.get('/customer/vouchers'),
      (d) => _list(d, Voucher.fromJson));

  /// Voucher history (owner 2026-12-10): newest first, 10 per page; pass the previous page's `nextCursor` for the next 10.
  Future<VoucherHistoryPage> voucherHistory({String? cursor}) =>
      _ref.read(apiClientProvider).request(
          (dio) => dio.get('/customer/vouchers/history',
              queryParameters: {if (cursor != null) 'cursor': cursor}),
          (d) => VoucherHistoryPage(
              items: _list(d, VoucherHistoryItem.fromJson),
              nextCursor:
                  ((d as Map?)?['meta'] as Map?)?['nextCursor'] as String?));

  Future<void> claim(String code) => _ref.read(apiClientProvider).request(
      (dio) =>
          dio.post('/customer/vouchers/claim', data: {'code': code.trim()}),
      (_) {});

  /// The festive welcome card (2026-12-05): deals for newly joined customers and their welcome vouchers.
  Future<List<Deal>> welcomeOffers() => _ref.read(apiClientProvider).request(
      (dio) => dio.get('/customer/welcome-offers'),
      (d) => _list(d, Deal.fromJson));

  /// The basket's deals ("spend X more"); delivery deals show their minimum only (no address yet).
  Future<List<Deal>> cartDeals() => _ref.read(apiClientProvider).request(
      (dio) => dio.get('/customer/deals'), (d) => _list(d, Deal.fromJson));
}

final promotionsApiProvider =
    Provider<PromotionsApi>((ref) => PromotionsApi(ref));

final myVouchersProvider = FutureProvider.autoDispose<List<Voucher>>(
    (ref) => ref.read(promotionsApiProvider).vouchers());

/// The basket's deals, refreshed whenever the basket changes. A failure only hides the nudge (never blocks the basket).
final cartDealsProvider = FutureProvider.autoDispose<List<Deal>>((ref) async {
  final cart = ref.watch(cartControllerProvider).valueOrNull;
  if (cart == null || cart.isEmpty) return const [];
  try {
    return await ref.read(promotionsApiProvider).cartDeals();
  } catch (_) {
    return const [];
  }
});

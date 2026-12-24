import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../../core/network/providers.dart';
import '../../products/data/api_product_repository.dart';
import '../../products/domain/product.dart';
import '../../promotions/domain/deal.dart';
import '../../vendors/data/api_vendor_repository.dart';
import '../../vendors/domain/vendor.dart';

/// PD-060: a store-wide deal ("10% off orders over 200 EGP").
class StoreDeal {
  const StoreDeal({
    required this.id,
    required this.name,
    this.nameAr,
    required this.discountType,
    required this.discountValue,
    this.minimumSubtotalMinor,
    this.maximumDiscountMinor,
    this.endAt,
  });

  final String id;
  final String name;
  final String? nameAr;

  /// `PERCENTAGE` (value in basis points: 1000 = 10%) or `FIXED` (minor units).
  final String discountType;
  final int discountValue;
  final int? minimumSubtotalMinor;
  final int? maximumDiscountMinor;
  final DateTime? endAt;

  bool get isPercentage => discountType == 'PERCENTAGE';

  /// The percentage for display ("10", "12.5").
  String get percentText {
    final v = discountValue / 100;
    return v == v.roundToDouble() ? v.toStringAsFixed(0) : v.toStringAsFixed(1);
  }

  factory StoreDeal.fromJson(Map<String, dynamic> j) => StoreDeal(
        id: j['id'] as String? ?? '',
        name: j['name'] as String? ?? '',
        nameAr: j['nameAr'] as String?,
        discountType: j['discountType'] as String? ?? 'PERCENTAGE',
        discountValue: (j['discountValue'] as num?)?.toInt() ?? 0,
        minimumSubtotalMinor: (j['minimumSubtotalMinor'] as num?)?.toInt(),
        maximumDiscountMinor: (j['maximumDiscountMinor'] as num?)?.toInt(),
        endAt: DateTime.tryParse(j['endAt'] as String? ?? '')?.toLocal(),
      );
}

class OffersPageStore {
  const OffersPageStore({
    required this.vendor,
    this.sectorId,
    this.deals = const [],
    this.offerCount = 0,
  });

  final Vendor vendor;
  final String? sectorId;
  final List<StoreDeal> deals;
  final int offerCount;
}

class OffersPageSector {
  const OffersPageSector({required this.id, required this.name, this.nameAr});
  final String id;
  final String name;
  final String? nameAr;
  String label(bool arabic) =>
      arabic && (nameAr ?? '').isNotEmpty ? nameAr! : name;
}

class OffersPageData {
  const OffersPageData(
      {this.sectors = const [],
      this.stores = const [],
      this.products = const [],
      this.hatlyDeals = const []});

  /// Hatly's own deals (free / cheaper delivery, order discounts) — for everyone, guests included.
  final List<Deal> hatlyDeals;
  final List<OffersPageSector> sectors;
  final List<OffersPageStore> stores;
  final List<Product> products;

  static OffersPageData parse(dynamic data) {
    final body = (data as Map)['data'] as Map<String, dynamic>;
    T? attempt<T>(T Function() f) {
      try {
        return f();
      } catch (_) {
        return null; // one bad entry never costs the page
      }
    }

    return OffersPageData(
      hatlyDeals: [
        for (final raw in (body['hatlyDeals'] as List? ?? const []))
          if (attempt(() => Deal.fromJson(raw as Map<String, dynamic>))
              case final d?)
            d,
      ],
      sectors: [
        for (final raw in (body['sectors'] as List? ?? const []))
          if (attempt(() {
            final m = raw as Map<String, dynamic>;
            return OffersPageSector(
                id: m['id'] as String,
                name: m['name'] as String? ?? '',
                nameAr: m['nameAr'] as String?);
          })
              case final s?)
            s,
      ],
      stores: [
        for (final raw in (body['stores'] as List? ?? const []))
          if (attempt(() {
            final m = raw as Map<String, dynamic>;
            return OffersPageStore(
              vendor: ApiVendorRepository.vendorFromJson(m),
              sectorId: m['sectorId'] as String?,
              deals: [
                for (final d in (m['deals'] as List? ?? const []))
                  StoreDeal.fromJson(d as Map<String, dynamic>)
              ],
              offerCount: (m['offerCount'] as num?)?.toInt() ?? 0,
            );
          })
              case final s?)
            s,
      ],
      products: [
        for (final raw in (body['products'] as List? ?? const []))
          if (attempt(() => ApiProductRepository.productFromJson(
                  raw as Map<String, dynamic>))
              case final p?)
            p,
      ],
    );
  }
}

/// `GET /home/offers-page` — public, the same for every customer (PD-060).
class OffersPageApi {
  OffersPageApi(this._client);
  final ApiClient _client;

  Future<OffersPageData> fetch() => _client.request(
      (dio) => dio.get('/home/offers-page'), OffersPageData.parse);
}

final offersPageApiProvider = Provider<OffersPageApi>(
    (ref) => OffersPageApi(ref.watch(apiClientProvider)));

final offersPageProvider = FutureProvider.autoDispose<OffersPageData>(
    (ref) => ref.watch(offersPageApiProvider).fetch());

/// How big an item's discount is, as a share of its price (0 when unknown / not a price cut). Used for "Biggest discount".
double itemDiscountShare(Product p) {
  final o = p.activeOffer;
  if (o == null || p.priceMinor <= 0) return 0;
  if (o.isFlashSale && o.specialPriceMinor != null) {
    return ((p.priceMinor - o.specialPriceMinor!) / p.priceMinor).clamp(0, 1);
  }
  if (o.isBuyXGetY) {
    final buy = o.buyQuantity!, get = o.getQuantity!;
    return (get * (o.getDiscountPercent ?? 100) / 100) / (buy + get);
  }
  return 0;
}

double storeDiscountShare(OffersPageStore s, List<Product> items) {
  var best = 0.0;
  for (final p in items) {
    final d = itemDiscountShare(p);
    if (d > best) best = d;
  }
  for (final d in s.deals) {
    if (d.isPercentage && d.discountValue / 10000 > best) {
      best = d.discountValue / 10000;
    }
  }
  return best;
}

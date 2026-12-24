import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/features/auth/presentation/auth_gate.dart';
import 'package:hatly_customer/features/offers/data/offers_page_api.dart';
import 'package:hatly_customer/features/offers/presentation/offers_page_screen.dart';

import '../../support/test_app.dart';

Map<String, dynamic> _product(String id, String name, String branch,
        {Map<String, dynamic>? offer, bool section = false}) =>
    {
      'id': id,
      'vendorBranchId': branch,
      'categoryId': 'cat-1',
      'name': name,
      'nameAr': null,
      'description': null,
      'descriptionAr': null,
      'imageUrl': null,
      'priceMinor': 10000,
      'isAvailable': true,
      'pricingUnit': 'PIECE',
      'inventoryMode': 'OPEN',
      'quantity': null,
      'deliveredQuantityCount': 0,
      'deliveredWeightGramsCount': 0,
      'createdAt': DateTime.now().toUtc().toIso8601String(),
      'activeOffer': offer,
      'vendorName': 'Store $branch',
      'vendorNameAr': null,
      'inOffersCategory': section,
    };

Map<String, dynamic> _store(String id, String sector,
        {bool open = true,
        List<Map<String, dynamic>> deals = const [],
        int count = 1}) =>
    {
      'id': id,
      'vendorId': 'v-$id',
      'name': 'Store $id',
      'nameAr': null,
      'logoUrl': null,
      'isOpen': open,
      'ratingAverage': 4.5,
      'ratingCount': 10,
      'hasOffer': true,
      'sectorId': sector,
      'deals': deals,
      'offerCount': count,
    };

OffersPageData _data() => OffersPageData.parse({
      'data': {
        'sectors': [
          {'id': 'food', 'name': 'Restaurants', 'nameAr': 'مطاعم'},
          {'id': 'clean', 'name': 'Cleaning', 'nameAr': 'منظفات'},
        ],
        'stores': [
          _store('closed', 'food', open: false),
          _store('grill', 'food'),
          _store('yassin', 'clean', count: 2, deals: [
            {
              'id': 'd1',
              'name': '10% over 200',
              'discountType': 'PERCENTAGE',
              'discountValue': 1000,
              'minimumSubtotalMinor': 20000,
              'endAt': DateTime.now()
                  .add(const Duration(days: 9))
                  .toUtc()
                  .toIso8601String(),
            }
          ]),
        ],
        'hatlyDeals': [
          {
            'promotionId': 'free-del',
            'name': 'Free delivery',
            'kind': 'AUTOMATIC',
            'target': 'DELIVERY_FEE',
            'discountType': 'PERCENTAGE',
            'discountValue': 100,
            'status': 'AVAILABLE',
          }
        ],
        'products': [
          _product('p-closed', 'Closed item', 'closed', section: true),
          _product('p-bundle', 'Half chicken bundle', 'grill', section: true),
          _product('p-flash', 'Floor cleaner', 'yassin', offer: {
            'mechanism': 'FLASH_SALE',
            'specialPriceMinor': 8500,
            'endAt': DateTime.now()
                .add(const Duration(hours: 3))
                .toUtc()
                .toIso8601String(),
          }),
        ],
      }
    });

void main() {
  Future<void> pump(WidgetTester tester) async {
    tester.view.physicalSize = const Size(390 * 3, 2400 * 3);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(hatlyTestApp(const OffersPageScreen(), overrides: [
      isSignedInProvider.overrideWithValue(false),
      offersPageProvider.overrideWith((ref) async => _data()),
    ]));
    await tester.pumpAndSettle();
  }

  testWidgets(
      'PD-060: stores with their offers, store-wide deal, ending soon; closed store last; no banners',
      (tester) async {
    await pump(tester);
    expect(find.byKey(const Key('offers-page')), findsOneWidget);
    expect(find.byKey(const Key('offers-ending-soon')), findsOneWidget);
    expect(find.byKey(const Key('offers-store-deal-d1')), findsOneWidget);
    expect(find.textContaining('10%'), findsWidgets);
    final yassin =
        tester.getTopLeft(find.byKey(const Key('offers-store-yassin'))).dy;
    final grill =
        tester.getTopLeft(find.byKey(const Key('offers-store-grill'))).dy;
    final closed =
        tester.getTopLeft(find.byKey(const Key('offers-store-closed'))).dy;
    expect(yassin < grill, isTrue, reason: 'more offers first (recommended)');
    expect(closed > grill, isTrue, reason: 'closed stores go to the bottom');
    expect(find.byKey(const Key('offers-banner-any')), findsNothing);
    // Hatly's own deals show for everyone, guests included
    expect(find.byKey(const Key('offers-hatly-deal-free-del')), findsOneWidget);
  });

  testWidgets('sector chips and search filter the stores', (tester) async {
    await pump(tester);
    await tester.tap(find.byKey(const Key('offers-sector-clean')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('offers-store-yassin')), findsOneWidget);
    expect(find.byKey(const Key('offers-store-grill')), findsNothing);
    await tester.tap(find.byKey(const Key('offers-sector-all')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('offers-search')), 'chicken');
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('offers-store-grill')), findsOneWidget);
    expect(find.byKey(const Key('offers-store-yassin')), findsNothing);
    await tester.enterText(find.byKey(const Key('offers-search')), 'zzz');
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('offers-no-match')), findsOneWidget);
  });

  test(
      'biggest discount: a store-wide 10% beats nothing, a special price counts its share',
      () {
    final d = _data();
    final yassin = d.stores.firstWhere((s) => s.vendor.id == 'yassin');
    final share = storeDiscountShare(
        yassin, d.products.where((p) => p.vendorBranchId == 'yassin').toList());
    expect(share, closeTo(0.15, 0.001));
  });
}

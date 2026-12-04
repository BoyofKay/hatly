import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/features/products/data/product_providers.dart';
import 'package:hatly_customer/features/vendors/data/vendor_providers.dart';
import 'package:hatly_customer/features/vendors/domain/vendor_branch_summary.dart';
import 'package:hatly_customer/features/vendors/domain/vendor_details.dart';
import 'package:hatly_customer/features/vendors/domain/vendor_profile.dart';
import 'package:hatly_customer/features/vendors/presentation/vendor_details_screen.dart';
import 'package:hatly_customer/features/vendors/presentation/vendor_list_screen.dart';

import '../../support/test_app.dart';

/// Owner decision 2026-12-04: a store with no items listed yet shows a themed Hatly Service invitation, and the
/// empty-sector card names the sector in the customer's language.
VendorDetails _details() => VendorDetails(
      vendor: const VendorProfile(
          id: 'v1', name: 'Corner Bakery', nameAr: 'فرن الناصية', category: ''),
      branch: VendorBranchSummary(
        id: 'b1',
        vendorId: 'v1',
        name: 'Main',
        address: 'x',
        latitude: 30,
        longitude: 31,
        isOpen: true,
        openingHours: const {},
      ),
      ratingAverage: 0,
      ratingCount: 0,
      etaMinMinutes: 0,
      etaMaxMinutes: 0,
      deliveryFeeMinor: 0,
    );

Future<void> _pump(WidgetTester tester,
    {Locale locale = const Locale('ar'), double width = 390, double textScale = 1}) async {
  tester.view.physicalSize = Size(width * 3, 2000 * 3);
  tester.view.devicePixelRatio = 3;
  tester.platformDispatcher.textScaleFactorTestValue = textScale;
  addTearDown(tester.view.reset);
  addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
  await tester.pumpWidget(hatlyTestApp(
    const VendorDetailsScreen(vendorId: 'b1'),
    locale: locale,
    overrides: [
      vendorDetailsProvider('b1').overrideWith((ref) async => _details()),
      productCategoriesProvider('b1').overrideWith((ref) async => []),
      productListProvider.overrideWith((ref, params) async => []),
    ],
  ));
  await tester.pumpAndSettle();
}

void main() {
  group('a store with no items listed', () {
    testWidgets(
        'shows the Hatly Service invitation with the store name (English)',
        (tester) async {
      await _pump(tester, locale: const Locale('en'));
      expect(find.byKey(const Key('store-no-items-invite')), findsOneWidget);
      expect(find.textContaining("Corner Bakery hasn't listed its items"),
          findsOneWidget);
      expect(find.text('Order with Hatly Service'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('Arabic wording uses the Arabic store name', (tester) async {
      await _pump(tester, locale: const Locale('ar'));
      expect(find.textContaining('فرن الناصية لسه منزّلش منتجاته'),
          findsOneWidget);
      expect(find.text('اطلب بخدمة هاتلي'), findsOneWidget);
    });

    testWidgets('no overflow on a 320 px phone with 2x text', (tester) async {
      await _pump(tester, locale: const Locale('ar'), width: 320, textScale: 2);
      expect(find.byKey(const Key('store-no-items-invite')), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  });

  group('empty sector wording', () {
    test('names the sector in English and Arabic', () {
      final en = sectorEmptyCopy(
          arabic: false, hasFilters: false, sectorName: 'Pharmacies');
      expect(en.title, "Can't find what you need in Pharmacies?");
      expect(en.description, contains('from Pharmacies or any other place'));
      final ar = sectorEmptyCopy(
          arabic: true, hasFilters: false, sectorName: 'الصيدليات');
      expect(ar.title, 'ملقتش اللي بتدور عليه في الصيدليات؟');
      expect(ar.description, contains('من الصيدليات'));
    });

    test('a search with no result names the sector too', () {
      expect(
          sectorEmptyCopy(
                  arabic: false, hasFilters: true, sectorName: 'Bakeries')
              .title,
          'No matches in Bakeries');
      expect(
          sectorEmptyCopy(arabic: true, hasFilters: true, sectorName: 'مخابز')
              .title,
          'مفيش نتايج في مخابز لبحثك');
    });

    test('without a sector name it falls back to the general wording', () {
      expect(
          sectorEmptyCopy(arabic: false, hasFilters: false, sectorName: null)
              .title,
          "Can't find the store you're looking for?");
      expect(
          sectorEmptyCopy(arabic: true, hasFilters: false, sectorName: '  ')
              .title,
          'ملقتش المحل اللي بتدور عليه؟');
    });
  });
}

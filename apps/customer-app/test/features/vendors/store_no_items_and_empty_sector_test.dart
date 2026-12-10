import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/features/hatly_service/data/service_availability.dart';
import 'package:hatly_customer/features/products/data/product_providers.dart';
import 'package:hatly_customer/features/products/domain/product.dart';
import 'package:hatly_customer/features/vendors/data/vendor_providers.dart';
import 'package:hatly_customer/features/vendors/domain/vendor_branch_summary.dart';
import 'package:hatly_customer/features/vendors/domain/vendor_details.dart';
import 'package:hatly_customer/features/vendors/domain/vendor_profile.dart';
import 'package:hatly_customer/features/vendors/presentation/vendor_details_screen.dart';
import 'package:hatly_customer/features/vendors/presentation/vendor_list_screen.dart';
import 'package:hatly_customer/features/vendors/presentation/widgets/custom_request_action.dart';

import '../../support/test_app.dart';

/// Owner decisions 2026-12-04: a store with no items listed shows "Tell Hatly what you need from <store>…" with an
/// "Order with Hatly Service" button and no floating custom-request bubble (a store with items: the bubble only). The
/// empty-sector card uses the same idea with the sector's name.
VendorDetails _details({bool allowsCustom = true, bool isOpen = true}) => VendorDetails(
      vendor: const VendorProfile(
          id: 'v1', name: 'Corner Bakery', nameAr: 'فرن الناصية', category: ''),
      branch: VendorBranchSummary(
        id: 'b1',
        vendorId: 'v1',
        name: 'Main',
        address: 'x',
        latitude: 30,
        longitude: 31,
        isOpen: isOpen,
        openingHours: const {},
        allowsCustomRequests: allowsCustom,
      ),
      ratingAverage: 0,
      ratingCount: 0,
      etaMinMinutes: 0,
      etaMaxMinutes: 0,
      deliveryFeeMinor: 0,
    );

Future<void> _pump(WidgetTester tester,
    {Locale locale = const Locale('ar'),
    double width = 390,
    double textScale = 1,
    bool isOpen = true,
    ServiceAvailability services = ServiceAvailability.allOpen,
    List<Product> products = const []}) async {
  tester.view.physicalSize = Size(width * 3, 2000 * 3);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(hatlyTestApp(
    const VendorDetailsScreen(vendorId: 'b1'),
    locale: locale,
    textScale: textScale,
    overrides: [
      vendorDetailsProvider('b1').overrideWith((ref) async => _details(isOpen: isOpen)),
      serviceAvailabilityProvider.overrideWith((ref) async => services),
      productCategoriesProvider('b1').overrideWith((ref) async => []),
      productListProvider.overrideWith((ref, params) async =>
          // Like the server: "Highest rated" lists only items with 5+ ratings (none here).
          params.sort == 'highestRated' ? const <Product>[] : products),
    ],
  ));
  await tester.pumpAndSettle();
}

void main() {
  group('a store with no items listed', () {
    testWidgets(
        'invites Hatly Service with the store name and hides the bubble (English)',
        (tester) async {
      await _pump(tester, locale: const Locale('en'));
      expect(find.byKey(const Key('store-no-items-invite')), findsOneWidget);
      expect(
          find.text(
              "Tell Hatly what you need from Corner Bakery and we'll bring it to you."),
          findsOneWidget);
      expect(find.text('Order with Hatly Service'), findsOneWidget);
      expect(find.byType(CustomRequestAction), findsNothing,
          reason: 'no items: the card, not the bubble');
      expect(tester.takeException(), isNull);
    });

    testWidgets('Arabic wording uses the Arabic store name', (tester) async {
      await _pump(tester);
      expect(find.text('قول لهاتلي محتاج إيه من فرن الناصية وإحنا نجيبهولك.'),
          findsOneWidget);
      expect(find.text('اطلب بخدمة هاتلي'), findsOneWidget);
    });

    testWidgets(
        'a closed store: the card is greyed out and its button does nothing (owner 2026-12-10)',
        (tester) async {
      await _pump(tester, locale: const Locale('en'), isOpen: false);
      expect(find.byKey(const Key('store-no-items-invite')), findsOneWidget);
      expect(
          find.text(
              'This store is closed now. You can order from it when it opens.'),
          findsOneWidget);
      final opacity =
          tester.widget<Opacity>(find.byKey(const Key('store-no-items-dim')));
      expect(opacity.opacity, lessThan(1));
      await tester.tap(find.byKey(const Key('store-no-items-hatly-service')),
          warnIfMissed: false);
      await tester.pumpAndSettle();
      expect(find.byType(VendorDetailsScreen), findsOneWidget,
          reason: 'no Hatly Service order from a closed store');
      expect(tester.takeException(), isNull);
    });

    testWidgets(
        'Hatly Service switched off (owner 2026-12-10): an open store\'s card is greyed out and says the service is closed',
        (tester) async {
      await _pump(tester,
          locale: const Locale('en'),
          services: const ServiceAvailability(
              hatlyService: false, wasaly: true, storeCustomRequests: true));
      expect(find.text('Hatly (Buy from a place) is closed now. Please try again later.'),
          findsOneWidget);
      expect(
          tester
              .widget<Opacity>(find.byKey(const Key('store-no-items-dim')))
              .opacity,
          lessThan(1));
    });

    testWidgets('no overflow on a 320 px phone with 2x text', (tester) async {
      await _pump(tester, width: 320, textScale: 2);
      expect(find.byKey(const Key('store-no-items-invite')), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  });

  testWidgets('a store with items shows the bubble and no Hatly Service card',
      (tester) async {
    await _pump(tester, products: const [
      Product(
          id: 'p1',
          vendorBranchId: 'b1',
          categoryId: 'c1',
          name: 'Bread',
          priceMinor: 500,
          isAvailable: true),
    ]);
    expect(find.byKey(const Key('store-no-items-invite')), findsNothing);
    expect(find.byType(CustomRequestAction), findsOneWidget);
  });

  testWidgets(
      "the default sort reads as the store's menu (owner 2026-12-05), with Newest a separate choice",
      (tester) async {
    await _pump(tester, locale: const Locale('en'), products: const [
      Product(
          id: 'p1',
          vendorBranchId: 'b1',
          categoryId: 'c1',
          name: 'Bread',
          priceMinor: 500,
          isAvailable: true),
    ]);
    expect(find.text("Store's menu"), findsOneWidget);
    await tester.tap(find.byKey(const Key('product-sort-menu')));
    await tester.pumpAndSettle();
    expect(find.text('Newest'), findsOneWidget);
    expect(find.text("Store's menu"), findsNWidgets(2));
  });

  testWidgets(
      'hotfix: "Highest rated" with no result in a store WITH items is "no products", not the empty-store invite',
      (tester) async {
    await _pump(tester, locale: const Locale('en'), products: const [
      Product(
          id: 'p1',
          vendorBranchId: 'b1',
          categoryId: 'c1',
          name: 'Bread',
          priceMinor: 500,
          isAvailable: true),
    ]);
    await tester.tap(find.byKey(const Key('product-sort-menu')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Highest Rated').last);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('store-no-items-invite')), findsNothing);
    expect(find.byType(CustomRequestAction), findsOneWidget,
        reason: 'the store still has items: keep its bubble');
  });

  group('empty sector wording', () {
    test('names the sector in English and Arabic', () {
      expect(
          sectorEmptyCopy(
                  arabic: false, hasFilters: false, sectorName: 'Pharmacies')
              .title,
          "Tell Hatly what you need from Pharmacies and we'll bring it to you.");
      expect(
          sectorEmptyCopy(
                  arabic: true, hasFilters: false, sectorName: 'الصيدليات')
              .title,
          'قول لهاتلي محتاج إيه من الصيدليات وإحنا نجيبهولك.');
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
          "Tell Hatly what you need and we'll bring it to you.");
      expect(
          sectorEmptyCopy(arabic: true, hasFilters: false, sectorName: '  ')
              .title,
          'قول لهاتلي محتاج إيه وإحنا نجيبهولك.');
    });
  });
}

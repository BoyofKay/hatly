import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hatly_customer/core/localization/l10n/app_localizations.dart';
import 'package:hatly_customer/core/theme/hatly_theme.dart';
import 'package:hatly_customer/features/auth/presentation/auth_gate.dart';
import 'package:hatly_customer/features/products/data/product_providers.dart';
import 'package:hatly_customer/features/products/data/product_repository.dart';
import 'package:hatly_customer/features/products/domain/product.dart';
import 'package:hatly_customer/features/products/domain/product_category.dart';
import 'package:hatly_customer/features/vendors/data/vendor_providers.dart';
import 'package:hatly_customer/features/vendors/domain/vendor_branch_summary.dart';
import 'package:hatly_customer/features/vendors/domain/vendor_details.dart';
import 'package:hatly_customer/features/vendors/domain/vendor_profile.dart';
import 'package:hatly_customer/features/vendors/presentation/vendor_details_screen.dart';

/// PD-036 (owner 2026-12-12): a store's menu sections appear as small chips (today) or as large picture tiles — chosen per store
/// (AUTO / CHIPS / TILES; AUTO = tiles from 8 sections). Tapping a tile shows that section's products, with the chips to switch sections.
class _Repo implements ProductRepository {
  _Repo(this.sectionCount, {this.emptySections = 0});
  final int sectionCount;

  /// Extra sections with no visible items (e.g. only items waiting for approval).
  final int emptySections;
  final requestedCategories = <String?>[];

  @override
  Future<List<Product>> getProducts(String vendorBranchId,
      {String? categoryId,
      String? sort,
      String? search,
      int? page,
      int? limit,
      bool? availableOnly,
      bool? hasOffers,
      int? minPriceMinor,
      int? maxPriceMinor}) async {
    requestedCategories.add(categoryId);
    return [
      for (var s = 0; s < sectionCount; s++)
        if (categoryId == null || categoryId == 'c$s')
          Product(
              id: 'p$s',
              vendorBranchId: 'b1',
              categoryId: 'c$s',
              name: 'Item of section $s',
              priceMinor: 1000,
              isAvailable: true)
    ];
  }

  @override
  Future<List<ProductCategoryInfo>> getCategories(
          String vendorBranchId) async =>
      [
        for (var s = 0; s < sectionCount; s++)
          ProductCategoryInfo(
              id: 'c$s',
              name: 'Section $s',
              nameAr: 'قسم $s',
              isOffers: s == 0),
      ];

  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError();
}

VendorDetails _details(String view) => VendorDetails(
      vendor: VendorProfile(
          id: 'v1', name: 'Market', category: '', categoryView: view),
      branch: const VendorBranchSummary(
          id: 'b1',
          vendorId: 'v1',
          name: 'Market',
          address: 'Main St',
          latitude: 30,
          longitude: 31,
          isOpen: true,
          openingHours: {}),
      ratingAverage: 0,
      ratingCount: 0,
      etaMinMinutes: 0,
      etaMaxMinutes: 0,
      deliveryFeeMinor: 0,
    );

Future<_Repo> _open(WidgetTester tester,
    {required String view,
    required int sections,
    int emptySections = 0,
    String lang = 'en'}) async {
  HatlyTypography.useGoogleFonts = false;
  tester.view.physicalSize = const Size(390 * 3, 900 * 3);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  final repo = _Repo(sections, emptySections: emptySections);
  final router = GoRouter(initialLocation: '/home', routes: [
    GoRoute(
        path: '/home',
        builder: (context, _) => Scaffold(
            body: TextButton(
                onPressed: () => context.push('/vendors/b1'),
                child: const Text('open store')))),
    GoRoute(
        path: '/vendors/:id',
        builder: (_, s) =>
            VendorDetailsScreen(vendorId: s.pathParameters['id']!)),
  ]);
  await tester.pumpWidget(ProviderScope(
    overrides: [
      isSignedInProvider.overrideWithValue(false),
      vendorDetailsProvider('b1').overrideWith((ref) async => _details(view)),
      productRepositoryProvider.overrideWithValue(repo),
    ],
    child: MaterialApp.router(
      routerConfig: router,
      theme: HatlyTheme.light(),
      locale: Locale(lang),
      supportedLocales: AppLocalizations.supportedLocales,
      localizationsDelegates: const [
        AppLocalizations.delegate,
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
    ),
  ));
  await tester.pumpAndSettle();
  await tester.tap(find.text('open store'));
  await tester.pumpAndSettle();
  return repo;
}

void main() {
  test(
      'AUTO opens on tiles from 8 sections; CHIPS never; TILES always; no sections = products',
      () {
    expect(storeUsesCategoryTiles('AUTO', 7), isFalse);
    expect(storeUsesCategoryTiles('AUTO', 8), isTrue);
    expect(storeUsesCategoryTiles('CHIPS', 30), isFalse);
    expect(storeUsesCategoryTiles('TILES', 2), isTrue);
    expect(storeUsesCategoryTiles('TILES', 0), isFalse);
    expect(storeUsesCategoryTiles('SOMETHING_NEW', 9), isTrue,
        reason: 'an unknown value behaves like AUTO');
  });

  testWidgets(
      'owner 2026-12-24: the store\'s Offers section carries the offer tag on its chip and on its tile',
      (tester) async {
    await _open(tester, view: 'CHIPS', sections: 3);
    expect(find.byKey(const Key('category-chip-offer-c0')), findsOneWidget);
    expect(find.byKey(const Key('category-chip-offer-c1')), findsNothing);
  });

  testWidgets('owner 2026-12-24: the Offers tile carries the offer tag',
      (tester) async {
    await _open(tester, view: 'TILES', sections: 3);
    expect(find.byKey(const Key('category-offer-tag-c0')), findsOneWidget);
    expect(find.byKey(const Key('category-offer-tag-c1')), findsNothing);
  });

  testWidgets(
      'CHIPS (or AUTO with few sections) keeps today\'s menu: chips and the products, no tiles',
      (tester) async {
    await _open(tester, view: 'AUTO', sections: 3);
    expect(find.byKey(const Key('category-tile-c0')), findsNothing);
    expect(find.widgetWithText(ChoiceChip, 'All'), findsOneWidget);
    expect(find.text('Item of section 0'), findsOneWidget);
  });

  testWidgets(
      'TILES: the store opens on its sections; a tile shows that section\'s products with the chips; "Sections" and Back return to the tiles',
      (tester) async {
    final repo = await _open(tester, view: 'TILES', sections: 3);
    expect(find.byKey(const Key('store-sections-hint')), findsOneWidget);
    expect(find.byKey(const Key('category-tile-c1')), findsOneWidget);
    expect(find.byType(ChoiceChip), findsNothing);
    expect(find.text('Item of section 0'), findsNothing);

    await tester.tap(find.byKey(const Key('category-tile-c1')));
    await tester.pumpAndSettle();
    expect(repo.requestedCategories.last, 'c1');
    expect(find.text('Item of section 1'), findsOneWidget);
    expect(find.text('Item of section 0'), findsNothing);
    expect(find.byKey(const Key('category-tile-c1')), findsNothing);
    final chipSelected =
        tester.widget<ChoiceChip>(find.widgetWithText(ChoiceChip, 'Section 1'));
    expect(chipSelected.selected, isTrue);

    // Switch section from the chips.
    await tester.tap(find.widgetWithText(ChoiceChip, 'Section 0'));
    await tester.pumpAndSettle();
    expect(find.text('Item of section 0'), findsOneWidget);
    expect(find.text('Item of section 1'), findsNothing);

    // "Sections" goes back to the tiles.
    await tester.tap(find.widgetWithText(ChoiceChip, 'Sections'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('category-tile-c1')), findsOneWidget);

    // Back from a section returns to the tiles, not out of the store; Back on the tiles leaves the store.
    await tester.tap(find.byKey(const Key('category-tile-c0')));
    await tester.pumpAndSettle();
    expect(find.text('Item of section 0'), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('category-tile-c0')), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text('open store'), findsOneWidget);
  });

  testWidgets(
      'AUTO with 8 sections opens on tiles; a search shows matching products instead',
      (tester) async {
    await _open(tester, view: 'AUTO', sections: 8);
    expect(find.byKey(const Key('category-tile-c0')), findsOneWidget);
    await tester.enterText(find.byType(TextField).first, 'Item');
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('category-tile-c0')), findsNothing);
    expect(find.text('Item of section 0'), findsOneWidget);
    // The whole matching menu shows, so the first chip is the selected "All", not "Sections".
    expect(
        tester
            .widget<ChoiceChip>(find.widgetWithText(ChoiceChip, 'All'))
            .selected,
        isTrue);
    expect(find.widgetWithText(ChoiceChip, 'Sections'), findsNothing);
  });

  testWidgets('Arabic: tiles use the Arabic section names', (tester) async {
    await _open(tester, view: 'TILES', sections: 2, lang: 'ar');
    expect(find.text('قسم 1'), findsOneWidget);
    expect(find.text('الأقسام'), findsNothing,
        reason: 'the chips (with «الأقسام») only show inside a section');
    await tester.tap(find.byKey(const Key('category-tile-c1')));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(ChoiceChip, 'الأقسام'), findsOneWidget);
  });

  testWidgets(
      'empty sections never become tiles nor count for AUTO; the "All items" tile opens the whole menu',
      (tester) async {
    // 7 sections with items + 3 empty ones: AUTO stays on chips.
    await _open(tester, view: 'AUTO', sections: 7, emptySections: 3);
    expect(find.byKey(const Key('category-tile-c0')), findsNothing);
    expect(find.widgetWithText(ChoiceChip, 'All'), findsOneWidget);
  });

  testWidgets(
      'TILES: empty sections are hidden; "All items" shows every item, Back returns to the tiles',
      (tester) async {
    final repo =
        await _open(tester, view: 'TILES', sections: 2, emptySections: 1);
    expect(find.byKey(const Key('category-tile-e0')), findsNothing);
    expect(find.byKey(const Key('category-tile-c1')), findsOneWidget);
    // Owner 2026-12-12: the last tile is the words, not a blank picture.
    expect(
        find.descendant(
            of: find.byKey(const Key('category-tile-all-text')),
            matching: find.text('See All Items')),
        findsOneWidget);
    await tester
        .tap(find.byKey(const Key('category-tile-$kAllItemsSelection')));
    await tester.pumpAndSettle();
    expect(repo.requestedCategories.last, isNull);
    expect(find.text('Item of section 0'), findsOneWidget);
    expect(find.text('Item of section 1'), findsOneWidget);
    expect(find.widgetWithText(ChoiceChip, 'Sections'), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('category-tile-c1')), findsOneWidget);
  });
}

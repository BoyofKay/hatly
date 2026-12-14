import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/features/home/data/home_address_provider.dart';
import 'package:hatly_customer/features/sectors/data/sectors_api.dart';
import 'package:hatly_customer/features/sectors/data/sectors_providers.dart';
import 'package:hatly_customer/features/sectors/domain/subcategory.dart';
import 'package:hatly_customer/features/vendors/data/vendor_providers.dart';
import 'package:hatly_customer/features/vendors/data/vendor_repository.dart';
import 'package:hatly_customer/features/vendors/domain/vendor.dart';
import 'package:hatly_customer/features/vendors/domain/vendor_details.dart';
import 'package:hatly_customer/features/vendors/presentation/vendor_list_screen.dart';

import '../../support/test_app.dart';

/// Hotfix 2026-12-05 (owner): the restaurants sector showed "Tell Hatly what you need from…" although it has 8 restaurants.
/// "Highest rated" lists only stores with 5+ ratings (none yet), so the list was empty and read as an empty sector.
class _FakeSectorsApi implements SectorsApi {
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);

  @override
  Future<List<MarketplaceSubcategory>> getSubcategories(
          String sectorId) async =>
      const [];
}

class _Repo implements VendorRepository {
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);

  @override
  Future<List<Vendor>> getVendors({String? category}) async => const [];

  @override
  Future<VendorDetails> getVendorDetails(String vendorId) =>
      throw UnimplementedError();

  @override
  Future<VendorListPage> getVendorsPage(String sectorId,
      {String? sort,
      String? search,
      int page = 1,
      int limit = 20,
      double? latitude,
      double? longitude,
      String? deliveryZoneId,
      String? subcategoryId,
      bool? openNow,
      bool? hasOffers,
      double? minRating}) async {
    // Like the server today: no restaurant has 5 ratings yet.
    final data = sort == 'highestRated'
        ? const <Vendor>[]
        : const [
            Vendor(
                id: 'v1',
                name: 'Bitro',
                category: '',
                ratingAverage: 0,
                ratingCount: 0,
                etaMinMinutes: 0,
                etaMaxMinutes: 0,
                deliveryFeeMinor: 0,
                isOpen: true)
          ];
    return VendorListPage(
        data: data, page: 1, limit: limit, total: data.length);
  }
}

void main() {
  testWidgets(
      '"Highest rated" with no result says "no matches" and offers "Show all stores", never the empty-sector invite',
      (tester) async {
    await tester.pumpWidget(hatlyTestApp(
      const VendorListScreen(
          category: 'sector-1', categoryName: 'Restaurants & Meals'),
      locale: const Locale('en'),
      overrides: [
        vendorRepositoryProvider.overrideWithValue(_Repo()),
        sectorsApiProvider.overrideWithValue(_FakeSectorsApi()),
        homeActiveAddressProvider
            .overrideWithValue(const AsyncValue.data(null)),
      ],
    ));
    await tester.pumpAndSettle();
    expect(find.text('Bitro'), findsOneWidget);

    await tester.tap(find.text('Sort').first); // PD-045: a neutral label until the customer picks a sort
    await tester.pumpAndSettle();
    await tester.tap(find.text('Highest Rated').last);
    await tester.pumpAndSettle();

    expect(find.textContaining('Tell Hatly what you need'), findsNothing);
    expect(find.textContaining('No matches'), findsOneWidget);
    await tester.ensureVisible(find.byKey(const Key('sector-show-all-stores')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('sector-show-all-stores')));
    await tester.pumpAndSettle();
    expect(find.text('Bitro'), findsOneWidget);
  });

  testWidgets(
      'PD-045: the list starts in the server order (no sort sent, label "Sort"); a picked sort is kept in another sector until the app closes',
      (tester) async {
    final repo = _RecordingRepo();
    final switcher = GlobalKey<_SectorSwitcherState>();
    await tester.pumpWidget(hatlyTestApp(
      _SectorSwitcher(key: switcher),
      locale: const Locale('en'),
      overrides: [
        vendorRepositoryProvider.overrideWithValue(repo),
        sectorsApiProvider.overrideWithValue(_FakeSectorsApi()),
        homeActiveAddressProvider
            .overrideWithValue(const AsyncValue.data(null)),
      ],
    ));
    await tester.pumpAndSettle();
    expect(repo.sorts['sector-1'], isNotEmpty);
    expect(repo.sorts['sector-1']!.every((x) => x == null), isTrue); // nothing chosen: the server's order
    expect(find.text('Sort'), findsWidgets);
    expect(find.text('Newest'), findsNothing);

    await tester.tap(find.text('Sort').first);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Offers').last);
    await tester.pumpAndSettle();
    expect(repo.sorts['sector-1']!.last, 'offers');

    switcher.currentState!.show('sector-2');
    await tester.pumpAndSettle();
    expect(repo.sorts['sector-2'], isNotEmpty);
    expect(repo.sorts['sector-2']!.every((x) => x == 'offers'), isTrue); // the choice follows them to another sector
  });
}

class _RecordingRepo extends _Repo {
  final sorts = <String, List<String?>>{};

  @override
  Future<VendorListPage> getVendorsPage(String sectorId,
      {String? sort,
      String? search,
      int page = 1,
      int limit = 20,
      double? latitude,
      double? longitude,
      String? deliveryZoneId,
      String? subcategoryId,
      bool? openNow,
      bool? hasOffers,
      double? minRating}) {
    (sorts[sectorId] ??= []).add(sort);
    return super.getVendorsPage(sectorId, sort: sort, page: page, limit: limit);
  }
}

class _SectorSwitcher extends StatefulWidget {
  const _SectorSwitcher({super.key});

  @override
  State<_SectorSwitcher> createState() => _SectorSwitcherState();
}

class _SectorSwitcherState extends State<_SectorSwitcher> {
  String _sector = 'sector-1';

  void show(String sector) => setState(() => _sector = sector);

  @override
  Widget build(BuildContext context) => VendorListScreen(
      key: ValueKey(_sector), category: _sector, categoryName: 'Restaurants');
}

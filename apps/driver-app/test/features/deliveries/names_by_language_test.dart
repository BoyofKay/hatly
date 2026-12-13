import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_driver/features/deliveries/domain/delivery.dart';

/// Owner 2026-12-13: store and item names in the screen's language; a request's own words are shown as written.
void main() {
  test('the store name follows the language, falling back to the English name', () {
    const both = DeliverySegment(
        id: 's',
        groupType: 'CATALOG',
        status: 'READY',
        vendorBranchName: 'Troika',
        vendorBranchNameAr: 'ترويكا',
        items: []);
    expect(both.placeName(arabic: true), 'ترويكا');
    expect(both.placeName(arabic: false), 'Troika');
    const englishOnly = DeliverySegment(
        id: 's', groupType: 'CATALOG', status: 'READY', vendorBranchName: 'Troika', items: []);
    expect(englishOnly.placeName(arabic: true), 'Troika');
    const hatly = DeliverySegment(
        id: 's', groupType: 'AD_HOC_SERVICE', status: 'READY', adHocPlaceNameSnapshot: 'صيدلية', items: []);
    expect(hatly.placeName(arabic: false), 'صيدلية');
  });

  test('item names: Arabic name in Arabic; a request shows its own words', () {
    const product = DeliverySegmentItem(
        id: 'i',
        productId: 'p',
        productNameSnapshot: 'Crepe',
        productNameArSnapshot: 'كريب',
        quantity: 1,
        optionsSnapshot: [],
        imageUrlsSnapshot: []);
    expect(product.displayName(arabic: true), 'كريب');
    expect(product.displayName(arabic: false), 'Crepe');
    const direct = DeliverySegmentItem(
        id: 'i',
        productNameSnapshot: 'Direct order',
        productNameArSnapshot: 'طلب مباشر',
        freeTextDescriptionSnapshot: '2 كيلو طماطم',
        quantity: 1,
        optionsSnapshot: [],
        imageUrlsSnapshot: []);
    expect(direct.displayName(arabic: true), '2 كيلو طماطم');
    expect(direct.displayName(arabic: false), '2 كيلو طماطم');
  });

  test('a route end reads in the screen language when the server sends both', () {
    final p = RoutePoint.tryParse({
      'latitude': 30.4,
      'longitude': 31.5,
      'label': 'Emad Mourad Grills',
      'labelAr': 'عماد مراد',
      'source': 'CUSTOMER'
    })!;
    expect(p.labelFor(arabic: true), 'عماد مراد');
    expect(p.labelFor(arabic: false), 'Emad Mourad Grills');
    final old = RoutePoint.tryParse(
        {'latitude': 30.4, 'longitude': 31.5, 'label': 'Shop', 'source': 'CUSTOMER'})!;
    expect(old.labelFor(arabic: true), 'Shop');
  });

  test('a neighbourhood without a written address shows no coordinates as its line', () {
    final a = DeliveryAddress.fromJson({
      'line1': '',
      'latitude': 30.43,
      'longitude': 31.56,
      'deliveryZone': {'name': 'Slaughterhouse', 'nameAr': 'المجزر الآلي'}
    });
    expect(a.line1, '');
    expect(a.areaLabel(arabic: false), 'Slaughterhouse');
  });
}

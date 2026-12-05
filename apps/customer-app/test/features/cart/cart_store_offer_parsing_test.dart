import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/features/cart/domain/cart.dart';

void main() {
  Map<String, dynamic> group(Map<String, dynamic>? offer) => {
        'id': 'g1',
        'groupType': 'CATALOG',
        'vendorName': 'Crispo',
        'items': <dynamic>[],
        'subtotalMinor': 44500,
        'hasSubtotalDiscountOffer': true,
        if (offer != null) 'storeOffer': offer,
      };

  test('owner UAT 2026-12-05: the basket reads the store offer and its amount',
      () {
    final g = CartGroup.fromJson(group({
      'name': 'Crepe week',
      'nameAr': 'أسبوع الكريب',
      'discountMinor': 5000
    }));
    expect(g.hasStoreOfferAmount, isTrue);
    expect(g.storeOfferDiscountMinor, 5000);
    expect(g.storeOfferDisplayName(true), 'أسبوع الكريب');
    expect(g.storeOfferDisplayName(false), 'Crepe week');
  });

  test('an older server (no amount) keeps the plain banner', () {
    final g = CartGroup.fromJson(group(null));
    expect(g.hasSubtotalDiscountOffer, isTrue);
    expect(g.hasStoreOfferAmount, isFalse);
  });
}

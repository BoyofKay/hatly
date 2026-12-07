import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/core/localization/l10n/app_localizations.dart';
import 'package:hatly_customer/features/cart/domain/cart.dart';
import 'package:hatly_customer/features/products/domain/product.dart';
import 'package:hatly_customer/features/products/presentation/offer_labels.dart';

void main() {
  test('PD-027: the basket reads the Buy X get Y hints', () {
    final g = CartGroup.fromJson({
      'id': 'g1',
      'groupType': 'CATALOG',
      'items': <dynamic>[],
      'subtotalMinor': 20000,
      'buyXGetYHints': [
        {
          'offerId': 'o1',
          'name': '2nd at half price',
          'nameAr': 'التانية بنص التمن',
          'buyQuantity': 1,
          'getQuantity': 1,
          'getDiscountPercent': 50,
          'piecesInBasket': 1,
          'piecesToNextRound': 1,
        }
      ],
    });
    expect(g.buyXGetYHints, hasLength(1));
    expect(g.buyXGetYHints.first.isApplied, isFalse);
    expect(g.buyXGetYHints.first.displayName(true), 'التانية بنص التمن');
  });

  test('an older server sends no hints', () {
    final g = CartGroup.fromJson({
      'id': 'g1',
      'groupType': 'CATALOG',
      'items': <dynamic>[],
    });
    expect(g.buyXGetYHints, isEmpty);
  });

  testWidgets('the offer label reads free or N% off in both languages',
      (tester) async {
    late AppLocalizations en, ar;
    await tester.pumpWidget(MaterialApp(
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      home: Builder(builder: (c) {
        en = AppLocalizations.of(c);
        return const SizedBox();
      }),
    ));
    await tester.pumpWidget(MaterialApp(
      locale: const Locale('ar'),
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      home: Builder(builder: (c) {
        ar = AppLocalizations.of(c);
        return const SizedBox();
      }),
    ));
    const free =
        ActiveOffer(mechanism: 'BUY_X_GET_Y', buyQuantity: 1, getQuantity: 1);
    const half = ActiveOffer(
        mechanism: 'BUY_X_GET_Y',
        buyQuantity: 1,
        getQuantity: 1,
        getDiscountPercent: 50);
    expect(buyXGetYLabel(en, free), 'Buy 1, get 1 free');
    expect(buyXGetYLabel(en, half), 'Buy 1, get 1 at 50% off');
    expect(buyXGetYLabel(ar, half), 'اشتري 1 وخد 1 بخصم 50%');
    expect(buyXGetYLabel(en, const ActiveOffer(mechanism: 'SUBTOTAL_DISCOUNT')),
        isNull);
  });
}

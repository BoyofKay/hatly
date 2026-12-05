import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:hatly_customer/features/auth/presentation/session_controller.dart';
import 'package:hatly_customer/features/promotions/data/promotions_api.dart';
import 'package:hatly_customer/features/promotions/domain/deal.dart';
import 'package:hatly_customer/features/promotions/presentation/welcome_offer_card.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../support/test_app.dart';

Deal _d(String id,
        {String kind = 'AUTOMATIC',
        String? code,
        String benefit = 'DISCOUNT',
        int value = 100,
        String target = 'DELIVERY_FEE'}) =>
    Deal.fromJson({
      'promotionId': id,
      'name': 'Welcome $id',
      'nameAr': 'ترحيب $id',
      'kind': kind,
      'code': code,
      'target': target,
      'discountType': benefit == 'CREDIT' ? 'FIXED' : 'PERCENTAGE',
      'discountValue': value,
      'benefit': benefit,
      'newCustomersOnly': true,
      'status': 'AVAILABLE',
    });

class _Api implements PromotionsApi {
  _Api(this.offers);
  final List<Deal> offers;
  int calls = 0;
  @override
  Future<List<Deal>> welcomeOffers() async {
    calls++;
    return offers;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  for (final lang in ['ar', 'en']) {
    testWidgets('the festive card lists each welcome gift ($lang)',
        (tester) async {
      await tester.pumpWidget(hatlyTestApp(
        WelcomeOfferCard(offers: [
          _d('free', target: 'DELIVERY_FEE'),
          _d('code', kind: 'CODE', code: 'HELLO50', target: 'ITEMS', value: 20),
          _d('credit',
              kind: 'VOUCHER', benefit: 'CREDIT', value: 5000, target: 'ITEMS'),
        ]),
        locale: Locale(lang),
      ));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('welcome-offer-card')), findsOneWidget);
      for (final id in ['free', 'code', 'credit']) {
        expect(find.byKey(Key('welcome-offer-$id')), findsOneWidget);
      }
      expect(find.text('HELLO50'), findsOneWidget);
      expect(find.byKey(const Key('welcome-offer-vouchers')),
          findsOneWidget); // holds a voucher
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets(
      'Home shows the card once for new gifts, never again for the same ones',
      (tester) async {
    SharedPreferences.setMockInitialValues(
        {WelcomeOfferGate.seenKey: <String>[]});
    final api = _Api([_d('free')]);
    await tester.pumpWidget(hatlyTestApp(const WelcomeOfferGate(),
        locale: const Locale('en'),
        overrides: [
          promotionsApiProvider.overrideWithValue(api),
          sessionControllerProvider.overrideWith((ref) => _Signed(ref)),
        ]));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('welcome-offer-card')), findsOneWidget);
    await tester.tap(find.byKey(const Key('welcome-offer-start')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('welcome-offer-card')), findsNothing);
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getStringList(WelcomeOfferGate.seenKey), ['free']);
  });
}

class _Signed extends SessionController {
  _Signed(super.ref) {
    state = const SessionState(SessionStatus.authenticated);
  }
}

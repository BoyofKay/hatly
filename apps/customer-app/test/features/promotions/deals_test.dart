import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/core/network/api_exception.dart';
import 'package:hatly_customer/features/checkout/domain/checkout_quote.dart';
import 'package:hatly_customer/features/promotions/data/promotions_api.dart';
import 'package:hatly_customer/features/promotions/domain/deal.dart';
import 'package:hatly_customer/features/promotions/presentation/deals_section.dart';
import 'package:hatly_customer/features/promotions/presentation/vouchers_screen.dart';
import 'package:hatly_customer/features/promotions/domain/voucher_qr.dart';
import 'package:hatly_customer/features/promotions/domain/voucher_history.dart';

import '../../support/test_app.dart';

Map<String, dynamic> _deal(String id, String status,
        {String kind = 'AUTOMATIC',
        String target = 'ITEMS',
        String type = 'PERCENTAGE',
        int value = 10,
        String? code,
        int? min,
        int? short,
        int? discount,
        String? reason}) =>
    {
      'promotionId': id,
      'name': 'Deal $id',
      'nameAr': 'عرض $id',
      'kind': kind,
      'code': code,
      'target': target,
      'discountType': type,
      'discountValue': value,
      'maxDiscountMinor': null,
      'minSubtotalMinor': min,
      'maxDeliveredOrders': null,
      'newCustomersOnly': false,
      'endsAt': '2027-01-31T00:00:00.000Z',
      'status': status,
      'discountMinor': discount,
      'shortByMinor': short,
      'reason': reason,
    };

class _FakePromotionsApi implements PromotionsApi {
  _FakePromotionsApi({this.claimError});
  final ApiException? claimError;
  final claimed = <String>[];
  List<Voucher> mine = [];

  @override
  Future<void> claim(String code) async {
    claimed.add(code);
    if (claimError != null) throw claimError!;
    mine = [
      Voucher.fromJson(
          {..._deal('v1', 'AVAILABLE', kind: 'VOUCHER'), 'code': code})
    ];
  }

  @override
  Future<List<Voucher>> vouchers() async => mine;

  @override
  Future<List<Deal>> cartDeals() async => const [];

  @override
  Future<List<Deal>> welcomeOffers() async => const [];

  @override
  Future<VoucherHistoryPage> voucherHistory({String? cursor}) async =>
      const VoucherHistoryPage(items: [], nextCursor: null);
}

void main() {
  test('the quote reads deals and the saved amount', () {
    final q = CheckoutQuote.fromJson({
      'canPlaceOrder': true,
      'blockers': [],
      'vendors': [],
      'savedMinor': 4500,
      'deals': [
        _deal('a', 'APPLIED', discount: 2000),
        _deal('b', 'NEEDS_MORE',
            target: 'DELIVERY_FEE', min: 20000, short: 5000),
      ],
    });
    expect(q.savedMinor, 4500);
    expect(q.deals, hasLength(2));
    expect(q.deals[1].needsMore, isTrue);
    expect(q.deals[1].progress, closeTo(0.75, 0.001));
  });

  testWidgets('deals: applied tick, voucher "Use", "add X more", locked reason',
      (tester) async {
    final used = <String>[];
    final deals = [
      _deal('a', 'APPLIED', discount: 2000),
      _deal('v', 'AVAILABLE',
          kind: 'VOUCHER', code: 'HT-AAAA-BBBB', type: 'FIXED', value: 3000),
      _deal('d', 'NEEDS_MORE',
          target: 'DELIVERY_FEE', value: 100, min: 20000, short: 5000),
      _deal('n', 'LOCKED', reason: 'PROMO_VERIFICATION_REQUIRED'),
    ].map(Deal.fromJson).toList();
    await tester.pumpWidget(hatlyTestApp(
      SingleChildScrollView(
        child: DealsSection(
            deals: deals, onUse: used.add, lockedReason: (r) => 'reason:$r'),
      ),
      locale: const Locale('en'),
    ));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('checkout-deals')), findsOneWidget);
    expect(find.byIcon(Icons.check_circle), findsOneWidget);
    expect(find.byKey(const Key('deal-add-more-d')), findsOneWidget);
    expect(find.byType(LinearProgressIndicator), findsOneWidget);
    expect(find.text('reason:PROMO_VERIFICATION_REQUIRED'), findsOneWidget);
    await tester.tap(find.byKey(const Key('deal-use-HT-AAAA-BBBB')));
    expect(used, ['HT-AAAA-BBBB']);
    expect(tester.takeException(), isNull);
  });

  testWidgets('the basket nudge shows the closest deal, in Arabic too',
      (tester) async {
    final deals = [
      _deal('far', 'NEEDS_MORE', min: 50000, short: 30000),
      _deal('near', 'NEEDS_MORE',
          target: 'DELIVERY_FEE', value: 100, min: 20000, short: 5000),
    ].map(Deal.fromJson).toList();
    await tester.pumpWidget(hatlyTestApp(CartDealNudge(deals: deals)));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('cart-deal-nudge')), findsOneWidget);
    expect(find.textContaining('عرض near'), findsOneWidget);
    expect(find.textContaining('عرض far'), findsNothing);
  });

  testWidgets('no nudge when nothing needs more', (tester) async {
    await tester.pumpWidget(hatlyTestApp(CartDealNudge(
        deals: [Deal.fromJson(_deal('a', 'APPLIED', discount: 100))])));
    expect(find.byKey(const Key('cart-deal-nudge')), findsNothing);
  });

  testWidgets('a scanned QR code is added to "My vouchers"', (tester) async {
    final api = _FakePromotionsApi();
    await tester.pumpWidget(hatlyTestApp(
      const VouchersScreen(initialCode: 'ht-abcd-efgh'),
      locale: const Locale('en'),
      overrides: [promotionsApiProvider.overrideWithValue(api)],
    ));
    await tester.pumpAndSettle();
    expect(api.claimed, ['HT-ABCD-EFGH']);
    expect(find.byKey(const Key('vouchers-done')), findsOneWidget);
    expect(find.byKey(const Key('voucher-HT-ABCD-EFGH')), findsOneWidget);
  });

  testWidgets("someone else's code shows a clear message", (tester) async {
    final api = _FakePromotionsApi(
        claimError: const ApiException(
            code: 'PROMO_CODE_NOT_YOURS', message: 'x', statusCode: 409));
    await tester.pumpWidget(hatlyTestApp(
      const VouchersScreen(),
      locale: const Locale('en'),
      overrides: [promotionsApiProvider.overrideWithValue(api)],
    ));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('vouchers-empty')), findsOneWidget);
    await tester.enterText(
        find.byKey(const Key('vouchers-code-field')), 'HT-ZZZZ-ZZZZ');
    await tester.tap(find.byKey(const Key('vouchers-add')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('vouchers-error')), findsOneWidget);
    expect(find.byKey(const Key('vouchers-done')), findsNothing);
  });

  test('a scanned QR: the plain code, an old /v/ link or HATLY: prefix; anything else is ignored', () {
    expect(voucherCodeFromScan(' htl-abcd-efgh '), 'HTL-ABCD-EFGH');
    expect(voucherCodeFromScan('https://admin.example/v/HTL-AB12'), 'HTL-AB12');
    expect(voucherCodeFromScan('HATLY:htl-xy99'), 'HTL-XY99');
    expect(voucherCodeFromScan('https://example.com/promo'), isNull);
    expect(voucherCodeFromScan('hello world'), isNull);
    expect(voucherCodeFromScan(''), isNull);
    expect(voucherCodeFromScan(null), isNull);
  });

  for (final lang in ['en', 'ar']) {
    testWidgets('Scan in My vouchers adds the scanned voucher to the list ($lang)', (tester) async {
      final api = _FakePromotionsApi();
      await tester.pumpWidget(hatlyTestApp(
        VouchersScreen(scan: (_) async => 'HTL-SCAN-0001'),
        locale: Locale(lang),
        overrides: [promotionsApiProvider.overrideWithValue(api)],
      ));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('vouchers-scan')));
      await tester.pumpAndSettle();
      expect(api.claimed, ['HTL-SCAN-0001']);
      expect(find.byKey(const Key('vouchers-done')), findsOneWidget);
      expect(find.byKey(const Key('voucher-HTL-SCAN-0001')), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('a cancelled scan adds nothing', (tester) async {
    final api = _FakePromotionsApi();
    await tester.pumpWidget(hatlyTestApp(
      VouchersScreen(scan: (_) async => null),
      locale: const Locale('en'),
      overrides: [promotionsApiProvider.overrideWithValue(api)],
    ));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('vouchers-scan')));
    await tester.pumpAndSettle();
    expect(api.claimed, isEmpty);
  });
}

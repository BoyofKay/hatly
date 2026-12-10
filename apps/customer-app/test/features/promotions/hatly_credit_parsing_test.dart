import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/core/localization/l10n/app_localizations.dart';
import 'package:hatly_customer/features/checkout/presentation/widgets/checkout_summary_section.dart';
import 'package:hatly_customer/features/checkout/domain/checkout_quote.dart';
import 'package:hatly_customer/features/promotions/domain/deal.dart';

/// PD-024 (owner 2026-12-05): Hatly credit vouchers and the far-store surcharge, as sent by the server.
void main() {
  test(
      'the quote summary carries the Hatly credit paid (0 when an older server omits it)',
      () {
    final s = QuoteSummary.fromJson({
      'subtotalMinor': 10000,
      'discountMinor': 0,
      'deliveryFeeMinor': 2000,
      'totalMinor': 12000,
      'walletAppliedMinor': 0,
      'creditAppliedMinor': 5000,
      'amountDueMinor': 7000,
    });
    expect(s.creditAppliedMinor, 5000);
    expect(
        QuoteSummary.fromJson({'subtotalMinor': 1, 'totalMinor': 1})
            .creditAppliedMinor,
        0);
  });

  test(
      'a credit voucher is told apart from a discount voucher, with what is left',
      () {
    final credit = Voucher.fromJson({
      'code': 'CR-1',
      'promotionId': 'p1',
      'name': 'Welcome credit',
      'discountType': 'FIXED',
      'discountValue': 10000,
      'benefit': 'CREDIT',
      'creditLeftMinor': 4000,
      'zoneLimited': true,
    });
    expect(credit.deal.isCredit, isTrue);
    expect(credit.deal.creditLeftMinor, 4000);
    expect(credit.deal.zoneLimited, isTrue);
    final discount = Voucher.fromJson({'code': 'D-1', 'discountValue': 10});
    expect(discount.deal.isCredit, isFalse);
    expect(discount.deal.zoneLimited, isFalse);
  });

  test(
      'the quote says what credit is held and why it pays nothing (owner QA 2026-12-11); absent from an older server',
      () {
    final c = QuoteCredit.fromJson({
      'balanceMinor': 5000,
      'appliedMinor': 0,
      'uses': [],
      'blocked': [
        {'code': 'CR-1', 'reason': 'PROMO_MIN_SUBTOTAL', 'shortByMinor': 1200},
      ],
    });
    expect(c.unused, isTrue);
    expect(c.blocked.single.reason, 'PROMO_MIN_SUBTOTAL');
    expect(c.blocked.single.shortByMinor, 1200);
    expect(
        const QuoteCredit(balanceMinor: 5000, appliedMinor: 2000).unused,
        isFalse);
    expect(const QuoteCredit(balanceMinor: 0, appliedMinor: 0).unused,
        isFalse);
  });

  testWidgets('each reason reads in plain words, in both languages',
      (tester) async {
    late BuildContext ctx;
    await tester.pumpWidget(MaterialApp(
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        locale: const Locale('en'),
        home: Builder(builder: (c) {
          ctx = c;
          return const SizedBox();
        })));
    for (final locale in const [Locale('en'), Locale('ar')]) {
      final l10n = lookupAppLocalizations(locale);
      QuoteCredit blocked(String reason, [int? shortBy]) => QuoteCredit(
          balanceMinor: 5000,
          appliedMinor: 0,
          blocked: [QuoteCreditBlock(reason: reason, shortByMinor: shortBy)]);
      expect(
          creditBlockedMessage(
              l10n, blocked('PROMO_VERIFICATION_REQUIRED'), ctx),
          l10n.checkoutCreditNeedsVerification);
      expect(creditBlockedMessage(l10n, blocked('PROMO_BUDGET_EXHAUSTED'), ctx),
          l10n.checkoutCreditNotAvailableNow);
      expect(
          creditBlockedMessage(
              l10n, blocked('PROMO_CREDIT_NOT_FOR_ORDER'), ctx),
          l10n.checkoutCreditNotForOrder);
      expect(creditBlockedMessage(l10n, blocked('PROMO_NOT_IN_ZONE'), ctx),
          l10n.checkoutCreditNotForOrder);
      expect(
          creditBlockedMessage(l10n, blocked('PROMO_MIN_SUBTOTAL', 1200), ctx),
          isNot(l10n.checkoutCreditNotForOrder));
      expect(
          creditBlockedMessage(
              l10n, const QuoteCredit(balanceMinor: 1, appliedMinor: 0), ctx),
          l10n.checkoutCreditNotForOrder);
    }
  });
}

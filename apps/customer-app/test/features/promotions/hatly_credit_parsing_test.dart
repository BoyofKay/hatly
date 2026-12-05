import 'package:flutter_test/flutter_test.dart';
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
}

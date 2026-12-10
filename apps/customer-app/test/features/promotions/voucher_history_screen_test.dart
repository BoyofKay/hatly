import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/features/promotions/data/promotions_api.dart';
import 'package:hatly_customer/features/promotions/domain/voucher_history.dart';
import 'package:hatly_customer/features/promotions/presentation/voucher_history_screen.dart';

import '../../support/test_app.dart';

VoucherHistoryItem _v(int i, String status) => VoucherHistoryItem.fromJson({
      'code': 'CODE$i',
      'name': 'Voucher $i',
      'nameAr': 'قسيمة $i',
      'benefit': status == 'PARTIALLY_USED' ? 'CREDIT' : 'DISCOUNT',
      'discountType': 'FIXED',
      'discountValue': 5000,
      'status': status,
      'endsAt': '2026-12-31T00:00:00.000Z',
      'creditUsedMinor': status == 'PARTIALLY_USED' ? 2000 : null,
    });

class _Api implements PromotionsApi {
  final cursors = <String?>[];
  @override
  Future<VoucherHistoryPage> voucherHistory({String? cursor}) async {
    cursors.add(cursor);
    const statuses = ['USED', 'PARTIALLY_USED', 'EXPIRED', 'AVAILABLE'];
    if (cursor == null) {
      return VoucherHistoryPage(
        items: [for (var i = 0; i < 10; i++) _v(i, statuses[i % 4])],
        nextCursor: 'page2',
      );
    }
    return VoucherHistoryPage(
      items: [for (var i = 10; i < 12; i++) _v(i, statuses[i % 4])],
      nextCursor: null,
    );
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  for (final lang in ['ar', 'en']) {
    testWidgets('history shows each status and loads the next 10 on scroll ($lang)',
        (tester) async {
      final api = _Api();
      await tester.pumpWidget(hatlyTestApp(const VoucherHistoryScreen(),
          locale: Locale(lang),
          overrides: [promotionsApiProvider.overrideWithValue(api)]));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('voucher-history-CODE0')), findsOneWidget);
      expect(find.byKey(const Key('voucher-history-status-CODE1')),
          findsOneWidget);
      await tester.dragUntilVisible(
        find.byKey(const Key('voucher-history-CODE11')),
        find.byType(Scrollable).first,
        const Offset(0, -300),
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('voucher-history-CODE11')), findsOneWidget);
      expect(api.cursors, [null, 'page2']);
      expect(tester.takeException(), isNull);
    });
  }
}

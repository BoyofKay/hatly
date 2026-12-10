import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_driver/features/deliveries/presentation/cash_collection_sheet.dart';

/// Owner test 2026-12-10: when nothing is left to collect, the driver must be able to confirm 0.
void main() {
  Future<CashCollectionResult?> open(WidgetTester tester, int dueMinor,
      {String? typed}) async {
    CashCollectionResult? result;
    await tester.pumpWidget(MaterialApp(
      locale: const Locale('en'),
      home: Builder(
        builder: (context) => Scaffold(
          body: TextButton(
            onPressed: () async {
              result = await showModalBottomSheet<CashCollectionResult>(
                context: context,
                isScrollControlled: true,
                builder: (_) => CashCollectionSheet(amountDueMinor: dueMinor),
              );
            },
            child: const Text('open'),
          ),
        ),
      ),
    ));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    if (typed != null) {
      await tester.enterText(find.byKey(const Key('cash-received-input')), typed);
      await tester.pump();
    }
    await tester.tap(find.byKey(const Key('cash-confirm')));
    await tester.pumpAndSettle();
    return result;
  }

  testWidgets('amount due 0: the pre-filled 0.00 is accepted', (tester) async {
    final r = await open(tester, 0);
    expect(r, isNotNull);
    expect(r!.cashReceivedMinor, 0);
  });

  testWidgets('amount due 0: a typed "0" (or Arabic "٠") is accepted',
      (tester) async {
    expect((await open(tester, 0, typed: '0'))!.cashReceivedMinor, 0);
    expect((await open(tester, 0, typed: '٠'))!.cashReceivedMinor, 0);
  });

  testWidgets('amount due above 0: 0 is still refused, the exact amount is accepted',
      (tester) async {
    expect(await open(tester, 4000, typed: '0'), isNull);
    expect(find.text('Enter a valid amount.'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('cash-received-input')), '40');
    await tester.tap(find.byKey(const Key('cash-confirm')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('cash-received-input')), findsNothing);
  });
}

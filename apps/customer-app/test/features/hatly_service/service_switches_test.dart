import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/features/hatly_service/data/service_availability.dart';
import 'package:hatly_customer/features/home/presentation/widgets/hatly_service_entry_card.dart';
import 'package:hatly_customer/features/vendors/presentation/widgets/custom_request_action.dart';

import '../../support/test_app.dart';

/// Owner 2026-12-10: Hatly Service, Wasaly and the store bubble can each be switched off in Admin → Settings; the app then shows
/// them greyed out like a closed store, and tapping one says it is closed instead of opening it.
Future<void> _pump(WidgetTester tester, Widget child, ServiceAvailability services,
    {Locale locale = const Locale('en')}) async {
  await tester.pumpWidget(hatlyTestApp(
    child,
    locale: locale,
    overrides: [
      serviceAvailabilityProvider.overrideWith((ref) async => services),
    ],
  ));
  await tester.pumpAndSettle();
}

const _hatlyOff = ServiceAvailability(
    hatlyService: false, wasaly: true, storeCustomRequests: true);
const _bothOff = ServiceAvailability(
    hatlyService: false, wasaly: false, storeCustomRequests: true);
const _bubbleOff = ServiceAvailability(
    hatlyService: true, wasaly: true, storeCustomRequests: false);

void main() {
  testWidgets('section entry: Hatly Service off → greyed, "Closed now", a tap says so',
      (tester) async {
    await _pump(tester, const HatlyServiceEntryCard(buyFromPlaceOnly: true),
        _hatlyOff);
    expect(find.text('Closed now'), findsOneWidget);
    await tester.tap(find.byKey(const Key('sector-hatly-service-entry')));
    await tester.pump();
    expect(find.text('Hatly (Buy from a place) is closed now. Please try again later.'),
        findsOneWidget);
  });

  testWidgets(
      'home entry stays open while Wasaly is still open, and closes when both are off',
      (tester) async {
    await _pump(tester, const HatlyServiceEntryCard(), _hatlyOff);
    expect(find.text('Closed now'), findsNothing);
    // A fresh app, so the new switch values are read (provider overrides are fixed for one scope).
    await tester.pumpWidget(const SizedBox());
    await _pump(tester, const HatlyServiceEntryCard(), _bothOff);
    expect(find.text('Closed now'), findsOneWidget);
    await tester.tap(find.byKey(const Key('home-hatly-service-entry')));
    await tester.pump();
    expect(
        find.text(
            'Hatly Service is closed now. Please try again later.'),
        findsOneWidget);
  });

  testWidgets('Arabic wording for a closed service', (tester) async {
    await _pump(tester, const HatlyServiceEntryCard(buyFromPlaceOnly: true),
        _hatlyOff,
        locale: const Locale('ar'));
    expect(find.text('مقفولة دلوقتي'), findsOneWidget);
    await tester.tap(find.byKey(const Key('sector-hatly-service-entry')));
    await tester.pump();
    expect(find.text('خدمة «هاتلي من مكان» مقفولة دلوقتي. جرّب تاني بعدين.'),
        findsOneWidget);
  });

  testWidgets('store bubble off: tapping it opens nothing and says it is closed',
      (tester) async {
    await _pump(
        tester,
        const Center(
            child: CustomRequestAction(vendorBranchId: 'b1', floating: true)),
        _bubbleOff);
    await tester.tap(find.byKey(const Key('vendor-custom-request-bubble')));
    await tester.pumpAndSettle();
    expect(find.byType(BottomSheet), findsNothing);
    expect(
        find.text(
            "Asking a store for items not on its menu is closed now. You can still order from the store's menu."),
        findsOneWidget);
  });
}

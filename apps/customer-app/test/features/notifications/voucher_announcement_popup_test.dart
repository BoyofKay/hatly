import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hatly_customer/features/auth/presentation/auth_gate.dart';
import 'package:hatly_customer/features/notifications/data/notifications_providers.dart';
import 'package:hatly_customer/features/notifications/domain/message_link.dart';
import 'package:hatly_customer/features/notifications/presentation/widgets/voucher_announcement_gate.dart';

import '../../support/notifications_fakes.dart';
import '../../support/router_test_app.dart';

const _id = '6f1c2d3e-1111-4222-8333-444455556666';

Future<List<String>> _pump(WidgetTester tester, FakeNotificationsApi api,
    {Locale locale = const Locale('en'), bool signedIn = true}) async {
  tester.view.physicalSize = const Size(390 * 3, 2400);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  final visited = <String>[];
  await tester.pumpWidget(hatlyRouterApp(
    locale: locale,
    initialLocation: '/',
    overrides: [
      notificationsApiProvider.overrideWithValue(api),
      isSignedInProvider.overrideWithValue(signedIn),
    ],
    routes: [
      GoRoute(
          path: '/',
          builder: (c, s) => const Scaffold(
              body: Column(children: [VoucherAnnouncementGate(), Text('home')]))),
      probeRoute('/profile/vouchers', visited: visited),
    ],
  ));
  await tester.pumpAndSettle();
  return visited;
}

void main() {
  test('a voucher announcement links to My vouchers', () {
    expect(messageLinkRoute('vouchers'), '/profile/vouchers');
  });

  testWidgets('owner 2026-12-22: a new voucher announcement pops up by itself on Home, marked read, with a "My vouchers" button',
      (tester) async {
    final api = FakeNotificationsApi(items: [messageJson(deepLink: 'vouchers')]);
    final visited = await _pump(tester, api);
    expect(find.byKey(const Key('message-popup')), findsOneWidget);
    expect(api.calls, contains('read:$_id'));
    expect(find.byIcon(Icons.card_giftcard_rounded), findsOneWidget);
    await tester.tap(find.byKey(const Key('message-popup-open')));
    await tester.pumpAndSettle();
    expect(visited, ['/profile/vouchers']);
  });

  testWidgets('Arabic: the button says «قسائمي»', (tester) async {
    final api = FakeNotificationsApi(items: [messageJson(deepLink: 'vouchers')]);
    await _pump(tester, api, locale: const Locale('ar'));
    expect(find.descendant(of: find.byKey(const Key('message-popup-open')), matching: find.text('قسائمي')), findsOneWidget);
  });

  testWidgets('nothing pops up for a read announcement, an ordinary message, or a guest', (tester) async {
    await _pump(tester, FakeNotificationsApi(items: [messageJson(deepLink: 'vouchers', isRead: true)]));
    expect(find.byKey(const Key('message-popup')), findsNothing);
    await _pump(tester, FakeNotificationsApi(items: [messageJson(deepLink: 'home')]));
    expect(find.byKey(const Key('message-popup')), findsNothing);
    final guest = FakeNotificationsApi(items: [messageJson(deepLink: 'vouchers')]);
    await _pump(tester, guest, signedIn: false);
    expect(find.byKey(const Key('message-popup')), findsNothing);
    expect(guest.calls, isEmpty);
  });
}

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hatly_customer/core/push/notification_deep_link.dart';
import 'package:hatly_customer/features/notifications/data/notifications_providers.dart';
import 'package:hatly_customer/features/notifications/domain/customer_notification.dart';
import 'package:hatly_customer/features/notifications/domain/message_link.dart';
import 'package:hatly_customer/features/notifications/presentation/notifications_screen.dart';

import '../../support/notifications_fakes.dart';
import '../../support/router_test_app.dart';

const _id = '6f1c2d3e-1111-4222-8333-444455556666';
const _vendor = '3f2b8c1e-aaaa-4bbb-8ccc-1234567890ab';

Future<List<String>> _pump(WidgetTester tester, FakeNotificationsApi api,
    {Locale locale = const Locale('ar'), String at = '/notifications'}) async {
  tester.view.physicalSize = const Size(390 * 3, 2400);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  final visited = <String>[];
  await tester.pumpWidget(hatlyRouterApp(
    locale: locale,
    initialLocation: at,
    overrides: [notificationsApiProvider.overrideWithValue(api)],
    routes: [
      GoRoute(
          path: '/notifications',
          builder: (c, s) => NotificationsScreen(
              openMessageId: s.uri.queryParameters['message'])),
      probeRoute('/orders/:id', visited: visited),
      probeRoute('/vendors/:id', visited: visited),
    ],
  ));
  await tester.pumpAndSettle();
  return visited;
}

void main() {
  test('a message parses with no order and its own text in both languages', () {
    final n = CustomerNotification.fromJson(messageJson());
    expect(n.isMessage, isTrue);
    expect(n.orderId, '');
    expect(n.messageTitle(true), 'عرض العيد');
    expect(n.messageTitle(false), 'Eid offer');
    expect(n.asRead().isMessage, isTrue);
  });

  test('message links map only onto the app\'s own routes', () {
    expect(messageLinkRoute('home'), '/');
    expect(messageLinkRoute('vendor/$_vendor'), '/vendors/$_vendor');
    expect(messageLinkRoute('product/$_vendor'), '/products/$_vendor');
    expect(messageLinkRoute('inbox'), isNull);
    expect(messageLinkRoute('vendor/../../evil'), isNull);
    expect(messageLinkRoute('https://evil.example'), isNull);
    // the link picker (owner 2026-12-23)
    expect(messageLinkRoute('offers'), '/home/products/offers');
    expect(messageLinkRoute('hatly'), '/hatly-service?entry=sector');
    expect(messageLinkRoute('wasaly'), '/hatly-service?type=deliver');
    expect(messageLinkRoute('addresses'), '/profile/addresses');
    expect(messageLinkRoute('vouchers'), '/profile/vouchers');
    expect(messageLinkRoute('category/$_vendor/$_id'), '/vendors/$_vendor?category=$_id');
    expect(messageLinkRoute('category/$_vendor'), isNull);
    expect(messageLinkRoute('category/$_vendor/../x'), isNull);
    expect(messageLinkRoute('wallet'), isNull);
    expect(messageLinkRoute(null), isNull);
  });

  test('a message push opens the bell list with that message; a bad id is ignored', () {
    final link = parseNotificationDeepLink({'type': 'BROADCAST', 'messageId': _id});
    expect(notificationDeepLinkRoute(link!), '/notifications?message=$_id');
    expect(parseNotificationDeepLink({'type': 'BROADCAST', 'messageId': '../x'}), isNull);
  });

  testWidgets('in the bell list a message shows its title; tapping marks it read and opens a popup with the full text and its button',
      (tester) async {
    final api = FakeNotificationsApi(items: [
      messageJson(deepLink: 'vendor/$_vendor'),
      notificationJson(id: 'o1', type: 'ORDER_DELIVERED', orderNumber: 'HT-1', isRead: true),
    ]);
    final visited = await _pump(tester, api);
    expect(find.text('عرض العيد'), findsOneWidget);
    await tester.tap(find.text('عرض العيد'));
    await tester.pumpAndSettle();
    expect(api.calls, contains('read:$_id'));
    expect(find.byKey(const Key('message-popup')), findsOneWidget);
    expect(find.text('رسالة من هاتلي'), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('message-popup')), matching: find.text('توصيل مجاني طول اليوم.')), findsOneWidget);
    await tester.tap(find.byKey(const Key('message-popup-open')));
    await tester.pumpAndSettle();
    expect(visited, ['/vendors/$_vendor']);
  });

  testWidgets('English, no link: only "Close"; an order row still opens its order', (tester) async {
    final api = FakeNotificationsApi(items: [
      messageJson(),
      notificationJson(id: 'o1', type: 'ORDER_DELIVERED', orderId: 'order-9', orderNumber: 'HT-1'),
    ]);
    final visited = await _pump(tester, api, locale: const Locale('en'));
    await tester.tap(find.text('Eid offer'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('message-popup-open')), findsNothing);
    // Owner 2026-12-12: the title and the message are centred.
    for (final k in ['message-popup-title', 'message-popup-body']) {
      expect(tester.widget<Text>(find.byKey(Key(k))).textAlign, TextAlign.center);
    }
    await tester.tap(find.byKey(const Key('message-popup-close')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('message-popup')), findsNothing);
    await tester.tap(find.byKey(const Key('notification-o1')));
    await tester.pumpAndSettle();
    expect(visited, ['/orders/order-9']);
  });

  testWidgets('opened from a phone notification: the message pops up by itself, once', (tester) async {
    final api = FakeNotificationsApi(items: [messageJson()]);
    await _pump(tester, api, at: '/notifications?message=$_id');
    expect(find.byKey(const Key('message-popup')), findsOneWidget);
    await tester.tap(find.byKey(const Key('message-popup-close')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('message-popup')), findsNothing);
  });
}

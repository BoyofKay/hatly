import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/core/analytics/app_events.dart';
import 'package:hatly_customer/core/error/crash_reports.dart';

void main() {
  final events = AppEvents.instance;
  setUp(events.resetForTest);

  test('a screen is recorded by its route pattern, once, with the store or product id', () {
    events.screen('/vendors/:id', params: {'id': 'b1'});
    events.screen('/vendors/:id', params: {'id': 'b1'}); // same screen again: ignored
    events.screen('/products/:id', params: {'id': 'p1'});
    events.screen('/checkout');
    final names = events.queued.map((e) => e['name']).toList();
    expect(names, ['screen_view', 'store_view', 'screen_view', 'product_view', 'screen_view', 'checkout_view']);
    expect(events.queued[1]['props'], {'vendorBranchId': 'b1'});
    expect(events.queued[3]['props'], {'productId': 'p1'});
    expect(events.queued.first['screen'], '/vendors/:id');
  });

  test('only ids and whole numbers are kept as details; every event carries the visit id', () {
    events.log('add_to_cart', props: {'productId': 'p1', 'quantity': 2, 'price': 1.5, 'empty': '', 'none': null});
    final e = events.queued.single;
    expect(e['props'], {'productId': 'p1', 'quantity': 2});
    expect(e['sessionId'], matches(RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')));
  });

  test('without a connection events wait in memory, capped', () async {
    for (var i = 0; i < 400; i++) {
      events.log('search', props: {'results': i});
    }
    await events.flush(); // not attached: nothing is sent and nothing breaks
    expect(events.queued.length, 300);
  });

  test('crash report text hides phone numbers and e-mail addresses', () {
    final r = RedactedError.of(StateError('GET /x?phone=+20 100 123 4567 user a.b@c.com failed'));
    expect(r.toString(), 'StateError: Bad state: GET /x?phone=<number> user <email> failed');
  });
}

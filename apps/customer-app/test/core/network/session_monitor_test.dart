import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/core/network/session_monitor.dart';

/// The blocked-account check runs at once when a signed-in user opens the app, then once a minute while it stays open — never
/// for a guest, and never every few seconds (each check is a server request the owner pays for).
void main() {
  Future<int Function()> pump(WidgetTester tester, {required bool authenticated}) async {
    var calls = 0;
    await tester.pumpWidget(SessionMonitor(
      authenticated: authenticated,
      check: () async => calls++,
      child: const SizedBox(),
    ));
    await tester.pump();
    return () => calls;
  }

  testWidgets('signed in: checks once on open, again only after a minute', (tester) async {
    final calls = await pump(tester, authenticated: true);
    expect(calls(), 1);
    await tester.pump(const Duration(seconds: 30));
    expect(calls(), 1);
    await tester.pump(const Duration(seconds: 31));
    expect(calls(), 2);
    await tester.pumpWidget(const SizedBox()); // disposed: the timer stops
  });

  testWidgets('a guest is never checked', (tester) async {
    final calls = await pump(tester, authenticated: false);
    await tester.pump(const Duration(minutes: 3));
    expect(calls(), 0);
  });
}

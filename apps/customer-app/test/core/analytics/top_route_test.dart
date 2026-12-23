import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hatly_customer/core/analytics/top_route.dart';

/// Production 2026-12-23 (build 71): pushed screens (store, item, cart, checkout) were reported as the screen underneath, because
/// the router list's own path names the base route. [topRoute] must name what the customer is looking at.
void main() {
  testWidgets('a pushed screen is the top route, with its parameters; popping returns to the one below', (tester) async {
    final router = GoRouter(initialLocation: '/', routes: [
      GoRoute(path: '/', builder: (_, __) => const Text('home')),
      GoRoute(path: '/vendors/:id', builder: (_, s) => Text('store ${s.pathParameters['id']}')),
      GoRoute(path: '/checkout', builder: (_, __) => const Text('checkout')),
    ]);
    await tester.pumpWidget(MaterialApp.router(routerConfig: router));
    await tester.pumpAndSettle();
    expect(topRoute(router.routerDelegate.currentConfiguration)?.pattern, '/');
    final seen = <String?>[];
    router.routerDelegate.addListener(() => seen.add(topRoute(router.routerDelegate.currentConfiguration)?.pattern));

    router.push('/vendors/b1');
    await tester.pumpAndSettle();
    final store = topRoute(router.routerDelegate.currentConfiguration)!;
    expect(store.pattern, '/vendors/:id');
    expect(store.params, {'id': 'b1'});

    router.push('/checkout');
    await tester.pumpAndSettle();
    expect(topRoute(router.routerDelegate.currentConfiguration)?.pattern, '/checkout');

    router.pop();
    await tester.pumpAndSettle();
    expect(topRoute(router.routerDelegate.currentConfiguration)?.pattern, '/vendors/:id');

    router.go('/vendors/b2');
    await tester.pumpAndSettle();
    expect(topRoute(router.routerDelegate.currentConfiguration)?.params, {'id': 'b2'});
    // the app's recorder listens to the router: every push, pop and go must reach it
    expect(seen, containsAllInOrder(['/vendors/:id', '/checkout', '/vendors/:id']));
  });
}

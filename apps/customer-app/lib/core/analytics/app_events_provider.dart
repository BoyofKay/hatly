import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../features/auth/presentation/session_controller.dart';
import '../../features/shell/presentation/shell_tab_provider.dart';
import '../network/providers.dart';
import '../routing/app_router.dart';
import 'app_events.dart';

const _tabNames = {
  ShellTab.home: 'home',
  ShellTab.search: 'explore',
  ShellTab.orders: 'orders',
  ShellTab.favorites: 'favorites',
  ShellTab.profile: 'profile',
};

/// Starts journey events once (watched from the app root): screens come from the router (route PATTERN only) and the bottom tabs.
final appEventsProvider = Provider<AppEvents>((ref) {
  final events = AppEvents.instance;
  final router = ref.read(appRouterProvider);
  events.attach(
    dio: ref.read(apiClientProvider).dio,
    signedIn: () =>
        ref.read(sessionControllerProvider).status == SessionStatus.authenticated,
  );

  void report() {
    try {
      final config = router.routerDelegate.currentConfiguration;
      if (config.isEmpty) return;
      final pattern = config.fullPath;
      if (pattern == '/splash') return;
      if (pattern == '/') {
        events.screen('/tab/${_tabNames[ref.read(shellTabIndexProvider)] ?? 'home'}');
      } else {
        events.screen(pattern, params: config.pathParameters);
      }
    } catch (_) {
      // analytics must never disturb navigation
    }
  }

  router.routerDelegate.addListener(report);
  ref.listen<int>(shellTabIndexProvider, (_, __) => report());
  ref.onDispose(() => router.routerDelegate.removeListener(report));
  report();
  return events;
});

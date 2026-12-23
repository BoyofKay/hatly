import 'package:go_router/go_router.dart';

/// The route the customer is LOOKING AT: its pattern (`/vendors/:id`) and parameters. Screens opened with `push` (store, item, cart,
/// checkout…) sit on top as [ImperativeRouteMatch]es inside the router's match list, while the list's own `fullPath` still names the
/// screen underneath — so the topmost pushed match wins. Returns null for an empty list.
({String pattern, Map<String, String> params})? topRoute(RouteMatchList config) {
  if (config.isEmpty) return null;
  final last = config.last;
  if (last is ImperativeRouteMatch) {
    return topRoute(last.matches);
  }
  return (pattern: config.fullPath, params: config.pathParameters);
}

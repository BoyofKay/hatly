import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../localization/l10n/app_localizations.dart';
import '../theme/hatly_theme.dart';
import '../utils/whatsapp_helper.dart';
import 'app_update_gate.dart';

/// Owner 2026-12-11 (IOS_RELEASE_TRACK.md §C): when this app channel is put under maintenance, required to update, moved to a
/// replacement app or switched off (by the operations team on the owner's request — never from the admin panel), the whole app shows
/// one full screen instead of its normal screens. The state comes from the public status call on opening, and again whenever the
/// server refuses a request with an APP_… code (the server enforces it on its own; this screen only explains it). Any failure to read
/// the status shows the app normally.
///
/// Owner decision 2026-12-11 (Option A): a signed-in customer can still follow and finish the orders already placed. "My orders"
/// opens the Orders tab with a banner on top; leaving the orders screens brings the full screen back (the server also refuses
/// anything new — cart, checkout, new orders).
class AppStatusBarrier extends ConsumerStatefulWidget {
  const AppStatusBarrier({
    super.key,
    required this.child,
    this.signedIn = false,
    this.inOrders,
    this.openOrders,
    this.routeChanges,
  });
  final Widget child;
  final bool signedIn;

  /// True while the app shows the orders list or one order (and its tracking).
  final bool Function()? inOrders;

  /// Opens the orders list.
  final VoidCallback? openOrders;

  /// Notifies on every screen change (the router).
  final Listenable? routeChanges;

  @override
  ConsumerState<AppStatusBarrier> createState() => _AppStatusBarrierState();
}

class _AppStatusBarrierState extends ConsumerState<AppStatusBarrier> {
  bool _ordersOnly = false;

  @override
  void initState() {
    super.initState();
    widget.routeChanges?.addListener(_onRoute);
  }

  @override
  void didUpdateWidget(covariant AppStatusBarrier old) {
    super.didUpdateWidget(old);
    if (old.routeChanges != widget.routeChanges) {
      old.routeChanges?.removeListener(_onRoute);
      widget.routeChanges?.addListener(_onRoute);
    }
    // The app rebuilds this on a tab change too (the Orders tab is not a separate screen address).
    if (_ordersOnly && !(widget.inOrders?.call() ?? false)) _ordersOnly = false;
  }

  @override
  void dispose() {
    widget.routeChanges?.removeListener(_onRoute);
    super.dispose();
  }

  void _onRoute() {
    if (_ordersOnly && !(widget.inOrders?.call() ?? false) && mounted) {
      setState(() => _ordersOnly = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final info = ref.watch(appUpdateInfoProvider).valueOrNull;
    if (info == null || !info.blocking) return widget.child;
    final canOpenOrders = widget.signedIn && widget.openOrders != null;
    if (_ordersOnly && canOpenOrders) {
      return _OrdersOnly(
          onBack: () => setState(() => _ordersOnly = false),
          child: widget.child);
    }
    return AppStatusScreen(
      info: info,
      onRetry: () => ref.invalidate(appUpdateInfoProvider),
      onOpenStore: () => ref.read(storeUpdateCheckerProvider).openStore(),
      onMyOrders: canOpenOrders
          ? () {
              setState(() => _ordersOnly = true);
              widget.openOrders!();
            }
          : null,
    );
  }
}

/// The app limited to the customer's orders, under a banner that says why.
class _OrdersOnly extends StatelessWidget {
  const _OrdersOnly({required this.child, required this.onBack});
  final Widget child;
  final VoidCallback onBack;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final scheme = Theme.of(context).colorScheme;
    return Column(children: [
      Material(
        key: const Key('app-status-orders-banner'),
        color: scheme.tertiaryContainer,
        child: SafeArea(
          bottom: false,
          child: Padding(
            padding: const EdgeInsetsDirectional.fromSTEB(
                HatlySpacing.md, HatlySpacing.sm, HatlySpacing.sm, HatlySpacing.sm),
            child: Row(children: [
              Expanded(
                child: Text(l10n.appStatusOrdersOnlyBanner,
                    style: TextStyle(color: scheme.onTertiaryContainer)),
              ),
              TextButton(
                key: const Key('app-status-orders-back'),
                onPressed: onBack,
                child: Text(l10n.appStatusBack),
              ),
            ]),
          ),
        ),
      ),
      Expanded(
        child: MediaQuery.removePadding(
            context: context, removeTop: true, child: child),
      ),
    ]);
  }
}

class AppStatusScreen extends StatelessWidget {
  const AppStatusScreen({
    super.key,
    required this.info,
    required this.onRetry,
    this.onOpenStore,
    this.onMyOrders,
  });
  final AppUpdateInfo info;
  final VoidCallback onRetry;

  /// Opens this app's page in the phone's store ("Update now" on the update-required screen).
  final VoidCallback? onOpenStore;

  /// Shown when the customer is signed in: follow and finish the orders already placed (Option A).
  final VoidCallback? onMyOrders;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final custom = info.messageFor(Localizations.localeOf(context));
    final newApp = info.replacementUrl;
    late final String emoji, title, body;
    String? linkLabel;
    String? link;
    VoidCallback? store;
    switch (info.status) {
      case 'MAINTENANCE':
        emoji = '🛠️';
        title = l10n.appStatusMaintenanceTitle;
        body = l10n.appStatusMaintenanceBody;
      case 'UPDATE_REQUIRED':
        emoji = '🚀';
        title = l10n.appStatusUpdateTitle;
        body = l10n.appStatusUpdateBody;
        store = onOpenStore;
        linkLabel = l10n.appUpdateNow;
      default: // MIGRATION_REQUIRED, REVOKED
        if (newApp != null) {
          emoji = '📲';
          title = l10n.appStatusNewAppTitle;
          body = l10n.appStatusNewAppBody;
          link = newApp;
          linkLabel = l10n.appStatusGetNewApp;
        } else {
          emoji = 'ℹ️';
          title = l10n.appStatusUnavailableTitle;
          body = l10n.appStatusUnavailableBody;
        }
    }
    final support = info.supportWhatsapp;
    return Scaffold(
      key: Key('app-status-${info.status}'),
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(HatlySpacing.lg),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(emoji, style: const TextStyle(fontSize: 56)),
                  const SizedBox(height: HatlySpacing.md),
                  Text(title,
                      textAlign: TextAlign.center,
                      style: Theme.of(context).textTheme.headlineSmall),
                  const SizedBox(height: HatlySpacing.sm),
                  Text(custom ?? body,
                      key: const Key('app-status-body'),
                      textAlign: TextAlign.center,
                      style: Theme.of(context).textTheme.bodyLarge),
                  const SizedBox(height: HatlySpacing.lg),
                  if ((link != null || store != null) && linkLabel != null)
                    SizedBox(
                      width: double.infinity,
                      child: FilledButton(
                        key: const Key('app-status-link'),
                        onPressed: store ??
                            () => launchUrl(Uri.parse(link!),
                                mode: LaunchMode.externalApplication),
                        child: Text(linkLabel),
                      ),
                    ),
                  if (onMyOrders != null) ...[
                    const SizedBox(height: HatlySpacing.sm),
                    SizedBox(
                      width: double.infinity,
                      child: OutlinedButton(
                        key: const Key('app-status-my-orders'),
                        onPressed: onMyOrders,
                        child: Text(l10n.appStatusMyOrders),
                      ),
                    ),
                  ],
                  if (support != null)
                    TextButton(
                      key: const Key('app-status-support'),
                      onPressed: () =>
                          launchWhatsAppUri(buildWhatsAppUri(phoneNumber: support)),
                      child: Text(l10n.appStatusContactUs),
                    ),
                  TextButton(
                    key: const Key('app-status-retry'),
                    onPressed: onRetry,
                    child: Text(l10n.appStatusTryAgain),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

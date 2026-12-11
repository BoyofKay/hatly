import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../localization/l10n/app_localizations.dart';
import '../theme/hatly_theme.dart';
import '../utils/whatsapp_helper.dart';
import 'app_update_gate.dart';

/// Owner 2026-12-11 (IOS_RELEASE_TRACK.md §C): when Admin → Settings puts this app channel under maintenance, requires an update,
/// moves it to a replacement app or switches it off, the whole app shows one full screen instead of its normal screens. The state
/// comes from the public status call on opening, and again whenever the server refuses a request with an APP_… code (the server
/// enforces it on its own; this screen only explains it). Any failure to read the status shows the app normally.
class AppStatusBarrier extends ConsumerWidget {
  const AppStatusBarrier({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final info = ref.watch(appUpdateInfoProvider).valueOrNull;
    if (info == null || !info.blocking) return child;
    return AppStatusScreen(
        info: info, onRetry: () => ref.invalidate(appUpdateInfoProvider));
  }
}

class AppStatusScreen extends StatelessWidget {
  const AppStatusScreen({super.key, required this.info, required this.onRetry});
  final AppUpdateInfo info;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final custom = info.messageFor(Localizations.localeOf(context));
    final newApp = info.replacementUrl;
    late final String emoji, title, body;
    String? linkLabel;
    String? link;
    switch (info.status) {
      case 'MAINTENANCE':
        emoji = '🛠️';
        title = l10n.appStatusMaintenanceTitle;
        body = l10n.appStatusMaintenanceBody;
      case 'UPDATE_REQUIRED':
        emoji = '🚀';
        title = l10n.appStatusUpdateTitle;
        body = l10n.appStatusUpdateBody;
        link = info.updateUrl;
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
                  if (link != null && linkLabel != null)
                    SizedBox(
                      width: double.infinity,
                      child: FilledButton(
                        key: const Key('app-status-link'),
                        onPressed: () => launchUrl(Uri.parse(link!),
                            mode: LaunchMode.externalApplication),
                        child: Text(linkLabel),
                      ),
                    ),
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

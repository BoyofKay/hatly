import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:url_launcher/url_launcher.dart';

import '../localization/l10n/app_localizations.dart';
import '../network/providers.dart';
import '../theme/hatly_theme.dart';

/// What the server says about the newest customer app (GET /app-updates/customer).
class AppUpdateInfo {
  const AppUpdateInfo({required this.latestBuild, required this.updateUrl});
  final int? latestBuild;
  final String updateUrl;

  static const playUrl =
      'https://play.google.com/store/apps/details?id=dev.hatly.customer';

  factory AppUpdateInfo.fromJson(Map<String, dynamic>? json) {
    final build = json?['latestBuild'];
    final url = json?['updateUrl'];
    return AppUpdateInfo(
      latestBuild: build is int && build > 0 ? build : null,
      updateUrl:
          url is String && url.startsWith('https://') ? url : playUrl,
    );
  }
}

/// Reads the server's update info; replaceable in tests.
final appUpdateInfoProvider = FutureProvider<AppUpdateInfo>((ref) async {
  return ref.read(apiClientProvider).request(
      (dio) => dio.get('/app-updates/customer'),
      (d) => AppUpdateInfo.fromJson((d as Map?)?['data'] as Map<String, dynamic>?));
});

/// This app's own build number (the number after "+"); replaceable in tests.
final installedBuildProvider = FutureProvider<int>((ref) async {
  final info = await PackageInfo.fromPlatform();
  return int.tryParse(info.buildNumber) ?? 0;
});

/// Owner decision 2026-12-06: when a newer customer app exists, opening the app shows "Update now / Remind me later".
/// "Remind me later" hides it for [snooze] for that version; a newer version asks again at once. Never blocks the app, and
/// any failure (offline, old server) shows nothing.
class AppUpdateGate extends ConsumerStatefulWidget {
  const AppUpdateGate({super.key});

  static const snoozeKey = 'hatly_update_snoozed';
  static const snooze = Duration(hours: 24);

  @visibleForTesting
  static void resetForTest() => _AppUpdateGateState._checkedThisRun = false;

  @override
  ConsumerState<AppUpdateGate> createState() => _AppUpdateGateState();
}

class _AppUpdateGateState extends ConsumerState<AppUpdateGate> {
  static bool _checkedThisRun = false;

  @override
  void initState() {
    super.initState();
    if (_checkedThisRun) return;
    _checkedThisRun = true;
    WidgetsBinding.instance.addPostFrameCallback((_) => _check());
  }

  Future<void> _check() async {
    try {
      final info = await ref.read(appUpdateInfoProvider.future);
      final latest = info.latestBuild;
      if (latest == null) return;
      final installed = await ref.read(installedBuildProvider.future);
      if (installed >= latest || !mounted) return;
      final prefs = await SharedPreferences.getInstance();
      // Stored as "<build>@<epoch ms>": the snooze only applies to the version it was given for.
      final saved = (prefs.getString(AppUpdateGate.snoozeKey) ?? '').split('@');
      if (saved.length == 2 && saved[0] == '$latest') {
        final at = DateTime.fromMillisecondsSinceEpoch(int.tryParse(saved[1]) ?? 0);
        if (DateTime.now().difference(at) < AppUpdateGate.snooze) return;
      }
      if (!mounted) return;
      final update = await showDialog<bool>(
          context: context,
          barrierDismissible: false,
          builder: (_) => const AppUpdateDialog());
      if (update == true) {
        await launchUrl(Uri.parse(info.updateUrl),
            mode: LaunchMode.externalApplication);
      } else {
        await prefs.setString(AppUpdateGate.snoozeKey,
            '$latest@${DateTime.now().millisecondsSinceEpoch}');
      }
    } catch (_) {
      // An update reminder is a nicety: never an error on Home.
    }
  }

  @override
  Widget build(BuildContext context) => const SizedBox.shrink();
}

class AppUpdateDialog extends StatelessWidget {
  const AppUpdateDialog({super.key});

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return AlertDialog(
      key: const Key('app-update-dialog'),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
      title: Column(children: [
        const Text('🚀', style: TextStyle(fontSize: 40)),
        const SizedBox(height: HatlySpacing.sm),
        Text(l10n.appUpdateTitle, textAlign: TextAlign.center),
      ]),
      content: Text(l10n.appUpdateBody, textAlign: TextAlign.center),
      actionsAlignment: MainAxisAlignment.center,
      actions: [
        TextButton(
          key: const Key('app-update-later'),
          onPressed: () => Navigator.of(context).pop(false),
          child: Text(l10n.appUpdateLater),
        ),
        FilledButton(
          key: const Key('app-update-now'),
          onPressed: () => Navigator.of(context).pop(true),
          child: Text(l10n.appUpdateNow),
        ),
      ],
    );
  }
}

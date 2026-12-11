import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:url_launcher/url_launcher.dart';

import '../localization/l10n/app_localizations.dart';
import '../network/providers.dart';
import '../theme/hatly_theme.dart';
import 'app_identity.dart';

/// What the server says about this customer app channel (GET /app-updates/customer?platform=&build=).
/// Owner 2026-12-06: newest build + update link. Owner 2026-12-11: the channel's state — ACTIVE, MAINTENANCE, UPDATE_REQUIRED,
/// MIGRATION_RECOMMENDED, MIGRATION_REQUIRED or REVOKED — with the replacement app link, an optional message and the support number.
class AppUpdateInfo {
  const AppUpdateInfo({
    required this.latestBuild,
    required this.updateUrl,
    this.status = 'ACTIVE',
    this.replacementUrl,
    this.messageEn,
    this.messageAr,
    this.supportWhatsapp,
  });
  final int? latestBuild;

  /// Null on iPhone until an App Store link is configured (then there is no update prompt).
  final String? updateUrl;
  final String status;
  final String? replacementUrl;
  final String? messageEn;
  final String? messageAr;
  final String? supportWhatsapp;

  static const playUrl =
      'https://play.google.com/store/apps/details?id=dev.hatly.customer';

  static const blockingStatuses = {
    'MAINTENANCE',
    'UPDATE_REQUIRED',
    'MIGRATION_REQUIRED',
    'REVOKED',
  };

  /// The app must show the full-screen notice instead of its screens.
  bool get blocking => blockingStatuses.contains(status);

  static String? _https(Object? v) =>
      v is String && v.startsWith('https://') ? v : null;

  factory AppUpdateInfo.fromJson(Map<String, dynamic>? json,
      {String platform = 'android'}) {
    final build = json?['latestBuild'];
    final status = json?['status'];
    final message = json?['message'];
    final support = json?['supportWhatsapp'];
    return AppUpdateInfo(
      latestBuild: build is int && build > 0 ? build : null,
      updateUrl: _https(json?['updateUrl']) ??
          (platform == 'ios' ? null : playUrl),
      status: status is String && status.isNotEmpty ? status : 'ACTIVE',
      replacementUrl: _https(json?['replacementUrl']),
      messageEn: message is Map && message['en'] is String
          ? message['en'] as String
          : null,
      messageAr: message is Map && message['ar'] is String
          ? message['ar'] as String
          : null,
      supportWhatsapp: support is String && support.trim().isNotEmpty
          ? support.trim()
          : null,
    );
  }

  /// The server's own message in the app's language, when both languages were filled in.
  String? messageFor(Locale locale) =>
      messageEn == null || messageAr == null
          ? null
          : (locale.languageCode == 'ar' ? messageAr : messageEn);
}

/// Reads the server's update info; replaceable in tests.
final FutureProvider<AppUpdateInfo> appUpdateInfoProvider =
    FutureProvider<AppUpdateInfo>((ref) async {
  final platform = AppIdentity.platform;
  final build = await AppIdentity.build();
  return ref.read(apiClientProvider).request(
      (dio) => dio.get('/app-updates/customer', queryParameters: {
            'platform': platform,
            if (build != null) 'build': '$build',
          }),
      (d) => AppUpdateInfo.fromJson(
          (d as Map?)?['data'] as Map<String, dynamic>?,
          platform: platform));
});

/// This app's own build number (the number after "+"); replaceable in tests.
final installedBuildProvider = FutureProvider<int>((ref) async {
  return await AppIdentity.build() ?? 0;
});

/// Owner decision 2026-12-06: when a newer customer app exists, opening the app shows "Update now / Remind me later".
/// "Remind me later" hides it for [snooze] for that version; a newer version asks again at once. Never blocks the app, and
/// any failure (offline, old server) shows nothing.
class AppUpdateGate extends ConsumerStatefulWidget {
  const AppUpdateGate({super.key});

  static const snoozeKey = 'hatly_update_snoozed';
  static const migrationSnoozeKey = 'hatly_new_app_snoozed';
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
      // Blocking states are shown full screen by AppStatusBarrier (app_status_screen.dart).
      if (info.blocking) return;
      if (info.status == 'MIGRATION_RECOMMENDED' && info.replacementUrl != null) {
        await _offerNewApp(info);
        return;
      }
      final latest = info.latestBuild;
      final url = info.updateUrl;
      if (latest == null || url == null) return;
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
        await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
      } else {
        await prefs.setString(AppUpdateGate.snoozeKey,
            '$latest@${DateTime.now().millisecondsSinceEpoch}');
      }
    } catch (_) {
      // An update reminder is a nicety: never an error on Home.
    }
  }

  /// Owner 2026-12-11: "Hatly has a new app" — the customer may postpone (asked again after [AppUpdateGate.snooze]).
  Future<void> _offerNewApp(AppUpdateInfo info) async {
    final prefs = await SharedPreferences.getInstance();
    final at = DateTime.fromMillisecondsSinceEpoch(
        prefs.getInt(AppUpdateGate.migrationSnoozeKey) ?? 0);
    if (DateTime.now().difference(at) < AppUpdateGate.snooze || !mounted) {
      return;
    }
    final go = await showDialog<bool>(
        context: context,
        barrierDismissible: false,
        builder: (_) => NewAppDialog(info: info));
    if (go == true) {
      await launchUrl(Uri.parse(info.replacementUrl!),
          mode: LaunchMode.externalApplication);
    } else {
      await prefs.setInt(AppUpdateGate.migrationSnoozeKey,
          DateTime.now().millisecondsSinceEpoch);
    }
  }

  @override
  Widget build(BuildContext context) => const SizedBox.shrink();
}

class NewAppDialog extends StatelessWidget {
  const NewAppDialog({super.key, required this.info});
  final AppUpdateInfo info;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final custom = info.messageFor(Localizations.localeOf(context));
    return AlertDialog(
      key: const Key('app-new-app-dialog'),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
      title: Column(children: [
        const Text('📲', style: TextStyle(fontSize: 40)),
        const SizedBox(height: HatlySpacing.sm),
        Text(l10n.appStatusNewAppTitle, textAlign: TextAlign.center),
      ]),
      content: Text(
          '${custom ?? l10n.appStatusNewAppBody}\n\n${l10n.appStatusNewAppLater}',
          textAlign: TextAlign.center),
      actionsAlignment: MainAxisAlignment.center,
      actions: [
        TextButton(
          key: const Key('app-new-app-later'),
          onPressed: () => Navigator.of(context).pop(false),
          child: Text(l10n.appUpdateLater),
        ),
        FilledButton(
          key: const Key('app-new-app-get'),
          onPressed: () => Navigator.of(context).pop(true),
          child: Text(l10n.appStatusGetNewApp),
        ),
      ],
    );
  }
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

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:package_info_plus/package_info_plus.dart';
import '../localization/l10n/app_localizations.dart';
import '../theme/hatly_theme.dart';

/// "1.6.0 (43)" of the installed app — read from the app itself, so every release build shows its own version with nothing
/// to edit by hand (the number comes from `version:` in pubspec.yaml). The QA app adds "· QA". Null when it cannot be read.
final appVersionTextProvider = FutureProvider<String?>((ref) async {
  try {
    final info = await PackageInfo.fromPlatform();
    final qa = info.packageName.endsWith('.qa') ? ' · QA' : '';
    return '${info.version} (${info.buildNumber})$qa';
  } catch (_) {
    return null;
  }
});

/// Small grey version line (owner request 2026-12-08): profile (after Logout) and sign-in (below Continue).
class AppVersionLabel extends ConsumerWidget {
  const AppVersionLabel({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final version = ref.watch(appVersionTextProvider).valueOrNull;
    if (version == null) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(top: HatlySpacing.sm),
      child: Text(
        // The number stays one left-to-right piece inside Arabic text.
        AppLocalizations.of(context).appVersionLabel('\u2066$version\u2069'),
        key: const Key('app-version'),
        textAlign: TextAlign.center,
        style: context.type.caption
            .copyWith(fontSize: 11, color: context.palette.textMuted),
      ),
    );
  }
}

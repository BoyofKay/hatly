import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:package_info_plus/package_info_plus.dart';
import '../core/localization/bilingual.dart';

/// "1.3.0 (32)" of the installed app — read from the app itself, so every release build shows its own version with nothing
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

/// Small grey version line (owner request 2026-12-08): profile (after the Sign out card) and the bottom of the login screen.
class AppVersionLabel extends ConsumerWidget {
  const AppVersionLabel({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final version = ref.watch(appVersionTextProvider).valueOrNull;
    if (version == null) return const SizedBox.shrink();
    // The number stays one left-to-right piece inside Arabic text.
    final v = '\u2066$version\u2069';
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Text(
        context.t('Version $v', 'الإصدار $v'),
        key: const Key('app-version'),
        textAlign: TextAlign.center,
        style: Theme.of(context).textTheme.bodySmall?.copyWith(
            fontSize: 11, color: Theme.of(context).colorScheme.outline),
      ),
    );
  }
}

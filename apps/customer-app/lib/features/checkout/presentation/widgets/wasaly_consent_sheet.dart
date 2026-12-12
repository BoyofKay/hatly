import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:package_info_plus/package_info_plus.dart';
import '../../../../core/localization/l10n/app_localizations.dart';
import '../../../../core/theme/hatly_theme.dart';
import '../../../orders/data/orders_providers.dart';
import '../../../cart/domain/cart.dart';
import '../../domain/wasaly_consent.dart';

/// True when the cart has a Wasaly request with something in it (the conditions apply to it).
bool cartHasWasaly(Cart cart) =>
    cart.groups.any((g) => g.isDeliveryOnly && g.items.isNotEmpty);

/// F-17 (owner 2026-12-10): before a Wasaly ("وصّلي لمكان") request is placed, the customer reads the conditions — fetched fresh
/// from the server every time — and ticks ONE box, "I accept the terms and conditions" (owner 2026-12-12; it accepts every group
/// shown). "I agree" is enabled only when it is ticked. The text is set a little smaller than the app's usual sizes so it fits on one
/// screen where possible; the pull-up sheet itself behaves as before. Returns the
/// acceptance (with app version, platform and language for the record) or null when the customer closes the sheet.
Future<WasalyConsentAcceptance?> showWasalyConsentSheet(BuildContext context) {
  return showModalBottomSheet<WasalyConsentAcceptance>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    builder: (_) => const WasalyConsentSheet(),
  );
}

class WasalyConsentSheet extends ConsumerStatefulWidget {
  const WasalyConsentSheet({super.key});

  @override
  ConsumerState<WasalyConsentSheet> createState() => _WasalyConsentSheetState();
}

class _WasalyConsentSheetState extends ConsumerState<WasalyConsentSheet> {
  late Future<WasalyConsentText> _text;
  bool _accepted = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  void _load() {
    _accepted = false;
    _text = ref.read(ordersApiProvider).getWasalyConsent();
  }

  Future<void> _accept(WasalyConsentText text) async {
    final locale = Localizations.localeOf(context).languageCode;
    String? appVersion;
    try {
      final info = await PackageInfo.fromPlatform();
      appVersion = '${info.version}+${info.buildNumber}';
    } catch (_) {
      appVersion = null; // the record still has the time, the text and the customer; the version is a detail
    }
    if (!mounted) return;
    Navigator.of(context).pop(WasalyConsentAcceptance(
      version: text.version,
      acceptedGroups: text.groups.map((g) => g.code).toList(),
      appVersion: appVersion,
      platform: kIsWeb ? 'web' : defaultTargetPlatform.name.toLowerCase(),
      locale: locale,
    ));
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    return FutureBuilder<WasalyConsentText>(
      future: _text,
      builder: (context, snap) {
        if (snap.connectionState != ConnectionState.done) {
          return const SizedBox(
              height: 240, child: Center(child: CircularProgressIndicator()));
        }
        final text = snap.data;
        if (text == null) {
          return Padding(
            padding: const EdgeInsets.all(HatlySpacing.lg),
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              Text(l10n.wasalyConsentLoadError,
                  key: const Key('wasaly-consent-load-error'),
                  textAlign: TextAlign.center,
                  style: context.type.body),
              const SizedBox(height: HatlySpacing.md),
              OutlinedButton(
                onPressed: () => setState(_load),
                child: Text(l10n.retry),
              ),
            ]),
          );
        }
        // Same styles as before (title / body / bold heading / small text), about 10% smaller so the conditions fit one screen.
        TextStyle smaller(TextStyle t) => t.copyWith(fontSize: (t.fontSize ?? 14) * 0.9);
        return DraggableScrollableSheet(
          expand: false,
          initialChildSize: 0.9,
          minChildSize: 0.5,
          maxChildSize: 0.95,
          builder: (context, scroll) => Column(children: [
            Expanded(
              child: ListView(
                controller: scroll,
                padding: const EdgeInsets.all(HatlySpacing.md),
                children: [
                  Text(l10n.wasalyConsentTitle,
                      key: const Key('wasaly-consent-title'),
                      style: smaller(context.type.title)),
                  const SizedBox(height: HatlySpacing.xs),
                  Text(text.intro(arabic), style: smaller(context.type.body)),
                  for (final g in text.groups) ...[
                    const SizedBox(height: HatlySpacing.sm),
                    Text(g.title(arabic),
                        key: Key('wasaly-consent-${g.code}'),
                        style: smaller(context.type.body).copyWith(fontWeight: FontWeight.w600)),
                    const SizedBox(height: 2),
                    Text(g.text(arabic), style: smaller(context.type.small)),
                  ],
                ],
              ),
            ),
            CheckboxListTile(
              key: const Key('wasaly-consent-all'),
              value: _accepted,
              onChanged: (v) => setState(() => _accepted = v == true),
              controlAffinity: ListTileControlAffinity.leading,
              dense: true,
              contentPadding: const EdgeInsets.symmetric(horizontal: HatlySpacing.sm),
              title: Text(l10n.wasalyConsentAcceptAll,
                  style: context.type.body.copyWith(fontWeight: FontWeight.w600)),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(HatlySpacing.md, 0, HatlySpacing.md, HatlySpacing.md),
              child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                if (!_accepted)
                  Padding(
                    padding: const EdgeInsets.only(bottom: HatlySpacing.sm),
                    child: Text(l10n.wasalyConsentTickAll,
                        textAlign: TextAlign.center,
                        style: context.type.small.copyWith(color: context.palette.textMuted)),
                  ),
                ElevatedButton(
                  key: const Key('wasaly-consent-accept'),
                  onPressed: _accepted ? () => _accept(text) : null,
                  child: Text(l10n.wasalyConsentAccept),
                ),
              ]),
            ),
          ]),
        );
      },
    );
  }
}

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../../core/localization/l10n/app_localizations.dart';
import '../../../core/theme/hatly_theme.dart';
import '../../../core/utils/money_formatter.dart';
import '../../../shared_widgets/ltr_text.dart';
import '../../auth/presentation/session_controller.dart';
import '../data/promotions_api.dart';
import '../domain/deal.dart';
import 'deals_section.dart';

/// Owner decision 2026-12-05: a newly joined customer sees a festive welcome card on Home after signing in, with the "new customers
/// only" deals they qualify for and the welcome vouchers they hold. Shown once per deal on this device; nothing at all when the server
/// has nothing to offer, and any failure (offline, old server) simply shows nothing.
class WelcomeOfferGate extends ConsumerStatefulWidget {
  const WelcomeOfferGate({super.key});

  static const seenKey = 'hatly_welcome_card_seen';

  @override
  ConsumerState<WelcomeOfferGate> createState() => _WelcomeOfferGateState();
}

class _WelcomeOfferGateState extends ConsumerState<WelcomeOfferGate> {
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
      // Guests browse Home without an account: nothing to welcome yet (and no customer request).
      if (ref.read(sessionControllerProvider).status !=
          SessionStatus.authenticated) {
        _checkedThisRun = false;
        return;
      }
      final offers = await ref.read(promotionsApiProvider).welcomeOffers();
      if (offers.isEmpty || !mounted) return;
      final prefs = await SharedPreferences.getInstance();
      final seen = prefs.getStringList(WelcomeOfferGate.seenKey) ?? const [];
      final fresh = offers.where((d) => !seen.contains(d.promotionId)).toList();
      if (fresh.isEmpty || !mounted) return;
      await prefs.setStringList(WelcomeOfferGate.seenKey,
          {...seen, ...offers.map((d) => d.promotionId)}.toList());
      if (!mounted) return;
      await showDialog<void>(
          context: context, builder: (_) => WelcomeOfferCard(offers: offers));
    } catch (_) {
      // A welcome card is a nicety: never an error on Home.
    }
  }

  @override
  Widget build(BuildContext context) => const SizedBox.shrink();
}

/// The festive card itself.
class WelcomeOfferCard extends StatelessWidget {
  const WelcomeOfferCard({super.key, required this.offers});
  final List<Deal> offers;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final hasVoucher = offers.any((d) => d.isVoucher);
    return Dialog(
      key: const Key('welcome-offer-card'),
      clipBehavior: Clip.antiAlias,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Container(
              padding: const EdgeInsets.fromLTRB(HatlySpacing.lg,
                  HatlySpacing.lg, HatlySpacing.lg, HatlySpacing.md),
              decoration: const BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                  colors: [Color(0xFFFF8A00), Color(0xFFE8452C)],
                ),
              ),
              child: Column(children: [
                const Text('🎉🎁✨',
                    style: TextStyle(fontSize: 40),
                    textAlign: TextAlign.center),
                const SizedBox(height: HatlySpacing.sm),
                Text(l10n.welcomeCardTitle,
                    textAlign: TextAlign.center,
                    style: context.type.title.copyWith(
                        color: Colors.white,
                        fontSize: 22,
                        fontWeight: FontWeight.w800)),
                const SizedBox(height: HatlySpacing.xs),
                Text(l10n.welcomeCardSubtitle,
                    textAlign: TextAlign.center,
                    style: context.type.body.copyWith(color: Colors.white)),
              ]),
            ),
            Padding(
              padding: const EdgeInsets.all(HatlySpacing.md),
              child: Column(children: [
                for (final d in offers)
                  Container(
                    key: Key('welcome-offer-${d.promotionId}'),
                    margin: const EdgeInsets.only(bottom: HatlySpacing.sm),
                    padding: const EdgeInsets.all(HatlySpacing.sm),
                    decoration: BoxDecoration(
                      color: p.success.withValues(alpha: 0.08),
                      borderRadius: BorderRadius.circular(14),
                      border:
                          Border.all(color: p.success.withValues(alpha: 0.35)),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                            d.isCredit
                                ? l10n.welcomeCardCredit(
                                    formatMinorUnits(d.discountValue, context))
                                : dealValueText(context, l10n, d),
                            style: context.type.title.copyWith(
                                color: p.success, fontWeight: FontWeight.w800)),
                        Text(d.displayName(arabic), style: context.type.body),
                        const SizedBox(height: 2),
                        if (d.isVoucher)
                          Text(l10n.welcomeCardInVouchers,
                              style: context.type.caption)
                        else if (d.code != null && d.code!.isNotEmpty)
                          Wrap(spacing: 4, children: [
                            Text(l10n.welcomeCardUseCode,
                                style: context.type.caption),
                            LtrText(d.code!,
                                style: context.type.caption.copyWith(
                                    fontWeight: FontWeight.w800,
                                    color: p.textPrimary)),
                          ])
                        else
                          Text(l10n.welcomeCardAutomatic,
                              style: context.type.caption),
                      ],
                    ),
                  ),
                const SizedBox(height: HatlySpacing.xs),
                ElevatedButton(
                  key: const Key('welcome-offer-start'),
                  onPressed: () => Navigator.of(context).pop(),
                  child: Text(l10n.welcomeCardStart),
                ),
                if (hasVoucher)
                  TextButton(
                    key: const Key('welcome-offer-vouchers'),
                    onPressed: () {
                      Navigator.of(context).pop();
                      GoRouter.maybeOf(context)?.push('/profile/vouchers');
                    },
                    child: Text(l10n.vouchersTitle),
                  ),
              ]),
            ),
          ],
        ),
      ),
    );
  }
}

import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../../core/localization/l10n/app_localizations.dart';
import '../../../core/theme/hatly_theme.dart';
import '../../../core/utils/money_formatter.dart';
import '../../../shared_widgets/hatly_surface.dart';
import '../../../shared_widgets/ltr_text.dart';
import '../domain/deal.dart';

/// What a deal gives, in words: "Free delivery", "50% off delivery", "30 EGP off", "10% off · up to 50 EGP".
String dealValueText(BuildContext context, AppLocalizations l10n, Deal d) {
  String money(int v) => formatMinorUnits(v, context);
  String text;
  if (d.isDelivery) {
    if (d.discountType == 'PERCENTAGE') {
      text = d.discountValue >= 100
          ? l10n.dealFreeDelivery
          : l10n.dealPercentOffDelivery('${d.discountValue}');
    } else if (d.discountType == 'FIXED_FEE') {
      text = d.discountValue <= 0
          ? l10n.dealFreeDelivery
          : l10n.dealDeliveryFor(money(d.discountValue));
    } else {
      text = l10n.dealAmountOffDelivery(money(d.discountValue));
    }
  } else {
    text = d.discountType == 'PERCENTAGE'
        ? l10n.dealPercentOff('${d.discountValue}')
        : l10n.dealAmountOff(money(d.discountValue));
  }
  if (d.maxDiscountMinor != null && d.discountType == 'PERCENTAGE') {
    text = '$text · ${l10n.dealUpTo(money(d.maxDiscountMinor!))}';
  }
  return text;
}

/// The conditions, short: minimum order, first N orders, new customers, end date.
String dealConditionsText(BuildContext context, AppLocalizations l10n, Deal d) {
  final locale = Localizations.localeOf(context).toLanguageTag();
  return [
    if (d.minSubtotalMinor != null && d.minSubtotalMinor! > 0)
      l10n.dealMinSpend(formatMinorUnits(d.minSubtotalMinor!, context)),
    if (d.maxOrderSharePercent != null)
      l10n.dealMaxShare('${d.maxOrderSharePercent}'),
    if (d.maxDeliveredOrders != null)
      l10n.dealFirstOrders(d.maxDeliveredOrders!),
    if (d.newCustomersOnly) l10n.dealNewCustomers,
    if (d.endsAt != null)
      l10n.dealUntil(DateFormat.MMMd(locale).format(d.endsAt!)),
  ].join(' · ');
}

/// "Deals for you" at checkout (owner decisions 2026-12-04): applied deals with a tick, the customer's vouchers with "Use", deals that
/// need a bigger order with a progress bar ("Add X more to get it"), and fixable blockers (verification, app update) with the reason.
class DealsSection extends StatelessWidget {
  const DealsSection(
      {super.key,
      required this.deals,
      required this.onUse,
      required this.lockedReason,
      this.busy = false});

  final List<Deal> deals;
  final void Function(String code) onUse;

  /// The localized message for a LOCKED deal's reason code.
  final String Function(String reason) lockedReason;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    if (deals.isEmpty) return const SizedBox.shrink();
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    return HatlySurface(
      key: const Key('checkout-deals'),
      padding: const EdgeInsets.all(HatlySpacing.md),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(children: [
            Icon(Icons.local_offer_outlined, color: p.accent, size: 20),
            const SizedBox(width: HatlySpacing.sm),
            Text(l10n.dealsTitle,
                style: context.type.body.copyWith(fontWeight: FontWeight.w700)),
          ]),
          const SizedBox(height: HatlySpacing.sm),
          for (final d in deals) ...[
            _DealRow(
                deal: d,
                arabic: arabic,
                onUse: busy ? null : onUse,
                lockedReason: lockedReason),
            if (d != deals.last)
              Divider(height: HatlySpacing.md, color: p.border),
          ],
        ],
      ),
    );
  }
}

class _DealRow extends StatelessWidget {
  const _DealRow(
      {required this.deal,
      required this.arabic,
      required this.onUse,
      required this.lockedReason});
  final Deal deal;
  final bool arabic;
  final void Function(String code)? onUse;
  final String Function(String reason) lockedReason;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    final d = deal;
    final muted = d.isLocked || d.needsMore;
    final conditions = dealConditionsText(context, l10n, d);
    return Row(
      key: Key('deal-${d.promotionId}-${d.code ?? ''}'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 2),
          child: Icon(
            d.isApplied
                ? Icons.check_circle
                : (d.isDelivery
                    ? Icons.delivery_dining_outlined
                    : Icons.sell_outlined),
            size: 20,
            color: d.isApplied ? p.success : (muted ? p.textMuted : p.accent),
          ),
        ),
        const SizedBox(width: HatlySpacing.sm),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(d.displayName(arabic),
                  style: context.type.body.copyWith(
                      fontWeight: FontWeight.w600,
                      color: muted ? p.textMuted : p.textPrimary)),
              Text(dealValueText(context, l10n, d),
                  style: context.type.small.copyWith(
                      color: muted ? p.textMuted : p.accent,
                      fontWeight: FontWeight.w600)),
              if (conditions.isNotEmpty)
                Text(conditions, style: context.type.caption),
              if (d.isVoucher && d.code != null)
                LtrText(d.code!,
                    style: context.type.caption
                        .copyWith(fontWeight: FontWeight.w700)),
              if (d.needsMore && d.shortByMinor != null) ...[
                const SizedBox(height: 4),
                Text(
                    l10n.dealAddMore(
                        formatMinorUnits(d.shortByMinor!, context)),
                    key: Key('deal-add-more-${d.promotionId}'),
                    style: context.type.small.copyWith(
                        color: p.warning, fontWeight: FontWeight.w600)),
                if (d.progress != null) ...[
                  const SizedBox(height: 4),
                  ClipRRect(
                    borderRadius: BorderRadius.circular(4),
                    child: LinearProgressIndicator(
                        value: d.progress,
                        minHeight: 6,
                        backgroundColor: p.border,
                        color: p.accent),
                  ),
                ],
              ],
              if (d.isLocked && d.reason != null)
                Text(lockedReason(d.reason!),
                    style: context.type.caption.copyWith(color: p.warning)),
            ],
          ),
        ),
        if (d.isApplied)
          Text(
            d.discountMinor != null
                ? '\u2066-${formatMinorUnits(d.discountMinor!, context)}\u2069' // the minus stays on the amount in Arabic
                : l10n.dealApplied,
            style: context.type.small
                .copyWith(color: p.success, fontWeight: FontWeight.w800),
          )
        else if (d.isAvailable && d.code != null && onUse != null)
          OutlinedButton(
              key: Key('deal-use-${d.code}'),
              // The theme's buttons are full-width; this one sits at the end of a row.
              style: OutlinedButton.styleFrom(minimumSize: const Size(64, 36)),
              onPressed: () => onUse!(d.code!),
              child: Text(l10n.dealUse)),
      ],
    );
  }
}

/// The basket's nudge: the closest deal that needs a bigger order — "Add 35 EGP more to get: Free delivery" with a progress bar.
class CartDealNudge extends StatelessWidget {
  const CartDealNudge({super.key, required this.deals});
  final List<Deal> deals;

  @override
  Widget build(BuildContext context) {
    final candidates = deals
        .where((d) => d.needsMore && d.shortByMinor != null)
        .toList()
      ..sort((a, b) => a.shortByMinor!.compareTo(b.shortByMinor!));
    if (candidates.isEmpty) return const SizedBox.shrink();
    final d = candidates.first;
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    return HatlySurface(
      key: const Key('cart-deal-nudge'),
      padding: const EdgeInsets.all(HatlySpacing.md),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(children: [
            Icon(
                d.isDelivery
                    ? Icons.delivery_dining_outlined
                    : Icons.sell_outlined,
                color: p.accent,
                size: 20),
            const SizedBox(width: HatlySpacing.sm),
            Expanded(
              child: Text(
                l10n.cartDealNudge(
                    formatMinorUnits(d.shortByMinor!, context),
                    (arabic && (d.nameAr ?? '').isEmpty)
                        ? dealValueText(context, l10n, d)
                        : '${d.displayName(arabic)} — ${dealValueText(context, l10n, d)}'),
                style: context.type.small.copyWith(fontWeight: FontWeight.w600),
              ),
            ),
          ]),
          if (d.progress != null) ...[
            const SizedBox(height: HatlySpacing.sm),
            ClipRRect(
              borderRadius: BorderRadius.circular(4),
              child: LinearProgressIndicator(
                  value: d.progress,
                  minHeight: 6,
                  backgroundColor: p.border,
                  color: p.accent),
            ),
          ],
        ],
      ),
    );
  }
}

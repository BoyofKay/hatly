import 'package:flutter/material.dart';
import '../../../../core/localization/l10n/app_localizations.dart';
import '../../../../core/theme/hatly_theme.dart';
import '../../../../core/utils/money_formatter.dart';
import '../../../../shared_widgets/hatly_key_value_row.dart';
import '../../../../shared_widgets/hatly_surface.dart';
import '../../../../shared_widgets/ltr_text.dart';
import '../../../cart/domain/cart.dart';
import '../../../orders/presentation/order_eta_text.dart';
import '../../domain/checkout_quote.dart';

/// What is being bought, grouped by vendor, from the cart the server already holds. Read-only: no price is computed here —
/// a line shows the cart's own line total, or the honest "pending" text when the price is not known yet.
class CheckoutItemsSummary extends StatelessWidget {
  const CheckoutItemsSummary({super.key, required this.cart, this.eta});

  final Cart cart;

  /// Owner 2026-12-24: the expected delivery (or pickup) time, next to the "Order summary" title; "Time unknown" when there is none.
  final QuoteEta? eta;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    if (cart.groups.isEmpty) return const SizedBox.shrink();
    final e = eta;
    final etaText = e == null
        ? null
        : (e.available && e.rangeMinMinutes != null)
            ? quoteEtaLabel(context, e)
            : l10n.checkoutEtaUnknown;
    return HatlySection(
      title: l10n.checkoutOrderSummary,
      trailing: etaText == null
          ? null
          : ConstrainedBox(
              // fits next to the title at any text size (long Arabic ranges are cut, never overflow)
              constraints: BoxConstraints(
                  maxWidth: MediaQuery.sizeOf(context).width * 0.5),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.schedule,
                      size: 16, color: context.palette.textMuted),
                  const SizedBox(width: 4),
                  Flexible(
                    child: Text(etaText,
                        key: const Key('checkout-eta'),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: context.type.small
                            .copyWith(fontWeight: FontWeight.w600)),
                  ),
                ],
              ),
            ),
      child: Column(
        children: [
          for (final group in cart.groups)
            Padding(
              padding: const EdgeInsets.only(bottom: HatlySpacing.sm),
              child: HatlySurface(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(group.vendorName ?? group.adHocPlaceName ?? l10n.cart,
                        style: context.type.title),
                    const SizedBox(height: HatlySpacing.xs),
                    for (final item in group.items)
                      _ItemRow(
                          item: item,
                          isAdHocService: group.isAdHocService,
                          isDeliveryOnly: group.isDeliveryOnly),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _ItemRow extends StatelessWidget {
  const _ItemRow(
      {required this.item,
      required this.isAdHocService,
      this.isDeliveryOnly = false});

  final CartItem item;
  final bool isAdHocService;
  final bool isDeliveryOnly;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    final isCustomRequest = item.isAdHoc && !isAdHocService;
    final name = item.productName ?? item.freeTextDescription ?? '';
    final quantity = item.isWeighted
        ? '${l10n.orderRequestedWeightLabel}: ${((item.requestedWeightGrams ?? 0) / 1000).toStringAsFixed(2)} kg'
        : 'x${item.quantity}';

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: HatlySpacing.xs),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(name, style: context.type.body),
                if (isCustomRequest)
                  Text(l10n.cartCustomRequestBadge, style: context.type.caption)
                else
                  LtrText(quantity, style: context.type.caption),
              ],
            ),
          ),
          if (isDeliveryOnly)
            // Wasally: there is no item price — the delivery fee is the whole charge (shown below in the totals).
            Flexible(
              child: Text(l10n.hatlyServiceDeliveryOnly,
                  key: const Key('checkout-item-delivery-only'),
                  textAlign: TextAlign.end,
                  style: context.type.caption),
            )
          else if (item.lineTotalMinor != null &&
              item.hasOfferPreview &&
              (item.payableLineTotalMinor ?? item.lineTotalMinor!) <
                  item.lineTotalMinor!)
            // Same as the cart: the offer price, with the old price crossed out next to it.
            Wrap(
              crossAxisAlignment: WrapCrossAlignment.center,
              spacing: HatlySpacing.xs,
              children: [
                LtrText(formatMinorUnits(item.lineTotalMinor!, context),
                    key: Key('checkout-item-was-${item.id}'),
                    style: context.type.caption
                        .copyWith(decoration: TextDecoration.lineThrough)),
                LtrText(
                    formatMinorUnits(
                        item.payableLineTotalMinor ?? item.lineTotalMinor!,
                        context),
                    style: context.type.small.copyWith(
                        color: p.success, fontWeight: FontWeight.w700)),
              ],
            )
          else if (item.lineTotalMinor != null)
            LtrText(formatMinorUnits(item.lineTotalMinor!, context),
                style: context.type.small.copyWith(color: p.textPrimary))
          else if (isCustomRequest)
            Text(l10n.cartCustomRequestPricePending,
                style: context.type.caption)
          else if (isAdHocService)
            // A Hatly Service request: an explicit pending price (never a 0), confirmed while the order is prepared.
            Flexible(
              child: Text(l10n.hatlyServicePricePending,
                  key: const Key('checkout-item-price-pending'),
                  textAlign: TextAlign.end,
                  style: context.type.caption),
            ),
        ],
      ),
    );
  }
}

/// The server's totals: subtotal, discount, delivery fee, wallet, total and what is still due.
class CheckoutTotals extends StatelessWidget {
  const CheckoutTotals(
      {super.key,
      required this.quote,
      this.deliveryOnly = false,
      this.smsVerify = false});

  final CheckoutQuote quote;

  /// PD-034 (V3): see CheckoutCouponSection.smsVerify.
  final bool smsVerify;

  /// Wasally: no merchandise, so no subtotal line — just the delivery fee and the total.
  final bool deliveryOnly;

  @override
  Widget build(BuildContext context) {
    final summary = quote.summary;
    if (summary == null) return const SizedBox.shrink();
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    final isPickup = quote.fulfillment?.isPickup ?? false;

    Widget row(String label, String value,
        {Color? color, bool bold = false, Key? valueKey, bool ltr = true}) {
      return HatlyKeyValueRow(
        label: label,
        value: value,
        ltr: ltr,
        valueKey: valueKey,
        style: (bold ? context.type.title : context.type.body)
            .copyWith(color: color),
      );
    }

    return HatlySurface(
      key: const Key('checkout-totals'),
      child: Column(
        children: [
          // Pending Hatly Service price: the server's subtotal is 0 only because nothing is priced yet — shown as the pending state,
          // never as a zero that would read as free.
          if (deliveryOnly)
            const SizedBox.shrink()
          else if (quote.hasPendingPricing)
            row(l10n.checkoutSubtotalLabel, l10n.hatlyServicePricePending,
                ltr: false, valueKey: const Key('checkout-subtotal-pending'))
          else if (summary.discountMinor > 0) ...[
            // 2026-12-05: every reduced amount reads the same way — the old one crossed out, the new one next to it.
            _StruckRow(
                label: l10n.checkoutSubtotalLabel,
                was: formatMinorUnits(summary.subtotalMinor, context),
                now: formatMinorUnits(
                    (summary.subtotalMinor - summary.discountMinor)
                        .clamp(0, summary.subtotalMinor),
                    context),
                wasKey: const Key('checkout-subtotal-was'),
                nowKey: const Key('checkout-subtotal-now')),
          ] else
            row(l10n.checkoutSubtotalLabel,
                formatMinorUnits(summary.subtotalMinor, context)),
          if (!isPickup)
            summary.deliveryFeeMinor != null
                ? (quote.deliveryFeeDiscountMinor > 0
                    ? _StruckRow(
                        label: l10n.deliveryFee,
                        was: formatMinorUnits(
                            summary.deliveryFeeMinor! +
                                quote.deliveryFeeDiscountMinor,
                            context),
                        now: formatMinorUnits(
                            summary.deliveryFeeMinor!, context),
                        wasKey: const Key('checkout-delivery-fee-was'),
                        nowKey: const Key('checkout-summary-delivery-fee'))
                    : row(l10n.deliveryFee,
                        formatMinorUnits(summary.deliveryFeeMinor!, context),
                        valueKey: const Key('checkout-summary-delivery-fee')))
                : row(l10n.deliveryFee, l10n.checkoutDeliveryFeePending,
                    ltr: false),
          // Owner UAT 2026-12-05: every discount, itemised — which store or Hatly deal, its code, and how much.
          if (quote.discountLines.isNotEmpty)
            _DiscountsBreakdown(lines: quote.discountLines),
          if (summary.creditAppliedMinor > 0)
            row(l10n.checkoutCreditApplied,
                '-${formatMinorUnits(summary.creditAppliedMinor, context)}',
                color: p.success,
                valueKey: const Key('checkout-credit-applied')),
          if (quote.credit?.unused ?? false)
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 2),
                child: Text(
                  '${l10n.voucherCreditLeft(formatMinorUnits(quote.credit!.balanceMinor, context))} · ${creditBlockedMessage(l10n, quote.credit!, context, smsVerify: smsVerify)}',
                  key: const Key('checkout-credit-not-used'),
                  style: context.type.caption,
                ),
              ),
            ),
          if (summary.walletAppliedMinor > 0)
            row(l10n.checkoutWalletApplied,
                '-${formatMinorUnits(summary.walletAppliedMinor, context)}',
                color: p.success),
          const Divider(height: HatlySpacing.lg),
          row(
              l10n.orderTotalLabel,
              summary.totalMinor == null
                  ? (quote.hasPendingPricing
                      ? l10n.hatlyServicePricePending
                      : l10n.checkoutTotalPending)
                  : formatMinorUnits(summary.totalMinor!, context),
              bold: true,
              ltr: summary.totalMinor != null),
          if ((summary.walletAppliedMinor > 0 ||
                  summary.creditAppliedMinor > 0) &&
              summary.amountDueMinor != null)
            row(l10n.checkoutAmountDue,
                formatMinorUnits(summary.amountDueMinor!, context)),
          // 2026-12-04: one clear "You saved X on this order" line (items + delivery discounts).
          if (quote.savedMinor > 0)
            Padding(
              padding: const EdgeInsets.only(top: HatlySpacing.sm),
              child: Container(
                key: const Key('checkout-you-saved'),
                width: double.infinity,
                padding: const EdgeInsets.symmetric(
                    horizontal: HatlySpacing.sm, vertical: 6),
                decoration: BoxDecoration(
                  color: p.success.withValues(alpha: 0.12),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Text(
                  l10n.dealsYouSaved(
                      formatMinorUnits(quote.savedMinor, context)),
                  textAlign: TextAlign.center,
                  style:
                      TextStyle(color: p.success, fontWeight: FontWeight.w700),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// `label ...... ~~was~~ now`: an amount a discount lowered, shown the same way everywhere in the checkout.
class _StruckRow extends StatelessWidget {
  const _StruckRow(
      {required this.label,
      required this.was,
      required this.now,
      this.wasKey,
      this.nowKey});

  final String label;
  final String was;
  final String now;
  final Key? wasKey;
  final Key? nowKey;

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          Expanded(child: Text(label, style: context.type.body)),
          const SizedBox(width: HatlySpacing.sm),
          Wrap(
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: HatlySpacing.xs,
            children: [
              LtrText(was,
                  key: wasKey,
                  style: context.type.caption
                      .copyWith(decoration: TextDecoration.lineThrough)),
              LtrText(now,
                  key: nowKey,
                  style: context.type.body
                      .copyWith(color: p.success, fontWeight: FontWeight.w700)),
            ],
          ),
        ],
      ),
    );
  }
}

class _DiscountsBreakdown extends StatelessWidget {
  const _DiscountsBreakdown({required this.lines});
  final List<QuoteDiscount> lines;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final total = lines.fold<int>(0, (s, d) => s + d.discountMinor);
    return Container(
      key: const Key('checkout-discounts'),
      width: double.infinity,
      margin: const EdgeInsets.only(top: HatlySpacing.xs),
      padding: const EdgeInsets.all(HatlySpacing.sm),
      decoration: BoxDecoration(
        color: p.success.withValues(alpha: 0.06),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(l10n.checkoutDiscountsTitle,
              style: context.type.small
                  .copyWith(fontWeight: FontWeight.w700, color: p.textPrimary)),
          for (final d in lines)
            Padding(
              key: Key('checkout-discount-${d.source}-${d.code ?? d.name}'),
              padding: const EdgeInsets.only(top: 4),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(d.isStore ? '🏷️ ' : '🎉 '),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                            d.isStore
                                ? l10n.checkoutDiscountFromStore(
                                    d.vendorName ?? '')
                                : l10n.checkoutDiscountFromHatly,
                            style: context.type.caption),
                        Text(d.displayName(arabic), style: context.type.small),
                        if (((d.code ?? '').isNotEmpty && d.code != d.name) ||
                            d.isDeliveryFee)
                          Wrap(spacing: 6, children: [
                            if ((d.code ?? '').isNotEmpty && d.code != d.name)
                              LtrText(d.code!,
                                  style: context.type.caption
                                      .copyWith(fontWeight: FontWeight.w700)),
                            if (d.isDeliveryFee)
                              Text(l10n.checkoutDiscountOnDelivery,
                                  style: context.type.caption),
                          ]),
                      ],
                    ),
                  ),
                  const SizedBox(width: HatlySpacing.sm),
                  LtrText('-${formatMinorUnits(d.discountMinor, context)}',
                      style: context.type.small.copyWith(
                          color: p.success, fontWeight: FontWeight.w700)),
                ],
              ),
            ),
          if (lines.length > 1) ...[
            const Divider(height: HatlySpacing.md),
            Row(children: [
              Expanded(
                  child: Text(l10n.checkoutDiscountsTotal,
                      style: context.type.small
                          .copyWith(fontWeight: FontWeight.w700))),
              LtrText('-${formatMinorUnits(total, context)}',
                  key: const Key('checkout-discounts-total'),
                  style: context.type.small
                      .copyWith(color: p.success, fontWeight: FontWeight.w800)),
            ]),
          ],
        ],
      ),
    );
  }
}

/// Why the customer's Hatly credit pays nothing on this order (the first held voucher's reason).
String creditBlockedMessage(
    AppLocalizations l10n, QuoteCredit credit, BuildContext context,
    {bool smsVerify = false}) {
  final b = credit.blocked.isEmpty ? null : credit.blocked.first;
  switch (b?.reason) {
    case 'PROMO_VERIFICATION_REQUIRED':
      return smsVerify
          ? l10n.checkoutCreditNeedsVerificationSms
          : l10n.checkoutCreditNeedsVerification;
    case 'PROMO_MIN_SUBTOTAL':
      return b!.shortByMinor != null && b.shortByMinor! > 0
          ? l10n
              .checkoutCreditAddMore(formatMinorUnits(b.shortByMinor!, context))
          : l10n.checkoutCreditNotForOrder;
    case 'PROMO_BUDGET_EXHAUSTED':
      return l10n.checkoutCreditNotAvailableNow;
    default:
      return l10n.checkoutCreditNotForOrder;
  }
}

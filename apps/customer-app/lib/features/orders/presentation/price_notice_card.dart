import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/localization/l10n/app_localizations.dart';
import '../../../core/theme/hatly_theme.dart';
import '../../../core/utils/money_formatter.dart';
import '../data/orders_providers.dart';
import '../domain/order_details.dart';

/// PD-037 (owner 2026-12-12): price acceptance switched off. Same place and look as the VN-09 card, but the order never waits:
/// no timer, no decline, and "Acknowledge" is optional. A tap is recorded in the order timeline.
class PriceNoticeCard extends ConsumerStatefulWidget {
  const PriceNoticeCard({super.key, required this.order});

  final OrderDetails order;

  @override
  ConsumerState<PriceNoticeCard> createState() => _PriceNoticeCardState();
}

class _PriceNoticeCardState extends ConsumerState<PriceNoticeCard> {
  bool _busy = false;
  String? _error;

  Future<void> _acknowledge() async {
    if (_busy) return;
    final l10n = AppLocalizations.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(ordersApiProvider).acknowledgePrice(widget.order.id);
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(l10n.orderPriceAcknowledged)));
    } catch (_) {
      if (mounted) setState(() => _error = l10n.orderPriceActionFailed);
    } finally {
      if (mounted) setState(() => _busy = false);
      ref.invalidate(orderDetailsProvider(widget.order.id));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    final notice = widget.order.priceNotice!;
    if (notice.pricing) {
      return Container(
        key: const Key('order-price-notice-pricing'),
        padding: const EdgeInsets.all(HatlySpacing.ms),
        decoration: BoxDecoration(
            color: p.warning.withValues(alpha: 0.10),
            borderRadius: BorderRadius.circular(HatlyRadius.card),
            border: Border.all(color: p.warning)),
        child: Row(children: [
          Icon(Icons.hourglass_top, color: p.warning),
          const SizedBox(width: HatlySpacing.sm),
          Expanded(
            child:
                Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(l10n.orderBeingPricedTitle,
                  style:
                      context.type.body.copyWith(fontWeight: FontWeight.w700)),
              const SizedBox(height: 2),
              Text(l10n.orderPricingNoticeBody, style: context.type.small),
            ]),
          ),
        ]),
      );
    }
    final total = widget.order.totalMinor;
    return Container(
      key: const Key('order-price-notice'),
      padding: const EdgeInsets.all(HatlySpacing.ms),
      decoration: BoxDecoration(
          color: p.accent.withValues(alpha: 0.08),
          borderRadius: BorderRadius.circular(HatlyRadius.card),
          border: Border.all(color: p.accent, width: 1.5)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Icon(Icons.price_check, color: p.accent),
          const SizedBox(width: HatlySpacing.sm),
          Expanded(
              child: Text(l10n.orderPriceSetTitle,
                  style:
                      context.type.body.copyWith(fontWeight: FontWeight.w700))),
        ]),
        const SizedBox(height: 4),
        Text(
          l10n.orderPriceSetBody(
              total != null ? formatMinorUnits(total, context) : '—'),
          style: context.type.small,
        ),
        // PD-046: same note as the acceptance card when the request covers more than one place.
        if (widget.order.hatlyPlaces case final hp?) ...[
          const SizedBox(height: 4),
          Text(
              l10n.orderPriceExtraPlaces(
                  hp.places, formatMinorUnits(hp.extraChargeMinor, context)),
              key: const Key('order-price-notice-extra-places'),
              style: context.type.small),
        ],
        if (_error != null) ...[
          const SizedBox(height: 4),
          Text(_error!, style: context.type.small.copyWith(color: p.urgent)),
        ],
        const SizedBox(height: HatlySpacing.sm),
        if (notice.acknowledged)
          Row(key: const Key('order-price-notice-acknowledged'), children: [
            Icon(Icons.check_circle, color: p.accent, size: 18),
            const SizedBox(width: 6),
            Expanded(
                child: Text(l10n.timelinePriceAcknowledged,
                    style: context.type.small
                        .copyWith(fontWeight: FontWeight.w600))),
          ])
        else
          OutlinedButton(
            key: const Key('order-price-acknowledge'),
            onPressed: _busy ? null : _acknowledge,
            child: Text(l10n.orderPriceAcknowledge),
          ),
      ]),
    );
  }
}

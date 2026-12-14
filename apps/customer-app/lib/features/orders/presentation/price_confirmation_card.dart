import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../../core/localization/l10n/app_localizations.dart';
import '../../../core/theme/hatly_theme.dart';
import '../../../core/utils/money_formatter.dart';
import '../../../shared_widgets/hatly_key_value_row.dart';
import '../data/orders_providers.dart';
import '../domain/order_details.dart';

/// VN-09 (owner 2026-11-28): Hatly priced the request; the customer accepts the total (the order continues) or declines (the order is
/// cancelled) before the deadline — after it, the server cancels the order. Shown first on the order while it waits.
class PriceConfirmationCard extends ConsumerStatefulWidget {
  const PriceConfirmationCard({super.key, required this.order});

  final OrderDetails order;

  @override
  ConsumerState<PriceConfirmationCard> createState() =>
      _PriceConfirmationCardState();
}

class _PriceConfirmationCardState extends ConsumerState<PriceConfirmationCard> {
  Timer? _tick;
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _tick = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  Future<void> _answer(bool accept) async {
    if (_busy) return;
    final l10n = AppLocalizations.of(context);
    if (!accept) {
      final pc = widget.order.priceConfirmation;
      final partOnly = pc != null && pc.declineCancelsPart;
      // The store names in the customer's language (from the order's own store parts), joined with that language's comma.
      final lang = Localizations.localeOf(context).languageCode;
      final names = pc == null
          ? const <String>[]
          : widget.order.segments
              .where((g) => pc.declineSegmentIds.contains(g.id))
              .map((g) => g.vendorNameFor(lang) ?? '')
              .where((n) => n.isNotEmpty)
              .toList();
      final stores = (names.isNotEmpty ? names : (pc?.declineStores ?? const <String>[]))
          .join(lang == 'ar' ? '، ' : ', ');
      final sure = await showDialog<bool>(
        context: context,
        builder: (c) => AlertDialog(
          title: Text(partOnly
              ? l10n.orderPriceDeclinePartConfirmTitle
              : l10n.orderPriceDeclineConfirmTitle),
          content: Text(partOnly && stores.isNotEmpty
              ? l10n.orderPriceDeclinePartConfirmBody(stores)
              : l10n.orderPriceDeclineConfirmBody),
          actions: [
            TextButton(
                onPressed: () => Navigator.of(c).pop(false),
                child: Text(MaterialLocalizations.of(c).cancelButtonLabel)),
            TextButton(
                key: const Key('order-price-decline-confirm'),
                onPressed: () => Navigator.of(c).pop(true),
                child: Text(partOnly
                    ? l10n.orderPriceDeclinePart
                    : l10n.orderPriceDecline)),
          ],
        ),
      );
      if (sure != true || !mounted) return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final api = ref.read(ordersApiProvider);
      accept
          ? await api.acceptPrice(widget.order.id)
          : await api.declinePrice(widget.order.id);
      if (!mounted) return;
      if (accept) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(l10n.orderPriceAccepted)));
      }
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
    final pc = widget.order.priceConfirmation!;
    if (pc.pricing) {
      return Container(
        key: const Key('order-price-pricing'),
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
              Text(l10n.orderPricingBody, style: context.type.small),
            ]),
          ),
        ]),
      );
    }
    final due = pc.dueAt?.toLocal();
    final left = due == null ? Duration.zero : due.difference(DateTime.now());
    final safeLeft = left.isNegative ? Duration.zero : left;
    final mm = safeLeft.inMinutes.toString().padLeft(2, '0');
    final ss = (safeLeft.inSeconds % 60).toString().padLeft(2, '0');
    final total = widget.order.totalMinor;
    final locale = Localizations.localeOf(context).languageCode;
    return Container(
      key: const Key('order-price-confirmation'),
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
              child: Text(l10n.orderPriceReadyTitle,
                  style:
                      context.type.body.copyWith(fontWeight: FontWeight.w700))),
        ]),
        const SizedBox(height: 4),
        Text(
          l10n.orderPriceReadyBody(
              total != null ? formatMinorUnits(total, context) : '—',
              due != null ? DateFormat.jm(locale).format(due) : '—'),
          style: context.type.small,
        ),
        if (widget.order.hatlyPlaces case final hp?) ...[
          const SizedBox(height: 4),
          Text(
              l10n.orderPriceExtraPlaces(
                  hp.places, formatMinorUnits(hp.extraChargeMinor, context)),
              key: const Key('order-price-extra-places'),
              style: context.type.small),
        ],
        const SizedBox(height: 4),
        Text(l10n.orderPriceTimeLeft('$mm:$ss'),
            key: const Key('order-price-time-left'),
            style: context.type.small
                .copyWith(color: p.urgent, fontWeight: FontWeight.w600)),
        if (_error != null) ...[
          const SizedBox(height: 4),
          Text(_error!, style: context.type.small.copyWith(color: p.urgent)),
        ],
        const SizedBox(height: HatlySpacing.sm),
        ElevatedButton(
          key: const Key('order-price-accept'),
          style: hatlyAccentButtonStyle(context),
          onPressed:
              _busy || safeLeft == Duration.zero ? null : () => _answer(true),
          child: Text(l10n.orderPriceAccept),
        ),
        TextButton(
          key: const Key('order-price-decline'),
          onPressed: _busy ? null : () => _answer(false),
          child: Text(
              pc.declineCancelsPart
                  ? l10n.orderPriceDeclinePart
                  : l10n.orderPriceDecline,
              style: TextStyle(color: p.urgent)),
        ),
      ]),
    );
  }
}

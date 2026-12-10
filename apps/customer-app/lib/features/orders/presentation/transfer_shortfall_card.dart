import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/localization/l10n/app_localizations.dart';
import '../../../core/network/api_exception.dart';
import '../../../core/theme/hatly_theme.dart';
import '../../../core/utils/money_formatter.dart';
import '../../../shared_widgets/hatly_key_value_row.dart';
import '../../checkout/data/checkout_providers.dart';
import '../../checkout/presentation/payment_labels.dart';
import '../data/orders_providers.dart';
import '../domain/order_details.dart';

/// F-06 (owner 2026-12-10): the team rejected the transfer — nothing arrived, or a smaller amount. The customer chooses: send the rest
/// (or the whole amount again), pay the rest in cash on delivery, or cancel the order (the Cancel button below; what arrived is refunded).
class TransferShortfallCard extends ConsumerStatefulWidget {
  const TransferShortfallCard({super.key, required this.order});

  final OrderDetails order;

  @override
  ConsumerState<TransferShortfallCard> createState() => _TransferShortfallCardState();
}

class _TransferShortfallCardState extends ConsumerState<TransferShortfallCard> {
  bool _busy = false;

  OrderPaymentDetails get _payment => widget.order.payment!;
  int get _received => _payment.receivedMinor;
  int get _rest => _payment.amountToSendMinor ?? 0;
  int get _total => _received + _rest;

  Future<void> _sendRest() async {
    final l10n = AppLocalizations.of(context);
    setState(() => _busy = true);
    final messenger = ScaffoldMessenger.of(context);
    try {
      final amount = await ref.read(manualTransferApiProvider).sendRest(widget.order.id);
      if (!mounted) return;
      invalidateOrderCaches(ref.invalidate, orderId: widget.order.id);
      final code = _payment.electronicMethod ?? widget.order.electronicPaymentMethod;
      context.push(
        '/checkout/transfer/${widget.order.id}${code != null ? '?m=$code' : ''}',
        extra: (
          totalMinor: amount,
          orderNumber: widget.order.orderNumber,
          paymentMethodLabel: code == null ? '' : electronicMethodLabel(context, code),
        ),
      );
    } on ApiException {
      if (!mounted) return;
      messenger.showSnackBar(SnackBar(content: Text(l10n.somethingWentWrong)));
      invalidateOrderCaches(ref.invalidate, orderId: widget.order.id);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _restAsCash() async {
    final l10n = AppLocalizations.of(context);
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        key: const Key('order-transfer-cash-confirm'),
        title: Text(_received > 0 ? l10n.orderTransferRestCash : l10n.orderTransferAllCash),
        content: Text(l10n.orderTransferRestCashConfirm(formatMinorUnits(_rest, ctx))),
        actions: [
          TextButton(onPressed: () => Navigator.of(ctx).pop(false), child: Text(MaterialLocalizations.of(ctx).cancelButtonLabel)),
          ElevatedButton(
              key: const Key('order-transfer-cash-yes'),
              onPressed: () => Navigator.of(ctx).pop(true),
              child: Text(MaterialLocalizations.of(ctx).okButtonLabel)),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    setState(() => _busy = true);
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(manualTransferApiProvider).restAsCash(widget.order.id);
    } on ApiException {
      if (mounted) messenger.showSnackBar(SnackBar(content: Text(l10n.somethingWentWrong)));
    } finally {
      invalidateOrderCaches(ref.invalidate, orderId: widget.order.id);
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    final nothing = _received == 0;
    return Container(
      key: const Key('order-transfer-shortfall'),
      padding: const EdgeInsets.all(HatlySpacing.ms),
      decoration: BoxDecoration(
          color: p.warning.withValues(alpha: 0.12),
          borderRadius: BorderRadius.circular(HatlyRadius.card),
          border: Border.all(color: p.warning)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Icon(Icons.warning_amber_rounded, color: p.warning),
          const SizedBox(width: HatlySpacing.sm),
          Expanded(
              child: Text(l10n.orderTransferShortTitle,
                  style: context.type.body.copyWith(fontWeight: FontWeight.w700))),
        ]),
        const SizedBox(height: 4),
        Text(
          nothing
              ? l10n.orderTransferNothingArrivedBody
              : l10n.orderTransferShortBody(formatMinorUnits(_received, context),
                  formatMinorUnits(_total, context), formatMinorUnits(_rest, context)),
          style: context.type.small,
        ),
        const SizedBox(height: HatlySpacing.sm),
        SizedBox(
          width: double.infinity,
          child: ElevatedButton(
            key: const Key('order-transfer-send-rest'),
            style: hatlyAccentButtonStyle(context),
            onPressed: _busy ? null : _sendRest,
            child: Text(nothing ? l10n.orderTransferSendAgain : l10n.orderTransferSendRest),
          ),
        ),
        const SizedBox(height: HatlySpacing.xs),
        SizedBox(
          width: double.infinity,
          child: OutlinedButton(
            key: const Key('order-transfer-rest-cash'),
            onPressed: _busy ? null : _restAsCash,
            child: Text(nothing ? l10n.orderTransferAllCash : l10n.orderTransferRestCash),
          ),
        ),
        const SizedBox(height: HatlySpacing.xs),
        Text(l10n.orderTransferCancelHint, style: context.type.caption),
      ]),
    );
  }
}

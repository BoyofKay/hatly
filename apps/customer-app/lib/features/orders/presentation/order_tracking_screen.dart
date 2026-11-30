import 'cancellation_reason_text.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/localization/l10n/app_localizations.dart';
import '../../../core/theme/hatly_theme.dart';
import '../../../shared_widgets/hatly_loading_view.dart';
import '../../../shared_widgets/hatly_state_view.dart';
import '../../../shared_widgets/hatly_surface.dart';
import '../../support/presentation/support_contact_action.dart';
import '../data/orders_providers.dart';
import '../domain/order_tracking.dart';
import 'order_widgets.dart';

/// Tracking V1: where the order stands now — status, ETA, a vertical timeline, each vendor's progress and preparation ETA,
/// and a way to reach support. Deliberately NO live map, driver card or location: none of that exists yet, and nothing is
/// faked in its place.
class OrderTrackingScreen extends ConsumerWidget {
  const OrderTrackingScreen({super.key, required this.orderId});

  final String orderId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final trackingAsync = ref.watch(orderTrackingProvider(orderId));

    return Scaffold(
      appBar: AppBar(title: Text(l10n.orderTracking)),
      body: trackingAsync.when(
        loading: () => const HatlyLoadingView(),
        error: (error, _) => HatlyStateView(
          icon: Icons.error_outline,
          title: l10n.somethingWentWrong,
          retryLabel: l10n.retry,
          onRetry: () => ref.invalidate(orderTrackingProvider(orderId)),
        ),
        data: (tracking) => RefreshIndicator(
          onRefresh: () async {
            ref.invalidate(orderTrackingProvider(orderId));
            await ref.read(orderTrackingProvider(orderId).future);
          },
          child: _Content(tracking: tracking),
        ),
      ),
    );
  }
}

class _Content extends StatelessWidget {
  const _Content({required this.tracking});

  final OrderTracking tracking;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;

    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.all(HatlySpacing.md),
      children: [
        OrderStatusEtaCard(
          status: tracking.status,
          eta: tracking.eta,
          isPickup: tracking.isPickup,
          awaitingPaymentApproval: tracking.awaitingPaymentApproval,
        ),
        const SizedBox(height: HatlySpacing.sm),
        Text(orderNumberTag(tracking.orderNumber),
            key: const Key('tracking-order-number'),
            style: context.type.caption),
        if (tracking.status == 'CANCELLED' &&
            tracking.cancellationReason != null) ...[
          const SizedBox(height: HatlySpacing.md),
          HatlySurface(
            child: Row(
              children: [
                Icon(Icons.info_outline, color: p.urgent),
                const SizedBox(width: HatlySpacing.ms),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(l10n.orderCancellationReasonLabel,
                          style: context.type.small),
                      Text(
                          cancellationReasonText(
                              context, tracking.cancellationReason!),
                          style: context.type.body),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ],
        const SizedBox(height: HatlySpacing.lg),
        HatlySection(
          title: l10n.orderTimelineTitle,
          icon: Icons.timeline_rounded,
          child: HatlySurface(
              child: OrderTimelineView(entries: tracking.timeline)),
        ),
        // UAT 2026-11-28: the stores and the payment method are on the order details, not repeated here.
        const SizedBox(height: HatlySpacing.md),
        SupportContactTile(
          key: const Key('tracking-support-contact'),
          label: l10n.supportContactOrderAction,
          hideWhenUnavailable: true,
          messageBuilder: (l10n) =>
              l10n.supportMessageOrder(tracking.orderNumber),
        ),
      ],
    );
  }
}

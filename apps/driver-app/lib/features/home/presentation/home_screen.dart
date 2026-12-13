import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../deliveries/data/driver_providers.dart';
import '../../deliveries/domain/delivery.dart';
import '../../deliveries/presentation/external_kind_chip.dart';
import '../../deliveries/presentation/status_labels.dart';
import '../../../core/localization/bilingual.dart';
import '../../../core/utils/money.dart';
import '../../../shared_widgets/driver_ui.dart';
import '../../shift/shift_api.dart';
import '../../shift/shift_card.dart';
import '../../overview/orders_screen.dart';

/// Real Driver Home — online/offline toggle (wired to the real
/// `PATCH driver/online-status` + the GPS timer, see
/// DriverOnlineStateNotifier) and the assigned-delivery list (real
/// `GET driver/deliveries`). CONFIRMED (locked decision): no
/// Accept/Reject anywhere — a delivery already appearing here means
/// it has already been assigned, by the system or by Admin.
///
/// M4 — Driver polling / refresh fallback. `ConsumerStatefulWidget` (was
/// stateless) specifically so this screen can own its own poll lifecycle:
/// starts on mount, pauses while the app is backgrounded, resumes on
/// foreground, and stops on unmount (logout navigates away from this
/// screen, which disposes it) — see `DriverPollingService`'s own comment
/// for why this never replaces push notifications or duplicates requests.
class HomeScreen extends ConsumerStatefulWidget {
  const HomeScreen({super.key});

  @override
  ConsumerState<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends ConsumerState<HomeScreen>
    with WidgetsBindingObserver {
  bool _legacyOverview = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _startPolling();
    // The switch shows the server's state, not a default "offline" (2026-11-15).
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) {
        ref.read(driverOnlineStateProvider.notifier).syncFromServer();
      }
    });
  }

  void _startPolling() {
    ref.read(driverPollingServiceProvider).start(() async {
      ref.invalidate(deliveriesProvider);
      ref.invalidate(shiftStateProvider);
      await ref.read(deliveriesProvider.future);
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    switch (state) {
      case AppLifecycleState.resumed:
        _startPolling();
        ref.invalidate(shiftStateProvider);
        ref.read(driverOnlineStateProvider.notifier).syncFromServer();
      case AppLifecycleState.paused:
      case AppLifecycleState.inactive:
      case AppLifecycleState.detached:
      case AppLifecycleState.hidden:
        ref.read(driverPollingServiceProvider).stop();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    // Establishes this screen's own keep-alive subscription on the
    // `autoDispose` polling-service provider — see that provider's comment.
    ref.watch(driverPollingServiceProvider);
    final onlineAsync = ref.watch(driverOnlineStateProvider);
    final deliveriesAsync = ref.watch(deliveriesProvider);
    final isOnline = onlineAsync.valueOrNull ?? false;
    final shiftState = ref.watch(shiftStateProvider).valueOrNull;
    // Money is secondary here: if it cannot be read the orders still work, so a failure is simply "no figure".
    final deliveredToday =
        ref.watch(earningsProvider).valueOrNull?.deliveredToday;
    final orange = Theme.of(context).colorScheme.primary;

    return Scaffold(
      backgroundColor: const Color(0xFFFAFAFA),
      body: Column(
        children: [
          // Driver shifts (2026-11-22): the shift card replaces the online switch when the server has shifts; otherwise the switch below.
          if (shiftState != null)
            ShiftCard(state: shiftState)
          else
            // Online card: the one switch that decides whether orders can be assigned to you.
            Container(
              key: const Key('online-card'),
              margin: const EdgeInsets.fromLTRB(16, 12, 16, 8),
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
              decoration: BoxDecoration(
                color: isOnline ? const Color(0xFFE8F5E9) : Colors.white,
                borderRadius: BorderRadius.circular(16),
                border: Border.all(
                    color: isOnline
                        ? const Color(0xFF81C784)
                        : const Color(0xFFE0E0E0)),
              ),
              child: Row(
                children: [
                  Icon(
                      isOnline
                          ? Icons.radio_button_checked
                          : Icons.radio_button_unchecked,
                      color: isOnline ? const Color(0xFF2E7D32) : Colors.grey),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          isOnline
                              ? context.t('You are ONLINE', 'أنت متصل')
                              : context.t('You are OFFLINE', 'أنت غير متصل'),
                          style: TextStyle(
                              fontWeight: FontWeight.w800,
                              color: isOnline
                                  ? const Color(0xFF1B5E20)
                                  : const Color(0xFF424242)),
                        ),
                        Text(
                          isOnline
                              ? context.t('You can receive new orders.',
                                  'يمكن إسناد طلبات جديدة إليك.')
                              : context.t('Go online to receive orders.',
                                  'اتصل لتستقبل الطلبات.'),
                          style: const TextStyle(
                              fontSize: 12, color: Color(0xFF6B6B6B)),
                        ),
                      ],
                    ),
                  ),
                  Switch(
                    key: const Key('online-switch'),
                    value: isOnline,
                    onChanged: onlineAsync.isLoading
                        ? null
                        : (value) => ref
                            .read(driverOnlineStateProvider.notifier)
                            .setOnline(value),
                  ),
                ],
              ),
            ),
          if (onlineAsync.hasError)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
              child: Text(
                  context.t('Could not update status. Please try again.',
                      'تعذّر تحديث حالتك. حاول مرة أخرى.'),
                  style: TextStyle(color: Colors.red.shade700)),
            ),
          if (shiftState != null && !_legacyOverview && shiftState.onDuty)
            Expanded(
                child: ShiftOrdersList(
                    tab: 'today',
                    onUnavailable: () {
                      if (mounted) setState(() => _legacyOverview = true);
                    },
                    activeCard: (row) {
                      if (!row.canOpen ||
                          [
                            'DELIVERED',
                            'FAILED_DELIVERY',
                            'CANCELLED',
                            'REASSIGNED'
                          ].contains(row.status)) {
                        return null;
                      }
                      for (final delivery
                          in deliveriesAsync.valueOrNull ?? <Delivery>[]) {
                        if (delivery.id == row.deliveryId) {
                          return _DeliveryCard(delivery: delivery);
                        }
                      }
                      return null;
                    }))
          else if (shiftState != null &&
              !_legacyOverview &&
              !shiftState.onDuty &&
              (deliveriesAsync.valueOrNull?.isEmpty ?? false))
            Expanded(
                child: Center(
                    child: Text(context.t('Start a shift to receive orders.',
                        'ابدأ وردية لاستقبال الطلبات.'))))
          else ...[
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
              child: Row(
                children: [
                  KpiTile(
                      label: context.t('Active orders', 'طلبات نشطة'),
                      value: deliveriesAsync.valueOrNull == null
                          ? '—'
                          : '${deliveriesAsync.valueOrNull!.length}',
                      emphasis: true),
                  const SizedBox(width: 10),
                  KpiTile(
                      label: context.t('Delivered today', 'سُلّم اليوم'),
                      value: deliveredToday == null ? '—' : '$deliveredToday'),
                ],
              ),
            ),
            Expanded(
              child: deliveriesAsync.when(
                loading: () => const Center(child: CircularProgressIndicator()),
                error: (error, stackTrace) => MessageView(
                  icon: Icons.cloud_off_outlined,
                  message: context.t(
                      'Could not load deliveries.', 'تعذّر تحميل الطلبات.'),
                  hint: context.t(
                      'Check your connection.', 'تحقق من الاتصال بالإنترنت.'),
                  onRetry: () => ref.invalidate(deliveriesProvider),
                ),
                data: (deliveries) {
                  if (deliveries.isEmpty) {
                    return RefreshIndicator(
                      onRefresh: () async {
                        ref.invalidate(earningsProvider);
                        ref.invalidate(deliveriesProvider);
                        await ref.read(deliveriesProvider.future);
                      },
                      child: ListView(children: [
                        SizedBox(
                          height: 320,
                          child: MessageView(
                            icon: Icons.inbox_outlined,
                            message: context.t(
                                'No deliveries assigned right now.',
                                'لا توجد طلبات مُسندة إليك الآن.'),
                            hint: isOnline
                                ? context.t(
                                    'New orders appear here as soon as they are assigned.',
                                    'تظهر الطلبات الجديدة هنا فور إسنادها.')
                                : context.t(
                                    'You are offline — go online to receive orders.',
                                    'أنت غير متصل — اتصل لتستقبل الطلبات.'),
                          ),
                        ),
                      ]),
                    );
                  }
                  return RefreshIndicator(
                    color: orange,
                    onRefresh: () async {
                      ref.invalidate(earningsProvider);
                      ref.invalidate(deliveriesProvider);
                      await ref.read(deliveriesProvider.future);
                    },
                    child: ListView.builder(
                      padding: const EdgeInsets.fromLTRB(16, 4, 16, 24),
                      itemCount: deliveries.length,
                      itemBuilder: (context, index) =>
                          _DeliveryCard(delivery: deliveries[index]),
                    ),
                  );
                },
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// One assigned order: its number and state, who it is for and where, where to collect it, and any cash to take at the door.
class _DeliveryCard extends StatelessWidget {
  const _DeliveryCard({required this.delivery});

  final Delivery delivery;

  @override
  Widget build(BuildContext context) {
    final pickups = delivery.segments
        .map((s) => s.placeName(arabic: context.isArabic))
        .whereType<String>()
        .toSet()
        .toList();
    final area = delivery.deliveryAddress.areaLabel(arabic: context.isArabic);
    return DriverCard(
      key: Key('delivery-${delivery.id}'),
      onTap: () => context.push('/deliveries/${delivery.id}'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                  child: Text(delivery.displayNumber,
                      textDirection: TextDirection.ltr,
                      style: const TextStyle(
                          fontWeight: FontWeight.w800, fontSize: 16))),
              StatusChip(delivery.orderStatus),
            ],
          ),
          if (delivery.externalKind != null)
            Padding(
                padding: const EdgeInsets.only(top: 6),
                child: ExternalKindChip(delivery.externalKind)),
          const SizedBox(height: 8),
          Row(children: [
            const Icon(Icons.person_outline,
                size: 18, color: Color(0xFF6B6B6B)),
            const SizedBox(width: 6),
            Expanded(
                child: Text(
                    delivery.customerName.isEmpty ? '—' : delivery.customerName,
                    style: const TextStyle(fontWeight: FontWeight.w600)))
          ]),
          if (area != null)
            Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Row(children: [
                  const Icon(Icons.place_outlined,
                      size: 18, color: Color(0xFF6B6B6B)),
                  const SizedBox(width: 6),
                  Expanded(child: Text(area))
                ])),
          if (pickups.isNotEmpty)
            Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Row(children: [
                  const Icon(Icons.storefront_outlined,
                      size: 18, color: Color(0xFF6B6B6B)),
                  const SizedBox(width: 6),
                  Expanded(child: Text(pickups.join('، ')))
                ])),
          if (delivery.hasCollectionOnDelivery &&
              delivery.amountDueMinor != null)
            Padding(
              padding: const EdgeInsets.only(top: 10),
              child: Container(
                padding:
                    const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                decoration: BoxDecoration(
                    color: const Color(0xFFFFF3E8),
                    borderRadius: BorderRadius.circular(10)),
                child: Text(
                    context.t('Collect ${formatMinor(delivery.amountDueMinor)}',
                        'حصّل ${formatMinor(delivery.amountDueMinor, arabic: true)}'),
                    style: const TextStyle(
                        fontWeight: FontWeight.w800, color: Color(0xFFE0650A))),
              ),
            ),
        ],
      ),
    );
  }
}

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../auth/presentation/auth_gate.dart';
import '../../data/notifications_providers.dart';
import '../../domain/customer_notification.dart';
import 'message_popup.dart';

/// Message ids already shown as a popup in this app session (never shown twice, even if marking it read failed).
final shownVoucherAnnouncementsProvider = StateProvider<Set<String>>((_) => <String>{});

/// Owner 2026-12-22: a new voucher announcement (a message from Hatly that points to My vouchers) opens by itself as a popup when the
/// customer is on Home: on opening the app and on coming back to it. It is marked read, so it shows once; it stays in the bell list.
/// Invisible; a guest or a failed read shows nothing.
class VoucherAnnouncementGate extends ConsumerStatefulWidget {
  const VoucherAnnouncementGate({super.key});

  @override
  ConsumerState<VoucherAnnouncementGate> createState() =>
      _VoucherAnnouncementGateState();
}

class _VoucherAnnouncementGateState
    extends ConsumerState<VoucherAnnouncementGate> with WidgetsBindingObserver {
  bool _checking = false;
  Timer? _again;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    WidgetsBinding.instance.addPostFrameCallback((_) => _check());
    // An every-customer voucher is given while Home loads (with its message): look once more a moment later.
    _again = Timer(const Duration(seconds: 6), _check);
  }

  @override
  void dispose() {
    _again?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _check();
  }

  Future<void> _check() async {
    if (_checking || !mounted || !ref.read(isSignedInProvider)) return;
    // Only while Home is the screen on top (not behind checkout or another page).
    if (!(ModalRoute.of(context)?.isCurrent ?? false)) return;
    _checking = true;
    try {
      final api = ref.read(notificationsApiProvider);
      final page = await api.list(limit: 20);
      final shown = ref.read(shownVoucherAnnouncementsProvider);
      final CustomerNotification? next = page.items
          .where((n) =>
              n.isMessage &&
              !n.isRead &&
              n.deepLink == 'vouchers' &&
              !shown.contains(n.id))
          .firstOrNull;
      if (next == null || !mounted) return;
      if (!(ModalRoute.of(context)?.isCurrent ?? false)) return;
      ref.read(shownVoucherAnnouncementsProvider.notifier).state = {
        ...shown,
        next.id
      };
      api.markRead(next.id).then((_) {
        if (mounted) ref.invalidate(unreadNotificationsCountProvider);
      }).catchError((_) {});
      await showMessagePopup(context, next);
    } catch (_) {
      // nothing to show
    } finally {
      _checking = false;
    }
  }

  @override
  Widget build(BuildContext context) => const SizedBox.shrink();
}

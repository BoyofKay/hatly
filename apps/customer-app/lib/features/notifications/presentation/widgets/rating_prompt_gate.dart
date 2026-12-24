import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../auth/presentation/auth_gate.dart';
import '../../data/auto_messages_api.dart';

/// Orders already asked about in this app session (never asked twice, even if telling the server failed).
final askedRatingOrdersProvider = StateProvider<Set<String>>((_) => <String>{});

/// PD-059 (owner 2026-12-24): no rating push — when the app opens on Home after an order was delivered (and not rated), it asks once in
/// a popup. "Rate now" opens the order, where the store, driver and items are rated; "Later" closes it. Either way it is not asked again
/// for that order. Invisible; a guest, an old server or a failed read shows nothing.
class RatingPromptGate extends ConsumerStatefulWidget {
  const RatingPromptGate({super.key});

  @override
  ConsumerState<RatingPromptGate> createState() => _RatingPromptGateState();
}

class _RatingPromptGateState extends ConsumerState<RatingPromptGate>
    with WidgetsBindingObserver {
  bool _checking = false;
  Timer? _first;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    // A moment after Home opens, so it never collides with a voucher popup shown on opening.
    _first = Timer(const Duration(seconds: 3), _check);
  }

  @override
  void dispose() {
    _first?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      Timer(const Duration(seconds: 2), _check);
    }
  }

  Future<void> _check() async {
    if (_checking || !mounted || !ref.read(isSignedInProvider)) return;
    if (!(ModalRoute.of(context)?.isCurrent ?? false)) return;
    _checking = true;
    try {
      final api = ref.read(autoMessagesApiProvider);
      final prompt = await api.ratingPrompt();
      final asked = ref.read(askedRatingOrdersProvider);
      if (prompt == null || asked.contains(prompt.orderId) || !mounted) return;
      if (!(ModalRoute.of(context)?.isCurrent ?? false)) return;
      ref.read(askedRatingOrdersProvider.notifier).state = {
        ...asked,
        prompt.orderId
      };
      final ar = Localizations.localeOf(context).languageCode == 'ar';
      final rate = await showDialog<bool>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          key: const Key('rating-prompt'),
          icon: const Icon(Icons.star_rounded, size: 40, color: Colors.amber),
          title: Text(ar ? prompt.titleAr : prompt.titleEn),
          content: Text(
            '${ar ? prompt.bodyAr : prompt.bodyEn}${prompt.orderNumber.isEmpty ? '' : '\n#${prompt.orderNumber}'}',
            textAlign: TextAlign.center,
          ),
          actions: [
            TextButton(
              key: const Key('rating-prompt-later'),
              onPressed: () => Navigator.of(dialogContext).pop(false),
              child: Text(ar ? 'لاحقًا' : 'Later'),
            ),
            FilledButton(
              key: const Key('rating-prompt-rate'),
              onPressed: () => Navigator.of(dialogContext).pop(true),
              child: Text(ar ? 'قيّم الآن' : 'Rate now'),
            ),
          ],
        ),
      );
      unawaited(api
          .ratingPromptSeen(prompt.orderId, dismissed: rate != true)
          .catchError((_) {}));
      if (rate == true && mounted) {
        unawaited(context.push('/orders/${prompt.orderId}'));
      }
    } catch (_) {
      // nothing to ask
    } finally {
      _checking = false;
    }
  }

  @override
  Widget build(BuildContext context) => const SizedBox.shrink();
}

import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import '../../../../core/localization/l10n/app_localizations.dart';
import '../../../../core/theme/hatly_theme.dart';
import '../../domain/customer_notification.dart';
import '../../domain/message_link.dart';

/// A message from Hatly (a broadcast), opened from the notification bell (owner 2026-12-12): a friendly card with the full text in
/// the customer's language and, when the message points somewhere in the app, one button that goes there.
Future<void> showMessagePopup(BuildContext context, CustomerNotification n) {
  return showDialog<void>(
    context: context,
    builder: (_) => MessagePopup(notification: n),
  );
}

class MessagePopup extends StatelessWidget {
  const MessagePopup({super.key, required this.notification});

  final CustomerNotification notification;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final route = messageLinkRoute(notification.deepLink);
    final voucher = notification.deepLink == 'vouchers';
    final when = DateFormat.yMMMd(Localizations.localeOf(context).toString())
        .add_jm()
        .format(notification.createdAt.toLocal());
    return Dialog(
      key: const Key('message-popup'),
      clipBehavior: Clip.antiAlias,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
      insetPadding: const EdgeInsets.symmetric(
          horizontal: HatlySpacing.lg, vertical: HatlySpacing.xl),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 440),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Container(
              color: p.accentSoft,
              padding: const EdgeInsets.symmetric(vertical: HatlySpacing.lg),
              child: Column(children: [
                CircleAvatar(
                  radius: 28,
                  backgroundColor: p.accent,
                  child: Icon(voucher ? Icons.card_giftcard_rounded : Icons.campaign_rounded,
                      color: Colors.white, size: 30),
                ),
                const SizedBox(height: HatlySpacing.sm),
                Text(l10n.messageFromHatly,
                    style: context.type.small.copyWith(
                        color: p.accent, fontWeight: FontWeight.w600)),
              ]),
            ),
            Flexible(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(HatlySpacing.lg,
                    HatlySpacing.md, HatlySpacing.lg, HatlySpacing.sm),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(notification.messageTitle(arabic),
                        key: const Key('message-popup-title'),
                        textAlign: TextAlign.center,
                        style: context.type.title),
                    const SizedBox(height: HatlySpacing.sm),
                    Text(notification.messageBody(arabic),
                        key: const Key('message-popup-body'),
                        textAlign: TextAlign.center,
                        style: context.type.body),
                    const SizedBox(height: HatlySpacing.sm),
                    Text(when,
                        textAlign: TextAlign.center,
                        style: context.type.caption
                            .copyWith(color: p.textMuted)),
                  ],
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(HatlySpacing.lg,
                  HatlySpacing.sm, HatlySpacing.lg, HatlySpacing.lg),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (route != null) ...[
                    ElevatedButton(
                      key: const Key('message-popup-open'),
                      onPressed: () {
                        Navigator.of(context).pop();
                        context.push(route);
                      },
                      child: Text(voucher ? l10n.vouchersTitle : l10n.messageOpen),
                    ),
                    const SizedBox(height: HatlySpacing.sm),
                  ],
                  TextButton(
                    key: const Key('message-popup-close'),
                    onPressed: () => Navigator.of(context).pop(),
                    child: Text(l10n.messageClose),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

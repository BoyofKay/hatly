import 'package:flutter/material.dart';

import '../../../core/localization/bilingual.dart';

/// PD-039 (owner 2026-12-13): marks an order Operations created outside the app.
/// "External order" — a store asked Hatly for a driver. "Direct order" — a customer ordered by phone / WhatsApp.
class ExternalKindChip extends StatelessWidget {
  const ExternalKindChip(this.kind, {super.key});

  final String? kind;

  @override
  Widget build(BuildContext context) {
    if (kind != 'EXTERNAL' && kind != 'DIRECT') return const SizedBox.shrink();
    final external = kind == 'EXTERNAL';
    final bg = external ? const Color(0xFFEDE7F6) : const Color(0xFFE0F2F1);
    final fg = external ? const Color(0xFF4527A0) : const Color(0xFF00695C);
    return Container(
      key: Key('external-kind-$kind'),
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration:
          BoxDecoration(color: bg, borderRadius: BorderRadius.circular(999)),
      child: Text(
        external
            ? context.t('External order', 'طلب خارجي')
            : context.t('Direct order', 'طلب مباشر'),
        style: TextStyle(color: fg, fontWeight: FontWeight.w700, fontSize: 12),
      ),
    );
  }
}

/// What the driver collects on an External order — said plainly, because the goods money never passes through Hatly.
String externalOrderMoneyNote(BuildContext context) => context.t(
    'External order: collect only the delivery fee for Hatly. The goods money is between the store and you, outside the app.',
    'طلب خارجي: حصّل رسوم التوصيل فقط لصالح هاتلي. ثمن البضاعة بينك وبين المتجر خارج التطبيق.');

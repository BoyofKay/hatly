import 'package:flutter/widgets.dart';

import '../../../core/localization/l10n/app_localizations.dart';

/// UAT 2026-11-29 (PC-03): the server stores a cancellation as `CODE: details` (Hatly / the system) or as the customer's own words.
/// The customer sees a sentence in their language for a known code — never the code and never the internal English details.
String cancellationReasonText(BuildContext context, String raw) {
  final l10n = AppLocalizations.of(context);
  final code = RegExp(r'^([A-Z_]+)(?::|$)').firstMatch(raw.trim())?.group(1);
  switch (code) {
    case 'PRICE_NOT_CONFIRMED':
      return l10n.orderCancelledPriceNotAccepted;
    case 'PRICE_DECLINED':
      return l10n.orderCancelledPriceDeclined;
    case 'PAYMENT_NOT_VERIFIED':
      return l10n.cancelReasonPaymentNotVerified;
    case 'CUSTOMER_REQUEST':
      return l10n.cancelReasonCustomerRequest;
    case 'VENDOR_UNAVAILABLE':
    case 'OUT_OF_STOCK':
      return l10n.cancelReasonStoreUnavailable;
    case 'PAYMENT_ISSUE':
      return l10n.cancelReasonPaymentIssue;
    case 'FRAUD_SUSPECTED':
    case 'OPERATIONAL_ISSUE':
    case 'OTHER':
      return l10n.cancelReasonByHatly;
    default:
      return raw; // the customer's own words, or a store's reason
  }
}

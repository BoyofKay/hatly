import 'package:flutter/material.dart';
import '../../../core/localization/l10n/app_localizations.dart';

/// Owner 2026-12-10: the message for a service switched off in Admin → Settings (server code SERVICE_CLOSED, `details.service`).
String serviceClosedMessage(AppLocalizations l10n, Object? service) {
  switch (service) {
    case 'wasaly':
      return l10n.serviceClosedWasaly;
    case 'storeCustomRequests':
      return l10n.serviceClosedStoreRequests;
    default:
      return l10n.serviceClosedHatly;
  }
}

/// Shown when a greyed-out (closed) service is tapped.
void showServiceClosed(BuildContext context, String message) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(
        key: const Key('service-closed-snack'), content: Text(message)));
}

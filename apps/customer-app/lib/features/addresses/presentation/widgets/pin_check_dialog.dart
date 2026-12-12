import 'package:flutter/material.dart';

import '../../../../core/localization/l10n/app_localizations.dart';
import '../../domain/delivery_zone.dart';

/// The customer's answer to the address check (PD-035).
enum PinCheckAnswer {
  /// Use the suggested (nearer) neighborhood.
  switchZone,

  /// Keep the chosen neighborhood and the pin as they are.
  keep,

  /// Go back and move the pin (offered when no nearer neighborhood exists).
  movePin,
}

/// Owner decision 2026-12-12 (PD-035): "Switch or keep?" — the pin is far from the chosen neighborhood / village and nearer another one
/// (or, for a village, simply far). Only a suggestion: "keep" saves both and the question is not asked again for that address.
/// Null when the dialog is dismissed.
Future<PinCheckAnswer?> showPinCheckDialog(
  BuildContext context, {
  required String chosenName,
  String? suggestedName,
  bool offerMovePin = true,
}) {
  final l10n = AppLocalizations.of(context);
  return showDialog<PinCheckAnswer>(
    context: context,
    builder: (context) => AlertDialog(
      key: const Key('pin-check-dialog'),
      title: Text(l10n.pinCheckTitle),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            suggestedName != null
                ? l10n.pinCheckCloserTo(suggestedName, chosenName)
                : l10n.pinCheckFarFrom(chosenName),
            key: const Key('pin-check-message'),
          ),
          const SizedBox(height: 8),
          Text(suggestedName != null
              ? l10n.pinCheckQuestion
              : offerMovePin
                  ? l10n.pinCheckQuestionFar
                  : l10n.pinCheckQuestionKeepOnly),
        ],
      ),
      actionsOverflowDirection: VerticalDirection.down,
      actionsOverflowButtonSpacing: 4,
      actions: [
        if (suggestedName != null)
          TextButton(
            key: const Key('pin-check-switch'),
            onPressed: () => Navigator.of(context).pop(PinCheckAnswer.switchZone),
            child: Text(l10n.pinCheckSwitch(suggestedName)),
          )
        else if (offerMovePin)
          TextButton(
            key: const Key('pin-check-move'),
            onPressed: () => Navigator.of(context).pop(PinCheckAnswer.movePin),
            child: Text(l10n.pinCheckMovePin),
          ),
        TextButton(
          key: const Key('pin-check-keep'),
          onPressed: () => Navigator.of(context).pop(PinCheckAnswer.keep),
          child: Text(l10n.pinCheckKeep),
        ),
      ],
    ),
  );
}

/// The name shown for a neighborhood in the question.
String pinCheckZoneName(DeliveryZone z, bool arabic) => z.displayName(arabic);

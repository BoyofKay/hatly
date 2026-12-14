import 'package:flutter/material.dart';
import '../../../../core/localization/l10n/app_localizations.dart';
import '../../../../core/theme/hatly_theme.dart';
import '../../domain/route_endpoint.dart';

/// The Hatly / Wasally route, origin → destination, as two labelled rows. Used on the request screen (editable), the checkout (read
/// only, exactly what the server resolved) and the order details (read only, what was frozen). A missing end says so — nothing is guessed.
class RouteSummary extends StatelessWidget {
  const RouteSummary({
    super.key,
    required this.origin,
    required this.destination,
    this.onChangeOrigin,
    this.onChangeDestination,
    this.originHint,
    this.destinationHint,
    this.originIsAddress = false,
    this.destinationIsAddress = false,
    this.destinationIsPlaceholder = false,
    this.addressLabel,
  });

  /// Owner 2026-12-14: an empty To that is still to be chosen (Wasally) shows its hint as a muted placeholder, not as a warning.
  final bool destinationIsPlaceholder;

  /// Owner UAT 2026-11-29: the delivery address in use (default, or the one picked) — shown on the address end.
  final String? addressLabel;

  /// Owner 2026-11-29: a missing end that is the customer's delivery address (chosen at checkout) — shown as such, not as "not set".
  final bool originIsAddress;
  final bool destinationIsAddress;

  /// Null while there is nothing to show (no choice and no default).
  final RouteEndpoint? origin;
  final RouteEndpoint? destination;

  /// Null = read only.
  final VoidCallback? onChangeOrigin;
  final VoidCallback? onChangeDestination;

  /// Shown instead of "not set" when an end is missing (e.g. "choose where to pick up").
  final String? originHint;
  final String? destinationHint;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        RouteEndpointRow(
          rowKey: 'route-origin',
          title: l10n.routeFromLabel,
          icon: Icons.trip_origin,
          endpoint: origin,
          hint: originHint,
          onChange: onChangeOrigin,
          isAddressEnd: originIsAddress,
          addressLabel: addressLabel,
        ),
        Padding(
          padding: const EdgeInsetsDirectional.only(start: 9),
          child: SizedBox(
            height: 14,
            child: VerticalDivider(width: 2, thickness: 2, color: p.border),
          ),
        ),
        RouteEndpointRow(
          rowKey: 'route-destination',
          title: l10n.routeToLabel,
          icon: Icons.place_outlined,
          endpoint: destination,
          hint: destinationHint,
          onChange: onChangeDestination,
          isAddressEnd: destinationIsAddress,
          isPlaceholder: destinationIsPlaceholder,
          addressLabel: addressLabel,
        ),
      ],
    );
  }
}

class RouteEndpointRow extends StatelessWidget {
  const RouteEndpointRow({
    super.key,
    required this.rowKey,
    required this.title,
    required this.icon,
    required this.endpoint,
    this.hint,
    this.onChange,
    this.isAddressEnd = false,
    this.isPlaceholder = false,
    this.addressLabel,
  });

  final bool isPlaceholder;
  final bool isAddressEnd;
  final String? addressLabel;
  final String rowKey;
  final String title;
  final IconData icon;
  final RouteEndpoint? endpoint;
  final String? hint;
  final VoidCallback? onChange;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    final e = endpoint;
    final addressEnd = isAddressEnd || (e?.isAddress ?? false);
    final missing = e == null && !addressEnd;
    final placeholder = missing && isPlaceholder;
    // Owner 2026-12-14: a service default is shown as "the default point", never by its configured name.
    final text = e == null
        ? (addressEnd
            ? (addressLabel ?? l10n.routeYourAddressEnd)
            : (hint ?? l10n.routeNotSet))
        : e.isDefault
            ? l10n.routeDefaultPointName
            : (e.label.isNotEmpty ? e.label : l10n.routeSelectedPointLabel);
    return Row(
      crossAxisAlignment: CrossAxisAlignment.center,
      children: [
        Icon(addressEnd ? Icons.home_outlined : icon,
            size: 20,
            color: placeholder
                ? p.textMuted
                : missing
                    ? p.urgent
                    : p.accent),
        const SizedBox(width: HatlySpacing.sm),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Text(title, style: context.type.caption),
                  if (e != null || addressEnd) ...[
                    const SizedBox(width: HatlySpacing.xs),
                    Flexible(
                      child: Container(
                        key: Key('$rowKey-badge'),
                        padding: const EdgeInsets.symmetric(
                            horizontal: 6, vertical: 1),
                        decoration: BoxDecoration(
                          color: (e?.isDefault ?? false)
                              ? p.surface
                              : p.accentSoft,
                          border: Border.all(
                              color: (e?.isDefault ?? false)
                                  ? p.border
                                  : p.accent),
                          borderRadius: BorderRadius.circular(HatlyRadius.chip),
                        ),
                        child: Text(
                          addressEnd
                              ? l10n.routeBadgeYourAddress
                              : e!.isDefault
                                  ? l10n.routeBadgeDefault
                                  : l10n.routeBadgeChosen,
                          style: context.type.caption,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    ),
                  ],
                ],
              ),
              Text(
                text,
                key: Key('$rowKey-label'),
                style: context.type.body.copyWith(
                  fontWeight: placeholder ? FontWeight.w400 : FontWeight.w600,
                  color: placeholder
                      ? p.textMuted
                      : missing
                          ? p.urgent
                          : null,
                ),
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
              ),
            ],
          ),
        ),
        if (onChange != null)
          TextButton(
            key: Key('$rowKey-change'),
            style: TextButton.styleFrom(minimumSize: const Size(0, 40)),
            onPressed: onChange,
            child: Text(missing ? l10n.routeChoose : l10n.routeChange),
          ),
      ],
    );
  }
}

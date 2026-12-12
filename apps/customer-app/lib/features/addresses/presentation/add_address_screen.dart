import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/localization/l10n/app_localizations.dart';
import '../../../core/network/api_exception.dart';
import '../../../core/location/device_location_service.dart';
import '../../../core/theme/hatly_theme.dart';
import '../../../core/utils/money_formatter.dart';
import '../../../shared_widgets/hatly_key_value_row.dart';
import '../../../shared_widgets/hatly_surface.dart';
import '../data/addresses_providers.dart';
import '../domain/delivery_zone.dart';
import '../domain/saved_address.dart';
import 'address_pin_picker.dart';
import 'map_point_screen.dart';
import 'widgets/pin_check_dialog.dart';

/// Create / edit a saved address — through ONE of two ALTERNATIVE methods, never both on one form:
///
///  - GPS: the customer shares their current location; the coordinates ARE the address (no area, no typed text). Location permission
///    is asked only after this method is chosen. The server checks coverage and prices delivery by road distance.
///  - MANUAL: the customer picks the delivery area (Governorate → City → Area, from `GET /delivery-zones` — never hardcoded) and writes
///    the detailed address. No location is requested and no coordinates are collected; the area's fixed fee is the base fee.
///
/// The first screen offers the two methods; after choosing, only that method's fields are shown. "Change address method" explains what
/// will be discarded before clearing it. Editing preserves the saved method. Against a backend that predates the methods the screen
/// shows the single legacy (manual) form and sends no mode. The server stays authoritative — checkout re-quotes whatever is saved.
///
/// When [existing] is supplied the screen edits it (`PATCH /addresses/:id`); otherwise it creates a new one and pops it.
class AddAddressScreen extends ConsumerStatefulWidget {
  const AddAddressScreen({super.key, this.existing, this.mapEnabled});

  final SavedAddress? existing;

  /// Test hook; defaults to the build-time flag.
  final bool? mapEnabled;

  @override
  ConsumerState<AddAddressScreen> createState() => _AddAddressScreenState();
}

class _AddAddressScreenState extends ConsumerState<AddAddressScreen> {
  final _label = TextEditingController();
  final _line1 = TextEditingController();
  final _building = TextEditingController();
  final _floor = TextEditingController();
  final _apartment = TextEditingController();
  final _landmark = TextEditingController();
  final _instructions = TextEditingController();

  /// The chosen method; null until the customer chooses (the first screen).
  AddressMode? _mode;

  String? _city;
  String? _zoneId;
  bool _zoneInitialized = false;

  /// True once the customer discarded the saved area (changed method): an edited address's old zone is then not preselected again.
  bool _zoneDiscarded = false;

  /// True while the zone was chosen for the customer because it is the ONLY active zone of the selected city.
  bool _zoneAutoSelected = false;

  double? _latitude;
  double? _longitude;
  // Owner 2026-11-29: a MANUAL address may carry an OPTIONAL map pin (separate from the GPS method's point).
  double? _pinLat;
  double? _pinLng;

  // PD-035 (owner 2026-12-12): the address check. The pin or the neighborhood changed on this screen (only then is a decision sent),
  // the customer's answer to "Switch or keep?", and whether the neighborhood was chosen for them from the pin.
  bool _pinOrZoneChanged = false;
  PinDecision? _pinDecision;
  LocationUnavailableException? _locationFailure;
  bool _zoneFromPin = false;
  bool _locating = false;
  String? _locationError;

  /// The address the map provider resolved for the GPS pin (assistive; null when Maps are off or nothing was found — never asked of the customer).
  String? _resolvedAddress;
  int _resolveSeq = 0;
  bool _isDefault = false;
  bool _isSaving = false;
  bool _showErrors = false;
  String? _error;

  bool get _isEditing => widget.existing != null;

  @override
  void initState() {
    super.initState();
    final e = widget.existing;
    // Owner UAT 2026-11-29: a NEW address opens straight on the one address form (area + details), with an optional map location —
    // no method-choice screen.
    if (e == null) _mode = AddressMode.manual;
    if (e != null) {
      // The saved method is preserved. A legacy address (saved before the two methods) is edited as MANUAL — the original area + text
      // form — and keeps no coordinates unless the customer explicitly changes the method to GPS.
      _mode = e.mode ?? AddressMode.manual;
      _label.text = e.label ?? '';
      _instructions.text = e.instructions ?? '';
      _isDefault = e.isDefault;
      if (_mode == AddressMode.gps) {
        _latitude = e.latitude;
        _longitude = e.longitude;
        _resolvedAddress = e.formattedAddress;
      } else {
        _line1.text = e
            .line1; // a MANUAL or legacy address always has written text (a GPS address never reaches this branch)
        _building.text = e.buildingNumber ?? '';
        _floor.text = e.floor ?? '';
        _apartment.text = e.apartment ?? '';
        _landmark.text = e.landmark ?? '';
        _pinLat = e.latitude;
        _pinLng = e.longitude;
      }
    }
  }

  @override
  void dispose() {
    for (final c in [
      _label,
      _line1,
      _building,
      _floor,
      _apartment,
      _landmark,
      _instructions
    ]) {
      c.dispose();
    }
    super.dispose();
  }

  /// Once the zones arrive, an edited address's own zone is preselected — but only if it is still offered. A zone that is
  /// gone (or an address that never had one) leaves the choice to the customer; nothing is guessed from coordinates.
  /// A NEW address gets the data-driven shortcuts of [_applySingleChoices].
  void _initZoneSelection(List<DeliveryZone> zones) {
    if (_zoneInitialized) return;
    _zoneInitialized = true;
    final existing = _zoneDiscarded ? null : widget.existing;
    final current = existing?.deliveryZone;
    if (existing == null) {
      _applySingleChoices(zones);
      return;
    }
    if (current == null) {
      // A legacy address: only the place is narrowed; the zone itself is an explicit customer choice (it is never assigned
      // to an old address on the customer's behalf, even when its city has a single zone).
      _applySingleChoices(zones, includeZone: false);
      return;
    }
    _city = current.cityAr;
    // A legacy combined parent can be hidden after safe migration while
    // existing addresses still refer to its original ID. Never put a missing
    // dropdown value into Flutter (which would assert and crash the editor).
    final currentIsSelectable = zones.any((z) => z.id == current.id);
    if (currentIsSelectable) _zoneId = current.id;
  }

  /// Data-driven, never hardcoded: when the backend offers exactly ONE active neighborhood / village, it is selected for the
  /// customer (shown as selected, still changeable). With several, the customer chooses from the one searchable list.
  void _applySingleChoices(List<DeliveryZone> zones,
      {bool includeZone = true}) {
    if (!includeZone || _zoneId != null || zones.length != 1) return;
    _pick(zones.single);
    _zoneAutoSelected = true;
  }

  /// One village chosen: its place (governorate / city / zone) follows it.
  void _pick(DeliveryZone z) {
    _zoneId = z.id;
    _city = z.cityAr;
  }

  /// Owner 2026-12-05 (PD-024): one searchable list of every neighborhood / village, its zone in small grey text.
  Future<void> _openVillagePicker(List<DeliveryZone> zones, bool arabic) async {
    final chosen = await showModalBottomSheet<DeliveryZone>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _VillagePickerSheet(
          zones: zones, arabic: arabic, selectedId: _zoneId),
    );
    if (chosen == null || !mounted) return;
    final changed = chosen.id != _zoneId;
    setState(() {
      _pick(chosen);
      _zoneAutoSelected = false;
      _zoneFromPin = false;
      if (changed) {
        _pinOrZoneChanged = true;
        _pinDecision = null;
      }
    });
    // Neighborhood changed away from the pin: suggest the nearer one (only a suggestion).
    if (changed && _pinLat != null) await _checkPinAgainstZone();
  }

  DeliveryZone? _zoneById(String? id) {
    if (id == null) return null;
    final zones = ref.read(deliveryZonesProvider).valueOrNull ?? const [];
    for (final z in zones) {
      if (z.id == id) return z;
    }
    return null;
  }

  /// PD-035: a pin was placed (map or "my location"). With no neighborhood yet, the nearest one is chosen for the customer (they can
  /// change it); with one, the pin is checked against it and "Switch or keep?" is asked when another is clearly nearer.
  Future<void> _onPinPlaced(double lat, double lng) async {
    setState(() {
      _pinLat = lat;
      _pinLng = lng;
      _pinOrZoneChanged = true;
      _pinDecision = null;
      _locationError = null;
    });
    if (_zoneId == null) {
      try {
        final r = await ref.read(addressesApiProvider).checkPin(lat, lng);
        final nearest = _zoneById(r?.nearest?.id);
        if (!mounted || nearest == null || _zoneId != null) return;
        setState(() {
          _pick(nearest);
          _zoneAutoSelected = false;
          _zoneFromPin = true;
        });
      } catch (_) {/* only a suggestion: the customer chooses */}
      return;
    }
    await _checkPinAgainstZone();
  }

  Future<void> _checkPinAgainstZone() async {
    final lat = _pinLat, lng = _pinLng, zoneId = _zoneId;
    if (lat == null || lng == null || zoneId == null) return;
    try {
      final r = await ref
          .read(addressesApiProvider)
          .checkPin(lat, lng, deliveryZoneId: zoneId);
      if (!mounted || r?.check == null || zoneId != _zoneId) return;
      if (r!.check!.mismatch) {
        await _askPinCheck(r.check!.suggestedZone);
      } else {
        _pinDecision = PinDecision.check;
      }
    } catch (_) {/* the server checks again on save */}
  }

  /// "Switch or keep?" Returns false when the customer chose to move the pin or closed the question (nothing decided).
  Future<bool> _askPinCheck(DeliveryZone? suggested) async {
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final chosen = _zoneById(_zoneId);
    final suggestedZone = _zoneById(suggested?.id) ?? suggested;
    final answer = await showPinCheckDialog(context,
        chosenName: chosen?.displayName(arabic) ?? '',
        suggestedName: suggestedZone?.displayName(arabic));
    if (!mounted) return false;
    switch (answer) {
      case PinCheckAnswer.switchZone:
        final z = _zoneById(suggestedZone?.id);
        if (z == null) return false;
        setState(() {
          _pick(z);
          _zoneFromPin = false;
          _pinDecision = PinDecision.check;
        });
        return true;
      case PinCheckAnswer.keep:
        setState(() => _pinDecision = PinDecision.keep);
        return true;
      case PinCheckAnswer.movePin:
        await _pickOnMap();
        return false;
      case null:
        return false;
    }
  }

  /// Opens the map: at the saved pin; else at the chosen neighborhood's centre (owner: neighborhood first); else where the phone is
  /// (location permission is asked), falling back to the town centre. The pin must be placed by the customer.
  Future<void> _pickOnMap() async {
    final zone = _zoneById(_zoneId);
    final startAtZone = _pinLat == null && zone != null && zone.hasCenter;
    final point = await pickPointOnMap(context,
        latitude: _pinLat ?? (startAtZone ? zone.centerLatitude : null),
        longitude: _pinLng ?? (startAtZone ? zone.centerLongitude : null),
        requireMove: true,
        startIsSuggestion: startAtZone);
    if (point == null || !mounted) return;
    await _onPinPlaced(point.latitude, point.longitude);
  }

  /// PD-035: one tap — the phone's location becomes the pin and the nearest neighborhood is suggested.
  Future<void> _useMyLocation() async {
    final l10n = AppLocalizations.of(context);
    setState(() {
      _locating = true;
      _locationError = null;
      _locationFailure = null;
    });
    try {
      final r =
          await ref.read(deviceLocationServiceProvider).getCurrentLocation();
      if (!mounted) return;
      await _onPinPlaced(r.latitude, r.longitude);
    } on LocationUnavailableException catch (e) {
      // Say why and how to fix it (location off / permission refused), as the map screen does; the form still works without it.
      if (mounted) {
        setState(() {
          _locationFailure = e;
          _locationError = switch (e.reason) {
            LocationUnavailableReason.servicesDisabled =>
              l10n.addressLocationServicesDisabled,
            LocationUnavailableReason.denied =>
              l10n.addressLocationPermissionDenied,
            LocationUnavailableReason.permanentlyDenied =>
              l10n.addressLocationPermissionPermanentlyDenied,
            LocationUnavailableReason.positionUnavailable =>
              l10n.addressLocationFailed,
          };
        });
      }
    } catch (_) {
      if (mounted) setState(() => _locationError = l10n.addressLocationFailed);
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  /// The GPS method got a point: the coordinates are the whole address. Nothing else is asked.
  void _onGpsPoint(double latitude, double longitude) {
    final seq = ++_resolveSeq;
    setState(() {
      _latitude = latitude;
      _longitude = longitude;
      _resolvedAddress = null;
      _error = null;
    });
    _resolveAddress(seq, latitude, longitude);
  }

  /// Assistive reverse geocoding: shows what the map provider says is at the pin so the customer never has to type an address that is
  /// already known. Silent when unavailable (Maps off, no result, offline) — the coordinates remain the address and saving is never blocked.
  Future<void> _resolveAddress(
      int seq, double latitude, double longitude) async {
    try {
      final text = (await ref
              .read(addressesApiProvider)
              .reverseGeocode(latitude, longitude))
          ?.trim();
      if (!mounted || seq != _resolveSeq || text == null || text.isEmpty) {
        return;
      }
      setState(() =>
          _resolvedAddress = text.length > 500 ? text.substring(0, 500) : text);
    } catch (_) {
      // Assistive only.
    }
  }

  /// "Change address method": says what will be discarded, then clears exactly the fields the other method does not use.
  Future<void> _changeMethod() async {
    final l10n = AppLocalizations.of(context);
    final discards = _mode == AddressMode.gps
        ? l10n.addressChangeMethodDiscardsGps
        : l10n.addressChangeMethodDiscardsManual;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        key: const Key('address-change-method-dialog'),
        title: Text(l10n.addressChangeMethodTitle),
        content:
            Text(discards, key: const Key('address-change-method-discards')),
        actions: [
          TextButton(
              key: const Key('address-change-method-cancel'),
              onPressed: () => Navigator.of(context).pop(false),
              child: Text(l10n.cancel)),
          TextButton(
              key: const Key('address-change-method-confirm'),
              onPressed: () => Navigator.of(context).pop(true),
              child: Text(l10n.addressChangeMethodConfirm)),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() {
      if (_mode == AddressMode.gps) {
        _latitude = null;
        _longitude = null;
        _resolvedAddress = null;
        _resolveSeq++;
      } else {
        _city = null;
        _zoneId = null;
        _zoneAutoSelected = false;
        _zoneInitialized = false;
        _zoneDiscarded = true;
        for (final c in [_line1, _building, _floor, _apartment, _landmark]) {
          c.clear();
        }
      }
      // Owner UAT 2026-11-29: there is no method-choice screen any more — leaving GPS goes straight to the one address form.
      _mode = AddressMode.manual;
      _error = null;
      _showErrors = false;
    });
  }

  String _errorMessage(AppLocalizations l10n, Object error) {
    if (error is ApiException) {
      switch (error.businessCode) {
        case 'DELIVERY_ZONE_UNAVAILABLE':
          return l10n.checkoutAddressZoneUnavailable;
        case 'ADDRESS_ZONE_REQUIRED':
          return l10n.addressZoneRequired;
        case 'ADDRESS_OUT_OF_SERVICE_AREA':
          return l10n.addressGpsOutsideCoverage;
        case 'INVALID_DELIVERY_LOCATION':
          return l10n.addressGpsInvalidLocation;
        case 'DISTANCE_PRICING_UNAVAILABLE':
          return l10n.addressMethodGpsUnavailable;
        case 'INVALID_DELIVERY_ADDRESS':
          return l10n.checkoutBlockerInvalidAddress;
      }
      if (error.code == 'NETWORK_ERROR') return l10n.errorNetwork;
    }
    return l10n.somethingWentWrong;
  }

  Future<void> _save() async {
    final l10n = AppLocalizations.of(context);
    setState(() => _showErrors = true);
    final includeMode = ref
        .read(addressCapabilitiesProvider)
        .maybeWhen(data: (c) => c.supportsModes, orElse: () => true);
    final AddressInput input;
    if (_mode == AddressMode.gps) {
      if (_latitude == null || _longitude == null) return;
      input = AddressInput.gps(
        label: _label.text,
        latitude: _latitude!,
        longitude: _longitude!,
        formattedAddress: _resolvedAddress,
        instructions: _instructions.text,
        isDefault: _isDefault ? true : null,
      );
    } else {
      if (_zoneId == null || _line1.text.trim().isEmpty) return;
      input = AddressInput.manual(
        label: _label.text,
        line1: _line1.text.trim(),
        deliveryZoneId: _zoneId!,
        instructions: _instructions.text,
        buildingNumber: _building.text,
        floor: _floor.text,
        apartment: _apartment.text,
        landmark: _landmark.text,
        isDefault: _isDefault ? true : null,
        includeMode: includeMode,
        pinLatitude: includeMode ? _pinLat : null,
        pinLongitude: includeMode ? _pinLng : null,
        // Sent only when there is a pin, or to clear one this address had — an address without a pin sends exactly what it did before.
        sendPin: includeMode &&
            (_pinLat != null || (widget.existing?.hasPin ?? false)),
        // PD-035: only when the pin or the neighborhood changed here; the server checks it (CHECK) unless the customer kept it.
        pinDecision: includeMode && _pinLat != null && _pinOrZoneChanged
            ? (_pinDecision ?? PinDecision.check)
            : null,
      );
    }
    setState(() {
      _isSaving = true;
      _error = null;
    });
    try {
      final api = ref.read(addressesApiProvider);
      final saved = _isEditing
          ? await api.updateAddress(widget.existing!.id, input)
          : await api.createAddress(input);
      ref.invalidate(savedAddressesProvider);
      if (mounted) context.pop(saved);
    } catch (error) {
      // PD-035: the server found the pin nearer another neighborhood — ask, then save again with the answer.
      if (error is ApiException &&
          error.businessCode == 'PIN_NEIGHBORHOOD_MISMATCH' &&
          mounted) {
        setState(() => _isSaving = false);
        final details = error.details;
        final z = details is Map && details['suggestedZone'] is Map
            ? DeliveryZone.fromJson(
                Map<String, dynamic>.from(details['suggestedZone'] as Map))
            : null;
        if (await _askPinCheck(z) && mounted) await _save();
        return;
      }
      if (mounted) setState(() => _error = _errorMessage(l10n, error));
    } finally {
      if (mounted) setState(() => _isSaving = false);
    }
  }

  Widget _field(TextEditingController controller, String label,
      {Key? key,
      int maxLines = 1,
      int? maxLength,
      String? errorText,
      String? hint,
      TextInputType? keyboardType}) {
    return TextField(
      key: key,
      controller: controller,
      maxLines: maxLines,
      maxLength: maxLength,
      keyboardType: keyboardType,
      textInputAction:
          maxLines > 1 ? TextInputAction.newline : TextInputAction.next,
      decoration: InputDecoration(
          labelText: label,
          hintText: hint,
          errorText: errorText,
          counterText: ''),
    );
  }

  String _unavailableZoneMessage(String? reason, bool arabic, String fallback) {
    switch (reason) {
      case 'SERVICE_AREA_INACTIVE':
        return arabic
            ? 'منطقة الخدمة غير نشطة حاليًا. يرجى اختيار عنوان ضمن منطقة خدمة متاحة.'
            : 'The service area is currently inactive. Choose an address in an available service area.';
      case 'DELIVERY_ZONE_INACTIVE':
        return arabic
            ? 'منطقة التوصيل هذه موقوفة حاليًا. اختر منطقة توصيل نشطة وحيًا أو قرية متاحة.'
            : 'This delivery zone is currently deactivated. Choose an active zone and neighborhood/village.';
      case 'NEIGHBORHOOD_INACTIVE':
        return arabic
            ? 'الحي أو القرية المحددة موقوفة حاليًا للتوصيل. يرجى اختيار حي أو قرية نشطة.'
            : 'Delivery to this neighborhood/village is currently deactivated. Select an active neighborhood/village.';
      case 'AREA_REMOVED':
        return arabic
            ? 'منطقة التوصيل المحفوظة لم تعد متاحة للطلبات الجديدة. يرجى تحديث عنوانك.'
            : 'The saved delivery area is no longer offered for new orders. Update your address to an available zone and neighborhood/village.';
      default:
        return fallback;
    }
  }

  Widget _zoneSection(BuildContext context, AppLocalizations l10n) {
    final p = context.palette;
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final zonesAsync = ref.watch(deliveryZonesProvider);
    final existing = widget.existing;

    return HatlySection(
      title: l10n.addressZoneSection,
      child: zonesAsync.when(
        loading: () => const Padding(
          padding: EdgeInsets.all(HatlySpacing.md),
          child: Center(
              child:
                  CircularProgressIndicator(key: Key('address-zones-loading'))),
        ),
        error: (_, __) => HatlySurface(
          key: const Key('address-zones-error'),
          child: Row(
            children: [
              Icon(Icons.error_outline, color: p.urgent),
              const SizedBox(width: HatlySpacing.ms),
              Expanded(
                  child: Text(l10n.addressZonesLoadError,
                      style: context.type.small)),
              TextButton(
                key: const Key('address-zones-retry'),
                onPressed: () => ref.invalidate(deliveryZonesProvider),
                child: Text(l10n.retry),
              ),
            ],
          ),
        ),
        data: (zones) {
          _initZoneSelection(zones);
          if (zones.isEmpty) {
            return Text(l10n.addressZonesEmpty,
                key: const Key('address-zones-empty'),
                style: context.type.small);
          }
          DeliveryZone? selected;
          for (final z in zones) {
            if (z.id == _zoneId) selected = z;
          }
          final cityHasNoZones =
              _city != null && !zones.any((z) => z.cityAr == _city);
          final zoneMissing = _showErrors && _zoneId == null;

          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (existing != null && _zoneId == null) ...[
                HatlySurface(
                  key: const Key('address-zone-banner'),
                  borderColor: p.urgent,
                  child: Row(
                    children: [
                      Icon(Icons.info_outline, color: p.urgent),
                      const SizedBox(width: HatlySpacing.ms),
                      Expanded(
                        child: Text(
                          existing.zoneStatus == AddressZoneStatus.unavailable
                              ? _unavailableZoneMessage(
                                  existing.zoneUnavailableReason,
                                  Localizations.localeOf(context)
                                          .languageCode ==
                                      'ar',
                                  l10n.addressZoneUnavailableBanner)
                              : l10n.addressZoneMissingBanner,
                          style: context.type.small,
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: HatlySpacing.ms),
              ],
              Text(l10n.addressZoneHelp,
                  key: const Key('address-zone-help'),
                  style: context.type.small.copyWith(color: p.textMuted)),
              const SizedBox(height: HatlySpacing.ms),
              InkWell(
                key: const Key('address-zone-field'),
                onTap: () => _openVillagePicker(zones, arabic),
                child: InputDecorator(
                  decoration: InputDecoration(
                    labelText:
                        arabic ? 'الحي / القرية' : 'Neighborhood / Village',
                    errorText: zoneMissing ? l10n.addressZoneRequired : null,
                    suffixIcon: const Icon(Icons.search),
                  ),
                  isEmpty: selected == null,
                  child: selected == null
                      ? null
                      : Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(selected.displayName(arabic),
                                key: const Key('address-zone-selected'),
                                style: context.type.body
                                    .copyWith(fontWeight: FontWeight.w600)),
                            Text(selected.displayZone(arabic),
                                style: context.type.caption
                                    .copyWith(color: p.textMuted)),
                          ],
                        ),
                ),
              ),
              if (cityHasNoZones) ...[
                const SizedBox(height: HatlySpacing.sm),
                Text(l10n.addressCityNoZones,
                    key: const Key('address-city-no-zones'),
                    style: context.type.small.copyWith(color: p.urgent)),
              ],
              if (_zoneFromPin && selected != null) ...[
                const SizedBox(height: HatlySpacing.sm),
                Row(
                  key: const Key('address-zone-from-pin'),
                  children: [
                    Icon(Icons.place_outlined, size: 16, color: p.link),
                    const SizedBox(width: HatlySpacing.xs),
                    Expanded(
                        child: Text(l10n.addressZoneSuggestedFromPin,
                            style: context.type.small)),
                  ],
                ),
              ],
              if (_zoneAutoSelected && selected != null) ...[
                const SizedBox(height: HatlySpacing.sm),
                Row(
                  key: const Key('address-zone-auto-selected'),
                  children: [
                    Icon(Icons.check_circle_outline, size: 16, color: p.link),
                    const SizedBox(width: HatlySpacing.xs),
                    Expanded(
                        child: Text(l10n.addressZoneAutoSelected,
                            style: context.type.small)),
                  ],
                ),
              ],
              if (selected?.deliveryFeeMinor != null) ...[
                const SizedBox(height: HatlySpacing.sm),
                Text(
                  l10n.addressZoneFeeHint(
                      formatMinorUnits(selected!.deliveryFeeMinor!, context)),
                  key: const Key('address-zone-fee'),
                  style: context.type.small,
                ),
              ],
            ],
          );
        },
      ),
    );
  }

  // ------------------------------------------------------------------------------------------------ first screen: the two methods

  Widget _methodCard({
    required Key key,
    required IconData icon,
    required String title,
    required String hint,
    required bool enabled,
    String? disabledNote,
    String disabledNoteKey = 'address-method-unavailable',
    required VoidCallback onTap,
  }) {
    final p = context.palette;
    return Opacity(
      opacity: enabled ? 1 : 0.55,
      child: InkWell(
        key: key,
        borderRadius: BorderRadius.circular(HatlyRadius.chip),
        onTap: enabled ? onTap : null,
        child: HatlySurface(
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(icon, size: 32, color: enabled ? p.link : p.textMuted),
              const SizedBox(width: HatlySpacing.ms),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title, style: context.type.title),
                    const SizedBox(height: HatlySpacing.xs),
                    Text(hint,
                        style: context.type.small.copyWith(color: p.textMuted)),
                    if (disabledNote != null) ...[
                      const SizedBox(height: HatlySpacing.xs),
                      Text(disabledNote,
                          key: Key(disabledNoteKey),
                          style: context.type.small.copyWith(color: p.urgent)),
                    ],
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _methodChooser(
      AppLocalizations l10n, AsyncValue<AddressCapabilities> capabilities) {
    final caps = capabilities.maybeWhen(data: (c) => c, orElse: () => null);
    final loading = capabilities.isLoading;
    final gpsEnabled = caps?.gpsAvailable == true;
    return Column(
      key: const Key('address-method-chooser'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(l10n.addressMethodTitle, style: context.type.title),
        const SizedBox(height: HatlySpacing.xs),
        Text(l10n.addressMethodSubtitle,
            style:
                context.type.small.copyWith(color: context.palette.textMuted)),
        const SizedBox(height: HatlySpacing.md),
        _methodCard(
          key: const Key('address-method-gps'),
          icon: Icons.my_location,
          title: l10n.addressMethodGpsTitle,
          hint: l10n.addressMethodGpsHint,
          enabled: gpsEnabled,
          disabledNote: loading
              ? l10n.addressMethodsLoading
              : (gpsEnabled ? null : l10n.addressMethodGpsUnavailable),
          disabledNoteKey: 'address-method-gps-unavailable',
          onTap: () => setState(() {
            _mode = AddressMode.gps;
            _error = null;
            _showErrors = false;
          }),
        ),
        const SizedBox(height: HatlySpacing.ms),
        _methodCard(
          key: const Key('address-method-manual'),
          icon: Icons.edit_location_alt_outlined,
          title: l10n.addressMethodManualTitle,
          hint: l10n.addressMethodManualHint,
          enabled: true,
          onTap: () => setState(() {
            _mode = AddressMode.manual;
            _error = null;
            _showErrors = false;
          }),
        ),
      ],
    );
  }

  Widget _methodHeader(AppLocalizations l10n, {required bool canChange}) {
    final p = context.palette;
    final gps = _mode == AddressMode.gps;
    return Row(
      key: const Key('address-method-header'),
      children: [
        Icon(gps ? Icons.my_location : Icons.edit_location_alt_outlined,
            size: 18, color: p.link),
        const SizedBox(width: HatlySpacing.xs),
        Expanded(
            child: Text(
                gps
                    ? l10n.addressGpsJourneyBadge
                    : l10n.addressManualJourneyBadge,
                style: context.type.caption)),
        if (canChange)
          Flexible(
            // The app theme makes buttons full-width; inside a row the label must size to its text (and may wrap on a narrow screen).
            child: TextButton(
              key: const Key('address-change-method'),
              style: TextButton.styleFrom(
                  minimumSize: const Size(0, 40),
                  padding:
                      const EdgeInsets.symmetric(horizontal: HatlySpacing.sm)),
              onPressed: _changeMethod,
              child:
                  Text(l10n.addressChangeMethod, textAlign: TextAlign.center),
            ),
          ),
      ],
    );
  }

  Widget _optionalFields(AppLocalizations l10n, {required bool withNotes}) {
    const gap = SizedBox(height: HatlySpacing.ms);
    return Column(
      children: [
        if (withNotes) ...[
          _field(_instructions, l10n.checkoutAddressInstructionsHint,
              key: const Key('address-instructions'),
              maxLines: 2,
              maxLength: 500),
          gap,
        ],
        _field(_label, l10n.addressLabelHint,
            key: const Key('address-label'), maxLength: 100),
        Align(
          alignment: AlignmentDirectional.centerStart,
          child: Wrap(
            spacing: HatlySpacing.sm,
            children: [
              for (final preset in [
                l10n.addressLabelHome,
                l10n.addressLabelWork
              ])
                ActionChip(
                    label: Text(preset),
                    onPressed: () => setState(() => _label.text = preset)),
            ],
          ),
        ),
      ],
    );
  }

  Widget _saveRow(AppLocalizations l10n, {required bool enabled}) {
    final p = context.palette;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SizedBox(height: HatlySpacing.sm),
        SwitchListTile(
          key: const Key('address-default'),
          contentPadding: EdgeInsets.zero,
          title: Text(l10n.addressMakeDefault),
          value: _isDefault,
          onChanged: (v) => setState(() => _isDefault = v),
        ),
        if (_error != null) ...[
          const SizedBox(height: HatlySpacing.sm),
          Text(_error!,
              key: const Key('address-error'),
              style: context.type.small.copyWith(color: p.urgent)),
        ],
        const SizedBox(height: HatlySpacing.lg),
        SizedBox(
          width: double.infinity,
          child: ElevatedButton(
            key: const Key('address-save'),
            style: hatlyAccentButtonStyle(context),
            onPressed: (_isSaving || !enabled) ? null : _save,
            child: _isSaving
                ? SizedBox(
                    width: 22,
                    height: 22,
                    child: CircularProgressIndicator(
                        strokeWidth: 2, color: p.accentOn))
                : Text(l10n.addressSaveButton),
          ),
        ),
      ],
    );
  }

  // ------------------------------------------------------------------------------------------------ GPS journey

  List<Widget> _gpsJourney(AppLocalizations l10n) {
    final p = context.palette;
    final located = _latitude != null && _longitude != null;
    return [
      _methodHeader(l10n, canChange: true),
      const SizedBox(height: HatlySpacing.sm),
      HatlySection(
        title: l10n.addressGpsJourneyTitle,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(l10n.addressGpsHelp,
                style: context.type.small.copyWith(color: p.textMuted)),
            const SizedBox(height: HatlySpacing.sm),
            // Location permission is requested only from here (after the customer chose GPS), by the button inside the picker.
            AddressPinPicker(
              latitude: _latitude,
              longitude: _longitude,
              mapEnabled: widget.mapEnabled ?? HatlyMaps.enabled,
              showSearch: false,
              onChanged: _onGpsPoint,
            ),
            if (located) ...[
              const SizedBox(height: HatlySpacing.sm),
              HatlySurface(
                key: const Key('address-gps-detected'),
                child: Row(
                  children: [
                    Icon(Icons.check_circle_outline, color: p.link),
                    const SizedBox(width: HatlySpacing.ms),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(l10n.addressGpsDetected,
                              style: context.type.title),
                          if (_resolvedAddress != null)
                            Text(_resolvedAddress!,
                                key: const Key('address-gps-resolved'),
                                style: context.type.body),
                          Text(gpsAddressText(_latitude!, _longitude!),
                              key: const Key('address-gps-coordinates'),
                              style: context.type.small),
                          const SizedBox(height: HatlySpacing.xs),
                          Text(l10n.addressGpsFeeNote,
                              key: const Key('address-gps-fee-note'),
                              style: context.type.small
                                  .copyWith(color: p.textMuted)),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ] else if (_showErrors)
              Padding(
                padding: const EdgeInsets.only(top: HatlySpacing.sm),
                child: Text(l10n.addressGpsNeedLocation,
                    key: const Key('address-gps-required'),
                    style: context.type.small.copyWith(color: p.urgent)),
              ),
          ],
        ),
      ),
      const SizedBox(height: HatlySpacing.lg),
      HatlySection(
          title: l10n.addressDetailsSection,
          child: _optionalFields(l10n, withNotes: true)),
      _saveRow(l10n, enabled: located),
    ];
  }

  // ------------------------------------------------------------------------------------------------ manual journey

  /// Owner UAT 2026-11-29: ONE optional button at the top — "Select a location on the map" opens the map (OpenStreetMap) with
  /// "Confirm this location". Once chosen it says so and can be changed or removed. Skipping it is fine.
  Widget _mapLocationButton(AppLocalizations l10n) {
    final p = context.palette;
    final pick = _pickOnMap;

    if (_pinLat == null) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          OutlinedButton.icon(
            key: const Key('address-use-my-location'),
            style: OutlinedButton.styleFrom(
                minimumSize: const Size.fromHeight(HatlyTouch.minTarget)),
            icon: _locating
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2))
                : const Icon(Icons.my_location),
            onPressed: _locating ? null : _useMyLocation,
            label: Text(
                _locating ? l10n.addressLocating : l10n.addressUseCurrentLocation),
          ),
          const SizedBox(height: HatlySpacing.sm),
          OutlinedButton.icon(
            key: const Key('address-manual-pin-add'),
            style: OutlinedButton.styleFrom(
                minimumSize: const Size.fromHeight(HatlyTouch.minTarget)),
            icon: const Icon(Icons.add_location_alt_outlined),
            onPressed: pick,
            label: Text(l10n.addressPinOptionalButton),
          ),
          if (_locationError != null) ...[
            const SizedBox(height: HatlySpacing.xs),
            Text(_locationError!,
                key: const Key('address-location-error'),
                style: context.type.small.copyWith(color: p.urgent)),
            if (_locationFailure?.canOpenSettings ?? false)
              Align(
                alignment: AlignmentDirectional.centerStart,
                child: TextButton(
                  key: const Key('address-location-open-settings'),
                  onPressed: () => ref
                      .read(deviceLocationServiceProvider)
                      .openAppSettings(),
                  child: Text(l10n.addressOpenSettings),
                ),
              ),
            if (_locationFailure?.canOpenLocationSettings ?? false)
              Align(
                alignment: AlignmentDirectional.centerStart,
                child: TextButton(
                  key: const Key('address-location-open-location-settings'),
                  onPressed: () => ref
                      .read(deviceLocationServiceProvider)
                      .openLocationSettings(),
                  child: Text(l10n.addressOpenLocationSettings),
                ),
              ),
          ],
        ],
      );
    }
    return HatlySurface(
      key: const Key('address-manual-pin-set'),
      child: Row(children: [
        Icon(Icons.check_circle_outline, color: p.link),
        const SizedBox(width: HatlySpacing.sm),
        Expanded(
            child: Text(l10n.addressPinSelected, style: context.type.body)),
        TextButton(
            key: const Key('address-manual-pin-change'),
            style: TextButton.styleFrom(minimumSize: const Size(0, 40)),
            onPressed: pick,
            child: Text(l10n.routeChange)),
        IconButton(
          key: const Key('address-manual-pin-remove'),
          tooltip: l10n.addressPinOptionalRemove,
          icon: const Icon(Icons.close),
          onPressed: () => setState(() {
            _pinLat = null;
            _pinLng = null;
            _pinOrZoneChanged = true;
            _pinDecision = null;
            _zoneFromPin = false;
          }),
        ),
      ]),
    );
  }

  List<Widget> _manualJourney(AppLocalizations l10n,
      {required bool pinAllowed}) {
    const gap = SizedBox(height: HatlySpacing.ms);
    // Saving needs a delivery area from the backend. While the list is loading, failed or EMPTY there is nothing the customer can
    // choose, so the button stays off (the zone section explains why) instead of offering a save that can only fail.
    final zonesReady = ref
        .watch(deliveryZonesProvider)
        .maybeWhen(data: (z) => z.isNotEmpty, orElse: () => false);
    return [
      if (pinAllowed) ...[
        _mapLocationButton(l10n),
        const SizedBox(height: HatlySpacing.lg),
      ],
      _zoneSection(context, l10n),
      const SizedBox(height: HatlySpacing.lg),
      HatlySection(
        title: l10n.addressDetailsSection,
        child: Column(
          children: [
            _field(_line1, l10n.addressDetailedLabel,
                key: const Key('address-line1'),
                hint: l10n.addressDetailedHint,
                maxLines: 2,
                maxLength: 255,
                errorText: _showErrors && _line1.text.trim().isEmpty
                    ? l10n.addressLine1Required
                    : null),
            gap,
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                    child: _field(_building, l10n.addressBuildingLabel,
                        key: const Key('address-building'), maxLength: 40)),
                const SizedBox(width: HatlySpacing.ms),
                Expanded(
                    child: _field(_floor, l10n.addressFloorLabel,
                        key: const Key('address-floor'), maxLength: 20)),
                const SizedBox(width: HatlySpacing.ms),
                Expanded(
                    child: _field(_apartment, l10n.addressApartmentLabel,
                        key: const Key('address-apartment'), maxLength: 20)),
              ],
            ),
            gap,
            _field(_landmark, l10n.addressLandmarkLabel,
                key: const Key('address-landmark'), maxLength: 200),
            gap,
            _optionalFields(l10n, withNotes: true),
          ],
        ),
      ),
      _saveRow(l10n, enabled: zonesReady),
    ];
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final capabilities = ref.watch(addressCapabilitiesProvider);
    // A backend that predates the two methods has only the (legacy) form: area + written address, no mode sent, no choice offered.
    final legacyBackend = capabilities.maybeWhen(
        data: (c) => !c.supportsModes, orElse: () => false);
    final mode = legacyBackend ? AddressMode.manual : _mode;

    return Scaffold(
      appBar: AppBar(
          title:
              Text(_isEditing ? l10n.editAddressTitle : l10n.addAddressTitle)),
      body: ListView(
        padding: const EdgeInsets.all(HatlySpacing.md),
        children: mode == null
            ? [_methodChooser(l10n, capabilities)]
            : mode == AddressMode.gps
                ? _gpsJourney(l10n)
                : _manualJourney(l10n, pinAllowed: !legacyBackend),
      ),
    );
  }
}

/// The searchable list of every neighborhood / village (owner 2026-12-05): the village name, its zone in small grey text. Zones are
/// not a separate step; typing a village's or a zone's name narrows the list (Arabic letter forms are matched loosely).
class _VillagePickerSheet extends StatefulWidget {
  const _VillagePickerSheet(
      {required this.zones, required this.arabic, this.selectedId});

  final List<DeliveryZone> zones;
  final bool arabic;
  final String? selectedId;

  @override
  State<_VillagePickerSheet> createState() => _VillagePickerSheetState();
}

String normalizeVillageSearch(String s) => s
    .toLowerCase()
    .replaceAll(RegExp('[أإآٱ]'), 'ا')
    .replaceAll('ة', 'ه')
    .replaceAll('ى', 'ي')
    .replaceAll(RegExp('[\u064B-\u0652\u0640]'), '')
    .trim();

class _VillagePickerSheetState extends State<_VillagePickerSheet> {
  String _q = '';

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    final q = normalizeVillageSearch(_q);
    final severalCities = widget.zones.map((z) => z.cityAr).toSet().length > 1;
    final shown = q.isEmpty
        ? widget.zones
        : widget.zones
            .where((z) => [
                  z.nameAr,
                  z.name,
                  z.zoneNameAr ?? '',
                  z.zoneName ?? '',
                  z.cityAr,
                  z.city
                ].any((t) => normalizeVillageSearch(t).contains(q)))
            .toList();
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: SizedBox(
        height: MediaQuery.sizeOf(context).height * 0.8,
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.all(HatlySpacing.md),
              child: TextField(
                key: const Key('address-zone-search'),
                onChanged: (v) => setState(() => _q = v),
                decoration: InputDecoration(
                  prefixIcon: const Icon(Icons.search),
                  hintText: widget.arabic
                      ? 'ابحث عن الحي أو القرية'
                      : 'Search for your neighborhood or village',
                ),
              ),
            ),
            Expanded(
              child: shown.isEmpty
                  ? Center(
                      child: Text(
                          widget.arabic ? 'لا توجد نتائج' : 'No results',
                          key: const Key('address-zone-no-results'),
                          style: context.type.small))
                  : ListView.builder(
                      itemCount: shown.length,
                      itemBuilder: (_, i) {
                        final z = shown[i];
                        final sub = severalCities
                            ? '${z.displayZone(widget.arabic)} · ${z.displayCity(widget.arabic)}'
                            : z.displayZone(widget.arabic);
                        return ListTile(
                          key: Key('address-zone-option-${z.id}'),
                          // Owner UAT 2026-12-05: the village / neighborhood name is the main, larger line; its zone is a small grey
                          // hint under it (sizes set here, never the theme's list defaults, which make the first line the smaller one).
                          title: Text(z.displayName(widget.arabic),
                              key: Key('address-zone-option-name-${z.id}'),
                              style: context.type.body
                                  .copyWith(fontWeight: FontWeight.w600)),
                          subtitle: Text(sub,
                              key: Key('address-zone-option-zone-${z.id}'),
                              style: context.type.caption
                                  .copyWith(color: p.textMuted)),
                          trailing: z.id == widget.selectedId
                              ? Icon(Icons.check, color: p.link)
                              : null,
                          onTap: () => Navigator.of(context).pop(z),
                        );
                      },
                    ),
            ),
          ],
        ),
      ),
    );
  }
}

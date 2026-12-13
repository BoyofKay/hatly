import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';
import '../../../core/error/server_refusal.dart';
import '../../../core/localization/bilingual.dart';
import '../../../core/utils/maps_helper.dart';
import '../../../core/utils/money.dart';
import '../../../shared_widgets/driver_ui.dart';
import '../data/driver_providers.dart';
import '../domain/delivery.dart';
import 'cash_collection_sheet.dart';
import 'proof_of_delivery_sheet.dart';
import 'status_labels.dart';
import '../../../core/media/media_url.dart';
import '../../../shared_widgets/voice_note_player.dart';
import 'external_kind_chip.dart';

/// CONFIRMED (locked decision): the lifecycle action buttons below are the ONLY status-changing actions this screen offers — no Accept, no
/// Reject/Decline. `_nextActions` mirrors the approved lifecycle only for which buttons to show; the backend's own OrderStateMachineService
/// (unmodified) is the sole authority.
List<(String en, String ar, String status)> _nextActions(String currentStatus,
    {bool multiStore = false}) {
  switch (currentStatus) {
    // Owner UAT 2026-12-10: "Failed Delivery" shows only once the driver marked "On the way", next to "Delivered". Before pickup the
    // backend refuses it (the button only led to an error); a problem before that is for Operations, not a failed delivery.
    case 'ASSIGNED_TO_DRIVER':
      // PD-027 (owner 2026-12-07): a multi-store order is picked up store by store, on each store's card below.
      return [
        if (!multiStore) ('Picked Up', 'تم الاستلام من المتجر', 'PICKED_UP'),
      ];
    case 'PICKED_UP':
      return [
        ('On The Way', 'في الطريق للعميل', 'ON_THE_WAY'),
      ];
    case 'ON_THE_WAY':
      return [
        ('Delivered', 'تم التسليم', 'DELIVERED'),
        ('Failed Delivery', 'توصيل فاشل', 'FAILED_DELIVERY')
      ];
    default:
      return const [];
  }
}

/// A request that never got an answer (no connection, a timeout, or a server error): the action MAY have been applied, so it is checked
/// rather than assumed either way.
bool _isUncertain(DioException error) {
  final code = error.response?.statusCode;
  return code == null || code >= 500;
}

class DeliveryDetailScreen extends ConsumerStatefulWidget {
  const DeliveryDetailScreen({super.key, required this.deliveryId});

  final String deliveryId;

  @override
  ConsumerState<DeliveryDetailScreen> createState() =>
      _DeliveryDetailScreenState();
}

class _DeliveryDetailScreenState extends ConsumerState<DeliveryDetailScreen> {
  String? _actionError;
  bool _isSubmitting = false;
  final Map<String, String> _weightInputs = {};
  final Map<String, String> _purchaseInputs = {};

  String _serverMessage(DioException error, String fallback) =>
      serverRefusalText(error.response?.data,
          httpStatus: error.response?.statusCode,
          arabic: context.isArabic,
          fallback: fallback);

  Future<void> _updateStatus(
    String status, {
    DriverFailedDeliveryReason? failureReason,
    String? proofPhotoUrl,
    String? recipientName,
  }) async {
    if (_isSubmitting) return;
    setState(() {
      _isSubmitting = true;
      _actionError = null;
    });
    try {
      await ref.read(driverApiProvider).updateDeliveryStatus(
            widget.deliveryId,
            status,
            failureReason: failureReason,
            proofPhotoUrl: proofPhotoUrl,
            recipientName: recipientName,
          );
      ref.invalidate(deliveryDetailProvider(widget.deliveryId));
      ref.invalidate(deliveriesProvider);
      ref.invalidate(earningsProvider);
    } on DioException catch (error) {
      if (_isUncertain(error)) {
        // The answer was lost, not necessarily the action: read the order back. The server treats a repeat of an already-applied status as a
        // no-op, so tapping again is always safe — but if it is already applied there is nothing left to do.
        final applied = await _statusAlreadyApplied(status);
        if (!mounted) return;
        if (applied) {
          ref.invalidate(deliveriesProvider);
          ref.invalidate(earningsProvider);
        } else {
          setState(() => _actionError = context.t(
              'No connection — the update may not have gone through. Please try again.',
              'لا يوجد اتصال — ربما لم يتم التحديث. حاول مرة أخرى.'));
        }
      } else {
        setState(() => _actionError = _serverMessage(error,
            context.t('Failed to update status.', 'تعذّر تحديث الحالة.')));
      }
    } finally {
      if (mounted) setState(() => _isSubmitting = false);
    }
  }

  /// PD-027: mark one store picked up. Repeating is harmless (the server keeps the first time).
  Future<void> _pickUpStore(DeliverySegment segment) async {
    if (_isSubmitting) return;
    setState(() {
      _isSubmitting = true;
      _actionError = null;
    });
    try {
      await ref
          .read(driverApiProvider)
          .pickUpStore(widget.deliveryId, segment.id);
      ref.invalidate(deliveryDetailProvider(widget.deliveryId));
      ref.invalidate(deliveriesProvider);
    } on DioException catch (error) {
      if (!mounted) return;
      if (_isUncertain(error)) {
        ref.invalidate(deliveryDetailProvider(widget.deliveryId));
        setState(() => _actionError = context.t(
            'No connection — the pickup may not have been saved. Check the store card and try again.',
            'لا يوجد اتصال — ربما لم يتم تسجيل الاستلام. راجع كارت المتجر وحاول مرة أخرى.'));
      } else {
        setState(() => _actionError = _serverMessage(
            error,
            context.t('Could not mark this store picked up.',
                'تعذّر تسجيل الاستلام من هذا المتجر.')));
      }
    } finally {
      if (mounted) setState(() => _isSubmitting = false);
    }
  }

  /// F-17 (owner 2026-12-10): take a photo of the Wasaly item with the camera, upload it and attach it to this part. Returns true when
  /// the photo is saved; false when the driver cancelled the camera or the photo could not be saved (the message says which).
  Future<bool> _takePickupPhoto(DeliverySegment segment) async {
    if (_isSubmitting) return false;
    final picked = await ref.read(proofOfDeliveryPhotoPickerProvider)();
    if (picked == null || !mounted) return false;
    setState(() {
      _isSubmitting = true;
      _actionError = null;
    });
    try {
      final api = ref.read(driverApiProvider);
      final url = await api.uploadProofPhoto(picked.bytes, picked.filename);
      await api.addPickupPhoto(widget.deliveryId, segment.id, url);
      ref.invalidate(deliveryDetailProvider(widget.deliveryId));
      if (mounted) {
        _float(context.t('Photo saved.', 'تم حفظ الصورة.'), ok: true);
      }
      return true;
    } on DioException catch (error) {
      if (mounted) {
        setState(() => _actionError = _isUncertain(error)
            ? context.t(
                'No connection — the photo may not have been saved. Please take it again.',
                'لا يوجد اتصال — ربما لم تُحفظ الصورة. صوّرها مرة أخرى.')
            : _serverMessage(
                error,
                context.t('Could not save the photo.',
                    'تعذّر حفظ الصورة.')));
      }
      return false;
    } finally {
      if (mounted) setState(() => _isSubmitting = false);
    }
  }

  /// R16: confirm having seen the assignment. Repeating is harmless (the server keeps the first confirmation).
  Future<void> _acknowledge() async {
    if (_isSubmitting) return;
    setState(() {
      _isSubmitting = true;
      _actionError = null;
    });
    try {
      await ref.read(driverApiProvider).acknowledgeDelivery(widget.deliveryId);
      ref.invalidate(deliveryDetailProvider(widget.deliveryId));
      ref.invalidate(deliveriesProvider);
    } on DioException catch (error) {
      if (mounted) {
        setState(() => _actionError = _serverMessage(
            error,
            context.t('Could not confirm. Please try again.',
                'تعذّر التأكيد. حاول مرة أخرى.')));
      }
    } finally {
      if (mounted) setState(() => _isSubmitting = false);
    }
  }

  Future<bool> _statusAlreadyApplied(String status) async {
    try {
      final fresh =
          await ref.refresh(deliveryDetailProvider(widget.deliveryId).future);
      return fresh.orderStatus == status;
    } catch (_) {
      return false;
    }
  }

  /// M4. The "Delivered" action has two required real-evidence steps before it ever calls `_updateStatus`: (1) cash collection — ONLY for
  /// COD/PAY_AT_DELIVERY orders with a real `amountDueMinor`, and ONLY submits a cash-remainder claim when the driver actually collected more
  /// than what was due; (2) Proof of Delivery — always required, a real uploaded photo the backend itself verifies ownership of. Cancelling
  /// either step leaves the delivery untouched.
  Future<void> _completeDelivery(Delivery delivery) async {
    if (_isSubmitting) return;

    // Nothing left to collect (owner test 2026-12-10): no cash step; go straight to the proof of delivery.
    if (delivery.hasCollectionOnDelivery &&
        delivery.amountDueMinor != null &&
        delivery.amountDueMinor! > 0) {
      final cashResult = await showModalBottomSheet<CashCollectionResult>(
        context: context,
        isScrollControlled: true,
        builder: (_) =>
            CashCollectionSheet(amountDueMinor: delivery.amountDueMinor!),
      );
      if (cashResult == null || !mounted) return;

      if (cashResult.cashReceivedMinor > delivery.amountDueMinor!) {
        setState(() {
          _isSubmitting = true;
          _actionError = null;
        });
        try {
          await ref.read(driverApiProvider).submitCashRemainder(
              widget.deliveryId, cashResult.cashReceivedMinor);
        } on DioException catch (error) {
          if (mounted) {
            setState(() => _actionError = _isUncertain(error)
                ? context.t(
                    'No connection — the cash amount may not have been recorded. Please try again.',
                    'لا يوجد اتصال — ربما لم يُسجَّل مبلغ النقد. حاول مرة أخرى.')
                : _serverMessage(
                    error,
                    context.t('Could not record the cash collected.',
                        'تعذّر تسجيل النقد المحصّل.')));
          }
          return;
        } finally {
          if (mounted) setState(() => _isSubmitting = false);
        }
      }
    }
    if (!mounted) return;

    final podResult = await showModalBottomSheet<ProofOfDeliveryResult>(
      context: context,
      isScrollControlled: true,
      builder: (_) => ProofOfDeliverySheet(
        uploadPhoto: (bytes, filename) =>
            ref.read(driverApiProvider).uploadProofPhoto(bytes, filename),
        pickPhoto: ref.read(proofOfDeliveryPhotoPickerProvider),
      ),
    );
    if (podResult == null || !mounted) return;

    await _updateStatus('DELIVERED',
        proofPhotoUrl: podResult.photoUrl,
        recipientName: podResult.recipientName);
  }

  /// A reason is REQUIRED before "Failed Delivery" submits — a single-choice picker from the controlled `DriverFailedDeliveryReason` list;
  /// dismissing it submits nothing.
  Future<void> _pickFailureReasonAndSubmit() async {
    final arabic = context.isArabic;
    final reason = await showDialog<DriverFailedDeliveryReason>(
      context: context,
      builder: (dialogContext) => SimpleDialog(
        title: Text(dialogContext.t(
            'Why did the delivery fail?', 'لماذا فشل التوصيل؟')),
        children: [
          for (final r in DriverFailedDeliveryReason.values)
            SimpleDialogOption(
              onPressed: () => Navigator.of(dialogContext).pop(r),
              child: Text(r.localized(arabic)),
            ),
        ],
      ),
    );
    if (reason == null || !mounted) return;
    await _updateStatus('FAILED_DELIVERY', failureReason: reason);
  }

  /// UAT 2026-11-28: the result of saving shows as a floating message above the bottom buttons (never covering them).
  void _float(String message, {required bool ok}) {
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(
        key: const Key('driver-float-message'),
        behavior: SnackBarBehavior.floating,
        backgroundColor: ok ? const Color(0xFF2E7D32) : const Color(0xFFB71C1C),
        content: Text(message),
      ));
  }

  Future<void> _recordWeight(String itemId) async {
    // UAT 2026-11-28: the weight is typed in kilograms (1.25 = 1 kg 250 g).
    final grams = parseKgToGrams(_weightInputs[itemId] ?? '');
    if (grams == null) {
      _float(
          context.t('Enter the weight in kg, for example 1.25.',
              'أدخل الوزن بالكيلو، مثل 1.25.'),
          ok: false);
      return;
    }
    setState(() => _actionError = null);
    try {
      await ref.read(driverApiProvider).recordWeight(itemId, grams);
      ref.invalidate(deliveryDetailProvider(widget.deliveryId));
      if (mounted) {
        _float(
            context.t('Weight saved: ${formatGrams(grams)}.',
                'تم حفظ الوزن: ${formatGrams(grams, arabic: true)}.'),
            ok: true);
      }
    } on DioException catch (error) {
      if (!mounted) return;
      // First-actor-wins rejection (already recorded by the vendor) is a normal outcome — never a crash. A lost answer is re-read, because
      // recording is not retried blindly.
      if (_isUncertain(error)) {
        final fresh = await _refreshOrNull();
        final recorded = fresh?.segments
                .expand((s) => s.items)
                .any((i) => i.id == itemId && i.actualWeightGrams != null) ??
            false;
        if (!mounted) return;
        if (recorded) {
          _float(context.t('Weight saved.', 'تم حفظ الوزن.'), ok: true);
        } else {
          _float(
              context.t(
                  'No connection — the weight may not have been saved. Please try again.',
                  'لا يوجد اتصال — ربما لم يُحفظ الوزن. حاول مرة أخرى.'),
              ok: false);
        }
      } else {
        final data = error.response?.data;
        final details = data is Map
            ? ((data['error'] is Map
                    ? (data['error'] as Map)['details']
                    : null) ??
                data['details'])
            : null;
        if (details is Map &&
            details['code'] == 'WEIGHT_OUTSIDE_MARGIN' &&
            details['requestedWeightGrams'] is num) {
          // UAT 2026-11-29 (WT-01): say exactly which weights are allowed.
          final req = (details['requestedWeightGrams'] as num).toInt();
          final low = formatGrams((req - 500).clamp(1, 1 << 30));
          final high = formatGrams(req + 500);
          final lowAr =
              formatGrams((req - 500).clamp(1, 1 << 30), arabic: true);
          final highAr = formatGrams(req + 500, arabic: true);
          _float(
            context.t(
              'Not saved: ${formatGrams(grams)} is too far from the ordered ${formatGrams(req)}. Enter a weight between $low and $high — or ask the store to adjust the amount.',
              'لم يُحفظ: ${formatGrams(grams, arabic: true)} بعيد عن الوزن المطلوب ${formatGrams(req, arabic: true)}. أدخل وزنًا بين $lowAr و$highAr — أو اطلب من المتجر تعديل الكمية.',
            ),
            ok: false,
          );
        } else {
          _float(
              _serverMessage(
                  error,
                  context.t(
                      'Could not record weight — it may already be recorded.',
                      'تعذّر تسجيل الوزن — ربما سُجّل من قبل.')),
              ok: false);
        }
      }
    }
  }

  Future<void> _recordPurchaseAmount(String itemId) async {
    // Integer money only: "40", "40.5" and "٤٠٫٥٠" are exact; anything else is rejected rather than rounded.
    final minor = parseEgpToMinor(_purchaseInputs[itemId] ?? '');
    if (minor == null) {
      setState(() => _actionError =
          context.t('Enter a valid amount.', 'أدخل مبلغًا صحيحًا.'));
      return;
    }
    setState(() => _actionError = null);
    try {
      await ref.read(driverApiProvider).recordPurchaseAmount(itemId, minor);
      ref.invalidate(deliveryDetailProvider(widget.deliveryId));
    } on DioException catch (error) {
      if (!mounted) return;
      if (_isUncertain(error)) {
        final fresh = await _refreshOrNull();
        if (!mounted) return;
        setState(() => _actionError = fresh == null
            ? context.t(
                'No connection — the amount may not have been saved. Please try again.',
                'لا يوجد اتصال — ربما لم يُحفظ المبلغ. حاول مرة أخرى.')
            : null);
      } else {
        setState(() => _actionError = _serverMessage(
            error,
            context.t('Could not record purchase amount.',
                'تعذّر تسجيل مبلغ الشراء.')));
      }
    }
  }

  Future<Delivery?> _refreshOrNull() async {
    try {
      return await ref
          .refresh(deliveryDetailProvider(widget.deliveryId).future);
    } catch (_) {
      return null;
    }
  }

  Widget _routePoint(String keyPrefix, String heading, RoutePoint point,
      {required bool isOrigin, required bool isWasally}) {
    // Owner UAT 2026-11-29: a DEFAULT point is a placeholder for pricing only, not a real place — the driver gets no point and no map,
    // just what to read: the customer's request names the store / pickup place or where to deliver.
    if (point.isDefault) {
      return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(heading, style: const TextStyle(fontWeight: FontWeight.bold)),
        Text(
          isOrigin
              ? (isWasally
                  ? context.t(
                      'Read the customer\'s request for the pickup address.',
                      'اقرأ طلب العميل لمعرفة عنوان الاستلام.')
                  : context.t(
                      'Read the customer\'s request for the store name and its address.',
                      'اقرأ طلب العميل لمعرفة اسم المتجر وعنوانه.'))
              : context.t(
                  'Read the customer\'s request for the delivery address.',
                  'اقرأ طلب العميل لمعرفة عنوان التوصيل.'),
          key: Key('$keyPrefix-read-request'),
          style: const TextStyle(fontStyle: FontStyle.italic),
        ),
      ]);
    }
    final address = point.address;
    final details = address == null ? null : _addressDetails(context, address);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(heading, style: const TextStyle(fontWeight: FontWeight.bold)),
        Text(
            '${point.label}${point.isAddress || address != null ? ' (${context.t('customer address', 'عنوان العميل')})' : ''}',
            key: Key('$keyPrefix-label')),
        if (address != null) ...[
          if (address.areaLabel != null)
            Text(address.areaLabel!,
                key: Key('$keyPrefix-area'),
                textDirection: TextDirection.rtl,
                style: const TextStyle(fontWeight: FontWeight.bold)),
          if (address.line1.isNotEmpty && address.line1 != point.label)
            Text(address.line1, key: Key('$keyPrefix-line1')),
          if (details != null) Text(details, key: Key('$keyPrefix-details')),
          if (address.instructions != null)
            Text(
                '${context.t('Instructions', 'تعليمات')}: ${address.instructions}'),
        ],
        OutlinedButton.icon(
          key: Key('$keyPrefix-maps'),
          icon: const Icon(Icons.map_outlined),
          label: Text(context.t('Open in Maps', 'فتح في الخرائط')),
          onPressed: () =>
              openInMaps(latitude: point.latitude, longitude: point.longitude),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    // Keeps the poll alive while this screen is open, so a status change made by Admin shows up here too.
    ref.watch(driverPollingServiceProvider);
    final deliveryAsync = ref.watch(deliveryDetailProvider(widget.deliveryId));
    final delivery = deliveryAsync.valueOrNull;
    // R16: an unacknowledged assignment offers only the acknowledgement; the normal steps follow once it is confirmed.
    final actions = delivery == null || delivery.needsAcknowledgement
        ? const <(String, String, String)>[]
        : _nextActions(delivery.orderStatus, multiStore: delivery.isMultiStore);

    return Scaffold(
      backgroundColor: const Color(0xFFFAFAFA),
      appBar: AppBar(
        title: Text(
            delivery == null
                ? context.t('Delivery', 'التوصيل')
                : delivery.displayNumber,
            textDirection: delivery == null ? null : TextDirection.ltr),
        backgroundColor: Colors.white,
        surfaceTintColor: Colors.transparent,
        actions: [
          if (delivery != null)
            Padding(
                padding: const EdgeInsetsDirectional.only(end: 12),
                child: Center(child: StatusChip(delivery.orderStatus)))
        ],
      ),
      body: deliveryAsync.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (error, stackTrace) => MessageView(
          icon: Icons.cloud_off_outlined,
          message: context.t(
              'Could not load this delivery.', 'تعذّر تحميل هذا الطلب.'),
          onRetry: () =>
              ref.invalidate(deliveryDetailProvider(widget.deliveryId)),
        ),
        data: (d) => _buildContent(d),
      ),
      bottomNavigationBar: delivery != null && delivery.needsAcknowledgement
          ? SafeArea(
              child: Container(
                key: const Key('ack-bar'),
                padding: const EdgeInsets.fromLTRB(16, 10, 16, 10),
                decoration: const BoxDecoration(
                    color: Colors.white,
                    border: Border(top: BorderSide(color: Color(0xFFE9E9E9)))),
                child: FilledButton.icon(
                  key: const Key('acknowledge-button'),
                  onPressed: _isSubmitting ? null : _acknowledge,
                  icon: const Icon(Icons.visibility_outlined),
                  label: Text(
                      context.t("I've seen this order", 'اطّلعت على الطلب')),
                  style: FilledButton.styleFrom(
                      minimumSize: const Size.fromHeight(50)),
                ),
              ),
            )
          : actions.isEmpty
              ? null
              : SafeArea(
                  child: Container(
                    key: const Key('action-bar'),
                    padding: const EdgeInsets.fromLTRB(16, 10, 16, 10),
                    decoration: const BoxDecoration(
                        color: Colors.white,
                        border:
                            Border(top: BorderSide(color: Color(0xFFE9E9E9)))),
                    child: Row(
                      children: [
                        for (final action in actions)
                          Expanded(
                            child: Padding(
                              padding:
                                  const EdgeInsets.symmetric(horizontal: 4),
                              child: FilledButton(
                                onPressed: _isSubmitting
                                    ? null
                                    : action.$3 == 'FAILED_DELIVERY'
                                        ? _pickFailureReasonAndSubmit
                                        : action.$3 == 'DELIVERED'
                                            ? () => _completeDelivery(delivery!)
                                            // F-17 (owner 2026-12-10): no camera from here — "Picked Up" waits until the
                                            // Wasaly item has its photo(s), taken with "Take picture(s)" on the item card.
                                            : action.$3 == 'PICKED_UP' &&
                                                    delivery!.pickupPhotoMissing
                                                ? null
                                                : () => _updateStatus(action.$3),
                                style: FilledButton.styleFrom(
                                  minimumSize: const Size.fromHeight(50),
                                  backgroundColor:
                                      action.$3 == 'FAILED_DELIVERY'
                                          ? Colors.grey.shade600
                                          : null,
                                ),
                                child: Text(context.t(action.$1, action.$2),
                                    textAlign: TextAlign.center),
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
                ),
    );
  }

  Widget _buildContent(Delivery delivery) {
    final ar = context.isArabic;
    final address = delivery.deliveryAddress;
    final details = _addressDetails(context, address);
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        if (_isSubmitting)
          const Padding(
              padding: EdgeInsets.only(bottom: 8),
              child: LinearProgressIndicator()),
        if (_actionError != null)
          Container(
            key: const Key('action-error'),
            margin: const EdgeInsets.only(bottom: 12),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
                color: const Color(0xFFFDECEA),
                borderRadius: BorderRadius.circular(12)),
            child: Text(_actionError!,
                style: const TextStyle(color: Color(0xFFB71C1C))),
          ),
        if (delivery.orderStatus == 'ASSIGNED_TO_DRIVER' ||
            delivery.isBeingPrepared)
          _AcknowledgementCard(delivery: delivery),
        if (delivery.isBeingPrepared)
          Container(
            key: const Key('being-prepared-note'),
            margin: const EdgeInsets.only(bottom: 12),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
                color: const Color(0xFFFFF4E5),
                borderRadius: BorderRadius.circular(12)),
            child: Text(context.t(
                'The store is still preparing this order. Head to the store now — you can mark it picked up once the store marks it ready.',
                'المتجر ما زال يحضّر هذا الطلب. توجّه إلى المتجر الآن — يمكنك تسجيل الاستلام بعد أن يعلن المتجر أنه جاهز.')),
          ),
        _SectionCard(
          title: context.t('Order', 'الطلب'),
          icon: Icons.receipt_long_outlined,
          children: [
            if (delivery.externalKind != null)
              Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: Align(
                      alignment: AlignmentDirectional.centerStart,
                      child: ExternalKindChip(delivery.externalKind))),
            if (delivery.isExternalOrder)
              Container(
                key: const Key('external-money-note'),
                margin: const EdgeInsets.only(bottom: 6),
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                    color: const Color(0xFFEDE7F6),
                    borderRadius: BorderRadius.circular(10)),
                child: Text(externalOrderMoneyNote(context),
                    style: const TextStyle(fontWeight: FontWeight.w600)),
              ),
            Text(
                '${context.t('Payment', 'الدفع')}: ${_paymentLabel(context, delivery.paymentMethod)}${delivery.electronicPaymentMethod != null ? ' (${delivery.electronicPaymentMethod})' : ''}'),
            if (delivery.priceMissing)
              Text(
                  context.t(
                      'No price: pay the store yourself and collect the goods money from the customer, plus the delivery fee below.',
                      'بدون سعر: ادفع للمتجر بنفسك وحصّل ثمن المشتريات من العميل، بالإضافة إلى رسوم التوصيل أدناه.'),
                  key: const Key('no-price-note'),
                  style: const TextStyle(fontWeight: FontWeight.w600))
            else
              Text(delivery.totalMinor == null
                  ? context.t(
                      'Total: price pending (confirmed during preparation)',
                      'الإجمالي: السعر قيد التأكيد أثناء التجهيز')
                  : '${context.t('Total', 'الإجمالي')}: ${formatMinor(delivery.totalMinor, arabic: ar)}'),
            // The amount to actually collect — distinct from Total whenever a wallet credit already covered part of the order. Only when there
            // is something to collect at the door; a Manual Transfer order was already paid, so nothing is shown for it.
            if (delivery.collectFromCustomerMinor != null)
              _MoneyBox(delivery: delivery)
            else if (delivery.hasCollectionOnDelivery &&
                delivery.amountDueMinor != null)
              Container(
                margin: const EdgeInsets.only(top: 8),
                padding:
                    const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                decoration: BoxDecoration(
                    color: const Color(0xFFFFF3E8),
                    borderRadius: BorderRadius.circular(12)),
                child: Text(
                  '${context.t('Amount to collect', 'المبلغ المطلوب تحصيله')}: ${formatMinor(delivery.amountDueMinor, arabic: ar)}',
                  style: const TextStyle(
                      fontWeight: FontWeight.w800,
                      fontSize: 16,
                      color: Color(0xFFE0650A)),
                ),
              ),
            if (delivery.orderNote != null)
              Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Text(
                      '${context.t('Note', 'ملاحظة')}: ${delivery.orderNote}')),
            if (delivery.operationsNote != null)
              Container(
                key: const Key('delivery-operations-note'),
                margin: const EdgeInsets.only(top: 8),
                padding:
                    const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                decoration: BoxDecoration(
                    color: const Color(0xFFE8F1FF),
                    borderRadius: BorderRadius.circular(12)),
                child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Icon(Icons.support_agent,
                          size: 20, color: Color(0xFF1F5FBF)),
                      const SizedBox(width: 8),
                      Expanded(
                          child: Text(
                              '${context.t('From Operations', 'من فريق العمليات')}: ${delivery.operationsNote}',
                              style: const TextStyle(
                                  fontWeight: FontWeight.w600))),
                    ]),
              ),
          ],
        ),
        _SectionCard(
          title: context.t('Customer', 'العميل'),
          icon: Icons.person_outline,
          children: [
            Text(delivery.customerName.isEmpty ? '—' : delivery.customerName,
                style: const TextStyle(fontWeight: FontWeight.w600)),
            if (delivery.customerPhone != null)
              Row(
                children: [
                  Expanded(
                      child: Text(delivery.customerPhone!,
                          textDirection: TextDirection.ltr,
                          textAlign: ar ? TextAlign.right : TextAlign.left)),
                  IconButton(
                    key: const Key('call-customer'),
                    icon: const Icon(Icons.call),
                    onPressed: () => launchUrl(
                        Uri(scheme: 'tel', path: delivery.customerPhone)),
                  ),
                ],
              ),
            // Owner UAT 2026-11-29: a Hatly / Wasally order shows the customer's address on the route end it belongs to (below), not here.
            if (delivery.serviceRoute == null) ...[
              if (address.areaLabel != null)
                Text(address.areaLabel!,
                    key: const Key('delivery-area'),
                    textDirection: TextDirection.rtl,
                    style: const TextStyle(fontWeight: FontWeight.bold)),
              Text(address.line1),
              if (details != null)
                Text(details, key: const Key('delivery-address-details')),
              if (address.instructions != null)
                Text(
                    '${context.t('Instructions', 'تعليمات')}: ${address.instructions}'),
              if (address.hasPin)
                OutlinedButton.icon(
                  icon: const Icon(Icons.map_outlined),
                  label: Text(context.t('Open in Maps', 'فتح في الخرائط')),
                  onPressed: () => openInMaps(
                      latitude: address.latitude!,
                      longitude: address.longitude!),
                )
              else
                Text(
                    context.t(
                        'No map pin — use the area and the written address above.',
                        'لا توجد علامة على الخريطة — استخدم المنطقة والعنوان المكتوب أعلاه.'),
                    key: const Key('delivery-no-pin')),
            ],
          ],
        ),
        if (delivery.serviceRoute != null)
          _SectionCard(
            title: delivery.serviceRoute!.service == 'WASALLY'
                ? 'Route — Wasally'
                : 'Route — Hatly',
            icon: Icons.route_outlined,
            children: [
              _routePoint(
                  'route-origin',
                  context.t('From (go here first)', 'من (اذهب إلى هنا أولًا)'),
                  delivery.serviceRoute!.origin,
                  isOrigin: true,
                  isWasally: delivery.serviceRoute!.service == 'WASALLY'),
              const SizedBox(height: 8),
              _routePoint(
                  'route-destination',
                  context.t('To (deliver here)', 'إلى (سلّم هنا)'),
                  delivery.serviceRoute!.destination,
                  isOrigin: false,
                  isWasally: delivery.serviceRoute!.service == 'WASALLY'),
            ],
          ),
        for (final segment in delivery.segments)
          _SectionCard(
            title: segment.vendorBranchName ??
                segment.adHocPlaceNameSnapshot ??
                context.t('Pickup', 'الاستلام'),
            icon: Icons.storefront_outlined,
            children: [
              Text(
                  '${context.t('Status', 'الحالة')}: ${statusLabel(context, segment.status)}'),
              if (segment.vendorBranchAddress != null)
                Text(segment.vendorBranchAddress!),
              if (segment.vendorNoteSnapshot != null &&
                  segment.vendorNoteSnapshot!.isNotEmpty)
                Padding(
                    padding: const EdgeInsets.only(top: 4),
                    child: Text(
                        '${context.t('Pickup note', 'ملاحظة الاستلام')}: ${segment.vendorNoteSnapshot}',
                        key: Key('pickup-note-${segment.id}'))),
              if (segment.vendorBranchLatitude != null &&
                  segment.vendorBranchLongitude != null)
                OutlinedButton.icon(
                  icon: const Icon(Icons.map_outlined),
                  label: Text(context.t('Open in Maps', 'فتح في الخرائط')),
                  onPressed: () => openInMaps(
                      latitude: segment.vendorBranchLatitude!,
                      longitude: segment.vendorBranchLongitude!),
                ),
              if (segment.payStoreMinor != null && !segment.isCancelled)
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text(
                    '${context.t('Pay this store', 'ادفع لهذا المتجر')}: ${formatMinor(segment.payStoreMinor, arabic: ar)}',
                    key: Key('pay-store-${segment.id}'),
                    style: const TextStyle(
                        fontWeight: FontWeight.w800, color: Color(0xFF1F5FBF)),
                  ),
                ),
              const SizedBox(height: 8),
              for (final item in segment.items)
                _ItemTile(
                  item: item,
                  weightInputs: _weightInputs,
                  purchaseInputs: _purchaseInputs,
                  onRecordWeight: () => _recordWeight(item.id),
                  onRecordPurchase: () => _recordPurchaseAmount(item.id),
                  onChanged: () => setState(() {}),
                ),
              // F-17: the Wasaly item photo, before "picked up" (once the order is assigned and confirmed).
              if (segment.pickupPhotoRequired &&
                  !segment.isCancelled &&
                  !segment.isPickedUp &&
                  !delivery.needsAcknowledgement &&
                  (delivery.orderStatus == 'ASSIGNED_TO_DRIVER' ||
                      delivery.isBeingPrepared))
                Padding(
                  key: Key('pickup-photo-section-${segment.id}'),
                  padding: const EdgeInsets.only(top: 8),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Text(
                        segment.pickupPhotoUrls.isEmpty
                            ? context.t(
                                'Take at least one picture of the item. "Picked Up" is enabled after that.',
                                'التقط صورة واحدة على الأقل للغرض. زر "تم الاستلام" يتفعّل بعدها.')
                            : context.t(
                                'Item photos: ${segment.pickupPhotoUrls.length}',
                                'عدد صور الغرض: ${segment.pickupPhotoUrls.length}'),
                        key: Key('pickup-photo-status-${segment.id}'),
                        style: TextStyle(
                            fontWeight: FontWeight.w700,
                            color: segment.pickupPhotoUrls.isEmpty
                                ? const Color(0xFFB71C1C)
                                : const Color(0xFF2E7D32)),
                      ),
                      const SizedBox(height: 4),
                      OutlinedButton.icon(
                        key: Key('pickup-photo-${segment.id}'),
                        onPressed: _isSubmitting ||
                                segment.pickupPhotoUrls.length >= 5
                            ? null
                            : () => _takePickupPhoto(segment),
                        icon: const Icon(Icons.photo_camera_outlined),
                        label: Text(segment.pickupPhotoUrls.isEmpty
                            ? context.t('Take picture(s)', 'التقط صورة أو أكثر')
                            : segment.pickupPhotoUrls.length >= 5
                                ? context.t('Maximum 5 photos',
                                    'الحد الأقصى 5 صور')
                                : context.t('Add another photo',
                                    'أضف صورة أخرى')),
                      ),
                    ],
                  ),
                ),
              // PD-027: per-store pickup on a multi-store order, once the order is assigned and confirmed.
              // A store that is already ready can be picked up while another store is still preparing (early dispatch).
              if (delivery.isMultiStore &&
                  !segment.isCancelled &&
                  !delivery.needsAcknowledgement &&
                  (delivery.orderStatus == 'ASSIGNED_TO_DRIVER' ||
                      (delivery.isBeingPrepared &&
                          (segment.isPickedUp ||
                              segment.status == 'READY_FOR_PICKUP'))))
                Padding(
                  padding: const EdgeInsets.only(top: 8),
                  child: segment.isPickedUp
                      ? Row(
                          key: Key('store-picked-up-${segment.id}'),
                          children: [
                              const Icon(Icons.check_circle,
                                  color: Color(0xFF2E7D32), size: 20),
                              const SizedBox(width: 6),
                              Text(
                                  context.t('Picked up from this store',
                                      'تم الاستلام من هذا المتجر'),
                                  style: const TextStyle(
                                      color: Color(0xFF2E7D32),
                                      fontWeight: FontWeight.w700)),
                            ])
                      : FilledButton.icon(
                          key: Key('pick-up-store-${segment.id}'),
                          onPressed: _isSubmitting || segment.needsPickupPhoto
                              ? null
                              : () => _pickUpStore(segment),
                          icon: const Icon(Icons.shopping_bag_outlined),
                          label: Text(context.t('Picked up from this store',
                              'تم الاستلام من هذا المتجر')),
                          style: FilledButton.styleFrom(
                              minimumSize: const Size.fromHeight(46)),
                        ),
                ),
            ],
          ),
        if (delivery.isMultiStore &&
            (delivery.orderStatus == 'ASSIGNED_TO_DRIVER' ||
                delivery.isBeingPrepared) &&
            !delivery.needsAcknowledgement &&
            delivery.storesLeftToPickUp > 0)
          Padding(
            key: const Key('stores-left'),
            padding: const EdgeInsets.symmetric(vertical: 4),
            child: Text(
              context.t(
                  'Stores left to pick up: ${delivery.storesLeftToPickUp}. "On The Way" appears after the last one.',
                  'المتاجر المتبقية للاستلام: ${delivery.storesLeftToPickUp}. زر "في الطريق للعميل" يظهر بعد آخر متجر.'),
              textAlign: TextAlign.center,
              style: const TextStyle(fontWeight: FontWeight.w600),
            ),
          ),
        const SizedBox(height: 12),
      ],
    );
  }
}

/// PD-027 (owner 2026-12-07): on every order the driver sees both amounts — what to pay the stores and what to collect from the
/// customer (they differ when an offer Hatly pays for, a voucher, or the customer's wallet / credit covers part of the order).
class _MoneyBox extends StatelessWidget {
  const _MoneyBox({required this.delivery});

  final Delivery delivery;

  @override
  Widget build(BuildContext context) {
    final ar = context.isArabic;
    final collect = delivery.collectFromCustomerMinor ?? 0;
    Widget line(String key, String label, int amount, Color color,
            {bool strong = true}) =>
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 2),
          child: Row(key: Key(key), children: [
            Expanded(child: Text(label)),
            Text(formatMinor(amount, arabic: ar),
                style: TextStyle(
                    fontWeight: strong ? FontWeight.w800 : FontWeight.w500,
                    fontSize: strong ? 16 : 14,
                    color: color)),
          ]),
        );
    return Container(
      key: const Key('money-box'),
      margin: const EdgeInsets.only(top: 8),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
          color: const Color(0xFFFFF3E8),
          borderRadius: BorderRadius.circular(12)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        // PD-042: no price yet, and the order may finish without one.
        if (delivery.priceMissing)
          Padding(
            key: const Key('money-pay-store-no-price'),
            padding: const EdgeInsets.symmetric(vertical: 2),
            child: Row(children: [
              Expanded(child: Text(context.t('Pay the store', 'ادفع للمتجر'))),
              Text(context.t('No price', 'بدون سعر'),
                  style: const TextStyle(
                      fontWeight: FontWeight.w800,
                      fontSize: 16,
                      color: Color(0xFF1F5FBF))),
            ]),
          ),
        if (delivery.payStoresTotalMinor != null &&
            delivery.payStoresTotalMinor! > 0)
          line(
              'money-pay-stores',
              delivery.isMultiStore
                  ? context.t(
                      'Pay the stores (total)', 'ادفع للمتاجر (الإجمالي)')
                  : context.t('Pay the store', 'ادفع للمتجر'),
              delivery.payStoresTotalMinor!,
              const Color(0xFF1F5FBF)),
        collect > 0
            ? line(
                'money-collect',
                delivery.priceMissing
                    ? context.t('Collect from the customer (delivery fee)',
                        'حصّل من العميل (رسوم التوصيل)')
                    : context.t('Collect from the customer', 'حصّل من العميل'),
                collect,
                const Color(0xFFE0650A))
            : Padding(
                key: const Key('money-collect'),
                padding: const EdgeInsets.symmetric(vertical: 2),
                child: Text(
                    context.t('Nothing to collect, already paid',
                        'لا يوجد تحصيل — العميل دفع بالفعل'),
                    style: const TextStyle(fontWeight: FontWeight.w700)),
              ),
        if (delivery.walletPaidMinor > 0)
          line(
              'money-wallet',
              context.t('Paid from Hatly wallet', 'مدفوع من محفظة هاتلي'),
              delivery.walletPaidMinor,
              Colors.black54,
              strong: false),
        if (delivery.creditPaidMinor > 0)
          line(
              'money-credit',
              context.t('Paid from Hatly credit', 'مدفوع من رصيد هاتلي'),
              delivery.creditPaidMinor,
              Colors.black54,
              strong: false),
      ]),
    );
  }
}

String _paymentLabel(BuildContext context, String method) {
  switch (method) {
    case 'COD':
    case 'PAY_AT_DELIVERY':
      return context.t(method, 'الدفع عند الاستلام');
    default:
      return method;
  }
}

class _SectionCard extends StatelessWidget {
  const _SectionCard({required this.title, required this.children, this.icon});

  final String title;
  final IconData? icon;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return DriverCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(children: [
            if (icon != null) ...[
              Icon(icon,
                  size: 18, color: Theme.of(context).colorScheme.primary),
              const SizedBox(width: 6)
            ],
            Expanded(
                child: Text(title,
                    style: const TextStyle(fontWeight: FontWeight.w800))),
          ]),
          const SizedBox(height: 8),
          ...children,
        ],
      ),
    );
  }
}

class _ItemTile extends StatelessWidget {
  const _ItemTile({
    required this.item,
    required this.weightInputs,
    required this.purchaseInputs,
    required this.onRecordWeight,
    required this.onRecordPurchase,
    required this.onChanged,
  });

  final DeliverySegmentItem item;
  final Map<String, String> weightInputs;
  final Map<String, String> purchaseInputs;
  final VoidCallback onRecordWeight;
  final VoidCallback onRecordPurchase;
  final VoidCallback onChanged;

  @override
  Widget build(BuildContext context) {
    final ar = context.isArabic;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
              '${item.productNameSnapshot ?? ((item.freeTextDescriptionSnapshot?.isNotEmpty ?? false) ? item.freeTextDescriptionSnapshot! : (item.voiceNoteUrlSnapshot != null ? context.t('Voice note request', 'طلب برسالة صوتية') : context.t('Item', 'صنف')))} x${item.quantity}',
              style: const TextStyle(fontWeight: FontWeight.w600)),
          if (item.isAdHoc &&
              resolveMediaUrl(item.voiceNoteUrlSnapshot) != null)
            Padding(
                padding: const EdgeInsets.only(top: 4),
                child: VoiceNotePlayer(
                    url: resolveMediaUrl(item.voiceNoteUrlSnapshot)!)),
          if (item.isAdHoc &&
              item.imageUrlsSnapshot
                  .map(resolveMediaUrl)
                  .whereType<String>()
                  .isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Wrap(spacing: 8, children: [
                for (final url in item.imageUrlsSnapshot
                    .map(resolveMediaUrl)
                    .whereType<String>())
                  GestureDetector(
                    onTap: () => showDialog<void>(
                        context: context,
                        builder: (_) => Dialog(
                            child:
                                InteractiveViewer(child: Image.network(url)))),
                    child: ClipRRect(
                        borderRadius: BorderRadius.circular(8),
                        child: Image.network(url,
                            width: 64,
                            height: 64,
                            fit: BoxFit.cover,
                            errorBuilder: (_, __, ___) => const SizedBox(
                                width: 64,
                                height: 64,
                                child: Icon(Icons.broken_image_outlined)))),
                  ),
              ]),
            ),
          if (item.notes != null && item.notes!.isNotEmpty)
            Text(item.notes!,
                style: const TextStyle(fontSize: 12, color: Color(0xFF6B6B6B))),
          if (item.isWeighted)
            item.actualWeightGrams != null
                ? Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                        Text(
                            '${context.t('Weight recorded', 'الوزن المسجّل')}: ${formatGrams(item.actualWeightGrams!, arabic: ar)}',
                            style: const TextStyle(color: Colors.green)),
                        if (item.finalAmountMinor != null &&
                            item.estimatedAmountMinor != null &&
                            item.finalAmountMinor != item.estimatedAmountMinor)
                          Text(
                            '${context.t('Adjustment of weight', 'تعديل الوزن')}: ${item.finalAmountMinor! > item.estimatedAmountMinor! ? '+' : '−'}${formatMinor((item.finalAmountMinor! - item.estimatedAmountMinor!).abs(), arabic: ar)}',
                            key: Key('driver-weight-adjustment-${item.id}'),
                            style: const TextStyle(
                                fontSize: 12, fontWeight: FontWeight.w600),
                          ),
                      ])
                : Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                          '${context.t('Requested', 'المطلوب')}: ${item.requestedWeightGrams != null ? formatGrams(item.requestedWeightGrams!, arabic: ar) : '—'}'),
                      // VN-09: the final weight must be within 0.5 kg of the order (the server refuses anything else).
                      if (item.requestedWeightGrams != null)
                        Text(
                          context.t(
                            'Allowed: ${formatGrams((item.requestedWeightGrams! - 500).clamp(1, 1 << 30), arabic: ar)} – ${formatGrams(item.requestedWeightGrams! + 500, arabic: ar)}. Outside this, the store adjusts the weight.',
                            'المسموح: ${formatGrams((item.requestedWeightGrams! - 500).clamp(1, 1 << 30), arabic: ar)} – ${formatGrams(item.requestedWeightGrams! + 500, arabic: ar)}. خارج ذلك يعدّل المتجر الوزن.',
                          ),
                          key: Key('driver-weight-margin-${item.id}'),
                          style: const TextStyle(
                              fontSize: 12, color: Color(0xFF6B6B6B)),
                        ),
                      Row(
                        children: [
                          SizedBox(
                            width: 120,
                            child: TextField(
                              key: Key('driver-weight-kg-${item.id}'),
                              decoration: InputDecoration(
                                  hintText: context.t(
                                      'kg, e.g. 1.25', 'كجم، مثل 1.25'),
                                  suffixText: context.t('kg', 'كجم'),
                                  isDense: true),
                              keyboardType:
                                  const TextInputType.numberWithOptions(
                                      decimal: true),
                              onChanged: (v) {
                                weightInputs[item.id] = v;
                                onChanged();
                              },
                            ),
                          ),
                          TextButton(
                              onPressed: onRecordWeight,
                              child: Text(context.t('Save', 'حفظ'))),
                        ],
                      ),
                    ],
                  ),
          // VN-09 (owner 2026-11-28): prices are entered by Hatly Operations only; the driver sees the price, never edits it.
          if (item.isAdHoc)
            Text(
              item.actualAmountMinor != null
                  ? '${context.t('Price (set by Hatly)', 'السعر (حددته هاتلي)')}: ${formatMinor(item.actualAmountMinor, arabic: ar)}'
                  : context.t(
                      'Price is set by Hatly Operations. If the shop price is different, call Operations.',
                      'تحدد هاتلي السعر. إذا كان سعر المحل مختلفًا اتصل بفريق العمليات.'),
              key: Key('driver-item-price-${item.id}'),
              style: TextStyle(
                  color: item.actualAmountMinor != null
                      ? Colors.green.shade800
                      : const Color(0xFF6B6B6B),
                  fontWeight: FontWeight.w600),
            ),
        ],
      ),
    );
  }
}

/// Building / floor / apartment / landmark in one line, or null when the customer gave none.
String? _addressDetails(BuildContext context, DeliveryAddress a) {
  final parts = <String>[
    if (a.buildingNumber != null)
      '${context.t('Building', 'مبنى')} ${a.buildingNumber}',
    if (a.floor != null) '${context.t('Floor', 'الدور')} ${a.floor}',
    if (a.apartment != null) '${context.t('Apt', 'شقة')} ${a.apartment}',
    if (a.landmark != null) a.landmark!,
  ];
  return parts.isEmpty ? null : parts.join(' · ');
}

/// R16/R17: the assignment card — acknowledge-by time (or when it was acknowledged) and how to reach Operations. Drivers cannot release an
/// order themselves: if there is a problem, they call Operations.
class _AcknowledgementCard extends ConsumerWidget {
  const _AcknowledgementCard({required this.delivery});

  final Delivery delivery;

  String _time(BuildContext context, DateTime at) =>
      TimeOfDay.fromDateTime(at.toLocal()).format(context);

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final phone = ref.watch(operationsPhoneProvider).valueOrNull;
    final acknowledged = delivery.acknowledgedAt;
    final deadline = delivery.acceptDeadlineAt;
    final overdue = acknowledged == null &&
        deadline != null &&
        deadline.isBefore(DateTime.now());
    return Container(
      key: const Key('acknowledgement-card'),
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: acknowledged != null
            ? const Color(0xFFE8F5E9)
            : (overdue ? const Color(0xFFFFF3E0) : const Color(0xFFE3F2FD)),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (acknowledged != null)
            Text(
                context.t('Seen at ${_time(context, acknowledged)}',
                    'تم الاطلاع الساعة ${_time(context, acknowledged)}'),
                key: const Key('acknowledged-at'),
                style: const TextStyle(fontWeight: FontWeight.w600))
          else ...[
            Text(
                context.t('New assignment — please confirm you have seen it',
                    'إسناد جديد — أكّد اطلاعك عليه'),
                style: const TextStyle(fontWeight: FontWeight.w600)),
            if (deadline != null)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(
                  overdue
                      ? context.t(
                          'Confirmation was due at ${_time(context, deadline)} — Operations have been told',
                          'كان التأكيد مطلوبًا قبل ${_time(context, deadline)} — تم إبلاغ العمليات')
                      : context.t('Confirm by ${_time(context, deadline)}',
                          'أكّد قبل ${_time(context, deadline)}'),
                  key: const Key('acknowledge-deadline'),
                ),
              ),
          ],
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text(
                context.t(
                    'A problem with this order? Call Operations — they can reassign it.',
                    'مشكلة في هذا الطلب؟ اتصل بالعمليات — يمكنهم إعادة إسناده.'),
                style: const TextStyle(fontSize: 13)),
          ),
          if (phone != null)
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: TextButton.icon(
                key: const Key('call-operations'),
                onPressed: () => launchUrl(Uri(scheme: 'tel', path: phone)),
                icon: const Icon(Icons.support_agent),
                label: Text(context.t('Call Operations', 'اتصل بالعمليات')),
              ),
            ),
        ],
      ),
    );
  }
}

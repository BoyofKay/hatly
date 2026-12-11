import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/localization/l10n/app_localizations.dart';
import '../../../core/network/api_exception.dart';
import '../../../core/theme/hatly_theme.dart';
import '../../../core/utils/money_formatter.dart';
import '../../../shared_widgets/hatly_surface.dart';
import '../../../shared_widgets/ltr_text.dart';
import '../../checkout/presentation/widgets/checkout_coupon_section.dart';
import '../data/promotions_api.dart';
import '../../auth/presentation/phone_verification_prompt_controller.dart';
import '../../auth/presentation/widgets/sms_verify_sheet.dart';
import 'deals_section.dart';
import 'voucher_history_screen.dart';
import 'voucher_scanner_screen.dart';

/// "My vouchers" (owner decisions 2026-12-04): the customer's own unique codes, plus a box to add one (typed, or from a
/// scanned street-marketing QR — `/v/:code` opens this screen with [initialCode] and adds it straight away).
/// PD-022 C (2026-12-05): "Scan" opens the camera inside the app; the scanned code is added and shows in the list below.
class VouchersScreen extends ConsumerStatefulWidget {
  const VouchersScreen({super.key, this.initialCode, this.scan});
  final String? initialCode;

  /// Opens the scanner and returns the scanned code (null = cancelled). Tests replace it; the default opens [VoucherScannerScreen].
  final Future<String?> Function(BuildContext context)? scan;

  @override
  ConsumerState<VouchersScreen> createState() => _VouchersScreenState();
}

class _VouchersScreenState extends ConsumerState<VouchersScreen> {
  final _code = TextEditingController();
  bool _busy = false;
  String? _error;
  bool _errorNeedsVerification = false;
  String? _done;

  @override
  void initState() {
    super.initState();
    final c = widget.initialCode?.trim();
    if (c != null && c.isNotEmpty) {
      _code.text = c.toUpperCase();
      WidgetsBinding.instance.addPostFrameCallback((_) => _claim());
    }
  }

  @override
  void dispose() {
    _code.dispose();
    super.dispose();
  }

  Future<void> _scan() async {
    if (_busy) return;
    final open = widget.scan ??
        (BuildContext c) => Navigator.of(c).push<String>(
            MaterialPageRoute(builder: (_) => const VoucherScannerScreen()));
    final code = await open(context);
    if (!mounted || code == null || code.isEmpty) return;
    _code.text = code;
    await _claim();
  }

  Future<void> _claim() async {
    final code = _code.text.trim();
    if (code.isEmpty || _busy) return;
    final l10n = AppLocalizations.of(context);
    setState(() {
      _busy = true;
      _error = null;
      _errorNeedsVerification = false;
      _done = null;
    });
    try {
      await ref.read(promotionsApiProvider).claim(code);
      if (!mounted) return;
      _code.clear();
      setState(() => _done = l10n.vouchersAdded);
      ref.invalidate(myVouchersProvider);
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _errorNeedsVerification = e.code == 'PROMO_VERIFICATION_REQUIRED';
        _error = promoReasonMessage(l10n, e.code,
            smsVerify: ref.read(smsPhoneVerifyAvailableProvider));
      });
    } catch (_) {
      if (!mounted) return;
      setState(() => _error = l10n.somethingWentWrong);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final vouchers = ref.watch(myVouchersProvider);
    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.vouchersTitle),
        actions: [
          IconButton(
            key: const Key('vouchers-history'),
            icon: const Icon(Icons.history),
            tooltip: l10n.voucherHistoryTitle,
            onPressed: () => Navigator.of(context).push(
              MaterialPageRoute<void>(
                builder: (_) => const VoucherHistoryScreen(),
              ),
            ),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () async => ref.invalidate(myVouchersProvider),
        child: ListView(
          padding: const EdgeInsets.all(HatlySpacing.screenPadding),
          children: [
            HatlySurface(
              padding: const EdgeInsets.all(HatlySpacing.md),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(children: [
                    Expanded(
                      child: TextField(
                        key: const Key('vouchers-code-field'),
                        controller: _code,
                        textCapitalization: TextCapitalization.characters,
                        textDirection: TextDirection.ltr,
                        decoration:
                            InputDecoration(hintText: l10n.vouchersCodeHint),
                        onSubmitted: (_) => _claim(),
                      ),
                    ),
                    const SizedBox(width: HatlySpacing.sm),
                    FilledButton(
                      key: const Key('vouchers-add'),
                      style: FilledButton.styleFrom(
                          minimumSize: const Size(64, 48)),
                      onPressed: _busy ? null : _claim,
                      child:
                          Text(_busy ? l10n.vouchersAdding : l10n.vouchersAdd),
                    ),
                  ]),
                  const SizedBox(height: HatlySpacing.sm),
                  OutlinedButton.icon(
                    key: const Key('vouchers-scan'),
                    style: OutlinedButton.styleFrom(
                        minimumSize: const Size.fromHeight(48)),
                    onPressed: _busy ? null : _scan,
                    icon: const Icon(Icons.qr_code_scanner),
                    label: Text(l10n.vouchersScan),
                  ),
                  if (_error != null) ...[
                    const SizedBox(height: HatlySpacing.sm),
                    Text(_error!,
                        key: const Key('vouchers-error'),
                        style: context.type.small.copyWith(color: p.urgent)),
                    if (_errorNeedsVerification) ...[
                      const SizedBox(height: HatlySpacing.xs),
                      const VerifyPhoneNowButton(),
                    ],
                  ],
                  if (_done != null) ...[
                    const SizedBox(height: HatlySpacing.sm),
                    Text(_done!,
                        key: const Key('vouchers-done'),
                        style: context.type.small.copyWith(color: p.success)),
                  ],
                ],
              ),
            ),
            const SizedBox(height: HatlySpacing.lg),
            vouchers.when(
              loading: () => const Center(
                  child: Padding(
                      padding: EdgeInsets.all(HatlySpacing.lg),
                      child: CircularProgressIndicator())),
              error: (_, __) =>
                  Text(l10n.somethingWentWrong, style: context.type.caption),
              data: (list) => list.isEmpty
                  ? Padding(
                      padding: const EdgeInsets.all(HatlySpacing.lg),
                      child: Text(l10n.vouchersEmpty,
                          key: const Key('vouchers-empty'),
                          textAlign: TextAlign.center,
                          style: context.type.caption),
                    )
                  : Column(children: [
                      for (final v in list) ...[
                        HatlySurface(
                          key: Key('voucher-${v.code}'),
                          padding: const EdgeInsets.all(HatlySpacing.md),
                          child: Row(children: [
                            Icon(Icons.confirmation_number_outlined,
                                color: p.accent),
                            const SizedBox(width: HatlySpacing.sm),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(v.deal.displayName(arabic),
                                      style: context.type.body.copyWith(
                                          fontWeight: FontWeight.w700)),
                                  Text(
                                      v.deal.isCredit
                                          ? l10n.voucherCreditLeft(
                                              formatMinorUnits(
                                                  v.deal.creditLeftMinor ??
                                                      v.deal.discountValue,
                                                  context))
                                          : dealValueText(
                                              context, l10n, v.deal),
                                      key: v.deal.isCredit
                                          ? Key('voucher-credit-${v.code}')
                                          : null,
                                      style: context.type.small.copyWith(
                                          color: p.accent,
                                          fontWeight: FontWeight.w600)),
                                  if (v.deal.zoneLimited)
                                    Text(l10n.voucherZoneLimited,
                                        style: context.type.caption),
                                  if (dealConditionsText(context, l10n, v.deal)
                                      .isNotEmpty)
                                    Text(
                                        dealConditionsText(
                                            context, l10n, v.deal),
                                        style: context.type.caption),
                                  LtrText(v.code,
                                      style: context.type.caption.copyWith(
                                          fontWeight: FontWeight.w700)),
                                  Text(
                                      v.deal.isCredit
                                          ? l10n.voucherCreditHint
                                          : l10n.vouchersUseAtCheckout,
                                      style: context.type.caption),
                                ],
                              ),
                            ),
                          ]),
                        ),
                        const SizedBox(height: HatlySpacing.sm),
                      ],
                    ]),
            ),
          ],
        ),
      ),
    );
  }
}

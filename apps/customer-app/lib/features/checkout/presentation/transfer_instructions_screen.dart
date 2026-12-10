import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';
import 'payment_labels.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/localization/l10n/app_localizations.dart';
import '../../../core/theme/hatly_theme.dart';
import '../../../core/utils/money_formatter.dart';
import '../../../core/utils/whatsapp_helper.dart';
import '../../../shared_widgets/hatly_loading_view.dart';
import '../../../shared_widgets/hatly_state_view.dart';
import '../../../shared_widgets/ltr_text.dart';
import '../data/checkout_providers.dart';
import '../data/manual_transfer_api.dart';
import '../../orders/data/orders_providers.dart';
import '../../../core/routing/router_stack.dart';

/// CONFIRMED (Payment Verification chunk, sections 2/6): shown once,
/// right after order creation, for CUSTOMER_TRANSFER orders. Opening
/// WhatsApp from here does NOT suspend or terminate the order — the
/// order already exists server-side (`Payment.status` starts at
/// `PENDING`, moving to `UNDER_REVIEW` once the customer taps "I've
/// sent the payment" below). The customer never needs to return here
/// or take any further action after Admin approves — Order
/// History/Details (built in a prior phase) already surfaces the
/// authoritative current payment state whenever they next open the
/// app, with zero changes needed for that.
class TransferInstructionsScreen extends ConsumerStatefulWidget {
  const TransferInstructionsScreen({
    super.key,
    required this.orderId,
    required this.totalMinor,
    required this.paymentMethodLabel,
    this.orderNumber,
    this.paymentMethodCode,
  });

  /// INSTAPAY / VODAFONE_CASH / … — the app the customer chose, shown first.
  final String? paymentMethodCode;

  final String orderId;

  /// The HT-… number the customer and Hatly staff use. When the screen is opened without it, it is read from the order.
  final String? orderNumber;
  final int? totalMinor;

  /// The customer's actually-chosen sub-option (InstaPay / Wallet) —
  /// see CheckoutScreen's own comment for why this is threaded through
  /// explicitly rather than re-derived from the destination config.
  final String paymentMethodLabel;

  @override
  ConsumerState<TransferInstructionsScreen> createState() =>
      _TransferInstructionsScreenState();
}

class _TransferInstructionsScreenState
    extends ConsumerState<TransferInstructionsScreen> {
  bool _claimed = false;
  bool _claiming = false;
  bool _opening = false;
  bool _changing = false;
  String? _method;
  String? _error;

  @override
  void initState() {
    super.initState();
    _method = widget.paymentMethodCode;
    // Coming back to this page after sending: the button stays locked (owner UAT 2026-11-28).
    Future.microtask(() async {
      try {
        final order =
            await ref.read(orderDetailsProvider(widget.orderId).future);
        final status = order.payment?.status;
        if (!mounted) return;
        setState(() {
          _method ??=
              order.payment?.electronicMethod ?? order.electronicPaymentMethod;
          if (status != null && status != 'PENDING') _claimed = true;
        });
      } catch (_) {/* offline: the server stays the source of truth */}
    });
  }

  Future<String> _orderNumber() async {
    if (widget.orderNumber != null) return widget.orderNumber!;
    try {
      return (await ref.read(orderDetailsProvider(widget.orderId).future))
          .orderNumber;
    } catch (_) {
      return widget.orderId;
    }
  }

  /// WhatsApp with the ready message (order number, app, amount) — puts Hatly at the top of the share list. Never marks anything as sent.
  Future<void> _whatsApp(ManualTransferConfig config) async {
    if (_opening) return;
    setState(() => _opening = true);
    try {
      final number = await _orderNumber();
      if (!mounted) return;
      final message = buildTransferProofMessage(
        orderNumber: number,
        paymentMethodLabel: _method == null
            ? widget.paymentMethodLabel
            : electronicMethodLabel(context, _method!),
        formattedAmount: widget.totalMinor != null
            ? formatMinorUnits(widget.totalMinor!, context)
            : '—',
        hatlyNumber: config.numberFor(_method),
      );
      await openWhatsAppWithMessage(
          phoneNumber: config.whatsappNumber, message: message);
    } finally {
      if (mounted) setState(() => _opening = false);
    }
  }

  /// "I've sent the transfer": only now does Hatly's team see it for checking (owner UAT 2026-11-28). Locks afterwards.
  Future<void> _claim() async {
    if (_claiming || _claimed) return;
    setState(() {
      _claiming = true;
      _error = null;
    });
    try {
      await ref.read(manualTransferApiProvider).claimTransfer(widget.orderId);
      ref.invalidate(orderDetailsProvider(widget.orderId));
      if (mounted) setState(() => _claimed = true);
    } catch (_) {
      if (mounted) {
        setState(
            () => _error = AppLocalizations.of(context).somethingWentWrong);
      }
    } finally {
      if (mounted) setState(() => _claiming = false);
    }
  }

  Future<void> _changeMethod(ManualTransferConfig config) async {
    final l10n = AppLocalizations.of(context);
    final choice = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                  padding:
                      const EdgeInsets.symmetric(horizontal: HatlySpacing.md),
                  child: Text(l10n.transferChangeMethodTitle,
                      style: ctx.type.title)),
              const SizedBox(height: HatlySpacing.sm),
              for (final code
                  in config.electronicMethods.where((m) => m != _method))
                ListTile(
                  key: Key('transfer-method-$code'),
                  leading: _AppBadge(app: _appFor(code), size: 36),
                  title: Text(electronicMethodLabel(ctx, code)),
                  onTap: () => Navigator.of(ctx).pop(code),
                ),
              ListTile(
                key: const Key('transfer-method-COD'),
                leading: const CircleAvatar(
                    radius: 18, child: Icon(Icons.payments_outlined)),
                title: Text(l10n.transferSwitchToCod),
                subtitle: Text(l10n.transferSwitchToCodHint),
                onTap: () => Navigator.of(ctx).pop('COD'),
              ),
              const SizedBox(height: HatlySpacing.sm),
            ]),
      ),
    );
    if (choice == null || !mounted) return;
    setState(() {
      _changing = true;
      _error = null;
    });
    try {
      await ref
          .read(manualTransferApiProvider)
          .changePaymentMethod(widget.orderId, choice == 'COD' ? null : choice);
      ref.invalidate(orderDetailsProvider(widget.orderId));
      if (!mounted) return;
      if (choice == 'COD') {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(l10n.transferSwitchedToCod)));
        GoRouter.of(context).replaceFlowWith('/orders/${widget.orderId}');
        return;
      }
      setState(() => _method = choice);
    } catch (_) {
      if (mounted) setState(() => _error = l10n.transferChangeMethodFailed);
    } finally {
      if (mounted) setState(() => _changing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    final configAsync = ref.watch(manualTransferConfigProvider);
    final amount = widget.totalMinor != null
        ? formatMinorUnits(widget.totalMinor!, context)
        : '—';

    return Scaffold(
      appBar: AppBar(title: Text(l10n.transferInstructionsTitle)),
      body: configAsync.when(
        loading: () => const HatlyLoadingView(),
        error: (error, stackTrace) => HatlyStateView(
          icon: Icons.error_outline,
          title: l10n.transferNotAvailable,
          retryLabel: l10n.retry,
          onRetry: () => ref.invalidate(manualTransferConfigProvider),
        ),
        data: (config) {
          final app = _method == null ? null : _appFor(_method!);
          return ListView(
            padding: const EdgeInsets.all(HatlySpacing.md),
            children: [
              _Step(
                number: 1,
                title: l10n.transferStep1Title,
                body: l10n.transferStep1Body,
                child: OutlinedButton.icon(
                  key: const Key('transfer-step1-whatsapp'),
                  icon: const Icon(Icons.chat_outlined),
                  label: Text(l10n.transferStep1Button),
                  onPressed: _opening ? null : () => _whatsApp(config),
                ),
              ),
              _Step(
                number: 2,
                title: l10n.transferStep2Title(amount),
                body: l10n.transferStep2Body,
                child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Card(
                        margin: EdgeInsets.zero,
                        child: Padding(
                          padding: const EdgeInsets.all(HatlySpacing.ms),
                          child: Row(children: [
                            // Owner UAT 2026-11-28 (MT-01 point 2): the number of the chosen app.
                            Expanded(
                                child: LtrText(config.numberFor(_method),
                                    key: const Key('transfer-number'),
                                    style: const TextStyle(
                                        fontSize: 20,
                                        fontWeight: FontWeight.w700))),
                            IconButton(
                              key: const Key('transfer-copy-number'),
                              tooltip: l10n.transferCopyNumber,
                              icon: const Icon(Icons.copy),
                              onPressed: () async {
                                await Clipboard.setData(ClipboardData(
                                    text: config.numberFor(_method)));
                                if (context.mounted) {
                                  ScaffoldMessenger.of(context).showSnackBar(
                                      SnackBar(
                                          content:
                                              Text(l10n.transferNumberCopied)));
                                }
                              },
                            ),
                          ]),
                        ),
                      ),
                      // Owner UAT 2026-11-28 (MT-01 point 1): the chosen app, big, in this step; tapping it opens the app itself.
                      if (app != null) ...[
                        const SizedBox(height: HatlySpacing.md),
                        Center(
                          child: InkWell(
                            key: const Key('transfer-open-app'),
                            borderRadius: BorderRadius.circular(24),
                            onTap: () => _openApp(app),
                            child: _AppBadge(app: app, size: 96),
                          ),
                        ),
                        const SizedBox(height: HatlySpacing.xs),
                        Text(electronicMethodLabel(context, app.code),
                            textAlign: TextAlign.center,
                            style: context.type.title),
                        Text(l10n.transferTapToOpenApp,
                            textAlign: TextAlign.center,
                            style: context.type.caption),
                      ],
                      Center(
                        child: TextButton.icon(
                          key: const Key('transfer-change-method'),
                          onPressed: _changing || _claimed
                              ? null
                              : () => _changeMethod(config),
                          icon: const Icon(Icons.swap_horiz),
                          label: Text(l10n.transferChangeMethod),
                        ),
                      ),
                    ]),
              ),
              _Step(
                number: 3,
                title: l10n.transferStep3Title,
                body: l10n.transferStep3Body,
                child: Center(
                  child: TextButton.icon(
                    key: const Key('transfer-step3-whatsapp'),
                    onPressed: _opening ? null : () => _whatsApp(config),
                    icon: const Icon(Icons.chat_outlined),
                    label: Text(l10n.transferShareLaterLink),
                  ),
                ),
              ),
              _Step(
                number: 4,
                title: l10n.transferStep4Title,
                body: l10n.transferStep4Body,
                child: SizedBox(
                  width: double.infinity,
                  child: FilledButton.icon(
                    key: const Key('transfer-step3-sent'),
                    icon: Icon(
                        _claimed ? Icons.check_circle : Icons.send_outlined),
                    label: Text(_claimed
                        ? l10n.transferSentForReview
                        : l10n.transferIveSent),
                    onPressed: _claimed || _claiming ? null : _claim,
                  ),
                ),
              ),
              if (_claiming) const HatlyLoadingView(inline: true),
              if (_claimed)
                Text(l10n.transferAwaitingVerification,
                    key: const Key('transfer-awaiting'),
                    style: TextStyle(color: p.textMuted)),
              if (_error != null)
                Text(_error!, style: TextStyle(color: p.urgent)),
              const SizedBox(height: HatlySpacing.lg),
              OutlinedButton(
                key: const Key('transfer-view-order'),
                onPressed: () => GoRouter.of(context)
                    .replaceFlowWith('/orders/${widget.orderId}'),
                child: Text(l10n.transferViewOrder),
              ),
            ],
          );
        },
      ),
    );
  }
}

/// The transfer apps (PD-006) and how to open each one: the installed app itself on Android (its launcher entry), else its store page.
/// On iPhone (owner 2026-12-09): the installed app itself through its link address ([iosScheme], e.g. `appname://`), else the app's
/// own App Store page, else an App Store search. A scheme is added only once it is confirmed on an iPhone (Safari opens the app).
class _TransferApp {
  const _TransferApp(this.code, this.storeQuery, this.color,
      {this.androidId, this.iosAppStoreId, this.iosScheme});
  final String code;
  final String storeQuery;
  final Color color;
  final String? androidId;
  final String? iosAppStoreId;
  final String? iosScheme;

  Uri get storeUri {
    if (defaultTargetPlatform == TargetPlatform.iOS) {
      return iosAppStoreId != null
          ? Uri.parse('https://apps.apple.com/eg/app/id$iosAppStoreId')
          : Uri.parse(
              'https://apps.apple.com/eg/search?term=${Uri.encodeComponent(storeQuery)}');
    }
    return androidId != null
        ? Uri.parse('https://play.google.com/store/apps/details?id=$androidId')
        : Uri.parse(
            'https://play.google.com/store/search?q=${Uri.encodeComponent(storeQuery)}&c=apps');
  }
}

const _transferApps = [
  _TransferApp('INSTAPAY', 'InstaPay Egypt', Color(0xFF4B2C82),
      androidId: 'com.egyptianbanks.instapay', iosAppStoreId: '1592108795'),
  _TransferApp('VODAFONE_CASH', 'Ana Vodafone', Color(0xFFE60000),
      androidId: 'com.emeint.android.myservices', iosAppStoreId: '437564823'),
  _TransferApp('ORANGE_CASH', 'Orange Cash', Color(0xFFFF7900),
      androidId: 'com.orange.mobinilandme', iosAppStoreId: '942568333'),
  _TransferApp('WE_PAY', 'WE Pay', Color(0xFF5C2D91),
      androidId: 'com.TE.WEWallet', iosAppStoreId: '1485158275'),
  // e& cash opens the operator's main app (My e&) on both phones (owner 2026-12-10).
  _TransferApp('ETISALAT_CASH', 'My e&', Color(0xFF00A651),
      androidId: 'com.etisalat', iosAppStoreId: '558287646'),
];

_TransferApp _appFor(String code) =>
    _transferApps.firstWhere((a) => a.code == code,
        orElse: () => _TransferApp(code, code, const Color(0xFF6B6B6B)));

/// Native side: MainActivity ("hatly/apps" → launchApp), Android's own launch intent for the package.
const _appsChannel = MethodChannel('hatly/apps');

/// Owner UAT 2026-11-28 (MT-04): open the transfer app itself; only when it is not installed, its store page. (The earlier plugin check
/// only matched "default" activities, which launcher screens are not, so it always fell back to the store.)
Future<void> _openApp(_TransferApp app) async {
  if (defaultTargetPlatform == TargetPlatform.android &&
      app.androidId != null) {
    try {
      if (await _appsChannel
              .invokeMethod<bool>('launchApp', {'package': app.androidId}) ==
          true) {
        return;
      }
    } catch (_) {/* fall back to the store page */}
  }
  if (defaultTargetPlatform == TargetPlatform.iOS && app.iosScheme != null) {
    try {
      if (await launchUrl(Uri.parse('${app.iosScheme}://'),
          mode: LaunchMode.externalNonBrowserApplication)) {
        return;
      }
    } catch (_) {/* not installed: fall back to the store page */}
  }
  await launchUrl(app.storeUri, mode: LaunchMode.externalApplication);
}

class _AppBadge extends StatelessWidget {
  const _AppBadge({required this.app, required this.size});
  final _TransferApp app;
  final double size;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
          color: app.color,
          borderRadius: BorderRadius.circular(size * 0.24),
          boxShadow: const [
            BoxShadow(
                color: Colors.black26, blurRadius: 6, offset: Offset(0, 2))
          ]),
      alignment: Alignment.center,
      child: Icon(electronicMethodIcon(app.code),
          color: Colors.white, size: size * 0.5),
    );
  }
}

class _Step extends StatelessWidget {
  const _Step(
      {required this.number,
      required this.title,
      required this.body,
      required this.child});
  final int number;
  final String title;
  final String body;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    // UAT 2026-11-28: the number and the text are indented; the step's content (number card, app icon, buttons) uses the full page
    // width, so it is centred on the page, not on the indented paragraph.
    return Padding(
      padding: const EdgeInsets.only(bottom: HatlySpacing.lg),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          CircleAvatar(
              radius: 14,
              backgroundColor: p.accent,
              child: Text('$number',
                  style: const TextStyle(
                      color: Colors.white, fontWeight: FontWeight.w700))),
          const SizedBox(width: HatlySpacing.ms),
          Expanded(
            child:
                Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(title,
                  style:
                      context.type.body.copyWith(fontWeight: FontWeight.w700)),
              const SizedBox(height: 2),
              Text(body,
                  style: context.type.small.copyWith(color: p.textMuted)),
            ]),
          ),
        ]),
        const SizedBox(height: HatlySpacing.sm),
        child,
      ]),
    );
  }
}

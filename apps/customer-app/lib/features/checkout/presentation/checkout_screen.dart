import '../../promotions/presentation/deals_section.dart';
import 'package:flutter/material.dart';
import '../../../shared_widgets/hatly_surface.dart';
import '../../hatly_service/presentation/widgets/route_summary.dart';
import '../../hatly_service/presentation/widgets/route_endpoint_sheet.dart';
import '../../hatly_service/data/hatly_service_api.dart';
import '../../hatly_service/domain/route_endpoint.dart';
import '../../cart/presentation/cart_error_messages.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/localization/l10n/app_localizations.dart';
import '../../../core/theme/hatly_theme.dart';
import '../../../core/utils/money_formatter.dart';
import '../../../shared_widgets/hatly_key_value_row.dart';
import '../../../shared_widgets/hatly_loading_view.dart';
import '../../../shared_widgets/hatly_state_view.dart';
import '../../../shared_widgets/ltr_text.dart';
import '../../addresses/data/addresses_providers.dart';
import '../../addresses/domain/saved_address.dart';
import '../../addresses/presentation/widgets/pin_check_dialog.dart';
import '../../cart/data/cart_providers.dart';
import '../../cart/domain/cart.dart';
import '../data/checkout_controller.dart';
import '../domain/checkout_quote.dart';
import '../domain/wasaly_consent.dart';
import 'checkout_error_messages.dart';
import 'widgets/wasaly_consent_sheet.dart';
import 'widgets/checkout_address_section.dart';
import 'widgets/checkout_coupon_section.dart';
import 'widgets/checkout_fulfillment_section.dart';
import 'widgets/checkout_payment_section.dart';
import 'widgets/checkout_summary_section.dart';
import 'widgets/checkout_wallet_section.dart';
import '../../auth/presentation/phone_verification_prompt_controller.dart';
import '../../auth/presentation/widgets/sms_verify_sheet.dart';

/// Checkout. Order of the page: fulfilment + address → delivery estimate (expandable breakdown) → payment → wallet → coupon
/// → order summary; the total and the confirm button stay pinned at the bottom.
///
/// Everything numeric — fee, discount, wallet split, ETA, total — comes from the server's quote
/// ([CheckoutController]); this screen never prices anything. The quote is asked for again whenever a choice changes, and the
/// order is placed with the quote token the customer confirmed: if it went stale the server refuses, this screen shows the
/// current quote and the customer confirms again.
class CheckoutScreen extends ConsumerStatefulWidget {
  const CheckoutScreen({super.key});

  @override
  ConsumerState<CheckoutScreen> createState() => _CheckoutScreenState();
}

class _CheckoutScreenState extends ConsumerState<CheckoutScreen> {
  String? _submitError;

  /// PD-035: addresses already asked "Switch or keep?" in this app session (asked once; answering stops it for good).
  static final Set<String> _pinAsked = {};

  /// PD-035 (owner 2026-12-12): an address saved before the address check whose pin is nearer another neighborhood is asked about once,
  /// at checkout. Nothing changes without the customer's answer; closing the question keeps the neighborhood centre for the price.
  Future<void> _maybeAskPinCheck(String? addressId) async {
    if (addressId == null || _pinAsked.contains(addressId)) return;
    final addresses = ref.read(savedAddressesProvider).valueOrNull;
    if (addresses == null) return;
    SavedAddress? address;
    for (final a in addresses) {
      if (a.id == addressId) address = a;
    }
    if (address == null || !address.pinNeedsAnswer) return;
    _pinAsked.add(addressId);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final suggested = address.pinCheck?.suggestedZone;
    final answer = await showPinCheckDialog(context,
        chosenName: address.deliveryZone?.displayName(arabic) ?? address.line1,
        suggestedName: suggested?.displayName(arabic),
        offerMovePin: false);
    if (!mounted || answer == null || answer == PinCheckAnswer.movePin) {
      return;
    }
    try {
      await ref.read(addressesApiProvider).answerPinCheck(addressId,
          switchToZoneId:
              answer == PinCheckAnswer.switchZone ? suggested?.id : null);
      ref.invalidate(savedAddressesProvider);
      if (mounted) {
        ref.read(checkoutControllerProvider.notifier).selectAddress(addressId);
      }
    } catch (_) {/* asked again next time the app opens */}
  }

  Future<void> _pickAddress() async {
    final result = await context.push<SavedAddress>('/checkout/address');
    if (result != null && mounted) {
      ref.read(checkoutControllerProvider.notifier).selectAddress(result.id);
    }
  }

  /// Owner 2026-12-13 (B1): on every Wasaly order the customer can change the "To" here, with the same picker as the request screen.
  /// The server checks the route again (the two ends cannot be the same place) and the fee is re-quoted.
  Future<void> _changeWasalyDestination(ResolvedRoute route) async {
    RouteDefaults defaults;
    try {
      defaults = await ref.read(routeDefaultsProvider.future);
    } catch (_) {
      defaults = RouteDefaults.none;
    }
    if (!mounted) return;
    final choice = await showRouteEndpointSheet(
      context,
      isOrigin: false,
      current: route.destination,
      defaultEndpoint: defaults.wasallyDestination,
      otherEnd: route.origin,
    );
    if (choice == null || !mounted) return;
    if (choice.endpoint == null && !choice.useDefault) return;
    final error =
        await ref.read(cartControllerProvider.notifier).updateAdHocRoute(
              destination: choice.endpoint,
              clearDestination: choice.endpoint == null && choice.useDefault,
            );
    if (!mounted) return;
    if (error != null) {
      setState(() => _submitError = localizedCartErrorMessage(context, error));
      return;
    }
    setState(() => _submitError = null);
    await ref
        .read(checkoutControllerProvider.notifier)
        .refresh(selectionChanged: true);
  }

  Future<void> _changeFulfillment(String type) async {
    final error = await ref
        .read(checkoutControllerProvider.notifier)
        .setFulfillment(type);
    if (error != null && mounted) {
      setState(() => _submitError = localizedCheckoutErrorMessage(
          context, error,
          smsVerify: ref.read(smsPhoneVerifyAvailableProvider)));
    }
  }

  Future<void> _submit() async {
    setState(() => _submitError = null);
    // F-17: a Wasaly request is placed only after the customer accepts the current conditions (every group ticked).
    WasalyConsentAcceptance? consent;
    final cart = ref.read(cartControllerProvider).valueOrNull;
    if (cart != null && cartHasWasaly(cart)) {
      consent = await showWasalyConsentSheet(context);
      if (consent == null || !mounted)
        return; // closed without agreeing: nothing is placed
    }
    final outcome = await ref
        .read(checkoutControllerProvider.notifier)
        .placeOrder(wasalyConsent: consent);
    if (!mounted) return;
    final order = outcome.order;
    if (order != null) {
      ref.read(serviceRouteAddressIdProvider.notifier).state =
          null; // the next request starts from the default address again
      // Home stays underneath; the success screen replaces the whole checkout flow.
      context.go('/');
      context.push('/checkout/success/${order.id}');
    } else if (outcome.error != null) {
      setState(() => _submitError = localizedCheckoutErrorMessage(
          context, outcome.error!,
          smsVerify: ref.read(smsPhoneVerifyAvailableProvider)));
    }
    // A stale quote needs no message here: the screen now shows the current quote and the notice.
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final cartAsync = ref.watch(cartControllerProvider);
    final checkout = ref.watch(checkoutControllerProvider);
    final controller = ref.read(checkoutControllerProvider.notifier);
    final quote = checkout.quote;
    // PD-035: watched so the one-time "Switch or keep?" question can run once the saved addresses are loaded.
    ref.watch(savedAddressesProvider);
    final quotedAddressId = quote?.address?.addressId;
    if (quotedAddressId != null && !_pinAsked.contains(quotedAddressId)) {
      WidgetsBinding.instance.addPostFrameCallback(
          (_) => mounted ? _maybeAskPinCheck(quotedAddressId) : null);
    }

    Widget body;
    if (cartAsync.hasError && !cartAsync.hasValue) {
      body = HatlyStateView(
        icon: Icons.error_outline,
        title: l10n.somethingWentWrong,
        retryLabel: l10n.retry,
        onRetry: () => ref.read(cartControllerProvider.notifier).refresh(),
      );
    } else if (quote == null && checkout.quoteError != null) {
      body = HatlyStateView(
        icon: Icons.error_outline,
        title: localizedCheckoutErrorMessage(context, checkout.quoteError!,
            smsVerify: ref.watch(smsPhoneVerifyAvailableProvider)),
        retryLabel: l10n.retry,
        onRetry: controller.refresh,
      );
    } else if (quote == null || !cartAsync.hasValue) {
      body = const HatlyLoadingView();
    } else if (quote.isEmptyCart) {
      body = HatlyStateView(
        icon: Icons.shopping_cart_outlined,
        title: l10n.cartEmptyTitle,
        retryLabel: l10n.cart,
        onRetry: () => context.pop(),
      );
    } else {
      body = _Content(
        quote: quote,
        checkout: checkout,
        submitError: _submitError,
        onPickAddress: _pickAddress,
        onChangeWasalyDestination: _changeWasalyDestination,
        onChangeFulfillment: _changeFulfillment,
        cartItems: cartAsync.requireValue,
      );
    }

    return Scaffold(
      appBar: AppBar(title: Text(l10n.checkoutTitle)),
      body: Column(
        children: [
          Expanded(child: body),
          if (quote != null && !quote.isEmptyCart)
            _StickyBar(checkout: checkout, onSubmit: _submit),
        ],
      ),
    );
  }
}

class _Content extends ConsumerWidget {
  const _Content({
    required this.quote,
    required this.checkout,
    required this.submitError,
    required this.onPickAddress,
    required this.onChangeWasalyDestination,
    required this.onChangeFulfillment,
    required this.cartItems,
  });

  final CheckoutQuote quote;
  final CheckoutState checkout;
  final String? submitError;
  final VoidCallback onPickAddress;
  final ValueChanged<ResolvedRoute> onChangeWasalyDestination;
  final ValueChanged<String> onChangeFulfillment;
  final Cart cartItems;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    final controller = ref.read(checkoutControllerProvider.notifier);
    final selection = checkout.selection;
    final smsVerify = ref.watch(smsPhoneVerifyAvailableProvider);
    const verifyCode = 'PROMO_VERIFICATION_REQUIRED';
    final needsVerification = checkout.couponRejection?.reasonCode ==
            verifyCode ||
        (quote.credit?.blocked.any((b) => b.reason == verifyCode) ?? false) ||
        quote.deals.any((d) => d.reason == verifyCode);
    final blockerMessages = <String>{
      for (final b in quote.blockers)
        if (checkoutBlockerMessage(context, b.code, b.details)
            case final message?)
          message,
    };

    // Owner 2026-11-29: a Hatly / Wasally request has no pickup choice and no separate address card — the delivery address IS one end of
    // the route below (Hatly's To, Wasally's From unless another place was chosen) and is changed right there. The address card is shown
    // only while there is no usable address yet.
    final isServiceRoute = quote.delivery?.route != null;
    final addressNeeded = quote.address?.snapshot == null ||
        quote.eligibility?.serviceable == false;
    final route = quote.delivery?.route;
    final isWasaly = quote.delivery?.service == 'WASALLY';
    // Owner 2026-12-13 (B): a Hatly request from a customer with no usable address yet shows only "select your delivery address" — not
    // the two default points, which are not where the order goes. Ends the customer chose on the request are shown as before.
    // PD-046 (owner 2026-12-14): a Hatly request from a place has no From for the customer — the fee is from Hatly's default start — so
    // checkout shows the normal Delivery Address card, like any order, and no route. A store request (its From is the store) and Wasaly
    // keep their route.
    final plainHatly = route != null &&
        !isWasaly &&
        route.origin.source != RouteEndpointSource.customer;
    return ListView(
      padding: const EdgeInsets.all(HatlySpacing.md),
      children: [
        if (checkout.staleNotice != null) ...[
          _Banner(
            key: const Key('checkout-stale-notice'),
            icon: Icons.info_outline,
            color: p.warning,
            text: checkout.staleNotice!.reason == 'QUOTE_EXPIRED'
                ? l10n.checkoutStaleExpired
                : l10n.checkoutStaleChanged,
          ),
          const SizedBox(height: HatlySpacing.md),
        ],
        // Owner 2026-12-24: when the cart's store does not offer pickup there is nothing to choose — the section is hidden. A cart
        // with several stores keeps it: it says pickup works with one store at a time.
        if (quote.fulfillment != null &&
            !isServiceRoute &&
            (quote.fulfillment!.pickupAvailable ||
                quote.fulfillment!.isPickup ||
                quote.fulfillment!.pickupUnavailableReason ==
                    'PICKUP_SINGLE_VENDOR_ONLY')) ...[
          CheckoutFulfillmentSection(
            fulfillment: quote.fulfillment!,
            enabled: !checkout.isSubmitting,
            onChanged: onChangeFulfillment,
          ),
          const SizedBox(height: HatlySpacing.lg),
        ],
        if (!isServiceRoute || addressNeeded || plainHatly) ...[
          CheckoutAddressSection(quote: quote, onPickAddress: onPickAddress),
          const SizedBox(height: HatlySpacing.lg),
        ],
        // Hatly / Wasally: the route exactly as the server resolved it, before the customer confirms (PD-012).
        if (route != null && !plainHatly) ...[
          HatlySection(
            title: l10n.routeSectionTitle,
            child: HatlySurface(
              child: RouteSummary(
                key: const Key('checkout-route'),
                origin: route.origin,
                destination: route.destination,
                onChangeOrigin: route.origin.isAddress ? onPickAddress : null,
                onChangeDestination: route.destination.isAddress
                    ? onPickAddress
                    : isWasaly && !checkout.isSubmitting
                        ? () => onChangeWasalyDestination(route)
                        : null,
              ),
            ),
          ),
          const SizedBox(height: HatlySpacing.lg),
        ],
        // Owner 2026-12-24: no separate delivery box — the fee is in the order cost, the time sits next to "Order summary".
        if (quote.payment != null) ...[
          CheckoutPaymentSection(
            quote: quote,
            selection: selection,
            onSelect: (method, electronic) =>
                controller.selectPayment(method, electronicMethod: electronic),
            onSelectElectronic: controller.selectElectronicMethod,
          ),
          const SizedBox(height: HatlySpacing.lg),
          // U2: a pickup order is paid in cash at the counter — the wallet is never offered for it. Owner 2026-11-29: nor for Hatly / Wasally
          // (not shown at all); a store custom request keeps the section with its "not available for this order" note.
          if (!(quote.fulfillment?.isPickup ?? false) && !isServiceRoute) ...[
            CheckoutWalletSection(
              quote: quote,
              selection: selection,
              onToggle: controller.setUseWallet,
              onAmount: controller.setWalletAmount,
            ),
            const SizedBox(height: HatlySpacing.lg),
          ],
        ],
        // 2026-12-04: "Deals for you" — applied deals, the customer's vouchers (one tap to use), and "add X more" nudges.
        if (quote.deals.isNotEmpty) ...[
          DealsSection(
            deals: quote.deals,
            busy: checkout.isQuoting || checkout.isSubmitting,
            onUse: controller.applyCoupon,
            lockedReason: (code) => promoReasonMessage(
                AppLocalizations.of(context), code,
                smsVerify: smsVerify),
          ),
          const SizedBox(height: HatlySpacing.lg),
        ],
        CheckoutCouponSection(
          coupon: quote.coupon,
          rejection: checkout.couponRejection,
          isBusy: checkout.isQuoting || checkout.isSubmitting,
          onApply: controller.applyCoupon,
          onRemove: controller.removeCoupon,
          smsVerify: smsVerify,
        ),
        // PD-034 (V3): "Verify now" when a deal, code or Hatly credit is waiting for a verified phone and the SMS check is on.
        if (smsVerify && needsVerification) ...[
          const SizedBox(height: HatlySpacing.sm),
          const VerifyPhoneNowButton(),
        ],
        const SizedBox(height: HatlySpacing.lg),
        CheckoutItemsSummary(cart: cartItems, eta: quote.delivery?.eta),
        CheckoutTotals(
            quote: quote,
            deliveryOnly: cartItems.isDeliveryOnly,
            smsVerify: smsVerify),
        for (final message in blockerMessages) ...[
          const SizedBox(height: HatlySpacing.sm),
          _Banner(
            key: const Key('checkout-blocker'),
            icon: Icons.error_outline,
            color: p.urgent,
            text: message,
          ),
        ],
        if (submitError != null) ...[
          const SizedBox(height: HatlySpacing.sm),
          _Banner(
            key: const Key('checkout-submit-error'),
            icon: Icons.error_outline,
            color: p.urgent,
            text: submitError!,
          ),
        ],
        const SizedBox(height: HatlySpacing.md),
      ],
    );
  }
}

class _Banner extends StatelessWidget {
  const _Banner(
      {super.key, required this.icon, required this.color, required this.text});

  final IconData icon;
  final Color color;
  final String text;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      liveRegion: true,
      child: Container(
        padding: const EdgeInsets.all(HatlySpacing.ms),
        decoration: BoxDecoration(
          color: color.withValues(alpha: 0.12),
          borderRadius: BorderRadius.circular(HatlyRadius.card),
          border: Border.all(color: color.withValues(alpha: 0.4)),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(icon, color: color, size: 20),
            const SizedBox(width: HatlySpacing.sm),
            Expanded(
                child: Text(text,
                    style: context.type.small
                        .copyWith(color: context.palette.textPrimary))),
          ],
        ),
      ),
    );
  }
}

/// The pinned bottom bar: the total (what the customer will be charged), what is still due after the wallet, and the confirm
/// button. Disabled — with the reason — until the server says the order can be placed.
class _StickyBar extends ConsumerWidget {
  const _StickyBar({required this.checkout, required this.onSubmit});

  final CheckoutState checkout;
  final VoidCallback onSubmit;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    final quote = checkout.quote!;
    final summary = quote.summary;
    final total = summary?.totalMinor;
    final due = summary?.amountDueMinor;
    final showDue = summary != null &&
        (summary.walletAppliedMinor > 0 || summary.creditAppliedMinor > 0) &&
        due != null;

    String? hint;
    if (!checkout.canSubmit && !checkout.isQuoting) {
      if (checkout.selection.needsElectronicMethod &&
          checkout.selection.electronicMethod == null) {
        hint = l10n.checkoutChooseElectronicMethod;
      } else if (quote.address?.snapshot == null &&
          !(quote.fulfillment?.isPickup ?? false)) {
        hint = l10n.checkoutSelectAddressCta;
      } else if (quote.eligibility != null && !quote.eligibility!.serviceable) {
        hint = switch (quote.eligibility!.code) {
          'ADDRESS_ZONE_REQUIRED' => l10n.checkoutAddressZoneRequired,
          'DELIVERY_ZONE_UNAVAILABLE' => l10n.checkoutAddressZoneUnavailable,
          _ => l10n.checkoutAddressOutOfServiceArea,
        };
      } else if (quote.hasBlocker('ELECTRONIC_PAYMENT_METHOD_NOT_AVAILABLE')) {
        hint = l10n.checkoutElectronicMethodUnavailable;
      } else if (quote.blockers.isNotEmpty) {
        // Never a silently disabled button: whatever the server refused, say that the order cannot be confirmed yet.
        hint = l10n.checkoutCannotConfirmYet;
      }
    }

    return Material(
      color: p.surface,
      elevation: 8,
      shadowColor: p.shadow,
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(HatlySpacing.md, HatlySpacing.ms,
              HatlySpacing.md, HatlySpacing.ms),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(l10n.orderTotalLabel, style: context.type.body),
                  ),
                  if (checkout.isQuoting)
                    const Padding(
                      padding: EdgeInsetsDirectional.only(end: HatlySpacing.sm),
                      child: SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(strokeWidth: 2)),
                    ),
                  Flexible(
                      child: Semantics(
                    liveRegion: true,
                    child: total == null
                        ? Text(
                            quote.hasPendingPricing
                                ? l10n.hatlyServicePricePending
                                : l10n.checkoutTotalPending,
                            key: const Key('checkout-total'),
                            style: quote.hasPendingPricing
                                ? context.type.small
                                : context.type.title)
                        : LtrText(
                            formatMinorUnits(total, context),
                            key: const Key('checkout-total'),
                            style: context.type.h2,
                          ),
                  )),
                ],
              ),
              if (showDue)
                Row(
                  children: [
                    Expanded(
                        child: Text(l10n.checkoutAmountDue,
                            style: context.type.small)),
                    LtrText(formatMinorUnits(due, context),
                        style:
                            context.type.small.copyWith(color: p.textPrimary)),
                  ],
                ),
              if (hint != null)
                Padding(
                  padding: const EdgeInsets.only(top: HatlySpacing.xs),
                  child: Align(
                    alignment: AlignmentDirectional.centerStart,
                    child: Text(hint,
                        key: const Key('checkout-cta-hint'),
                        style: context.type.caption.copyWith(color: p.warning)),
                  ),
                ),
              const SizedBox(height: HatlySpacing.sm),
              SizedBox(
                // Polish pass: was `height: 52`, 4px taller than every other
                // primary button in this app (the theme's own
                // `ElevatedButtonThemeData.minimumSize` is 48px, e.g. this
                // same `hatlyAccentButtonStyle` used on Order Success).
                width: double.infinity,
                child: ElevatedButton(
                  key: const Key('checkout-confirm'),
                  style: hatlyAccentButtonStyle(context),
                  onPressed: checkout.canSubmit ? onSubmit : null,
                  child: checkout.isSubmitting
                      ? SizedBox(
                          width: 22,
                          height: 22,
                          child: CircularProgressIndicator(
                              strokeWidth: 2, color: p.accentOn))
                      : Text(quote.payment?.awaitsPaymentApproval == true
                          ? l10n.checkoutConfirmAndPay
                          : l10n.checkoutPlaceOrderButton),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

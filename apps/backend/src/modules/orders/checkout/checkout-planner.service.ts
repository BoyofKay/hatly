import { haversineDistanceMeters } from '../../service-areas/service-area-resolver.service';
import { PromotionsService } from '../../promotions/promotions.service';
import { PromotionDecision } from '../../promotions/promotion-engine';

/** What the customer reads when a Hatly code does not apply (the app also translates the code). */
const PROMO_MESSAGES: Record<string, string> = {
  PROMO_NOT_IN_ZONE: 'This code is not available in your delivery area.',
  PROMO_CREDIT_USE_MY_VOUCHERS: 'This is a Hatly credit voucher: add it in My vouchers and its credit pays your orders by itself.',
  PROMO_NOT_FOUND: 'This code is not valid.',
  PROMO_NOT_ACTIVE: 'This code is paused.',
  PROMO_EXPIRED: 'This code has expired.',
  PROMO_NOT_STARTED: 'This code is not active yet.',
  PROMO_NOT_IN_SCOPE: 'This code does not apply to the stores in your cart.',
  PROMO_MIN_SUBTOTAL: 'Your order is below the minimum for this code.',
  PROMO_CUSTOMER_LIMIT: 'You have already used this code the maximum number of times.',
  PROMO_USAGE_LIMIT: 'This code has reached its usage limit.',
  PROMO_BUDGET_EXHAUSTED: 'This code has run out.',
  PROMO_NEW_CUSTOMERS_ONLY: 'This code is for new customers only.',
  PROMO_NOTHING_TO_DISCOUNT: 'There is nothing in this order this code can discount.',
  PROMO_NOT_COMBINABLE: 'This code cannot be combined with the offers already on your order.',
  PROMO_PRICE_PENDING: 'This code can be used once the order is priced.',
  PROMO_ORDER_LIMIT_REACHED: 'This deal is only for your first orders.',
  PROMO_VERIFICATION_REQUIRED: 'This deal is for verified new customers. Our team will call you to verify your number.',
  PROMO_APP_UPDATE_REQUIRED: 'Update the Hatly app to use this deal.',
  PROMO_DEVICE_ALREADY_USED: 'This deal was already used on this phone with another account.',
};
import { branchIdsUnderClosure, isWithinOpeningHours } from '../../../common/branch-availability';
import { AddressMode } from '../../addresses/address-mode';
import { pinPricesOrders } from '../../addresses/address-pin-check.service';
import { BadRequestException, ConflictException, Injectable, Optional } from '@nestjs/common';
import { createHash } from 'crypto';
import { EntityManager } from 'typeorm';
import { Cart } from '../../cart/entities/cart.entity';
import { CartGroupType } from '../../cart/cart-group-type.enum';
import { CartVendorGroup } from '../../cart/entities/cart-vendor-group.entity';
import { FulfillmentType } from '../../cart/fulfillment-type.enum';
import { AdHocServiceType } from '../../cart/ad-hoc-service-type.enum';
import { CartPricingService } from '../../cart/cart-pricing.service';
import { VendorBranch } from '../../vendors/entities/vendor-branch.entity';
import { BusinessConfigService } from '../../business-config/business-config.service';
import { BusinessConfigKey } from '../../business-config/business-config-key.enum';
import { DeliveryFeeCalculationService } from '../../delivery-fee/delivery-fee-calculation.service';
import { HatlyServicePricingService, RouteEndpoint } from '../../finance/hatly-service-pricing.service';
import { assertNonNegativeUnitPrice, validateOptionSelection } from '../../products/option-selection';
import { OfferCandidateItem, OfferConsumptionService, OfferItemPlan, OfferSegmentPlan, storePartOf } from '../../offers/offer-consumption.service';
import { OfferFundedBy } from '../../offers/offer-mechanism.enum';
import { PricingUnit } from '../../products/pricing-unit.enum';
import { InventoryMode } from '../../products/inventory-mode.enum';
import { WalletService } from '../../wallet/wallet.service';
import { ServiceArea } from '../../service-areas/entities/service-area.entity';
import { CreditPlan, HatlyCreditService } from '../../promotions/hatly-credit.service';
import { hubOf, ServiceAreaHub } from '../../delivery-fee/delivery-fee-calculation.service';
import { ElectronicPaymentMethod } from '../../payments/electronic-payment-method.enum';
import { OrderPaymentMethod } from '../order-payment-method';
import { AddressValidationService } from './address-validation.service';
import { CheckoutInput, CheckoutPlan, CheckoutSegmentPlan, CouponOutcome, EtaEstimate } from './checkout-plan';
import { DeliveryAddressSnapshot } from '../entities/order.entity';

/**
 * The single place where a checkout is priced and validated. The read-only QUOTE endpoint and the transactional ORDER creation
 * both call `plan()`, so what a customer is quoted and what they are charged can never come from two diverging copies of the
 * rules (availability, pickup/multi-vendor rules, service area, delivery fee, offers, coupon, wallet, payment gating).
 *
 * QUOTE mode takes no row locks and reports address problems as data; ORDER mode runs under the cart lock, takes the offer /
 * wallet locks, and throws on any problem. Neither mode writes anything.
 */
@Injectable()
export class CheckoutPlannerService {
  constructor(
    private readonly cartPricingService: CartPricingService,
    private readonly businessConfigService: BusinessConfigService,
    private readonly deliveryFeeCalculationService: DeliveryFeeCalculationService,
    private readonly hatlyServicePricingService: HatlyServicePricingService,
    private readonly offerConsumptionService: OfferConsumptionService,
    private readonly addressValidationService: AddressValidationService,
    private readonly walletService: WalletService,
    @Optional() private readonly promotionsService?: PromotionsService,
    @Optional() private readonly hatlyCreditService?: HatlyCreditService,
  ) {}

  /**
   * Owner 2026-12-21: a voucher given to every customer arrives at the latest at checkout (the customer may come straight from a push
   * without opening My vouchers). Called BEFORE the quote / order transaction opens: issuing takes the same per-customer locks.
   */
  async issueAutomaticVouchers(customerId: string): Promise<void> {
    if (this.promotionsService) await this.promotionsService.issueAllCustomerVouchers(customerId);
  }

  async plan(manager: EntityManager, cart: Cart, input: CheckoutInput): Promise<CheckoutPlan> {
    const isOrder = input.mode === 'ORDER';
    const blockers: CheckoutPlan['blockers'] = [];

    // ---- 1. vendors, availability -------------------------------------------------------------------------------
    // Owner 2026-12-10: a service switched off in Settings takes no order, also for a cart filled before it was switched off.
    const services = await this.businessConfigService.getServiceAvailability(manager);
    for (const group of cart.groups) {
      if (!group.items?.length) continue;
      if (group.groupType === CartGroupType.AD_HOC_SERVICE) {
        const service = group.adHocServiceType === AdHocServiceType.DELIVER_TO_PLACE ? 'wasaly' : 'hatlyService';
        if (!services[service]) await this.businessConfigService.assertServiceOpen(service, manager);
      } else if (!services.storeCustomRequests && group.items?.some((item) => !item.productId)) {
        await this.businessConfigService.assertServiceOpen('storeCustomRequests', manager);
      }
    }
    const catalogBranchIds = [
      ...new Set(cart.groups.filter((g) => g.groupType === CartGroupType.CATALOG && g.vendorBranchId).map((g) => g.vendorBranchId!)),
    ];
    const branches =
      catalogBranchIds.length > 0
        ? await manager.find(VendorBranch, { where: catalogBranchIds.map((id) => ({ id })), relations: { vendor: true } })
        : [];
    const branchById = new Map(branches.map((b) => [b.id, b]));
    // A scheduled / temporary closure (not the manual open switch, which stays display-only as before) stops new orders for that branch.
    const underClosure = await branchIdsUnderClosure(manager, catalogBranchIds);

    for (const group of cart.groups) {
      if (group.groupType !== CartGroupType.CATALOG) continue;
      const branch = group.vendorBranchId ? branchById.get(group.vendorBranchId) : undefined;
      // vendor.isActive is enforced too: deactivating a Vendor must stop checkout even for a cart filled before it.
      if (!branch || !branch.isActive || !branch.vendor?.isActive) {
        throw new BadRequestException({
          message: 'One of the vendors in your cart is currently unavailable.',
          details: { code: 'BRANCH_UNAVAILABLE' },
        });
      }
      if (underClosure.has(branch.id)) {
        throw new BadRequestException({
          message: 'This branch is closed at the moment and is not taking orders.',
          details: { code: 'BRANCH_TEMPORARILY_CLOSED', vendorBranchId: branch.id },
        });
      }
      // R9 (2026-11-06): a closed or paused store (switch off) or one outside its weekly opening hours accepts no new orders.
      if (!branch.isOpen) {
        throw new BadRequestException({
          message: 'This store is closed at the moment and is not taking orders.',
          details: { code: 'BRANCH_CLOSED', vendorBranchId: branch.id },
        });
      }
      if (!isWithinOpeningHours(branch.openingHours)) {
        throw new BadRequestException({
          message: 'This store is outside its opening hours and is not taking orders right now.',
          details: { code: 'BRANCH_OUTSIDE_OPENING_HOURS', vendorBranchId: branch.id },
        });
      }
      for (const item of group.items) {
        // A custom (product-less) item is intentionally never "unavailable"; a real product that vanished still is.
        if (!item.productId) continue;
        if (!item.product || !item.product.isAvailable || item.product.deletedAt) {
          throw new BadRequestException({
            message: 'One or more items in your cart are no longer available.',
            details: { code: 'PRODUCT_UNAVAILABLE' },
          });
        }
        // The cart is never trusted to still be valid: an option group may have been edited (or its values removed) after the item
        // was added. Re-check the chosen options against the product's CURRENT groups — required / min / max / foreign values.
        const chosenValueIds = (item.selectedOptionValues ?? []).map((sov) => sov.productOptionValueId ?? sov.optionValue?.id).filter((id): id is string => !!id);
        validateOptionSelection(item.product.options ?? [], chosenValueIds);
        assertNonNegativeUnitPrice(item.product.priceMinor, item.product.options ?? [], chosenValueIds);
        if (!isOrder && item.product.inventoryMode === InventoryMode.TRACKED) {
          // Read-only hint for the quote; the authoritative check is the atomic decrement at order creation.
          const requested = item.product.pricingUnit === PricingUnit.WEIGHT ? item.requestedWeightGrams ?? 0 : item.quantity;
          if (requested > (item.product.quantity ?? 0)) {
            throw new BadRequestException({
              message: 'One or more items in your cart no longer have enough stock.',
              details: { code: 'INSUFFICIENT_INVENTORY', productId: item.product.id, availableQuantity: item.product.quantity ?? 0 },
            });
          }
        }
      }
    }

    // ---- 2. fulfilment rules -------------------------------------------------------------------------------------
    const fulfillmentType = cart.fulfillmentType;
    if (fulfillmentType === FulfillmentType.PICKUP) {
      if (cart.groups.length > 1) {
        throw new ConflictException({
          message: 'Pickup is only available for a single-vendor order.',
          details: { code: 'PICKUP_SINGLE_VENDOR_ONLY' },
        });
      }
      const [onlyGroup] = cart.groups;
      if (onlyGroup.groupType !== CartGroupType.CATALOG) {
        throw new ConflictException({
          message: 'Pickup is only available for a registered vendor.',
          details: { code: 'PICKUP_REGISTERED_VENDOR_ONLY' },
        });
      }
      if (!branchById.get(onlyGroup.vendorBranchId!)?.pickupEnabled) {
        throw new ConflictException({
          message: 'This vendor does not offer pickup.',
          details: { code: 'BRANCH_PICKUP_DISABLED' },
        });
      }
    }
    if (cart.groups.length > 1 && !input.multiVendorEnabled) {
      throw new ConflictException({
        message: 'Multi-vendor orders are temporarily unavailable. Please check out with a single vendor.',
        details: { code: 'MULTI_VENDOR_ORDERS_DISABLED' },
      });
    }

    // ---- 3. pricing view -----------------------------------------------------------------------------------------
    const vendorNameByBranchId = new Map(branches.map((b) => [b.id, b.vendor?.name ?? b.name]));
    const view = this.cartPricingService.buildCartView(cart, vendorNameByBranchId);
    // A Hatly Service cart is priced by ZONE (PD-009), not by vendor distance — whichever of its two types it holds.
    const isAdHocCart = cart.groups.some((g) => g.groupType === CartGroupType.AD_HOC_SERVICE);
    // ...but only "هاتلي من مكان" (BUY_FROM_PLACE) has a price that is unknown at checkout: Hatly buys something and the amount is
    // confirmed afterwards. "وصّلي لمكان" (DELIVER_TO_PLACE, Wasally) buys nothing — there is no product price at all, so the
    // customer pays the DELIVERY FEE ONLY, known right now, under the same payment rules as any ordinary order. Treating it as
    // "pending" used to null its total and force cash-only.
    const hasPendingAdHocPricing = cart.groups.some(
      (g) => g.groupType === CartGroupType.AD_HOC_SERVICE && g.adHocServiceType !== AdHocServiceType.DELIVER_TO_PLACE,
    );
    const hasWeightedItem = cart.groups.some((g) => g.items.some((i) => i.product?.pricingUnit === PricingUnit.WEIGHT));
    // UAT 2026-11-29 (PC-02): a store's custom request (the bubble) has no price at checkout either — cash on delivery only, like a Hatly
    // request (C5). Its store products still count in the total, so `hasPendingAdHocPricing` (which nulls the total) stays Hatly-only.
    const hasUnpricedItem =
      hasPendingAdHocPricing || cart.groups.some((g) => g.groupType !== CartGroupType.AD_HOC_SERVICE && g.items.some((i) => !i.productId));

    // ---- 4. payment-method rules that do not depend on the total --------------------------------------------------
    const requestedMethod = input.paymentMethod;
    const walletRequested = input.useWallet === true || requestedMethod === 'WALLET';
    const enabledElectronic = await this.businessConfigService.getEnabledElectronicPaymentMethods(manager);
    const fail = (code: string, message: string, details: Record<string, unknown> = {}) => {
      if (isOrder) throw new BadRequestException({ message, details: { code, ...details } });
      blockers.push({ code, message, details });
    };

    if (requestedMethod === 'ONLINE') {
      fail('ONLINE_PAYMENT_NOT_AVAILABLE', 'Online payment is not available yet.');
    }
    // R20 (decision register 2026-11-06): paying electronically at the door (unverified before preparation) is not an approved method.
    // No new order uses it; orders already placed with it keep it. InstaPay / Vodafone Cash are offered as a transfer verified BEFORE
    // preparation (MANUAL_TRANSFER) instead.
    if (requestedMethod === 'PAY_AT_DELIVERY') {
      fail(
        'PAY_AT_DELIVERY_NOT_AVAILABLE',
        'Paying by InstaPay / Vodafone Cash at the door is no longer offered. Choose cash on delivery, or pay by transfer before the order is prepared.',
      );
    }
    if (requestedMethod === 'MANUAL_TRANSFER' && hasWeightedItem) {
      // The final amount of a weighed item is only known once the weight is recorded — no pre-payment against an estimate.
      fail(
        'MANUAL_TRANSFER_NOT_ALLOWED_FOR_WEIGHTED_ORDER',
        'Manual Transfer is not available for an order containing a weighed item — the final amount is only known once the actual weight is recorded.',
      );
    }
    if (hasUnpricedItem && requestedMethod !== undefined && requestedMethod !== 'COD') {
      fail('ELECTRONIC_PAYMENT_NOT_ALLOWED_FOR_UNPRICED_ORDER', 'Orders containing an item without a price yet must be paid on delivery.');
    }
    if (isOrder && requestedMethod === undefined) {
      fail('PAYMENT_METHOD_REQUIRED', 'Choose how you will pay.');
    }
    // U2 (approved): a PICKUP order is paid in cash at the counter — COD only. The vendor takes the cash, so no Hatly-held
    // money (wallet, transfer) and no driver (Pay at Delivery) is involved. Existing pickup orders keep their method.
    const pickupCashOnly = fulfillmentType === FulfillmentType.PICKUP;
    if (pickupCashOnly && ((requestedMethod !== undefined && requestedMethod !== 'COD') || walletRequested)) {
      fail('PICKUP_CASH_ONLY', 'A pickup order is paid in cash at the branch when you collect it.');
    }
    let electronicMethod: ElectronicPaymentMethod | null = null;
    if (requestedMethod === 'MANUAL_TRANSFER' || requestedMethod === 'PAY_AT_DELIVERY') {
      if (!input.electronicPaymentMethod) {
        fail('ELECTRONIC_PAYMENT_METHOD_REQUIRED', 'Choose the electronic payment method (InstaPay, Vodafone Cash, …).');
      } else if (!enabledElectronic.includes(input.electronicPaymentMethod)) {
        fail('ELECTRONIC_PAYMENT_METHOD_NOT_AVAILABLE', 'This electronic payment method is not available.', { method: input.electronicPaymentMethod });
      } else {
        electronicMethod = input.electronicPaymentMethod;
      }
    } else if (input.electronicPaymentMethod) {
      fail('ELECTRONIC_PAYMENT_METHOD_NOT_ALLOWED', 'An electronic payment method only applies to Manual Transfer and Pay at Delivery.');
    }
    if (requestedMethod === 'MANUAL_TRANSFER' && isOrder) {
      const destination = await this.businessConfigService.get<unknown>(BusinessConfigKey.MANUAL_TRANSFER_DESTINATION, null, manager);
      const whatsapp = await this.businessConfigService.get<unknown>(BusinessConfigKey.CUSTOMER_SERVICE_WHATSAPP_NUMBER, null, manager);
      if (!destination || !whatsapp) {
        throw new ConflictException({
          message: 'Manual Transfer is not available right now.',
          details: { code: 'MANUAL_TRANSFER_NOT_CONFIGURED' },
        });
      }
    }

    // ---- 4b. delivery address + eligibility -----------------------------------------------------------------------
    const isPickup = fulfillmentType === FulfillmentType.PICKUP;
    // Owner decision 2026-11-29: Hatly / Wasally are always delivered — the store bubble request is the only pickup-able custom request.
    if (isPickup && isAdHocCart) fail('PICKUP_NOT_AVAILABLE_FOR_SERVICE', 'Hatly and Wasally requests are delivered; pickup is not available.');
    const catalogBranches = cart.groups
      .map((g) => (g.vendorBranchId ? branchById.get(g.vendorBranchId) : undefined))
      .filter((b): b is VendorBranch => b !== undefined);
    let address = isPickup ? null : input.address;
    let eligibility: CheckoutPlan['eligibility'] = null;

    // Registered vendors (PD-009): a pin → service-area radius; no pin → the selected active Delivery Zone.
    // Hatly Service (PD-009 amended): the active Delivery Zone is ALWAYS the serviceability source, pin or not (no vendor
    // branch to check, only the address).
    if (!isPickup) {
      eligibility = isAdHocCart
        ? await this.addressValidationService.checkEligibility(address, [], { zoneAuthoritative: true })
        : // PD-009 G: with Maps disabled the active zone is the ONLY serviceability and pricing source, pin or not (the Hatly
          // Service rule) — the zone bounds the address (the fee point is the planner's, PD-035); no zone -> ADDRESS_ZONE_REQUIRED.
          this.deliveryFeeCalculationService.roadDistancePricingAvailable === false
          ? await this.addressValidationService.checkEligibility(address, catalogBranches, { zoneAuthoritative: true })
          : await this.addressValidationService.checkEligibility(address, catalogBranches);
      if (!eligibility.serviceable) {
        if (isOrder) {
          throw new BadRequestException({
            message: eligibility.message ?? 'This address cannot be delivered to.',
            details: { code: eligibility.code === 'ADDRESS_REQUIRED' ? 'DELIVERY_ADDRESS_REQUIRED' : eligibility.code === 'ADDRESS_OUT_OF_SERVICE_AREA' ? 'ADDRESS_NOT_SERVICEABLE' : eligibility.code, vendors: eligibility.vendors },
          });
        }
        blockers.push({ code: eligibility.code ?? 'ADDRESS_NOT_SERVICEABLE', message: eligibility.message ?? '', details: { vendors: eligibility.vendors } });
      }
      // PD-024 (owner 2026-12-05): a GPS address is priced by distance even with no routing service (the straight line × 1.3), so it
      // is no longer refused when Maps are off.
      // The zone as it is NOW is frozen into the address snapshot (names resolved server-side, never sent by the client);
      // governorate/city follow the zone so the snapshot can never contradict it.
      if (address && eligibility.deliveryZone) {
        const { deliveryFeeMinor: _fee, centerLatitude: _lat, centerLongitude: _lng, ...zone } = eligibility.deliveryZone;
        address = { ...address, deliveryZoneId: zone.id, deliveryZone: zone, governorate: zone.governorateAr, city: zone.cityAr };
      }
    }

    // ---- 5. fingerprint of everything a quote depends on ----------------------------------------------------------
    // Hatly / Wasally (PD-012): the resolved route endpoints are part of what a quote depends on, so changing an endpoint — or the
    // Admin default it fell back to — makes an earlier quote stale. Resolved here (a missing endpoint throws its own clear code).
    const adHocLocations = isAdHocCart && !isPickup ? await this.resolveAdHocLocations(cart.groups[0], manager, address ? await this.addressEnd(address, manager) : undefined) : null;
    // PD-024: the service area's hub prices the far-store surcharge, so it is part of what a quote depends on too.
    const hub = !isPickup && eligibility?.serviceable ? await this.hubFor(eligibility.serviceAreaId, manager) : null;
    const inputsHash = this.fingerprint(input.customerId, cart, view, address, input.couponCode, eligibility, adHocLocations?.route ?? null, hub);

    // ---- 6. delivery fee ------------------------------------------------------------------------------------------
    const delivery: CheckoutPlan['delivery'] = { applicable: !isPickup, feeMinor: null, breakdown: null, source: 'NONE', adHocLocations: null };
    if (isPickup) {
      // PICKUP: nothing is delivered, so the fee is 0 (not an invented price) and no address / service area is involved.
      delivery.feeMinor = 0;
    } else if (!isAdHocCart) {
      const eligibleForFee = eligibility?.serviceable === true && address !== null;
      if (eligibleForFee) {
        if (input.frozen && input.frozen.inputsHash === inputsHash) {
          // The customer confirmed THIS fee for THESE inputs (the hash covers the zone and its fee): honoured, not re-measured.
          delivery.breakdown = input.frozen.breakdown;
          delivery.feeMinor = input.frozen.breakdown.deliveryFeeMinor;
          delivery.source = 'FROZEN_QUOTE';
        } else {
          try {
            // PD-024 (owner 2026-12-05) — one formula for every store order:
            //   fee = max(minimum, distance(farthest store → … → customer) × rate) + far-store surcharge + extra-store fees.
            // The customer point (PD-035): the pin when it prices (GPS, legacy, or a MANUAL pin checked or kept by the customer), else the
            // neighborhood's centre point; only a neighborhood with no centre point yet falls back to its zone fee.
            const point = customerPricingPoint(address!, eligibility!);
            const breakdown = point
              ? await this.deliveryFeeCalculationService.calculate(catalogBranches, { latitude: point.latitude, longitude: point.longitude }, {
                  hub,
                  customerPointSource: point.source,
                })
              : await this.deliveryFeeCalculationService.calculateForZone(catalogBranches, eligibility!.deliveryZone!);
            delivery.breakdown = breakdown;
            delivery.feeMinor = breakdown.deliveryFeeMinor;
            delivery.source = 'FRESH';
          } catch (error) {
            if (isOrder) throw error;
            blockers.push({ code: 'DELIVERY_FEE_UNAVAILABLE', message: 'Delivery fee could not be calculated right now. Please try again shortly.' });
          }
        }
      }
    } else {
      // Hatly / Wasally (ad-hoc): base fee by the customer's address method (MANUAL: the zone's fixed fee; GPS: road distance of the
      // ORIGIN → DESTINATION route) × the multiplier. The route endpoints were resolved above.
      const adHocGroup = cart.groups[0];
      const locations = adHocLocations!;
      if (address && eligibility?.serviceable) {
       try {
        const charge = await this.hatlyServicePricingService.calculateCharge({
          serviceType: adHocGroup.adHocServiceType!,
          origin: locations.route!.origin,
          destination: locations.route!.destination,
          deliveryZone: eligibility.deliveryZone,
          hub,
          // Only an address with a method passes it (a legacy address calls exactly as before).
          ...(address.mode ? { addressMode: address.mode } : {}),
        });
        delivery.breakdown = charge;
        delivery.feeMinor = charge.chargeMinor;
        delivery.source = 'FRESH';
       } catch (error) {
        // A quote reports a GPS fee that cannot be measured right now as data; an order (and every other failure) still throws.
        if (isOrder || address.mode !== AddressMode.GPS) throw error;
        blockers.push({ code: 'DELIVERY_FEE_UNAVAILABLE', message: 'Delivery fee could not be calculated right now. Please try again shortly.' });
       }
      }
      delivery.adHocLocations = locations;
    }

    // ---- 7. offers, coupon ----------------------------------------------------------------------------------------
    const readOnly = !isOrder;
    const candidatesByGroup = new Map<number, OfferCandidateItem[]>();
    const offerCandidateItems: OfferCandidateItem[] = [];
    for (let i = 0; i < cart.groups.length; i++) {
      const group = cart.groups[i];
      if (group.groupType !== CartGroupType.CATALOG || !group.vendorBranchId) continue;
      const groupView = view.groups[i];
      const groupCandidates: OfferCandidateItem[] = [];
      for (let j = 0; j < group.items.length; j++) {
        const item = group.items[j];
        const itemView = groupView.items[j];
        if (!item.product || !item.productId || itemView.unitPriceMinor == null) continue;
        const candidate: OfferCandidateItem = {
          cartItemId: item.id,
          vendorBranchId: group.vendorBranchId,
          productId: item.productId,
          categoryId: item.product.categoryId,
          quantity: item.quantity,
          unitPriceMinor: itemView.unitPriceMinor,
          basePriceMinor: item.product.priceMinor,
          pricingUnit: item.product.pricingUnit,
        };
        offerCandidateItems.push(candidate);
        groupCandidates.push(candidate);
      }
      candidatesByGroup.set(i, groupCandidates);
    }
    const { plans: offerPlans } = await this.offerConsumptionService.planFlashSaleForCart(manager, {
      customerId: input.customerId,
      items: offerCandidateItems,
      readOnly,
    });
    // PD-027: Buy X get Y on the items no flash sale took (one item offer per product).
    const bxgyPlans = await this.offerConsumptionService.planBuyXGetYForCart(manager, {
      customerId: input.customerId,
      items: offerCandidateItems,
      excludeCartItemIds: new Set(offerPlans.keys()),
      readOnly,
    });
    for (const [cartItemId, plan] of bxgyPlans) offerPlans.set(cartItemId, plan);
    const alreadyFlashSaledCartItemIds = new Set(offerPlans.keys());

    const subtotalPlansByGroupIndex = new Map<number, OfferSegmentPlan>();
    for (const [i, groupItems] of candidatesByGroup) {
      if (groupItems.length === 0) continue;
      const group = cart.groups[i];
      const { plan } = await this.offerConsumptionService.planSubtotalDiscountForSegment(manager, {
        vendorBranchId: group.vendorBranchId!,
        items: groupItems,
        alreadyFlashSaledCartItemIds,
        readOnly,
      });
      if (!plan) continue;
      const customerAllowed = await this.offerConsumptionService.checkSubtotalDiscountCustomerLimit(manager, { offer: plan.offer, customerId: input.customerId });
      if (!customerAllowed) continue;
      subtotalPlansByGroupIndex.set(i, plan);
    }

    let coupon: CouponOutcome = { status: 'NONE' };
    let couponCode = input.couponCode?.trim();
    // Hatly promotions (2026-11-27): a code that is a Hatly promotion is decided with the promotions below (after the store discounts);
    // anything else is a store coupon, exactly as before. Code guessing is slowed down per customer.
    let promotionCode: string | null = null;
    if (couponCode && this.promotionsService) {
      if (await this.promotionsService.tooManyFailedCodes(input.customerId)) {
        coupon = { status: 'REJECTED', code: couponCode.toUpperCase(), reasonCode: 'PROMO_TOO_MANY_ATTEMPTS', message: 'Too many wrong codes. Try again in an hour.' };
        if (isOrder) throw new BadRequestException({ message: coupon.message, details: { code: coupon.reasonCode, couponCode: coupon.code } });
        couponCode = undefined;
      } else if (await this.promotionsService.isPromotionCode(manager, couponCode)) {
        promotionCode = couponCode;
        couponCode = undefined;
      }
    }
    if (couponCode) {
      const result = await this.offerConsumptionService.planCouponForCart(manager, {
        code: couponCode,
        customerId: input.customerId,
        segments: [...candidatesByGroup].map(([groupIndex, items]) => ({
          groupIndex,
          vendorBranchId: cart.groups[groupIndex].vendorBranchId!,
          items,
        })),
        alreadyFlashSaledCartItemIds,
        readOnly,
      });
      if (result.status === 'REJECTED') {
        coupon = { status: 'REJECTED', code: couponCode.toUpperCase(), reasonCode: result.reasonCode, message: result.message };
      } else if (subtotalPlansByGroupIndex.has(result.groupIndex)) {
        // One subtotal discount per vendor segment (the existing rule): a coupon never silently replaces, or stacks on, an
        // automatic offer of the same vendor. The customer is told, and decides.
        coupon = {
          status: 'REJECTED',
          code: result.code,
          reasonCode: 'COUPON_CONFLICTS_WITH_OFFER',
          message: 'This vendor already has an automatic offer on your cart, and a coupon cannot be combined with it.',
        };
      } else {
        subtotalPlansByGroupIndex.set(result.groupIndex, result.plan);
        coupon = {
          status: 'APPLIED',
          code: result.code,
          offerId: result.plan.offer.id,
          offerName: result.plan.offer.name,
          vendorBranchId: result.vendorBranchId,
          groupIndex: result.groupIndex,
          discountMinor: result.plan.discountAmountMinor,
        };
      }
      if (coupon.status === 'REJECTED' && coupon.reasonCode === 'COUPON_NOT_FOUND') await this.promotionsService?.recordFailedCode(input.customerId);
      if (coupon.status === 'REJECTED' && isOrder) {
        throw new BadRequestException({ message: coupon.message, details: { code: coupon.reasonCode, couponCode: coupon.code } });
      }
    }

    // ---- 8. segments, totals ---------------------------------------------------------------------------------------
    const segments: CheckoutSegmentPlan[] = cart.groups.map((group, i) => {
      const branch = group.vendorBranchId ? branchById.get(group.vendorBranchId) ?? null : null;
      const flash = group.items.reduce((sum, item) => sum + (offerPlans.get(item.id)?.discountAmountMinor ?? 0), 0);
      // The offers behind this segment's discount, by name (item offers summed per offer, then the subtotal offer / coupon).
      const storeOffers = new Map<string, { offerId: string; name: string; nameAr: string | null; code: string | null; discountMinor: number }>();
      for (const item of group.items) {
        const fp = offerPlans.get(item.id);
        if (!fp || fp.discountAmountMinor <= 0) continue;
        const e = storeOffers.get(fp.offer.id) ?? { offerId: fp.offer.id, name: fp.offer.name, nameAr: fp.offer.nameAr ?? null, code: null, discountMinor: 0 };
        e.discountMinor += fp.discountAmountMinor;
        storeOffers.set(fp.offer.id, e);
      }
      const sp = subtotalPlansByGroupIndex.get(i);
      if (sp && sp.discountAmountMinor > 0) {
        const isCoupon = coupon.status === 'APPLIED' && coupon.groupIndex === i;
        storeOffers.set(sp.offer.id, { offerId: sp.offer.id, name: sp.offer.name, nameAr: sp.offer.nameAr ?? null, code: isCoupon ? coupon.code ?? null : null, discountMinor: sp.discountAmountMinor });
      }
      // PD-027: who pays this segment's store discounts. STORE offers: the driver pays the store less; SHARED offers: the store is
      // paid in full and owes its share at settlement. (Hatly deals with a store share are added below, after the promotions.)
      let storePaidDiscountMinor = 0;
      let storeShareOwedMinor = 0;
      const funded = [...group.items.map((item) => offerPlans.get(item.id)).filter((p): p is OfferItemPlan => !!p).map((p) => ({ offer: p.offer, d: p.discountAmountMinor }))];
      if (sp) funded.push({ offer: sp.offer, d: sp.discountAmountMinor });
      for (const f of funded) {
        const part = storePartOf(f.offer, f.d);
        if (f.offer.fundedBy === OfferFundedBy.STORE) storePaidDiscountMinor += part;
        else storeShareOwedMinor += part;
      }
      return {
        storePaidDiscountMinor,
        storeShareOwedMinor,
        storeOffers: [...storeOffers.values()],
        groupIndex: i,
        group,
        groupView: view.groups[i],
        branch,
        discountMinor: flash + (subtotalPlansByGroupIndex.get(i)?.discountAmountMinor ?? 0),
        preparationMinutes: branch?.preparationTimeMinutes ?? null,
        couponApplied: coupon.status === 'APPLIED' && coupon.groupIndex === i,
      };
    });
    const storeDiscountMinor = segments.reduce((sum, s) => sum + s.discountMinor, 0);

    // ---- 8b. Hatly promotions: automatic campaigns + an entered Hatly code (items and/or delivery fee) ----------------
    // PD-024: the delivery address's neighborhood and its whole zone, for deals limited to delivery zones (none for pickup).
    const promoZone =
      !isPickup && address?.deliveryZoneId
        ? {
            id: address.deliveryZoneId,
            key: eligibility?.serviceAreaId && eligibility.deliveryZone?.zoneNameAr ? `${eligibility.serviceAreaId}|${eligibility.deliveryZone.zoneNameAr}` : null,
          }
        : null;
    let promotions: PromotionDecision | null = null;
    if (this.promotionsService) {
      promotions = await this.promotionsService.decideFor(manager, {
        customerId: input.customerId,
        groups: segments.map((s) => ({
          // PD-047: a Hatly / Wasaly request part is matched by the deal's service choices, not by stores.
          service:
            s.group.groupType === CartGroupType.AD_HOC_SERVICE ? (s.group.adHocServiceType === AdHocServiceType.DELIVER_TO_PLACE ? ('WASALLY' as const) : ('HATLY' as const)) : null,
          vendorBranchId: s.group.vendorBranchId ?? null,
          sectorId: s.branch?.marketplaceSectorId ?? null,
          subtotalMinor: s.groupView.subtotalMinor == null ? null : Math.max(0, Number(s.groupView.subtotalMinor) - s.discountMinor),
        })),
        deliveryFeeMinor: delivery.feeMinor,
        existingStoreDiscountMinor: storeDiscountMinor,
        code: promotionCode,
        lock: isOrder,
        deliveryZone: promoZone,
      });
      if (promotionCode) {
        const outcome = promotions.code;
        const codePromo = promotions.applied.find((a) => a.code?.toUpperCase() === promotionCode.toUpperCase());
        if (outcome?.status === 'APPLIED' && codePromo) {
          coupon = { status: 'APPLIED', code: outcome.code, offerId: codePromo.promotionId, offerName: codePromo.name, discountMinor: codePromo.discountMinor };
        } else {
          const reason = outcome?.reason ?? 'PROMO_NOT_FOUND';
          coupon = { status: 'REJECTED', code: promotionCode.toUpperCase(), reasonCode: reason, message: PROMO_MESSAGES[reason] ?? 'This code cannot be used on this order.' };
          if (isOrder) throw new BadRequestException({ message: coupon.message, details: { code: coupon.reasonCode, couponCode: coupon.code, minSubtotalMinor: outcome?.minSubtotalMinor } });
        }
      }
    }
    // PD-027: a store that pays a share of a Hatly items deal is paid in full at pickup and owes its share at its settlement.
    for (const a of promotions?.applied ?? []) {
      a.groupStoreShares?.forEach((share, i) => {
        if (share > 0 && segments[i]) segments[i].storeShareOwedMinor += share;
      });
    }
    const discountMinor = storeDiscountMinor + (promotions?.itemsDiscountMinor ?? 0);
    const deliveryFeeMinor = delivery.feeMinor == null ? null : delivery.feeMinor - (promotions?.deliveryFeeDiscountMinor ?? 0);
    const totalMinor = deliveryFeeMinor !== null && !hasPendingAdHocPricing ? view.subtotalMinor + deliveryFeeMinor - discountMinor : null;

    // ---- 8c. Hatly credit (PD-024): pays the total — delivery fee included — after every discount, before the wallet -------
    // Not for Hatly / Wasally, pickup (paid at the counter), or an order whose total is not known yet.
    let credit: CreditPlan | null = null;
    if (this.hatlyCreditService && !isAdHocCart && !isPickup && !hasUnpricedItem && totalMinor !== null && totalMinor > 0) {
      // What each store's items still cost after its own discount and its share of the Hatly item promotion (spread by item value),
      // so a credit limited to some stores / sectors never pays for another store's items.
      const afterStore = segments.map((s) => (s.groupView.subtotalMinor == null ? null : Math.max(0, Number(s.groupView.subtotalMinor) - s.discountMinor)));
      const itemsAfterStore = afterStore.reduce<number>((t, v) => t + (v ?? 0), 0);
      const hatlyItems = promotions?.itemsDiscountMinor ?? 0;
      credit = await this.hatlyCreditService.planFor(manager, {
        customerId: input.customerId,
        groups: segments.map((s, i) => ({
          vendorBranchId: s.group.vendorBranchId ?? null,
          sectorId: s.branch?.marketplaceSectorId ?? null,
          subtotalMinor:
            afterStore[i] == null
              ? null
              : Math.max(0, afterStore[i]! - (itemsAfterStore > 0 ? Math.ceil((hatlyItems * afterStore[i]!) / itemsAfterStore) : 0)),
        })),
        deliveryFeeMinor,
        deliveryZone: promoZone,
        payableMinor: totalMinor,
        lock: isOrder,
      });
    }
    if (!credit && this.hatlyCreditService && (isAdHocCart || isPickup) && !isOrder) {
      // Owner QA 2026-12-11: credit the customer holds is never silently missing at checkout — say it does not pay this kind of order.
      const held = await this.hatlyCreditService.vouchers(manager, input.customerId);
      if (held.length > 0) {
        credit = { balanceMinor: held.reduce((t, v) => t + v.balanceMinor, 0), appliedMinor: 0, uses: [], blocked: held.map((v) => ({ code: v.code, reason: 'PROMO_CREDIT_NOT_FOR_ORDER' as const })) };
      }
    }
    const creditAppliedMinor = credit?.appliedMinor ?? 0;
    const payableAfterCredit = totalMinor === null ? null : totalMinor - creditAppliedMinor;

    // ---- 9. wallet + amount due -----------------------------------------------------------------------------------
    let walletBalanceMinor = 0;
    let walletAppliedMinor = 0;
    let effectiveMethod: OrderPaymentMethod | null = requestedMethod ?? null;
    // Quotes must expose the balance before the customer can enable the wallet.
    // Order creation still reads/locks only when wallet payment is requested.
    if (!isOrder && !walletRequested && !hasUnpricedItem && !isAdHocCart && !pickupCashOnly && !hasWeightedItem) {
      walletBalanceMinor = Math.max(0, await this.walletService.getBalance(input.customerId, manager));
    }
    if (walletRequested) {
      // The wallet is an independent payment source (PD-001): it may be combined with COD, Pay at Delivery AND Manual Transfer.
      // With a transfer, the wallet part needs no approval and the Payment row holds only the remainder.
      if (hasUnpricedItem || isAdHocCart) {
        // Owner decision 2026-11-29: no wallet for Hatly / Wasally (or a store's custom request) in any case.
        fail('WALLET_NOT_ALLOWED_FOR_UNPRICED_ORDER', 'The wallet cannot be used for this request.');
      } else if (pickupCashOnly) {
        // already reported as PICKUP_CASH_ONLY above — never applied to a pickup order
      } else if (hasWeightedItem) {
        fail('WALLET_NOT_ALLOWED_FOR_WEIGHTED_ORDER', 'The wallet cannot be used for an order containing a weighed item — its final amount is only known once weighed.');
      } else {
        if (isOrder) await this.walletService.lockCustomerWallet(input.customerId, manager);
        walletBalanceMinor = Math.max(0, await this.walletService.getBalance(input.customerId, manager));
        if (payableAfterCredit !== null) {
          const cap = input.walletAmountMinor ?? Number.POSITIVE_INFINITY;
          walletAppliedMinor = Math.max(0, Math.min(walletBalanceMinor, payableAfterCredit, cap));
          if (requestedMethod === 'WALLET' && walletAppliedMinor < payableAfterCredit) {
            fail('WALLET_INSUFFICIENT_BALANCE', 'Your wallet balance does not cover this order.', { balanceMinor: walletBalanceMinor, totalMinor: payableAfterCredit });
          }
          if (walletAppliedMinor > 0 && walletAppliedMinor === payableAfterCredit) effectiveMethod = 'WALLET';
        }
      }
    }
    const amountDueMinor = payableAfterCredit === null ? null : payableAfterCredit - walletAppliedMinor;
    if (effectiveMethod === 'WALLET') electronicMethod = null;
    if (isOrder && effectiveMethod === 'WALLET' && input.electronicPaymentMethod) {
      // A wallet-only order has no remainder to pay electronically.
      throw new BadRequestException({ message: 'An electronic payment method is not needed when the wallet covers the order.', details: { code: 'ELECTRONIC_PAYMENT_METHOD_NOT_ALLOWED' } });
    }

    // ---- 10. ETA (an estimate from real inputs — or an explicit "unavailable") ------------------------------------
    const eta = this.estimate(segments, isPickup, delivery.breakdown);

    return {
      cart,
      view,
      branchById,
      fulfillmentType,
      hasPendingAdHocPricing,
      hasUnpricedItem,
      hasWeightedItem,
      address,
      eligibility,
      delivery,
      segments,
      offerPlans,
      subtotalPlansByGroupIndex,
      coupon,
      promotions,
      credit,
      subtotalMinor: view.subtotalMinor,
      discountMinor,
      deliveryFeeMinor,
      totalMinor,
      payment: {
        method: effectiveMethod,
        electronicMethod,
        walletBalanceMinor,
        walletAppliedMinor,
        creditBalanceMinor: credit?.balanceMinor ?? 0,
        creditAppliedMinor,
        amountDueMinor,
        awaitsPaymentApproval: effectiveMethod === 'MANUAL_TRANSFER' && (amountDueMinor ?? 1) > 0,
      },
      eta,
      inputsHash,
      blockers,
    };
  }

  /** PD-024: the hub of the address's service area (null: none set, or no surcharge rate). */
  private async hubFor(serviceAreaId: string | null | undefined, manager: EntityManager): Promise<ServiceAreaHub | null> {
    if (!serviceAreaId) return null;
    const [area] = await manager.find(ServiceArea, { where: { id: serviceAreaId }, take: 1 });
    return hubOf(area);
  }

  /** Preparation (slowest vendor) + travel (the frozen route estimate). Anything unknown → unavailable, never a default. */
  private estimate(segments: CheckoutSegmentPlan[], isPickup: boolean, breakdown: unknown | null): EtaEstimate {
    const catalog = segments.filter((s) => s.branch);
    if (catalog.length === 0) return { available: false, reason: 'NOT_APPLICABLE', preparationMinutes: null, travelMinutes: null, totalMinutes: null };
    if (catalog.some((s) => s.preparationMinutes == null)) {
      return { available: false, reason: 'PREPARATION_TIME_NOT_CONFIGURED', preparationMinutes: null, travelMinutes: null, totalMinutes: null };
    }
    const preparationMinutes = Math.max(...catalog.map((s) => s.preparationMinutes!));
    if (isPickup) return { available: true, preparationMinutes, travelMinutes: 0, totalMinutes: preparationMinutes };
    const travelSeconds = (breakdown as { totalEtaSeconds?: number } | null)?.totalEtaSeconds;
    if (typeof travelSeconds !== 'number' || !(travelSeconds > 0)) {
      return { available: false, reason: 'TRAVEL_TIME_UNAVAILABLE', preparationMinutes, travelMinutes: null, totalMinutes: null };
    }
    const travelMinutes = Math.ceil(travelSeconds / 60);
    return { available: true, preparationMinutes, travelMinutes, totalMinutes: preparationMinutes + travelMinutes };
  }

  private fingerprint(
    customerId: string,
    cart: Cart,
    view: CheckoutPlan['view'],
    address: CheckoutInput['address'],
    couponCode?: string,
    eligibility?: CheckoutPlan['eligibility'],
    adHocRoute?: { origin: RouteEndpoint; destination: RouteEndpoint } | null,
    hub?: ServiceAreaHub | null,
  ): string {
    const lines = view.groups.flatMap((g) =>
      g.items.map((i) => [
        i.id,
        i.productId,
        i.quantity,
        i.requestedWeightGrams,
        i.selectedOptionValues.map((o) => o.id).sort(),
        i.unitPriceMinor,
        i.lineTotalMinor,
        i.offerId,
        i.offerDiscountAmountMinor,
      ]),
    );
    const payload = [
      customerId,
      cart.id,
      cart.fulfillmentType,
      [...new Set(view.groups.map((g) => g.vendorBranchId ?? `adhoc:${g.id}`))].sort(),
      lines.sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      address && address.latitude != null && address.longitude != null
        ? [Number(address.latitude.toFixed(5)), Number(address.longitude.toFixed(5))]
        : null,
      // PD-009: the zone, its CURRENT fee and the pricing source — changing the zone, or the zone's fee, makes a quote stale.
      address?.deliveryZoneId ?? null,
      eligibility?.deliveryZone?.deliveryFeeMinor ?? null,
      eligibility?.pricingSource ?? null,
      // PD-024: a neighborhood's centre point is priced, so moving it makes a quote stale (only when set: other quotes keep their hash).
      ...(eligibility?.deliveryZone?.centerLatitude != null ? [[eligibility.deliveryZone.centerLatitude, eligibility.deliveryZone.centerLongitude]] : []),
      // The address method (only when there is one, so legacy quotes keep their fingerprint): switching between GPS and manual can
      // never keep an old quote valid.
      ...(address?.mode ? [address.mode] : []),
      // PD-035: confirming a pin (or the customer keeping it) moves the price from the neighborhood centre to the pin.
      ...(address?.pinConfirmed ? ['pin-confirmed'] : []),
      // PD-024: the hub (only when one charges, so other quotes keep their fingerprint) — changing it makes a quote stale.
      ...(hub ? [['hub', hub.latitude, hub.longitude, hub.freeRadiusMeters, hub.perKmMinor]] : []),
      // Hatly / Wasally route (PD-012), only when there is one so every other quote keeps its fingerprint.
      ...(adHocRoute
        ? [[adHocRoute.origin, adHocRoute.destination].map((e) => [Number(e.latitude.toFixed(5)), Number(e.longitude.toFixed(5)), e.source])]
        : []),
      (couponCode ?? '').trim().toUpperCase(),
    ];
    return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  }

  /**
   * Hatly / Wasally route semantics (PD-012 — single source of truth: the quote AND the order both come through here). Every request
   * has a route ORIGIN → DESTINATION; each end is the customer's own choice, else the service's configured default:
   *
   *  - BUY_FROM_PLACE ("هاتلي من مكان", Hatly): origin = the customer's choice, else `HATLY_SERVICE_DEFAULT_PICKUP_LOCATION`;
   *    destination = the customer's choice, else `HATLY_SERVICE_DEFAULT_DESTINATION_LOCATION`.
   *  - DELIVER_TO_PLACE ("وصّلي لمكان", Wasally): origin = ALWAYS the customer's choice (current GPS, a saved address or a map point —
   *    never assumed to be home); destination = the customer's choice, else `WASALLY_SERVICE_DEFAULT_DESTINATION_LOCATION`.
   *
   * The two services never share a default, and the customer's own delivery address is NEVER substituted for a missing end (they may
   * pick it explicitly). A missing end with no configured default is refused with its own actionable code instead of guessing:
   * `DELIVER_TO_PLACE_ORIGIN_REQUIRED`, `HATLY_DEFAULT_PICKUP_NOT_CONFIGURED`, `HATLY_DEFAULT_DESTINATION_NOT_CONFIGURED`,
   * `WASALLY_DEFAULT_DESTINATION_NOT_CONFIGURED`. A missing customer ADDRESS is rejected separately (`DELIVERY_ADDRESS_REQUIRED`) — it
   * decides the pricing method (zone fee vs road distance), not the route.
   */
  /**
   * Owner decision 2026-11-29: the customer's delivery address is one end of a Hatly / Wasally route — its own map pin, else the centre point
   * of its neighborhood / village (set in Delivery zones). Null when neither is known.
   */
  async addressEnd(address: DeliveryAddressSnapshot | null, manager?: EntityManager): Promise<RouteEndpoint | null> {
    if (!address) return null;
    const label = (address as { label?: string | null }).label?.trim() || address.line1 || null;
    const pin = address.latitude != null && address.longitude != null
      ? { latitude: Number(address.latitude), longitude: Number(address.longitude), label, source: 'ADDRESS' as const }
      : null;
    // PD-035 (owner 2026-12-12): priced from the same point as store orders — the pin when it prices (GPS / legacy, or a checked or kept
    // MANUAL pin), else the neighborhood centre. The driver always goes to the pin: an unchecked pin stays the route end and only its
    // fee is measured from the centre (`pricedFrom`).
    if (pin && pinPricesOrders(address)) return pin;
    const zoneId = (address as { deliveryZoneId?: string | null }).deliveryZoneId;
    if (!zoneId || !manager) return pin;
    const [z] = await manager.query(`SELECT representative_latitude AS lat, representative_longitude AS lng FROM delivery_zones WHERE id = $1`, [zoneId]);
    if (!z || z.lat == null || z.lng == null) return pin;
    const centre = { latitude: Number(z.lat), longitude: Number(z.lng) };
    return pin ? { ...pin, pricedFrom: centre } : { ...centre, label, source: 'ADDRESS' };
  }

  async resolveAdHocLocations(group: CartVendorGroup, manager?: EntityManager, addressEnd?: RouteEndpoint | null): Promise<NonNullable<CheckoutPlan['delivery']['adHocLocations']>> {
    const isBuy = group.adHocServiceType === AdHocServiceType.BUY_FROM_PLACE;
    const isDeliver = group.adHocServiceType === AdHocServiceType.DELIVER_TO_PLACE;
    if (!isBuy && !isDeliver) {
      return { pickupLatitude: null, pickupLongitude: null, destinationLatitude: null, destinationLongitude: null, route: null };
    }

    // The delivery address is needed as an end (Hatly's To; Wasally's From when no map point is chosen): without a pin and without its
    // neighborhood's centre point it cannot be placed — say so instead of guessing.
    const needsAddressEnd = isBuy || (group.adHocPickupLatitude == null || group.adHocPickupLongitude == null);
    if (addressEnd === null && needsAddressEnd) {
      throw new BadRequestException({
        message: 'We cannot locate this address yet. Set it on the map, or ask Hatly to set the centre point of its neighborhood.',
        details: { code: 'ADDRESS_LOCATION_UNKNOWN' },
      });
    }
    const customerEnd = (lat: number | null | undefined, lng: number | null | undefined, label: string | null | undefined): RouteEndpoint | null =>
      lat != null && lng != null ? { latitude: lat, longitude: lng, label: label ?? null, source: 'CUSTOMER' } : null;
    const defaultEnd = async (key: BusinessConfigKey): Promise<RouteEndpoint | null> => {
      const loc = await this.businessConfigService.getServiceLocation(key, manager);
      return loc ? { latitude: loc.latitude, longitude: loc.longitude, label: loc.label, source: 'DEFAULT' } : null;
    };

    // Owner decision 2026-11-29 — the delivery address is one end:
    //   Hatly:   From = the chosen place, else Hatly's default start;   To = the customer's delivery address.
    //   Wasally: From = a chosen map point, else the customer's delivery address;   To = the chosen place / saved address, else the default.
    const origin =
      customerEnd(group.adHocPickupLatitude, group.adHocPickupLongitude, group.adHocPickupLabel) ??
      (isBuy ? await defaultEnd(BusinessConfigKey.HATLY_SERVICE_DEFAULT_PICKUP_LOCATION) : addressEnd ?? null);
    if (!origin) {
      throw new BadRequestException(
        isBuy
          ? {
              message: 'Hatly\'s default starting point has not been set up yet. Please choose where to start.',
              details: { code: 'HATLY_DEFAULT_PICKUP_NOT_CONFIGURED' },
            }
          : {
              message: 'Please choose where to pick up from for this "وصّلي لمكان" request before checking out.',
              details: { code: 'DELIVER_TO_PLACE_ORIGIN_REQUIRED' },
            },
      );
    }
    const destination =
      (isBuy ? addressEnd ?? null : null) ??
      customerEnd(group.adHocDestinationLatitude, group.adHocDestinationLongitude, group.adHocDestinationLabel) ??
      (await defaultEnd(
        isBuy ? BusinessConfigKey.HATLY_SERVICE_DEFAULT_DESTINATION_LOCATION : BusinessConfigKey.WASALLY_SERVICE_DEFAULT_DESTINATION_LOCATION,
      ));
    if (!destination) {
      throw new BadRequestException({
        message: 'The default destination has not been set up yet. Please choose a destination.',
        details: { code: isBuy ? 'HATLY_DEFAULT_DESTINATION_NOT_CONFIGURED' : 'WASALLY_DEFAULT_DESTINATION_NOT_CONFIGURED' },
      });
    }
    if (haversineDistanceMeters(origin.latitude, origin.longitude, destination.latitude, destination.longitude) < 50) {
      throw new BadRequestException({ message: 'From and To are the same place. Choose a different place.', details: { code: 'ROUTE_SAME_POINT' } });
    }
    return {
      pickupLatitude: origin.latitude,
      pickupLongitude: origin.longitude,
      destinationLatitude: destination.latitude,
      destinationLongitude: destination.longitude,
      route: { origin, destination },
    };
  }
}

/**
 * PD-024: where the customer is, for distance pricing — the map pin (GPS or a legacy address); else the neighborhood's centre point. Null
 * only when there is no pin and the neighborhood has no centre point yet: the zone fee is then the fallback.
 */
export function customerPricingPoint(
  address: { mode?: AddressMode | null; latitude?: number | null; longitude?: number | null; pinConfirmed?: boolean | null },
  eligibility: { deliveryZone?: { centerLatitude?: number; centerLongitude?: number } | null },
): { latitude: number; longitude: number; source: 'PIN' | 'ZONE_CENTER' } | null {
  const pin = address.latitude != null && address.longitude != null ? { latitude: Number(address.latitude), longitude: Number(address.longitude) } : null;
  // PD-035 (owner 2026-12-12, overrides the PD-009 rule): a MANUAL address's pin prices once it passed the neighborhood check or the
  // customer kept it; until then its neighborhood's centre does.
  if (pin && pinPricesOrders(address)) return { ...pin, source: 'PIN' };
  const z = eligibility.deliveryZone;
  if (z?.centerLatitude != null && z.centerLongitude != null) return { latitude: z.centerLatitude, longitude: z.centerLongitude, source: 'ZONE_CENTER' };
  return null;
}

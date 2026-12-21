/**
 * Well-known BusinessConfig keys. Extensible, not exhaustive — same
 * pattern as Permission (permission.enum.ts): the underlying store
 * (BusinessConfig entity) accepts any string key with any JSON value,
 * this just catalogs the keys the application code actually reads by
 * name, so they're not scattered as string literals.
 *
 * Only one key is defined this phase — the confirmed Automatic
 * Dispatch master switch. Do NOT add speculative keys for dispatch
 * thresholds, priority scales, or anything else not yet confirmed as
 * a business rule (see the Phase 2 report's "open decisions" section).
 */
export enum BusinessConfigKey {
  /**
   * Global master switch, SUPER_ADMIN-controlled (delegatable to any
   * ADMIN granted Permission.MANAGE_BUSINESS_CONFIG — see the Phase 2
   * report for why this wasn't made SUPER_ADMIN-only at the role
   * level). true = automatic dispatch operates normally. false =
   * automatic dispatch must not auto-assign; orders become available
   * for manual assignment/reassignment by a permitted Admin instead.
   * Consumed by the future Dispatch module (not built yet) via
   * BusinessConfigService.isAutomaticDispatchEnabled().
   */
  AUTOMATIC_DISPATCH_ENABLED = 'AUTOMATIC_DISPATCH_ENABLED',

  /**
   * PHASE 3 STEP 4 addition. Same delegation model as
   * AUTOMATIC_DISPATCH_ENABLED. true = a cart with 1–3 vendor groups
   * may become a multi-vendor Order. false = order creation rejects
   * any cart with more than one group — the cart itself is never
   * touched/invalidated (see OrderCreationService), only the
   * checkout/order-creation step is gated. An operational safety
   * switch, not a permanent feature flag.
   */
  MULTI_VENDOR_ORDERS_ENABLED = 'MULTI_VENDOR_ORDERS_ENABLED',

  /**
   * PHASE 3 STEP 4 addition — schema/dependency only. Minutes before
   * an OrderVendorSegment's `expectedReadyAt` that the (not yet
   * built) Dispatch engine may consider that segment eligible for
   * assignment. Not read by anything yet — Dispatch doesn't exist.
   * Default seeded at 5, per the approved example value.
   */
  DISPATCH_ASSIGNMENT_LEAD_TIME_MINUTES = 'DISPATCH_ASSIGNMENT_LEAD_TIME_MINUTES',

  /**
   * R16 (decision register 2026-11-06): minutes a driver has to acknowledge an assignment (manual or automatic). Default 5
   * when unset; Admin may set a whole number from 1 to 30. An overdue acknowledgement only alerts Operations — it never
   * releases or reassigns the order. The value is read when the assignment is made (changing it never moves existing deadlines).
   */
  DISPATCH_ACKNOWLEDGEMENT_WINDOW_MINUTES = 'DISPATCH_ACKNOWLEDGEMENT_WINDOW_MINUTES',

  /**
   * Presence (2026-11-13): minutes without any call from a driver's app after which Operations is alerted that a driver holding an active
   * order may not be reachable. OPTIONAL with no default — no approved figure exists; unset = this alert is off (an explicit offline switch
   * still alerts). Admin may set a whole number from 2 to 240. Never reassigns or cancels anything.
   */
  DRIVER_PRESENCE_STALE_MINUTES = 'DRIVER_PRESENCE_STALE_MINUTES',

  /**
   * Owner decision 2026-11-22: the most a single employee (driver) may owe in employee loans at one time, in minor units. OPTIONAL:
   * unset = no cap — the operations supervisor decides each loan. When set, issuing a loan that would take the person's outstanding
   * total above it is refused.
   */
  EMPLOYEE_LOAN_MAX_OUTSTANDING_MINOR = 'EMPLOYEE_LOAN_MAX_OUTSTANDING_MINOR',
  DRIVER_CASH_WARNING_MINOR = 'DRIVER_CASH_WARNING_MINOR',
  DRIVER_CASH_CAP_MINOR = 'DRIVER_CASH_CAP_MINOR',
  DRIVER_ALLOWANCE_CAP_MINOR = 'DRIVER_ALLOWANCE_CAP_MINOR',

  /**
   * PHASE 3 DELIVERY-FEE addition. Registered-vendor (CATALOG-only)
   * pricing parameters — see DeliveryFeeCalculationService. Deliberately
   * NOT seeded with any value by any migration: "do not invent business
   * pricing values" means there is no reasonable default here at all.
   * `BusinessConfigService.getRequired()` throws until an authorized
   * Admin/Super Admin sets these via the existing (already
   * permission-gated) BusinessConfig endpoints.
   */
  REGISTERED_VENDOR_PRICE_PER_100M_MINOR = 'REGISTERED_VENDOR_PRICE_PER_100M_MINOR',
  REGISTERED_VENDOR_MINIMUM_DELIVERY_FEE_MINOR = 'REGISTERED_VENDOR_MINIMUM_DELIVERY_FEE_MINOR',
  REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR = 'REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR',

  /**
   * PD-026 (owner decision 2026-12-06): a lower rate per 100 m for the distance beyond "full rate up to". All OPTIONAL:
   *  - LONG_DISTANCE_PRICE_PER_100M_MINOR unset = no lower rate (the one rate for the whole distance, as before);
   *  - LONG_DISTANCE_FROM_METERS unset = 3000 m (3 km);
   *  - MAXIMUM_DELIVERY_FEE_MINOR unset = no cap (the real calculation applies).
   * See `distanceFeeFormula` in delivery-fee-calculation.service.ts.
   */
  REGISTERED_VENDOR_LONG_DISTANCE_PRICE_PER_100M_MINOR = 'REGISTERED_VENDOR_LONG_DISTANCE_PRICE_PER_100M_MINOR',
  REGISTERED_VENDOR_LONG_DISTANCE_FROM_METERS = 'REGISTERED_VENDOR_LONG_DISTANCE_FROM_METERS',
  REGISTERED_VENDOR_MAXIMUM_DELIVERY_FEE_MINOR = 'REGISTERED_VENDOR_MAXIMUM_DELIVERY_FEE_MINOR',

  /**
   * Hatly ("هاتلي من مكان") route defaults (PD-012). Value shape `{ latitude, longitude, label }`, validated on write. Deliberately
   * NOT seeded: the real locations were never supplied and must not be invented — an unset key means "no default", and a request
   * that would need it is refused with a clear code (`HATLY_DEFAULT_PICKUP_NOT_CONFIGURED` / `..._DESTINATION_...`).
   *
   * PICKUP is the Hatly route's ORIGIN: used when the customer has not chosen another origin. It is never used for Wasally, and
   * never replaces the customer's own address.
   */
  HATLY_SERVICE_DEFAULT_PICKUP_LOCATION = 'HATLY_SERVICE_DEFAULT_PICKUP_LOCATION',

  /**
   * Hatly route DESTINATION default (PD-012): used when the customer has not chosen a destination. Same shape and the same
   * "never invented, never seeded" rule as the pickup default. Wasally has its OWN key below — the two services never share a default.
   */
  HATLY_SERVICE_DEFAULT_DESTINATION_LOCATION = 'HATLY_SERVICE_DEFAULT_DESTINATION_LOCATION',

  /**
   * Wasally ("وصّلي لمكان") DESTINATION default (PD-012): used when the customer has not chosen another destination. Wasally's ORIGIN
   * has no default at all — it is always chosen by the customer (current GPS, saved address, or a map point).
   */
  WASALLY_SERVICE_DEFAULT_DESTINATION_LOCATION = 'WASALLY_SERVICE_DEFAULT_DESTINATION_LOCATION',

  /**
   * PHASE 4 DISPATCH addition. Confirmed business decision. true =
   * new OrderVendorSegments start CONFIRMED automatically (no vendor
   * action needed); false (default, seeded) = segments start PENDING
   * and require the vendor's own accept action, exactly as Phase B
   * built. Defaulting to false preserves Phase B's existing behavior
   * exactly — no existing vendor workflow changes unless an Admin
   * deliberately flips this.
   */
  /** RETIRED — nothing reads it. Automatic acceptance is a per-branch setting (`vendor_branches.auto_accept_enabled`). Kept only so the seeded row stays valid. */
  VENDOR_SEGMENT_AUTO_ACCEPT_ENABLED = 'VENDOR_SEGMENT_AUTO_ACCEPT_ENABLED',

  /**
   * PHASE 4 DISPATCH addition. Deliberately NOT seeded with any value
   * — "do not invent the maximum bicycle distance value." Until an
   * Admin sets this, DriverRankingService treats bicycle-type drivers
   * as ineligible candidates entirely (fails closed — never assigns a
   * bicycle an unbounded distance by default), consistent with this
   * project's established pattern for every other unset numeric
   * safety parameter.
   */
  MAX_BICYCLE_PICKUP_DISTANCE_METERS = 'MAX_BICYCLE_PICKUP_DISTANCE_METERS',
  /**
   * Owner decision 2026-11-22: automatic dispatch prefers the driver with the FEWEST active orders among those within this distance of
   * the first pickup (then the nearest); only when nobody is that close does it fall back to the nearest driver. Unset = 3000 m.
   */
  DISPATCH_PREFERRED_RADIUS_METERS = 'DISPATCH_PREFERRED_RADIUS_METERS',
  /**
   * Early dispatch (owner decision 2026-11-22): attach a driver while the store prepares the order. OFF by default — switch it on once the
   * drivers run driver app 1.0.2+ (older apps do not show an order before it is ready, so they could not acknowledge it in time).
   */
  EARLY_DISPATCH_ENABLED = 'EARLY_DISPATCH_ENABLED',
  /**
   * PD-021 D (owner decision 2026-12-04): a driver carrying orders is only given another order for the SAME delivery zone, unless the new
   * drop-off is on the way of one they carry (see DISPATCH_ON_THE_WAY_METERS). Operations may override it when assigning by hand.
   * Unset = off.
   */
  DISPATCH_ONE_ZONE_PER_DRIVER = 'DISPATCH_ONE_ZONE_PER_DRIVER',
  /** PD-021 D: the extra straight-line distance a new drop-off may add to a carried order's route and still count as "on the way". Unset = 1500 m. */
  DISPATCH_ON_THE_WAY_METERS = 'DISPATCH_ON_THE_WAY_METERS',

  /**
   * Manual Transfer payment addition. Deliberately NOT seeded with any
   * value — the real transfer destination and support number were
   * never supplied and must not be invented. Value shape:
   * MANUAL_TRANSFER_DESTINATION: { label, phoneOrAccountNumber, accountName? }.
   * CUSTOMER_SERVICE_WHATSAPP_NUMBER: a plain phone-number string.
   * Until both are set, MANUAL_TRANSFER fails closed (see
   * ManualTransferService.getConfig()) — never a fabricated number.
   */
  MANUAL_TRANSFER_DESTINATION = 'MANUAL_TRANSFER_DESTINATION',
  CUSTOMER_SERVICE_WHATSAPP_NUMBER = 'CUSTOMER_SERVICE_WHATSAPP_NUMBER',

  /**
   * R17 (2026-11-06): the phone number drivers call when they have a problem with an assignment ("contact Operations").
   * Optional; when unset the driver app falls back to CUSTOMER_SERVICE_WHATSAPP_NUMBER, and hides the action if both are unset.
   */
  OPERATIONS_CONTACT_PHONE = 'OPERATIONS_CONTACT_PHONE',

  /**
   * R21 (2026-11-06): minutes after placing an InstaPay / Vodafone Cash order within which Operations must verify the money; past it the
   * order is cancelled automatically and its stock released (late money is reviewed and refunded, never reactivated). Unset = off.
   * Whole minutes from 15 to 10080 (7 days).
   */
  MANUAL_TRANSFER_VERIFICATION_WINDOW_MINUTES = 'MANUAL_TRANSFER_VERIFICATION_WINDOW_MINUTES',

  /**
   * PHASE F addition. CONFIRMED: Hatly Service pricing = real road
   * distance (reusing the existing MapProvider, no separate distance
   * engine) × this configurable multiplier. Deliberately NOT seeded —
   * "do not invent a numeric default" — Hatly Service order creation
   * fails closed until an Admin sets this, mirroring the exact
   * discipline already used for the 3 registered-vendor pricing
   * parameters. Gated by the existing MANAGE_DELIVERY_FEE_MULTIPLIER
   * permission (confirmed reuse — no new permission for this).
   */
  HATLY_SERVICE_DISTANCE_MULTIPLIER = 'HATLY_SERVICE_DISTANCE_MULTIPLIER',

  /**
   * PD-009 (supersedes HATLY_SERVICE_DISTANCE_MULTIPLIER for pricing — that key is no longer read by any pricing path and is
   * kept only so historical config rows stay meaningful). APPROVED rule:
   *
   *   Hatly Service delivery fee = the address's ACTIVE Delivery Zone fee × this multiplier
   *
   * Zone-based only (PD-009 amended): coordinates never take part in the price. A positive decimal factor (e.g. 1.5), validated
   * on write. Its approved default (1.5) is
   * seeded as DATA by migration 1700005100000 — never a constant in code; an unset key fails closed. Every Hatly Service order
   * freezes the value it used (`multiplierUsed` in its delivery breakdown).
   */
  HATLY_SERVICE_DELIVERY_FEE_MULTIPLIER = 'HATLY_SERVICE_DELIVERY_FEE_MULTIPLIER',
  /** Longest voice note a customer may record on a Hatly / Wasaly / custom request, in seconds (owner 2026-11-28). Blank = 300. */
  VOICE_NOTE_MAX_SECONDS = 'VOICE_NOTE_MAX_SECONDS',

  /**
   * Owner decision 2026-12-06: the newest customer app build (the number after "+" in the version, e.g. 42 for 1.5.0+42). A customer
   * app with an older build shows "Update now / Remind me later" on opening. Blank = no prompt. Never blocks anyone. Only Android
   * apps up to build 51 read it: from build 53 the app asks Google Play / the App Store itself (owner 2026-12-11). Ops-only.
   */
  CUSTOMER_APP_LATEST_BUILD = 'CUSTOMER_APP_LATEST_BUILD',
  /** Where "Update now" sends the customer (an https link: the Google Play page or a direct download). Blank = the Google Play page. */
  CUSTOMER_APP_UPDATE_URL = 'CUSTOMER_APP_UPDATE_URL',

  /**
   * Owner 2026-12-11 (iOS through a publishing provider, IOS_RELEASE_TRACK.md §C): each customer app channel can be switched
   * remotely, without a new app version — only by the operations command ACTION=app-status, never from Admin (OPS_ONLY_KEYS). The app shows the matching full screen, and the server refuses every request from a
   * channel that is not ACTIVE / MIGRATION_RECOMMENDED (except the status endpoint and the calls that finish orders already placed). Admin, driver app and store staff are
   * never affected. ACTIVE | MAINTENANCE | MIGRATION_RECOMMENDED | MIGRATION_REQUIRED | REVOKED. Unset = ACTIVE.
   */
  CUSTOMER_ANDROID_APP_STATUS = 'CUSTOMER_ANDROID_APP_STATUS',
  CUSTOMER_IOS_APP_STATUS = 'CUSTOMER_IOS_APP_STATUS',
  /** Oldest build still allowed to work (the number after "+"); an older one must update first. Unset = no minimum. */
  CUSTOMER_ANDROID_MIN_BUILD = 'CUSTOMER_ANDROID_MIN_BUILD',
  CUSTOMER_IOS_MIN_BUILD = 'CUSTOMER_IOS_MIN_BUILD',
  /** Where customers of the current iPhone app download its replacement (App Store / Google Play / hatly.dev link only). */
  CUSTOMER_IOS_REPLACEMENT_URL = 'CUSTOMER_IOS_REPLACEMENT_URL',
  /** Optional message on the maintenance / move-to-new-app screens, English and Arabic. Unset = the app's built-in text. */
  CUSTOMER_APP_NOTICE_EN = 'CUSTOMER_APP_NOTICE_EN',
  CUSTOMER_APP_NOTICE_AR = 'CUSTOMER_APP_NOTICE_AR',

  /**
   * PHASE F addition. CONFIRMED: settlement frequency (WEEKLY or
   * MONTHLY only) is configurable from the Dashboard, separately for
   * vendors and drivers. Deliberately NOT seeded with a default — no
   * frequency was specified as "the" default, so none is assumed.
   * A settlement period snapshots whichever value was configured at
   * the moment it opened — this key is read only when OPENING a new
   * period, never re-read to reinterpret an already-closed one.
   */
  VENDOR_SETTLEMENT_FREQUENCY = 'VENDOR_SETTLEMENT_FREQUENCY',
  DRIVER_SETTLEMENT_FREQUENCY = 'DRIVER_SETTLEMENT_FREQUENCY',

  /**
   * Customer Authentication Modes (master implementation). Boolean.
   * Default `true` when unset (OTP mode) — preserves the existing,
   * already-working Customer OTP flow exactly as it is today unless
   * an Admin deliberately turns it off. See
   * BusinessConfigService.isCustomerOtpEnabled() for the read helper.
   */
  CUSTOMER_OTP_ENABLED = 'CUSTOMER_OTP_ENABLED',

  /**
   * Loyalty Earning (Chunk C). Integer points earned per 1 EGP of
   * eligible product spending. Default `1` when unset — the approved
   * V1 value — read via BusinessConfigService.getLoyaltyPointsPerEgp().
   * CONFIRMED: kept configuration-driven so this rate is never
   * hardcoded/scattered through the earning calculation itself.
   */
  LOYALTY_POINTS_PER_EGP = 'LOYALTY_POINTS_PER_EGP',

  /**
   * Points -> Wallet Conversion (Chunk D). How many Loyalty Points
   * convert to 1 EGP of Wallet credit — CONFIRMED a deliberately
   * separate config key from LOYALTY_POINTS_PER_EGP above (the
   * earning rate): the two happen to share the same V1 value (100)
   * but are conceptually distinct and may diverge later. Default `100`
   * when unset — the approved V1 rate. This same value also serves as
   * the minimum conversion threshold (see LoyaltyService.
   * convertPointsToWallet's own comment for why: the minimum is
   * defined as "enough points to produce at least 1 EGP," derived
   * from this rate rather than a second, independently-hardcoded
   * minimum that could drift out of sync with it).
   */
  LOYALTY_WALLET_CONVERSION_POINTS_PER_EGP = 'LOYALTY_WALLET_CONVERSION_POINTS_PER_EGP',

  /**
   * CHECKOUT (PD-006). JSON array of the ElectronicPaymentMethod values currently OFFERED to customers for Manual Transfer and
   * Pay-at-Delivery. Unset = all five supported methods. An unknown value in the array is ignored, never offered.
   */
  CHECKOUT_ENABLED_ELECTRONIC_METHODS = 'CHECKOUT_ENABLED_ELECTRONIC_METHODS',

  /** CHECKOUT (PD-006). How long a delivery quote stays honoured, in seconds. Unset = 900 (15 minutes). */
  CHECKOUT_QUOTE_TTL_SECONDS = 'CHECKOUT_QUOTE_TTL_SECONDS',

  /**
   * ETA (PD-006). Minutes added to an estimated delivery time to make the upper end of the range shown to the customer.
   * Unset = no range is invented: the estimate is shown as a single time.
   */
  ETA_RANGE_BUFFER_MINUTES = 'ETA_RANGE_BUFFER_MINUTES',

  /**
   * Owner UAT 2026-11-28 (MT-01): Hatly's own receiving number for EACH transfer app, as { INSTAPAY: '01…', VODAFONE_CASH: '01…', … }.
   * Once set, an app without a number is not offered at checkout (owner decision). Unset = the single MANUAL_TRANSFER_DESTINATION
   * number serves every app (the behaviour before this setting existed).
   */
  MANUAL_TRANSFER_METHOD_NUMBERS = 'MANUAL_TRANSFER_METHOD_NUMBERS',

  /**
   * Owner UAT 2026-11-28 (VN-09): minutes the customer has to accept the price Operations entered for an unpriced request (Hatly, or a
   * store's custom request). Not accepted in time = the order is cancelled. Unset = 10 minutes; allowed 2–120.
   */
  PRICE_CONFIRMATION_WINDOW_MINUTES = 'PRICE_CONFIRMATION_WINDOW_MINUTES',

  /**
   * PD-037 (owner 2026-12-12): must the customer accept that price? Unset = ON (VN-09 as before). OFF: orders placed from then on are not
   * held — the customer is told the price and may acknowledge it (optional, no time limit). Orders already placed keep their own rule.
   */
  PRICE_CONFIRMATION_REQUIRED = 'PRICE_CONFIRMATION_REQUIRED',

  /**
   * Owner 2026-12-21: a customer with one delivered (or collected) order counts as verified for deals and vouchers, marked automatically
   * when the order is delivered ("from order history"). Unset = ON. Off: only an SMS code or our team verifies.
   */
  PROMO_VERIFY_BY_DELIVERED_ORDER = 'PROMO_VERIFY_BY_DELIVERED_ORDER',

  /**
   * F-17 (owner 2026-12-10): a Wasaly request needs the customer's consent to the forbidden-items conditions. Unset = ON. An emergency
   * switch only (e.g. while customers update the app); turning it off lets Wasaly orders through WITHOUT a consent record.
   */
  WASALY_CONSENT_REQUIRED = 'WASALY_CONSENT_REQUIRED',

  /**
   * F-17 (owner 2026-12-10): the driver must photograph a Wasaly item before marking it picked up. Unset = ON. An emergency switch
   * only (e.g. a driver whose camera or upload fails); turning it off lets Wasaly pickups through without a photo.
   */
  WASALY_PICKUP_PHOTO_REQUIRED = 'WASALY_PICKUP_PHOTO_REQUIRED',

  /**
   * Owner 2026-12-10: switch each customer service on or off from Admin → Settings. Unset = ON. When off, the customer app shows the
   * service greyed out like a closed store and the server refuses adding it to the cart, quoting and ordering it.
   * HATLY_SERVICE_ENABLED = "هاتلي من مكان" (BUY_FROM_PLACE, also a store's "Order with Hatly Service" card);
   * WASALY_SERVICE_ENABLED = "وصّلي لمكان" (DELIVER_TO_PLACE); STORE_CUSTOM_REQUESTS_ENABLED = the store bubble (custom items at a store).
   */
  HATLY_SERVICE_ENABLED = 'HATLY_SERVICE_ENABLED',
  WASALY_SERVICE_ENABLED = 'WASALY_SERVICE_ENABLED',
  STORE_CUSTOM_REQUESTS_ENABLED = 'STORE_CUSTOM_REQUESTS_ENABLED',
  /**
   * PD-049 (owner 2026-12-15): "Pause all stores". True = every store is closed for customers (greyed out, no new orders) WITHOUT touching
   * each store's own open switch, so turning it off brings every store back exactly as it was. Unset / false = not paused.
   */
  STORES_PAUSED = 'STORES_PAUSED',

  /**
   * PD-028 C (owner decision 2026-12-09): the green / amber limits of the Team performance KPIs, plus the minutes an alert may wait
   * to count as answered on time and the grace before a shift start counts as late. Unset = the suggested defaults in
   * admin-platform/team/team-kpis.ts. Edited on the Team performance screen (MANAGE_STAFF_SCHEDULES).
   */
  STAFF_KPI_TARGETS = 'STAFF_KPI_TARGETS',

  /**
   * SMS readiness (owner decisions 2026-12-11, PD-034): one switch per SMS-code flow, sent by Google Firebase. Unset = OFF. While a
   * switch is off (or the SMS fails) the app / panel shows the request form instead, so turning one off needs no release.
   * SMS_CUSTOMER_SIGNUP_ENABLED covers customer sign-up AND "verify your phone"; the others are "forgot password" by code.
   */
  SMS_CUSTOMER_SIGNUP_ENABLED = 'SMS_CUSTOMER_SIGNUP_ENABLED',
  SMS_CUSTOMER_RESET_ENABLED = 'SMS_CUSTOMER_RESET_ENABLED',
  SMS_DRIVER_RESET_ENABLED = 'SMS_DRIVER_RESET_ENABLED',
  SMS_STORE_STAFF_RESET_ENABLED = 'SMS_STORE_STAFF_RESET_ENABLED',
  SMS_OPS_STAFF_RESET_ENABLED = 'SMS_OPS_STAFF_RESET_ENABLED',

  /**
   * Address check (owner decision 2026-12-12): when the customer's map pin is far from the centre of the neighborhood / village they
   * chose AND another centre is clearly nearer, the app asks "Switch or keep?". Metres. TOWN zones: ask when the pin is more than
   * TOWN_FAR from its own centre and another centre is at least TOWN_MARGIN nearer. VILLAGE zones: the same with the village values,
   * and always ask beyond VILLAGE_ALWAYS. Unset = 300 / 100 / 700 / 300 / 1500.
   */
  ADDRESS_CHECK_TOWN_FAR_METERS = 'ADDRESS_CHECK_TOWN_FAR_METERS',
  ADDRESS_CHECK_TOWN_MARGIN_METERS = 'ADDRESS_CHECK_TOWN_MARGIN_METERS',
  ADDRESS_CHECK_VILLAGE_FAR_METERS = 'ADDRESS_CHECK_VILLAGE_FAR_METERS',
  ADDRESS_CHECK_VILLAGE_MARGIN_METERS = 'ADDRESS_CHECK_VILLAGE_MARGIN_METERS',
  ADDRESS_CHECK_VILLAGE_ALWAYS_METERS = 'ADDRESS_CHECK_VILLAGE_ALWAYS_METERS',
}

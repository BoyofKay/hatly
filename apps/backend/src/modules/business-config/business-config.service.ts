import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { BusinessConfig } from './entities/business-config.entity';
import { BusinessConfigKey } from './business-config-key.enum';
import { SettlementFrequency } from '../finance/settlement-frequency.enum';
import { isPointInEgypt } from '../addresses/address-mode';
import { ELECTRONIC_PAYMENT_METHODS, ElectronicPaymentMethod } from '../payments/electronic-payment-method.enum';

/** A positive decimal factor no larger than 10 (a typo guard, not a business limit), with at most 4 decimal places. */
export function isValidHatlyServiceMultiplier(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 10 && Math.round(value * 10000) === value * 10000;
}

export interface ServiceLocation {
  latitude: number;
  longitude: number;
  label: string;
}

/** Roughly Egypt (the same box the address service uses): a typo guard for a default route location, not a business rule. */
export function isValidServiceLocation(value: unknown): value is ServiceLocation {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.latitude === 'number' &&
    typeof v.longitude === 'number' &&
    Number.isFinite(v.latitude) &&
    Number.isFinite(v.longitude) &&
    isPointInEgypt(v.latitude, v.longitude) &&
    typeof v.label === 'string' &&
    v.label.trim().length > 0 &&
    v.label.trim().length <= 120
  );
}

/** Settings an Admin may CLEAR (back to "not configured") — the route defaults, which must never be invented, only unset. */
export const CUSTOMER_APP_PLAY_URL = 'https://play.google.com/store/apps/details?id=dev.hatly.customer';

/** Owner 2026-12-11: remote state of one customer app channel (IOS_RELEASE_TRACK.md §C). */
export const CUSTOMER_APP_STATUSES = ['ACTIVE', 'MAINTENANCE', 'MIGRATION_RECOMMENDED', 'MIGRATION_REQUIRED', 'REVOKED'] as const;
export type CustomerAppStatus = (typeof CUSTOMER_APP_STATUSES)[number] | 'UPDATE_REQUIRED';
export type CustomerAppPlatform = 'android' | 'ios';
function isCustomerAppStatus(v: unknown): boolean {
  return typeof v === 'string' && (CUSTOMER_APP_STATUSES as readonly string[]).includes(v);
}
function isBuildNumber(v: unknown): boolean {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 2_100_000_000;
}
function isNotice(v: unknown): boolean {
  return typeof v === 'string' && v.trim().length >= 1 && v.trim().length <= 400;
}
/** Only store pages and our own site: a hijacked setting must not send customers to an arbitrary download. */
export function isAppStoreLink(v: unknown): boolean {
  if (typeof v !== 'string') return false;
  let u: URL;
  try { u = new URL(v.trim()); } catch { return false; }
  const host = u.hostname.toLowerCase();
  return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
    ['apps.apple.com', 'play.google.com', 'hatly.dev', 'www.hatly.dev'].includes(host);
}

/** What the customer app is told about its own channel (public; no customer data). */
export interface CustomerAppStatusInfo {
  platform: CustomerAppPlatform;
  status: CustomerAppStatus;
  latestBuild: number | null;
  minBuild: number | null;
  updateUrl: string | null;
  replacementUrl: string | null;
  message: { en: string; ar: string } | null;
  supportWhatsapp: string | null;
}

/**
 * Owner decision 2026-12-11: the app-channel switches and the update-prompt settings are NOT editable from the admin panel (a mistaken
 * click would switch off an app). They are changed only by the operations command `ACTION=app-status` (deploy/production/remote-ops.sh),
 * which the engineering agent runs on the owner's request. The admin API refuses to write or clear them.
 */
export const OPS_ONLY_KEYS: ReadonlySet<string> = new Set([
  BusinessConfigKey.CUSTOMER_ANDROID_APP_STATUS,
  BusinessConfigKey.CUSTOMER_IOS_APP_STATUS,
  BusinessConfigKey.CUSTOMER_ANDROID_MIN_BUILD,
  BusinessConfigKey.CUSTOMER_IOS_MIN_BUILD,
  BusinessConfigKey.CUSTOMER_IOS_REPLACEMENT_URL,
  BusinessConfigKey.CUSTOMER_APP_NOTICE_EN,
  BusinessConfigKey.CUSTOMER_APP_NOTICE_AR,
  BusinessConfigKey.CUSTOMER_APP_LATEST_BUILD,
  BusinessConfigKey.CUSTOMER_APP_UPDATE_URL,
]);

/** The statuses whose requests the server refuses (the app shows the matching full screen). */
export const BLOCKING_APP_STATUSES: ReadonlySet<CustomerAppStatus> = new Set(['MAINTENANCE', 'UPDATE_REQUIRED', 'MIGRATION_REQUIRED', 'REVOKED']);

/** PD-034: the SMS-code switches (Firebase), one per flow. Unset = OFF. */
/** Owner decision 2026-12-12: the address check ("Switch or keep?") distances in metres and their defaults. */
export const ADDRESS_CHECK_KEYS: BusinessConfigKey[] = [
  BusinessConfigKey.ADDRESS_CHECK_TOWN_FAR_METERS,
  BusinessConfigKey.ADDRESS_CHECK_TOWN_MARGIN_METERS,
  BusinessConfigKey.ADDRESS_CHECK_VILLAGE_FAR_METERS,
  BusinessConfigKey.ADDRESS_CHECK_VILLAGE_MARGIN_METERS,
  BusinessConfigKey.ADDRESS_CHECK_VILLAGE_ALWAYS_METERS,
];
export interface AddressCheckThresholds {
  townFarMeters: number;
  townMarginMeters: number;
  villageFarMeters: number;
  villageMarginMeters: number;
  villageAlwaysMeters: number;
}
export const ADDRESS_CHECK_DEFAULTS: AddressCheckThresholds = {
  townFarMeters: 300,
  townMarginMeters: 100,
  villageFarMeters: 700,
  villageMarginMeters: 300,
  villageAlwaysMeters: 1500,
};

export const SMS_FLOW_KEYS = [
  BusinessConfigKey.SMS_CUSTOMER_SIGNUP_ENABLED,
  BusinessConfigKey.SMS_CUSTOMER_RESET_ENABLED,
  BusinessConfigKey.SMS_DRIVER_RESET_ENABLED,
  BusinessConfigKey.SMS_STORE_STAFF_RESET_ENABLED,
  BusinessConfigKey.SMS_OPS_STAFF_RESET_ENABLED,
] as const;

/** Which SMS-code flows are on right now (PD-034). Every flow is off unless an admin switched it on with a real `true`. */
export interface SmsFlows {
  customerSignup: boolean;
  customerReset: boolean;
  driverReset: boolean;
  storeStaffReset: boolean;
  opsStaffReset: boolean;
}

const CLEARABLE_KEYS: ReadonlySet<string> = new Set([
  BusinessConfigKey.HATLY_SERVICE_DEFAULT_PICKUP_LOCATION,
  BusinessConfigKey.HATLY_SERVICE_DEFAULT_DESTINATION_LOCATION,
  BusinessConfigKey.WASALLY_SERVICE_DEFAULT_DESTINATION_LOCATION,
  // Optional settings whose absence has a defined meaning: default 5 min (R16), fallback number (R17), automatic cancellation off (R21).
  BusinessConfigKey.DISPATCH_ACKNOWLEDGEMENT_WINDOW_MINUTES,
  BusinessConfigKey.VOICE_NOTE_MAX_SECONDS,
  BusinessConfigKey.CUSTOMER_APP_LATEST_BUILD, // unset = no update prompt
  BusinessConfigKey.CUSTOMER_APP_UPDATE_URL, // unset = the Google Play page
  // Owner 2026-12-11, customer app channels: unset = ACTIVE / no minimum / no replacement / built-in text.
  BusinessConfigKey.CUSTOMER_ANDROID_APP_STATUS,
  BusinessConfigKey.CUSTOMER_IOS_APP_STATUS,
  BusinessConfigKey.CUSTOMER_ANDROID_MIN_BUILD,
  BusinessConfigKey.CUSTOMER_IOS_MIN_BUILD,
  BusinessConfigKey.CUSTOMER_IOS_REPLACEMENT_URL,
  BusinessConfigKey.CUSTOMER_APP_NOTICE_EN,
  BusinessConfigKey.CUSTOMER_APP_NOTICE_AR,
  BusinessConfigKey.MANUAL_TRANSFER_METHOD_NUMBERS, // unset = one number for every app
  BusinessConfigKey.PRICE_CONFIRMATION_WINDOW_MINUTES, // unset = 10 min
  BusinessConfigKey.PRICE_CONFIRMATION_REQUIRED, // unset = on
  BusinessConfigKey.PROMO_VERIFY_BY_DELIVERED_ORDER, // unset = on
  BusinessConfigKey.OPERATIONS_CONTACT_PHONE,
  BusinessConfigKey.MANUAL_TRANSFER_VERIFICATION_WINDOW_MINUTES,
  BusinessConfigKey.DRIVER_PRESENCE_STALE_MINUTES, // unset = the "app silent" driver alert is off
  BusinessConfigKey.EMPLOYEE_LOAN_MAX_OUTSTANDING_MINOR, // unset = no cap; the supervisor decides
  BusinessConfigKey.DISPATCH_PREFERRED_RADIUS_METERS, // unset = 3000 m
  BusinessConfigKey.DISPATCH_ASSIGNMENT_LEAD_TIME_MINUTES, // unset = 10 min (early dispatch)
  BusinessConfigKey.EARLY_DISPATCH_ENABLED, // unset = off
  BusinessConfigKey.WASALY_CONSENT_REQUIRED, // unset = on
  BusinessConfigKey.WASALY_PICKUP_PHOTO_REQUIRED, // unset = off (PD-042)
  BusinessConfigKey.HATLY_SERVICE_ENABLED, // unset = on
  BusinessConfigKey.WASALY_SERVICE_ENABLED, // unset = on
  BusinessConfigKey.STORE_CUSTOM_REQUESTS_ENABLED, // unset = on
  BusinessConfigKey.STORES_PAUSED, // unset = not paused (PD-049)
  ...SMS_FLOW_KEYS, // unset = off (PD-034)
  BusinessConfigKey.DISPATCH_ONE_ZONE_PER_DRIVER, // unset = off
  BusinessConfigKey.DISPATCH_ON_THE_WAY_METERS, // unset = 1500 m
  // PD-026: unset = one rate for the whole distance / 3 km / no maximum fee.
  BusinessConfigKey.REGISTERED_VENDOR_LONG_DISTANCE_PRICE_PER_100M_MINOR,
  BusinessConfigKey.REGISTERED_VENDOR_LONG_DISTANCE_FROM_METERS,
  BusinessConfigKey.REGISTERED_VENDOR_MAXIMUM_DELIVERY_FEE_MINOR,
  ...ADDRESS_CHECK_KEYS, // owner 2026-12-12: unset = ADDRESS_CHECK_DEFAULTS
]);

/** Keys whose value has a known shape: a write that does not match is refused (400) instead of breaking pricing later. */
/** R16: acknowledgement window bounds and default (minutes). */
export const ACK_WINDOW_MIN_MINUTES = 1;
export const ACK_WINDOW_MAX_MINUTES = 30;
export const ACK_WINDOW_DEFAULT_MINUTES = 5;

/** Reads a stored acknowledgement window; anything missing or outside the bounds falls back to the 5-minute default. */
export function resolveAcknowledgementWindowMinutes(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= ACK_WINDOW_MIN_MINUTES && value <= ACK_WINDOW_MAX_MINUTES
    ? value
    : ACK_WINDOW_DEFAULT_MINUTES;
}

export const VOICE_NOTE_DEFAULT_SECONDS = 300;
export const VOICE_NOTE_MIN_SECONDS = 30;
/** 10 minutes at the app's 32 kbps is about 2.4 MB — inside the 4 MB audio upload cap. */
export const VOICE_NOTE_MAX_ALLOWED_SECONDS = 600;
export function resolveVoiceNoteMaxSeconds(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= VOICE_NOTE_MIN_SECONDS && value <= VOICE_NOTE_MAX_ALLOWED_SECONDS ? value : VOICE_NOTE_DEFAULT_SECONDS;
}

export const PRICE_CONFIRMATION_DEFAULT_MINUTES = 10;
export function resolvePriceConfirmationMinutes(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 2 && value <= 120 ? value : PRICE_CONFIRMATION_DEFAULT_MINUTES;
}

/** { METHOD: number } with known methods only; blank numbers are dropped. Null when the setting is unset or not an object. */
export function resolveMethodNumbers(value: unknown): Partial<Record<ElectronicPaymentMethod, string>> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out: Partial<Record<ElectronicPaymentMethod, string>> = {};
  for (const m of ELECTRONIC_PAYMENT_METHODS) {
    const n = (value as Record<string, unknown>)[m];
    if (typeof n === 'string' && n.trim().length > 0) out[m] = n.trim();
  }
  return out;
}

const VALUE_VALIDATORS: Partial<Record<string, { valid: (v: unknown) => boolean; message: string }>> = {
  ...Object.fromEntries(
    ADDRESS_CHECK_KEYS.map((k) => [k, {
      valid: (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 20_000,
      message: 'The address check distance must be whole metres from 0 to 20000; clear it for the default.',
    }]),
  ),
  [BusinessConfigKey.CUSTOMER_ANDROID_APP_STATUS]: { valid: isCustomerAppStatus, message: `The app status must be one of ${CUSTOMER_APP_STATUSES.join(', ')}.` },
  [BusinessConfigKey.CUSTOMER_IOS_APP_STATUS]: { valid: isCustomerAppStatus, message: `The app status must be one of ${CUSTOMER_APP_STATUSES.join(', ')}.` },
  [BusinessConfigKey.CUSTOMER_ANDROID_MIN_BUILD]: { valid: isBuildNumber, message: 'The minimum build must be a whole number (the number after "+" in the version).' },
  [BusinessConfigKey.CUSTOMER_IOS_MIN_BUILD]: { valid: isBuildNumber, message: 'The minimum build must be a whole number (the number after "+" in the version).' },
  [BusinessConfigKey.CUSTOMER_IOS_REPLACEMENT_URL]: { valid: isAppStoreLink, message: 'The replacement app link must be an https link to apps.apple.com, play.google.com or hatly.dev.' },
  [BusinessConfigKey.CUSTOMER_APP_NOTICE_EN]: { valid: isNotice, message: 'The message must be 1 to 400 characters.' },
  [BusinessConfigKey.CUSTOMER_APP_NOTICE_AR]: { valid: isNotice, message: 'The message must be 1 to 400 characters.' },
  [BusinessConfigKey.MANUAL_TRANSFER_METHOD_NUMBERS]: {
    valid: (v) =>
      !!v && typeof v === 'object' && !Array.isArray(v) &&
      Object.entries(v as Record<string, unknown>).every(([k, n]) => (ELECTRONIC_PAYMENT_METHODS as string[]).includes(k) && typeof n === 'string' && /^[0-9+ ]{0,20}$/.test(n.trim())),
    message: 'Each transfer app number must be digits only (up to 20), for a known app.',
  },
  [BusinessConfigKey.PRICE_CONFIRMATION_WINDOW_MINUTES]: {
    valid: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 2 && v <= 120,
    message: 'The price confirmation time must be a whole number of minutes from 2 to 120.',
  },
  [BusinessConfigKey.CUSTOMER_APP_LATEST_BUILD]: {
    valid: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 2_100_000_000,
    message: 'The latest app build must be a whole number (the number after "+" in the version, e.g. 42).',
  },
  [BusinessConfigKey.CUSTOMER_APP_UPDATE_URL]: {
    valid: (v) => typeof v === 'string' && /^https:\/\/[^\s]{4,500}$/.test(v.trim()),
    message: 'The update link must be an https:// link (Google Play page or a direct download).',
  },
  [BusinessConfigKey.VOICE_NOTE_MAX_SECONDS]: {
    valid: (v) => typeof v === 'number' && Number.isInteger(v) && v >= VOICE_NOTE_MIN_SECONDS && v <= VOICE_NOTE_MAX_ALLOWED_SECONDS,
    message: `The voice note limit must be a whole number of seconds from ${VOICE_NOTE_MIN_SECONDS} to ${VOICE_NOTE_MAX_ALLOWED_SECONDS}.`,
  },
  [BusinessConfigKey.REGISTERED_VENDOR_LONG_DISTANCE_PRICE_PER_100M_MINOR]: {
    valid: (v) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= 100_000_000,
    message: 'The long-distance price per 100 m must be more than 0; clear it to use one rate for the whole distance.',
  },
  [BusinessConfigKey.REGISTERED_VENDOR_LONG_DISTANCE_FROM_METERS]: {
    valid: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 100 && v <= 100_000 && v % 100 === 0,
    message: 'The full-rate distance must be whole metres in steps of 100, from 100 to 100000; clear it for the 3000 m default.',
  },
  [BusinessConfigKey.REGISTERED_VENDOR_MAXIMUM_DELIVERY_FEE_MINOR]: {
    valid: (v) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= 100_000_000,
    message: 'The maximum delivery fee must be a positive amount; clear it for no maximum.',
  },
  [BusinessConfigKey.HATLY_SERVICE_DELIVERY_FEE_MULTIPLIER]: {
    valid: isValidHatlyServiceMultiplier,
    message: 'The Hatly Service delivery fee multiplier must be a positive number up to 10 (e.g. 1.5).',
  },
  [BusinessConfigKey.HATLY_SERVICE_DEFAULT_PICKUP_LOCATION]: {
    valid: isValidServiceLocation,
    message: 'HATLY_SERVICE_DEFAULT_PICKUP_LOCATION must be { latitude, longitude, label } inside Egypt with a label of 1-120 characters (use DELETE to clear it).',
  },
  [BusinessConfigKey.HATLY_SERVICE_DEFAULT_DESTINATION_LOCATION]: {
    valid: isValidServiceLocation,
    message: 'HATLY_SERVICE_DEFAULT_DESTINATION_LOCATION must be { latitude, longitude, label } inside Egypt with a label of 1-120 characters (use DELETE to clear it).',
  },
  [BusinessConfigKey.WASALLY_SERVICE_DEFAULT_DESTINATION_LOCATION]: {
    valid: isValidServiceLocation,
    message: 'WASALLY_SERVICE_DEFAULT_DESTINATION_LOCATION must be { latitude, longitude, label } inside Egypt with a label of 1-120 characters (use DELETE to clear it).',
  },
  [BusinessConfigKey.DISPATCH_ACKNOWLEDGEMENT_WINDOW_MINUTES]: {
    valid: (v) => typeof v === 'number' && Number.isInteger(v) && v >= ACK_WINDOW_MIN_MINUTES && v <= ACK_WINDOW_MAX_MINUTES,
    message: `DISPATCH_ACKNOWLEDGEMENT_WINDOW_MINUTES must be a whole number of minutes from ${ACK_WINDOW_MIN_MINUTES} to ${ACK_WINDOW_MAX_MINUTES}.`,
  },
  [BusinessConfigKey.DRIVER_PRESENCE_STALE_MINUTES]: {
    valid: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 2 && v <= 240,
    message: 'DRIVER_PRESENCE_STALE_MINUTES must be a whole number of minutes from 2 to 240; clear it to turn the "driver app silent" alert off.',
  },
  [BusinessConfigKey.EARLY_DISPATCH_ENABLED]: {
    valid: (v) => typeof v === 'boolean',
    message: 'EARLY_DISPATCH_ENABLED must be true or false.',
  },
  [BusinessConfigKey.PROMO_VERIFY_BY_DELIVERED_ORDER]: {
    valid: (v) => typeof v === 'boolean',
    message: 'PROMO_VERIFY_BY_DELIVERED_ORDER must be true or false.',
  },
  [BusinessConfigKey.PRICE_CONFIRMATION_REQUIRED]: {
    valid: (v) => typeof v === 'boolean',
    message: 'PRICE_CONFIRMATION_REQUIRED must be true or false.',
  },
  [BusinessConfigKey.WASALY_CONSENT_REQUIRED]: {
    valid: (v) => typeof v === 'boolean',
    message: 'WASALY_CONSENT_REQUIRED must be true or false.',
  },
  [BusinessConfigKey.WASALY_PICKUP_PHOTO_REQUIRED]: {
    valid: (v) => typeof v === 'boolean',
    message: 'WASALY_PICKUP_PHOTO_REQUIRED must be true or false.',
  },
  [BusinessConfigKey.HATLY_SERVICE_ENABLED]: {
    valid: (v) => typeof v === 'boolean',
    message: 'HATLY_SERVICE_ENABLED must be true or false.',
  },
  [BusinessConfigKey.WASALY_SERVICE_ENABLED]: {
    valid: (v) => typeof v === 'boolean',
    message: 'WASALY_SERVICE_ENABLED must be true or false.',
  },
  [BusinessConfigKey.STORE_CUSTOM_REQUESTS_ENABLED]: {
    valid: (v) => typeof v === 'boolean',
    message: 'STORE_CUSTOM_REQUESTS_ENABLED must be true or false.',
  },
  [BusinessConfigKey.STORES_PAUSED]: {
    valid: (v) => typeof v === 'boolean',
    message: 'STORES_PAUSED must be true or false.',
  },
  [BusinessConfigKey.DISPATCH_ASSIGNMENT_LEAD_TIME_MINUTES]: {
    valid: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 120,
    message: 'DISPATCH_ASSIGNMENT_LEAD_TIME_MINUTES must be a whole number of minutes from 0 to 120; clear it for the 10-minute default.',
  },
  [BusinessConfigKey.DISPATCH_ONE_ZONE_PER_DRIVER]: {
    valid: (v) => typeof v === 'boolean',
    message: 'DISPATCH_ONE_ZONE_PER_DRIVER must be true or false.',
  },
  [BusinessConfigKey.DISPATCH_ON_THE_WAY_METERS]: {
    valid: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 10_000,
    message: 'DISPATCH_ON_THE_WAY_METERS must be a whole number of metres from 0 to 10000; clear it for the 1500 m default.',
  },
  [BusinessConfigKey.DISPATCH_PREFERRED_RADIUS_METERS]: {
    valid: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 300 && v <= 50_000,
    message: 'DISPATCH_PREFERRED_RADIUS_METERS must be a whole number of metres from 300 to 50000; clear it for the 3000 m default.',
  },
  [BusinessConfigKey.DRIVER_CASH_WARNING_MINOR]: {
    valid: (v) => typeof v==='number' && Number.isSafeInteger(v) && v>0 && v<=100_000_000,
    message: 'Cash warning must be a positive whole amount in minor units.',
  },
  [BusinessConfigKey.DRIVER_CASH_CAP_MINOR]: {
    valid: (v) => typeof v==='number' && Number.isSafeInteger(v) && v>0 && v<=100_000_000,
    message: 'Cash cap must be a positive whole amount in minor units.',
  },
  [BusinessConfigKey.DRIVER_ALLOWANCE_CAP_MINOR]: {
    valid: (v) => typeof v==='number' && Number.isSafeInteger(v) && v>=0 && v<=100_000_000,
    message: 'Allowance cap must be a nonnegative whole amount in minor units.',
  },
  [BusinessConfigKey.EMPLOYEE_LOAN_MAX_OUTSTANDING_MINOR]: {
    valid: (v) => typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 100_000_000,
    message: 'EMPLOYEE_LOAN_MAX_OUTSTANDING_MINOR must be a positive whole amount in piastres; clear it for no cap.',
  },
  [BusinessConfigKey.MANUAL_TRANSFER_VERIFICATION_WINDOW_MINUTES]: {
    valid: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 15 && v <= 10080,
    message: 'MANUAL_TRANSFER_VERIFICATION_WINDOW_MINUTES must be a whole number of minutes from 15 to 10080 (7 days); clear it to turn the automatic cancellation off.',
  },
  // Customer phone verification switch: a real boolean only — `0`, `""`, `"false"` or `null` must never be stored and later read
  // by truthiness (which would silently turn OTP off, or fail to).
  [BusinessConfigKey.CUSTOMER_OTP_ENABLED]: {
    valid: (v) => typeof v === 'boolean',
    message: 'CUSTOMER_OTP_ENABLED must be true or false.',
  },
  ...Object.fromEntries(
    SMS_FLOW_KEYS.map((key) => [key, { valid: (v: unknown) => typeof v === 'boolean', message: `${key} must be true or false.` }]),
  ),
};

export interface ServiceAvailability {
  hatlyService: boolean;
  wasaly: boolean;
  storeCustomRequests: boolean;
}

const SERVICE_CLOSED_MESSAGES: Record<keyof ServiceAvailability, string> = {
  hatlyService: 'Hatly Service is closed at the moment and is not taking orders.',
  wasaly: 'Wasaly is closed at the moment and is not taking orders.',
  storeCustomRequests: 'Custom requests to stores are closed at the moment.',
};

@Injectable()
export class BusinessConfigService {
  constructor(
    @InjectRepository(BusinessConfig)
    private readonly repo: Repository<BusinessConfig>,
  ) {}

  /**
   * Code that runs INSIDE a database transaction must pass its `manager` to every read, so the read uses the transaction's own
   * connection. A read through the injected repository checks a second connection out of the pool while the transaction still
   * holds one; with as many concurrent transactions as the pool has connections, every one of them waits for a connection that
   * only another one can free — the pool deadlocks and the API stalls (see test/e2e/76-db-pool-safety.e2e-spec.ts).
   */
  private repoFor(manager?: EntityManager): Repository<BusinessConfig> {
    return manager ? manager.getRepository(BusinessConfig) : this.repo;
  }

  /**
   * Returns the stored value for `key`, or `defaultValue` if the key
   * has never been set. Callers own the type via the generic — this
   * service does not validate that a stored value matches whatever
   * shape the caller expects (there is no schema-per-key concept,
   * per the entity's own design).
   */
  async get<T>(key: string, defaultValue: T, manager?: EntityManager): Promise<T> {
    const row = await this.repoFor(manager).findOne({ where: { key } });
    if (!row) return defaultValue;
    return row.value as T;
  }

  /**
   * Like `get()`, but throws instead of accepting a default — for
   * values that must never be silently invented (e.g. delivery-fee
   * pricing parameters). "Do not invent business pricing values"
   * means there is no sensible default to pass here at all; an unset
   * key must fail loudly, not fall back to 0 or any other number.
   */
  async getRequired<T>(key: string, manager?: EntityManager): Promise<T> {
    const row = await this.repoFor(manager).findOne({ where: { key } });
    if (!row) {
      throw new NotFoundException({
        message: `Required business configuration value "${key}" has not been set.`,
        details: { code: 'BUSINESS_CONFIG_NOT_SET', key },
      });
    }
    return row.value as T;
  }

  async getAll(): Promise<BusinessConfig[]> {
    return this.repo.find({ order: { key: 'ASC' } });
  }

  /**
   * Upsert — create the row if this key has never been set,
   * otherwise overwrite its value/description. Every write records
   * who made it (`updatedByUserId`) for the same audit reason
   * `AdminPermission.grantedByUserId` does — not for authorization,
   * only for the historical record.
   */
  async set(
    key: string,
    value: unknown,
    updatedByUserId: string,
    description?: string,
  ): Promise<BusinessConfig> {
    // Cleared after the write, so a read during the save cannot put the old app-channel state back for 30 s.
    try {
      return await this.setValue(key, value, updatedByUserId, description);
    } finally {
      this.channelCache.clear();
    }
  }

  private async setValue(
    key: string,
    value: unknown,
    updatedByUserId: string,
    description?: string,
  ): Promise<BusinessConfig> {
    const validator = VALUE_VALIDATORS[key];
    if (validator && !validator.valid(value)) {
      throw new BadRequestException({ message: validator.message, details: { code: 'INVALID_BUSINESS_CONFIG_VALUE', key } });
    }
    // PD-026: the maximum distance fee can never be below the minimum (it would charge every order the maximum).
    if (key === BusinessConfigKey.REGISTERED_VENDOR_MAXIMUM_DELIVERY_FEE_MINOR || key === BusinessConfigKey.REGISTERED_VENDOR_MINIMUM_DELIVERY_FEE_MINOR) {
      const other = await this.repo.findOne({ where: { key: key === BusinessConfigKey.REGISTERED_VENDOR_MAXIMUM_DELIVERY_FEE_MINOR ? BusinessConfigKey.REGISTERED_VENDOR_MINIMUM_DELIVERY_FEE_MINOR : BusinessConfigKey.REGISTERED_VENDOR_MAXIMUM_DELIVERY_FEE_MINOR } });
      const max = key === BusinessConfigKey.REGISTERED_VENDOR_MAXIMUM_DELIVERY_FEE_MINOR ? value : other?.value;
      const min = key === BusinessConfigKey.REGISTERED_VENDOR_MINIMUM_DELIVERY_FEE_MINOR ? value : other?.value;
      if (typeof max === 'number' && typeof min === 'number' && max < min) {
        throw new BadRequestException({ message: 'The maximum delivery fee cannot be lower than the minimum delivery fee.', details: { code: 'INVALID_BUSINESS_CONFIG_VALUE', key } });
      }
    }
    if (key===BusinessConfigKey.DRIVER_CASH_WARNING_MINOR || key===BusinessConfigKey.DRIVER_CASH_CAP_MINOR) {
      return this.repo.manager.transaction(async m=>{
        await m.query("SELECT pg_advisory_xact_lock(hashtext('driver-cash-limits'))");
        const repository=m.getRepository(BusinessConfig);
        const warning=key===BusinessConfigKey.DRIVER_CASH_WARNING_MINOR ? value : (await repository.findOne({where:{key:BusinessConfigKey.DRIVER_CASH_WARNING_MINOR}}))?.value;
        const cap=key===BusinessConfigKey.DRIVER_CASH_CAP_MINOR ? value : (await repository.findOne({where:{key:BusinessConfigKey.DRIVER_CASH_CAP_MINOR}}))?.value;
        if(typeof warning==='number'&&typeof cap==='number'&&warning>cap) throw new BadRequestException({message:'Cash warning cannot exceed cash cap.',details:{code:'INVALID_CASH_LIMITS'}});
        const row=(await repository.findOne({where:{key}}))??repository.create({key});
        row.value=value;row.updatedByUserId=updatedByUserId;
        if(description!==undefined)row.description=description;
        return repository.save(row);
      });
    }
    let row = await this.repo.findOne({ where: { key } });
    if (!row) {
      row = this.repo.create({ key });
    }
    row.value = value;
    row.updatedByUserId = updatedByUserId;
    if (description !== undefined) {
      row.description = description;
    }
    return this.repo.save(row);
  }

  /**
   * Clears a clearable setting (a Hatly / Wasally default route location) so it is "not configured" again. Idempotent. Any other key is
   * refused: pricing and operational settings are changed, never removed.
   */
  async unset(key: string): Promise<{ key: string; cleared: boolean }> {
    if (!CLEARABLE_KEYS.has(key)) {
      throw new BadRequestException({ message: `"${key}" cannot be cleared.`, details: { code: 'BUSINESS_CONFIG_NOT_CLEARABLE', key } });
    }
    const result = await this.repo.delete({ key });
    this.channelCache.clear();
    return { key, cleared: (result.affected ?? 0) > 0 };
  }

  /**
   * The confirmed Automatic Dispatch master switch (approved this
   * phase). Defaults to `true` (dispatch operates normally) when
   * unset — an operational bootstrap default, not a business-rule
   * invention: the migration also seeds this key explicitly (see
   * the Phase 2 migration), so in a real deployment this fallback is
   * only ever reached if that seed row is somehow missing.
   *
   * Not yet called by anything — the Dispatch module/engine this
   * gates doesn't exist yet (a later approved phase). This method is
   * the confirmed integration point for when it's built.
   */
  async isAutomaticDispatchEnabled(): Promise<boolean> {
    return this.get<boolean>(BusinessConfigKey.AUTOMATIC_DISPATCH_ENABLED, true);
  }

  /**
   * PHASE 3 STEP 4 addition. Called by OrderCreationService. Default
   * `true` when unset for the same reason as
   * isAutomaticDispatchEnabled() — the migration also seeds this key
   * explicitly, so the fallback is only reached if that seed is
   * somehow missing.
   */
  async isMultiVendorOrdersEnabled(): Promise<boolean> {
    return this.get<boolean>(BusinessConfigKey.MULTI_VENDOR_ORDERS_ENABLED, true);
  }

  /**
   * PHASE 4 addition. Returns null (not a fabricated number) when
   * unset — callers must treat null as "no configured limit exists
   * yet," which DriverRankingService interprets as "exclude bicycles
   * entirely" (fail closed), never as "no limit at all."
   */
  /**
   * Early dispatch (owner decision 2026-11-22, option b): a driver is attached when the store accepts, or this many minutes before the
   * expected ready time, whichever is later. Default 10 minutes.
   */
  /** Early dispatch on? Off unless set (see the key's note). Needs automatic assignment on as well. */
  /** F-17: Wasaly consent required? On unless explicitly set to false. */
  async isWasalyConsentRequired(): Promise<boolean> {
    return (await this.get<boolean | null>(BusinessConfigKey.WASALY_CONSENT_REQUIRED, null)) !== false;
  }

  /** F-17: Wasaly pickup photo required? On unless explicitly set to false. */
  async isWasalyPickupPhotoRequired(): Promise<boolean> {
    // PD-042 (owner 2026-12-13): optional unless an admin turns it on (was: on unless turned off).
    return (await this.get<boolean | null>(BusinessConfigKey.WASALY_PICKUP_PHOTO_REQUIRED, null)) === true;
  }

  /** Owner 2026-12-10: which customer services are open now (each is on unless explicitly set to false). */
  async getServiceAvailability(manager?: EntityManager): Promise<ServiceAvailability> {
    const on = async (key: BusinessConfigKey) => (await this.get<boolean | null>(key, null, manager)) !== false;
    return {
      hatlyService: await on(BusinessConfigKey.HATLY_SERVICE_ENABLED),
      wasaly: await on(BusinessConfigKey.WASALY_SERVICE_ENABLED),
      storeCustomRequests: await on(BusinessConfigKey.STORE_CUSTOM_REQUESTS_ENABLED),
    };
  }

  /** Throws 400 SERVICE_CLOSED when the given service is switched off in Settings. */
  async assertServiceOpen(service: keyof ServiceAvailability, manager?: EntityManager): Promise<void> {
    const availability = await this.getServiceAvailability(manager);
    if (availability[service]) return;
    throw new BadRequestException({
      message: SERVICE_CLOSED_MESSAGES[service],
      details: { code: 'SERVICE_CLOSED', service },
    });
  }

  async isEarlyDispatchEnabled(): Promise<boolean> {
    return (await this.get<boolean | null>(BusinessConfigKey.EARLY_DISPATCH_ENABLED, null)) === true;
  }

  async getDispatchLeadTimeMinutes(): Promise<number> {
    const v = await this.get<number | null>(BusinessConfigKey.DISPATCH_ASSIGNMENT_LEAD_TIME_MINUTES, null);
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 120 ? v : 10;
  }

  /** Owner decision 2026-11-22: the distance within which dispatch prefers the least-busy driver (default 3000 m). */
  async getDispatchPreferredRadiusMeters(): Promise<number> {
    const v = await this.get<number | null>(BusinessConfigKey.DISPATCH_PREFERRED_RADIUS_METERS, null);
    return typeof v === 'number' && v >= 300 && v <= 50_000 ? v : 3000;
  }

  /** PD-021 D: one delivery zone per driver (off unless switched on). */
  async isOneZonePerDriverEnabled(): Promise<boolean> {
    return (await this.get<boolean | null>(BusinessConfigKey.DISPATCH_ONE_ZONE_PER_DRIVER, null)) === true;
  }

  /** Owner decision 2026-12-12: the address check distances (metres); each unset or invalid value uses its default. */
  async getAddressCheckThresholds(): Promise<AddressCheckThresholds> {
    const read = async (k: BusinessConfigKey, d: number) => {
      const v = await this.get<number | null>(k, null);
      return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 20_000 ? v : d;
    };
    return {
      townFarMeters: await read(BusinessConfigKey.ADDRESS_CHECK_TOWN_FAR_METERS, ADDRESS_CHECK_DEFAULTS.townFarMeters),
      townMarginMeters: await read(BusinessConfigKey.ADDRESS_CHECK_TOWN_MARGIN_METERS, ADDRESS_CHECK_DEFAULTS.townMarginMeters),
      villageFarMeters: await read(BusinessConfigKey.ADDRESS_CHECK_VILLAGE_FAR_METERS, ADDRESS_CHECK_DEFAULTS.villageFarMeters),
      villageMarginMeters: await read(BusinessConfigKey.ADDRESS_CHECK_VILLAGE_MARGIN_METERS, ADDRESS_CHECK_DEFAULTS.villageMarginMeters),
      villageAlwaysMeters: await read(BusinessConfigKey.ADDRESS_CHECK_VILLAGE_ALWAYS_METERS, ADDRESS_CHECK_DEFAULTS.villageAlwaysMeters),
    };
  }

  async getDispatchOnTheWayMeters(): Promise<number> {
    const v = await this.get<number | null>(BusinessConfigKey.DISPATCH_ON_THE_WAY_METERS, null);
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 10_000 ? v : 1500;
  }

  async getMaxBicyclePickupDistanceMeters(): Promise<number | null> {
    return this.get<number | null>(BusinessConfigKey.MAX_BICYCLE_PICKUP_DISTANCE_METERS, null);
  }

  /**
   * Manual Transfer payment addition. `getRequired()` (not `get()`
   * with a default) — deliberately fails closed if unset, same
   * discipline as every other unconfigured money/location parameter.
   */
  async getManualTransferDestination(): Promise<{ label: string; phoneOrAccountNumber: string; accountName?: string }> {
    return this.getRequired(BusinessConfigKey.MANUAL_TRANSFER_DESTINATION);
  }

  /** Electronic payment methods currently offered at checkout (PD-006). Unset → all supported; unknown values are dropped. */
  async getEnabledElectronicPaymentMethods(manager?: EntityManager): Promise<ElectronicPaymentMethod[]> {
    const [configured, numbers] = await Promise.all([
      this.get<unknown>(BusinessConfigKey.CHECKOUT_ENABLED_ELECTRONIC_METHODS, null, manager),
      this.getManualTransferMethodNumbers(manager),
    ]);
    const enabled = Array.isArray(configured) ? ELECTRONIC_PAYMENT_METHODS.filter((m) => configured.includes(m)) : [...ELECTRONIC_PAYMENT_METHODS];
    // Owner UAT 2026-11-28: once per-app numbers are set, an app without its own number is not offered.
    return numbers ? enabled.filter((m) => !!numbers[m]) : enabled;
  }

  /** Hatly's receiving number per transfer app; null = not set (one number for every app). */
  async getManualTransferMethodNumbers(manager?: EntityManager): Promise<Partial<Record<ElectronicPaymentMethod, string>> | null> {
    return resolveMethodNumbers(await this.get<unknown>(BusinessConfigKey.MANUAL_TRANSFER_METHOD_NUMBERS, null, manager));
  }

  /** VN-09: minutes the customer has to accept an Operations price (default 10). */
  async getPriceConfirmationWindowMinutes(manager?: EntityManager): Promise<number> {
    return resolvePriceConfirmationMinutes(await this.get<unknown>(BusinessConfigKey.PRICE_CONFIRMATION_WINDOW_MINUTES, null, manager));
  }

  /** PD-037: must the customer accept an Operations price? On unless explicitly set to false. */
  /** Owner 2026-12-21: one delivered order verifies the customer for deals (unset = on). */
  async isVerifyByDeliveredOrder(manager?: EntityManager): Promise<boolean> {
    return (await this.get<boolean | null>(BusinessConfigKey.PROMO_VERIFY_BY_DELIVERED_ORDER, null, manager)) !== false;
  }

  async isPriceConfirmationRequired(manager?: EntityManager): Promise<boolean> {
    return (await this.get<boolean | null>(BusinessConfigKey.PRICE_CONFIRMATION_REQUIRED, null, manager)) !== false;
  }

  /** R17: the number a driver calls to reach Operations — OPERATIONS_CONTACT_PHONE, else the customer-service number, else null. */
  async getOperationsContactPhone(): Promise<string | null> {
    for (const key of [BusinessConfigKey.OPERATIONS_CONTACT_PHONE, BusinessConfigKey.CUSTOMER_SERVICE_WHATSAPP_NUMBER]) {
      const value = await this.get<unknown>(key, null);
      if (typeof value === 'string' && value.trim().length > 0) return value.trim();
    }
    return null;
  }

  /** R21: minutes Operations have to verify a Manual Transfer before the order is cancelled; null = feature off (unset or invalid). */
  async getManualTransferVerificationWindowMinutes(): Promise<number | null> {
    const value = await this.get<unknown>(BusinessConfigKey.MANUAL_TRANSFER_VERIFICATION_WINDOW_MINUTES, null);
    return typeof value === 'number' && Number.isInteger(value) && value >= 15 && value <= 10080 ? value : null;
  }

  /** R16: the driver acknowledgement window in minutes (default 5, bounds 1–30). */
  async getAcknowledgementWindowMinutes(manager?: EntityManager): Promise<number> {
    const repo = manager ? manager.getRepository(BusinessConfig) : this.repo;
    const row = await repo.findOne({ where: { key: BusinessConfigKey.DISPATCH_ACKNOWLEDGEMENT_WINDOW_MINUTES } });
    return resolveAcknowledgementWindowMinutes(row?.value);
  }

  /** How long a checkout quote is honoured, seconds (default 15 minutes). */
  async getCheckoutQuoteTtlSeconds(): Promise<number> {
    const value = await this.get<unknown>(BusinessConfigKey.CHECKOUT_QUOTE_TTL_SECONDS, null);
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 900;
  }

  /** Width of the delivery-ETA range in minutes; null = no configured range (never invented). */
  async getEtaRangeBufferMinutes(): Promise<number | null> {
    const value = await this.get<unknown>(BusinessConfigKey.ETA_RANGE_BUFFER_MINUTES, null);
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
  }

  /** The longest voice note customers may record (seconds); blank or invalid = the 5-minute default. */
  async getVoiceNoteMaxSeconds(): Promise<number> {
    const row = await this.repo.findOne({ where: { key: BusinessConfigKey.VOICE_NOTE_MAX_SECONDS } });
    return resolveVoiceNoteMaxSeconds(row?.value);
  }

  /** Customer app update prompt (owner 2026-12-06). Never throws: a bad or missing value means "no prompt" / the Play page. */
  async getCustomerAppUpdateInfo(): Promise<{ latestBuild: number | null; updateUrl: string }> {
    const build = await this.get<unknown>(BusinessConfigKey.CUSTOMER_APP_LATEST_BUILD, null);
    const url = await this.get<unknown>(BusinessConfigKey.CUSTOMER_APP_UPDATE_URL, null);
    return {
      latestBuild: typeof build === 'number' && Number.isInteger(build) && build > 0 ? build : null,
      updateUrl: typeof url === 'string' && /^https:\/\/\S+$/.test(url.trim()) ? url.trim() : CUSTOMER_APP_PLAY_URL,
    };
  }

  async getCustomerServiceWhatsappNumber(): Promise<string> {
    return this.getRequired(BusinessConfigKey.CUSTOMER_SERVICE_WHATSAPP_NUMBER);
  }

  /**
   * Customer Support contact. Reads the SAME `CUSTOMER_SERVICE_WHATSAPP_NUMBER` key, but — unlike
   * `getCustomerServiceWhatsappNumber()` (Manual Transfer, fails closed) — it never throws and never depends on
   * MANUAL_TRANSFER_DESTINATION: an unset, blank or non-string value is simply "no support number" (`null`), so the
   * customer app can hide the action instead of showing a broken one. Returns the trimmed value as stored.
   */
  /**
   * Owner 2026-12-11: the state of one customer app channel, for the app's own check (GET /app-updates/customer?platform=&build=)
   * and for the server-side gate. Never throws; a bad stored value counts as unset. `build` (the caller's own build) only turns an
   * ACTIVE / MIGRATION_RECOMMENDED channel into UPDATE_REQUIRED when it is below the minimum — REVOKED, MIGRATION_REQUIRED and
   * MAINTENANCE win over it.
   */
  async getCustomerAppStatus(platform: CustomerAppPlatform, build?: number | null): Promise<CustomerAppStatusInfo> {
    const ios = platform === 'ios';
    const read = async (key: BusinessConfigKey) => this.get<unknown>(key, null);
    const num = (v: unknown) => (isBuildNumber(v) ? (v as number) : null);
    const link = (v: unknown) => (isAppStoreLink(v) ? (v as string).trim() : null);
    const text = (v: unknown) => (isNotice(v) ? (v as string).trim() : null);
    const stored = await read(ios ? BusinessConfigKey.CUSTOMER_IOS_APP_STATUS : BusinessConfigKey.CUSTOMER_ANDROID_APP_STATUS);
    const minBuild = num(await read(ios ? BusinessConfigKey.CUSTOMER_IOS_MIN_BUILD : BusinessConfigKey.CUSTOMER_ANDROID_MIN_BUILD));
    let status: CustomerAppStatus = isCustomerAppStatus(stored) ? (stored as CustomerAppStatus) : 'ACTIVE';
    if ((status === 'ACTIVE' || status === 'MIGRATION_RECOMMENDED') && minBuild !== null && typeof build === 'number' && build < minBuild) {
      status = 'UPDATE_REQUIRED';
    }
    const android = ios ? null : await this.getCustomerAppUpdateInfo();
    const en = text(await read(BusinessConfigKey.CUSTOMER_APP_NOTICE_EN));
    const ar = text(await read(BusinessConfigKey.CUSTOMER_APP_NOTICE_AR));
    return {
      platform,
      status,
      // Builds 53+ ask the phone's own store for updates (owner 2026-12-11); these two only feed Android apps up to build 51.
      latestBuild: ios ? null : android!.latestBuild,
      minBuild,
      updateUrl: ios ? null : android!.updateUrl,
      // Android has no own replacement key: the update link doubles as it, but only when it is a store page or our own site.
      replacementUrl: ios ? link(await read(BusinessConfigKey.CUSTOMER_IOS_REPLACEMENT_URL)) : link(android!.updateUrl),
      message: en && ar ? { en, ar } : null,
      supportWhatsapp: await this.getCustomerSupportWhatsappNumber(),
    };
  }

  /** Forget the cached channel states (after a write; tests use it to see an operations-command change at once). */
  clearChannelCache(): void {
    this.channelCache.clear();
  }

  private channelCache = new Map<CustomerAppPlatform, { at: number; status: string | null; minBuild: number | null }>();

  /**
   * The server-side gate's view of a channel, cached for 30 seconds per server process (it runs on every customer request).
   * A change made by the operations command (ACTION=app-status) therefore takes effect within 30 seconds.
   */
  async getCustomerAppChannelPolicy(platform: CustomerAppPlatform): Promise<{ status: string | null; minBuild: number | null }> {
    const hit = this.channelCache.get(platform);
    if (hit && Date.now() - hit.at < 30_000) return hit;
    const ios = platform === 'ios';
    const stored = await this.get<unknown>(ios ? BusinessConfigKey.CUSTOMER_IOS_APP_STATUS : BusinessConfigKey.CUSTOMER_ANDROID_APP_STATUS, null);
    const min = await this.get<unknown>(ios ? BusinessConfigKey.CUSTOMER_IOS_MIN_BUILD : BusinessConfigKey.CUSTOMER_ANDROID_MIN_BUILD, null);
    const fresh = { at: Date.now(), status: isCustomerAppStatus(stored) ? (stored as string) : null, minBuild: isBuildNumber(min) ? (min as number) : null };
    this.channelCache.set(platform, fresh);
    return fresh;
  }

  async getCustomerSupportWhatsappNumber(): Promise<string | null> {
    const value = await this.get<unknown>(BusinessConfigKey.CUSTOMER_SERVICE_WHATSAPP_NUMBER, null);
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  /**
   * PD-009. The factor applied to the normal delivery fee of a Hatly Service order. Fails closed (throws) if unset, and refuses
   * a stored value that is not a sensible positive number rather than pricing with it.
   */
  async getHatlyServiceDeliveryFeeMultiplier(manager?: EntityManager): Promise<number> {
    const value = await this.getRequired<unknown>(BusinessConfigKey.HATLY_SERVICE_DELIVERY_FEE_MULTIPLIER, manager);
    if (!isValidHatlyServiceMultiplier(value)) {
      throw new BadRequestException({
        message: 'Hatly Service delivery pricing is misconfigured.',
        details: { code: 'BUSINESS_CONFIG_INVALID', key: BusinessConfigKey.HATLY_SERVICE_DELIVERY_FEE_MULTIPLIER },
      });
    }
    return value;
  }

  /**
   * PD-012. One configured route default, or null when it is unset OR holds an invalid value (an invalid stored value is never used
   * to route a courier; the Dashboard shows it as invalid). Never invents or substitutes a location.
   */
  async getServiceLocation(key: BusinessConfigKey, manager?: EntityManager): Promise<ServiceLocation | null> {
    const value = await this.get<unknown>(key, null, manager);
    if (!isValidServiceLocation(value)) return null;
    return { latitude: value.latitude, longitude: value.longitude, label: value.label.trim() };
  }

  /** The three configured defaults, for the customer app: Hatly origin + destination, Wasally destination (Wasally has no origin default). */
  async getServiceRouteDefaults(manager?: EntityManager): Promise<{
    hatly: { origin: ServiceLocation | null; destination: ServiceLocation | null };
    wasally: { destination: ServiceLocation | null };
  }> {
    const [hatlyOrigin, hatlyDestination, wasallyDestination] = await Promise.all([
      this.getServiceLocation(BusinessConfigKey.HATLY_SERVICE_DEFAULT_PICKUP_LOCATION, manager),
      this.getServiceLocation(BusinessConfigKey.HATLY_SERVICE_DEFAULT_DESTINATION_LOCATION, manager),
      this.getServiceLocation(BusinessConfigKey.WASALLY_SERVICE_DEFAULT_DESTINATION_LOCATION, manager),
    ]);
    return { hatly: { origin: hatlyOrigin, destination: hatlyDestination }, wasally: { destination: wasallyDestination } };
  }

  async getVendorSettlementFrequency(): Promise<SettlementFrequency> {
    return this.getRequired(BusinessConfigKey.VENDOR_SETTLEMENT_FREQUENCY);
  }

  async getDriverSettlementFrequency(): Promise<SettlementFrequency> {
    return this.getRequired(BusinessConfigKey.DRIVER_SETTLEMENT_FREQUENCY);
  }

  /**
   * Customer Authentication Modes (master implementation). Default
   * `true` (OTP mode) when unset, following the exact same pattern as
   * `isAutomaticDispatchEnabled()`
   * above — read fresh from Postgres on every call, no caching, so a
   * Dashboard change takes effect on the very next authentication
   * request with no restart required.
   */
  /** PD-034: the SMS-code switches. FAIL SAFE the other way round from OTP: only an explicit boolean `true` turns a flow on. */
  async smsFlows(): Promise<SmsFlows> {
    const on = async (key: BusinessConfigKey) => (await this.get<unknown>(key, false)) === true;
    return {
      customerSignup: await on(BusinessConfigKey.SMS_CUSTOMER_SIGNUP_ENABLED),
      customerReset: await on(BusinessConfigKey.SMS_CUSTOMER_RESET_ENABLED),
      driverReset: await on(BusinessConfigKey.SMS_DRIVER_RESET_ENABLED),
      storeStaffReset: await on(BusinessConfigKey.SMS_STORE_STAFF_RESET_ENABLED),
      opsStaffReset: await on(BusinessConfigKey.SMS_OPS_STAFF_RESET_ENABLED),
    };
  }

  async isCustomerOtpEnabled(): Promise<boolean> {
    // FAIL SAFE: only an explicit boolean `false` (set by an authorized admin) turns phone verification off. Unset, or any malformed
    // value stored before validation existed, keeps OTP ON.
    return (await this.get<unknown>(BusinessConfigKey.CUSTOMER_OTP_ENABLED, true)) !== false;
  }

  /**
   * Loyalty Earning (Chunk C). Defaults to `1` (1 point per 1 EGP) —
   * the approved V1 value — following the exact same
   * default-when-unset convention as `isAutomaticDispatchEnabled()`
   * above, read fresh on every call, no caching.
   */
  async getLoyaltyPointsPerEgp(): Promise<number> {
    return this.get<number>(BusinessConfigKey.LOYALTY_POINTS_PER_EGP, 1);
  }

  /**
   * Points -> Wallet Conversion (Chunk D). Defaults to `100` (100
   * points = 1 EGP) — the approved V1 value.
   */
  async getLoyaltyWalletConversionPointsPerEgp(): Promise<number> {
    return this.get<number>(BusinessConfigKey.LOYALTY_WALLET_CONVERSION_POINTS_PER_EGP, 100);
  }
}

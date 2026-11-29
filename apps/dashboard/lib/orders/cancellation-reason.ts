/**
 * Owner UAT 2026-11-29: the server stores a cancellation as `CODE: internal details` (Hatly / the system) or as the customer's or store's
 * own words. Admin shows a sentence in the screen's language for a known code; anything else is shown as written.
 */
type Words = [string, string];
const REASONS: Record<string, Words> = {
  PRICE_NOT_CONFIRMED: ['The customer did not accept the price in time', 'لم يوافق العميل على السعر في الوقت المحدد'],
  PRICE_DECLINED: ['The customer declined the price', 'رفض العميل السعر'],
  PAYMENT_NOT_VERIFIED: ['The transfer was not verified in time', 'لم يتم التحقق من التحويل في الوقت المحدد'],
  CUSTOMER_REQUEST: ['Cancelled at the customer\'s request', 'أُلغي بناءً على طلب العميل'],
  VENDOR_UNAVAILABLE: ['The store could not fulfil the order', 'لم يتمكن المتجر من تنفيذ الطلب'],
  OUT_OF_STOCK: ['The items are out of stock', 'الأصناف غير متوفرة'],
  PAYMENT_ISSUE: ['Payment problem', 'مشكلة في الدفع'],
  FRAUD_SUSPECTED: ['Suspected fraud', 'اشتباه احتيال'],
  OPERATIONAL_ISSUE: ['Operational issue', 'مشكلة تشغيلية'],
  OTHER: ['Cancelled by Hatly', 'أُلغي بواسطة هاتلي'],
};
const ROLES: Record<string, Words> = {
  ADMIN: ['Hatly', 'هاتلي'],
  SUPER_ADMIN: ['Hatly', 'هاتلي'],
  OPERATIONS: ['Hatly', 'هاتلي'],
  CUSTOMER: ['customer', 'العميل'],
  VENDOR: ['store', 'المتجر'],
  VENDOR_MANAGER: ['store', 'المتجر'],
  VENDOR_STAFF: ['store', 'المتجر'],
  DRIVER: ['driver', 'المندوب'],
  SYSTEM: ['system', 'النظام'],
};

export function cancellationReasonWords(raw: string | null | undefined): Words | null {
  if (!raw) return null;
  const code = /^([A-Z_]+)(?::|$)/.exec(raw.trim())?.[1];
  return (code && REASONS[code]) || [raw, raw];
}

export function actorRoleWords(role: string | null | undefined): Words | null {
  if (!role) return null;
  return ROLES[role] ?? [role, role];
}

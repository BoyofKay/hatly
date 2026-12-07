/**
 * Owner 2026-12-07: Operations handle orders for the stores (no store app yet), so each store gets its part of the order as a WhatsApp
 * message in Egyptian Arabic that Operations copy and send: order number, items and quantities, choices, extras, removed ingredients
 * and the customer's notes. One message per store; none for a Hatly / Wasally errand, except a Hatly request from a known store
 * (its free-text request is the order).
 *
 * Pure (no React, no API) so it is unit tested.
 */

export interface MessageOption {
  name: string;
  nameAr?: string | null;
  valueName: string;
  valueNameAr?: string | null;
}

export interface MessageItem {
  /** null: a custom request typed by the customer (a store's "Hatly request", or a Hatly / Wasally errand). */
  productId?: string | null;
  productNameSnapshot: string | null;
  productNameArSnapshot?: string | null;
  freeTextDescription?: string | null;
  quantity: number;
  requestedWeightGrams?: number | null;
  options?: MessageOption[];
  notes?: string | null;
}

export interface MessageSegment {
  groupType: string;
  vendorBranchId: string | null;
  vendorName?: string | null;
  branchName?: string | null;
  storeContact?: { vendorNameAr: string | null; branchNameAr: string | null } | null;
  items: MessageItem[];
  /** What the driver pays the store for this part (after a store-paid discount), when known. */
  payStoreMinor?: number | null;
}

const EXTRAS = /^(extras?|add[- ]?ons?|إضافات|اضافات|إضافة|اضافة)$/i;
const REMOVABLE = /(removable|remove|without|مكونات يمكن إزالتها|يمكن إزالتها|بدون|من غير)/i;
const WITHOUT_PREFIX = /^\s*(without|بدون|من غير)\s+/i;

const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/** The kind of a choice: an extra, a removed ingredient, or any other choice (size, cheese, flavour…). */
export function optionKind(o: MessageOption): 'EXTRA' | 'REMOVE' | 'CHOICE' {
  const group = `${clean(o.name)} ${clean(o.nameAr)}`;
  if (REMOVABLE.test(group) || WITHOUT_PREFIX.test(o.valueName) || WITHOUT_PREFIX.test(clean(o.valueNameAr))) return 'REMOVE';
  if (EXTRAS.test(clean(o.name)) || EXTRAS.test(clean(o.nameAr))) return 'EXTRA';
  return 'CHOICE';
}

/** The Arabic text of a choice value (English when the order predates the Arabic names); "بدون" / "Without" is dropped for removals. */
const valueAr = (o: MessageOption) => clean(o.valueNameAr) || clean(o.valueName);
const groupAr = (o: MessageOption) => clean(o.nameAr) || clean(o.name);
const withoutWord = (v: string) => v.replace(WITHOUT_PREFIX, '');

/** A choice, extra, removal or customer note is a special request — the order screen highlights it. */
export const isSpecialItem = (i: MessageItem) => (i.options ?? []).length > 0 || !!clean(i.notes) || i.productId === null;

const money = (minor: number) => {
  const egp = minor / 100;
  return `${Number.isInteger(egp) ? egp : egp.toFixed(2)} جنيه`;
};

const qtyText = (i: MessageItem) =>
  i.requestedWeightGrams != null ? `${(i.requestedWeightGrams / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 })} كيلو` : `${i.quantity} ×`;

/** Does this part get a store message? Store orders do; a Hatly / Wasally errand only when it is for a known store. */
export const segmentHasStoreMessage = (s: MessageSegment) => s.groupType !== 'AD_HOC_SERVICE' || !!s.vendorBranchId;

export const storeNameAr = (s: MessageSegment) =>
  clean(s.storeContact?.vendorNameAr) || clean(s.vendorName) || clean(s.storeContact?.branchNameAr) || clean(s.branchName) || '';

export function buildStoreMessage(orderNumber: string, segment: MessageSegment): string {
  const lines: string[] = [];
  const storeName = storeNameAr(segment);
  lines.push(`السلام عليكم${storeName ? ` يا ${storeName}` : ''} 👋`);
  lines.push(`معاكم هاتلي، عندنا طلب جديد رقم ${orderNumber}:`);
  lines.push('');
  const isRequest = segment.groupType === 'AD_HOC_SERVICE';
  segment.items.forEach((item, idx) => {
    const custom = isRequest || item.productId === null;
    const name = custom
      ? clean(item.freeTextDescription) || clean(item.productNameArSnapshot) || clean(item.productNameSnapshot) || 'طلب بالصور / رسالة صوتية'
      : clean(item.productNameArSnapshot) || clean(item.productNameSnapshot) || clean(item.freeTextDescription);
    lines.push(custom ? `${idx + 1}- طلب خاص: ${name}` : `${idx + 1}- ${qtyText(item)} ${name}`);
    const opts = item.options ?? [];
    for (const o of opts.filter((x) => optionKind(x) === 'CHOICE')) lines.push(`   • ${groupAr(o)}: ${valueAr(o)}`);
    const extras = opts.filter((x) => optionKind(x) === 'EXTRA').map(valueAr);
    if (extras.length) lines.push(`   • زيادة: ${extras.join('، ')}`);
    const removed = opts.filter((x) => optionKind(x) === 'REMOVE').map((x) => withoutWord(valueAr(x)));
    if (removed.length) lines.push(`   • من غير: ${removed.join('، ')}`);
    if (clean(item.notes)) lines.push(`   • ملاحظة العميل: ${clean(item.notes)}`);
  });
  lines.push('');
  if (!isRequest) {
    // Pieces of the counted items only; weighed items are listed by weight above.
    const pieces = segment.items.filter((i) => i.productId !== null && i.requestedWeightGrams == null).reduce((t, i) => t + i.quantity, 0);
    if (pieces > 0) lines.push(`عدد القطع: ${pieces}`);
    if (segment.payStoreMinor != null) lines.push(`المندوب هيدفع لكم: ${money(segment.payStoreMinor)}`);
  }
  lines.push('المندوب بتاعنا جاي يستلم الطلب. ياريت تأكدوا لنا الطلب ووقت التجهيز.');
  lines.push('شكرًا ليكم 🙏');
  return lines.join('\n');
}

/** The number in WhatsApp's international form (an Egyptian 01xxxxxxxxx becomes 201xxxxxxxxx). */
export function whatsappNumber(number: string): string {
  const n = number.replace(/[\s\-().]/g, '').replace(/^\+/, '');
  if (/^01[0-9]{9}$/.test(n)) return `2${n}`;
  if (/^00/.test(n)) return n.slice(2);
  return n;
}

export const whatsappLink = (number: string, text: string) => `https://wa.me/${whatsappNumber(number)}?text=${encodeURIComponent(text)}`;

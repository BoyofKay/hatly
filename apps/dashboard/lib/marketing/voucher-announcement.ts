export const ANNOUNCE_KEYS = ['announceTitleEn', 'announceTitleAr', 'announceBodyEn', 'announceBodyAr'] as const;
export type AnnouncementTexts = Record<(typeof ANNOUNCE_KEYS)[number], string>;

/** The voucher form's fields the announcement is written from (as typed in the form). */
export type VoucherDetails = {
  benefit: string; target: string; discountType: string; discountValue: string; maxDiscount: string; scopeType: string;
  endsAt: string; voucherValidDays: string; autoIssue: string; maxCodes: string;
};

/**
 * Owner 2026-12-22: the voucher announcement is written from the voucher's own details (amount, what it pays, max per order, stores,
 * expiry) in English and Arabic; Operations can change it before saving.
 */
export function draftAnnouncement(f: VoucherDetails): AnnouncementTexts {
  const n = (v: string) => (v.trim() ? String(Number(v.trim().replace(/,/g, ''))) : '');
  const value = n(f.discountValue);
  const credit = f.benefit === 'CREDIT';
  const fee = f.target === 'DELIVERY_FEE';
  let en: string; let ar: string;
  if (credit) { en = `${value} EGP Hatly credit${fee ? ' for delivery fees' : ''}`; ar = `رصيد هاتلي ${value} جنيه${fee ? ' لرسوم التوصيل' : ''}`; }
  else if (f.discountType === 'FIXED_FEE') { en = Number(value) === 0 ? 'Free delivery' : `Delivery for ${value} EGP`; ar = Number(value) === 0 ? 'توصيل مجاني' : `توصيل بـ ${value} جنيه`; }
  else if (f.discountType === 'PERCENTAGE') { en = `${value}% off ${fee ? 'delivery fees' : 'your order'}`; ar = `خصم ${value}% على ${fee ? 'رسوم التوصيل' : 'طلبك'}`; }
  else { en = `${value} EGP off ${fee ? 'delivery fees' : 'your order'}`; ar = `خصم ${value} جنيه على ${fee ? 'رسوم التوصيل' : 'طلبك'}`; }
  const max = n(f.maxDiscount);
  if (max && (credit || f.discountType === 'PERCENTAGE')) { en += `, up to ${max} EGP per order`; ar += `، بحد أقصى ${max} جنيه للطلب`; }
  if (f.scopeType === 'ALL') { en += ' at all Hatly stores'; ar += ' في كل متاجر هاتلي'; }
  else if (f.scopeType !== 'NONE') { en += ' at selected stores'; ar += ' في متاجر مختارة'; }
  const end = new Date(f.endsAt);
  const endEn = end.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const endAr = end.toLocaleDateString('ar-EG', { day: 'numeric', month: 'long' });
  const days = n(f.voucherValidDays);
  en += days ? `. Valid ${days} days, until ${endEn} at the latest.` : `. Valid until ${endEn}.`;
  ar += days ? `. صالحة ${days} أيام وحتى ${endAr} بحد أقصى.` : `. صالحة حتى ${endAr}.`;
  if (f.autoIssue === 'ALL_CUSTOMERS' && f.maxCodes) { en += ' While they last.'; ar += ' حتى نفاد الكمية.'; }
  en += ' Find it in My vouchers.'; ar += ' تجدها في «قسائمي».';
  return { announceTitleEn: '🎁 A voucher for you!', announceTitleAr: '🎁 قسيمة هدية لك!', announceBodyEn: en.slice(0, 240), announceBodyAr: ar.slice(0, 240) };
}

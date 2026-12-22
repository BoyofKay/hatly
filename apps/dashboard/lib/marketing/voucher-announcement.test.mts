import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftAnnouncement } from './voucher-announcement.ts';

const base = {
  benefit: 'CREDIT', target: 'DELIVERY_FEE', discountType: 'FIXED', discountValue: '100', maxDiscount: '20', scopeType: 'ALL',
  endsAt: '2026-12-27T23:59', voucherValidDays: '', autoIssue: 'ALL_CUSTOMERS', maxCodes: '150',
};

test('the owner\'s street voucher: credit for delivery fees, 20 per order, all stores, until 27 Dec, while they last', () => {
  const a = draftAnnouncement(base);
  assert.equal(a.announceBodyEn, '100 EGP Hatly credit for delivery fees, up to 20 EGP per order at all Hatly stores. Valid until 27 Dec. While they last. Find it in My vouchers.');
  assert.match(a.announceBodyAr, /^رصيد هاتلي 100 جنيه لرسوم التوصيل، بحد أقصى 20 جنيه للطلب في كل متاجر هاتلي\. صالحة حتى .+\. حتى نفاد الكمية\. تجدها في «قسائمي»\.$/);
  assert.ok(a.announceTitleEn.length <= 60 && a.announceTitleAr.length <= 60);
});

test('a percentage discount on the order, chosen stores, valid days, welcome voucher', () => {
  const a = draftAnnouncement({ ...base, benefit: 'DISCOUNT', target: 'ITEMS', discountType: 'PERCENTAGE', discountValue: '15', maxDiscount: '', scopeType: 'BRANCHES', voucherValidDays: '7', autoIssue: 'ON_VERIFICATION' });
  assert.equal(a.announceBodyEn, '15% off your order at selected stores. Valid 7 days, until 27 Dec at the latest. Find it in My vouchers.');
  assert.ok(!a.announceBodyAr.includes('نفاد'));
});

test('free delivery', () => {
  assert.match(draftAnnouncement({ ...base, benefit: 'DISCOUNT', discountType: 'FIXED_FEE', discountValue: '0', maxDiscount: '' }).announceBodyEn, /^Free delivery at all Hatly stores\./);
});

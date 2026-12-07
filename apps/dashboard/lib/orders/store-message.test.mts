import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStoreMessage, isSpecialItem, optionKind, segmentHasStoreMessage, whatsappLink, whatsappNumber } from './store-message.ts';

const seg = {
  groupType: 'CATALOG',
  vendorBranchId: 'b1',
  vendorName: 'Tarweqa',
  storeContact: { vendorNameAr: 'ترويقة', branchNameAr: null },
  payStoreMinor: 26000,
  items: [
    {
      productNameSnapshot: 'Super Beef Burger',
      productNameArSnapshot: 'برجر سوبر بيف',
      quantity: 2,
      options: [
        { name: 'Size', nameAr: 'الحجم', valueName: 'Double', valueNameAr: 'دوبل' },
        { name: 'Extras', nameAr: 'إضافات', valueName: 'Mozzarella', valueNameAr: 'موتزاريلا' },
        { name: 'Removable Ingredients', nameAr: 'مكونات يمكن إزالتها', valueName: 'Without Onion', valueNameAr: 'بدون بصل' },
        { name: 'Removable Ingredients', nameAr: 'مكونات يمكن إزالتها', valueName: 'Without Pickles', valueNameAr: 'بدون خيار' },
      ],
      notes: 'well done',
    },
    { productNameSnapshot: 'Fries', productNameArSnapshot: null, quantity: 1, options: [] },
  ],
};

test('the store message lists each item in Arabic with its choices, extras, removals and the note', () => {
  const m = buildStoreMessage('HT-100234', seg);
  assert.match(m, /السلام عليكم يا ترويقة/);
  assert.match(m, /رقم HT-100234/);
  assert.match(m, /1- 2 × برجر سوبر بيف/);
  assert.match(m, /• الحجم: دوبل/);
  assert.match(m, /• زيادة: موتزاريلا/);
  assert.match(m, /• من غير: بصل، خيار/);
  assert.match(m, /• ملاحظة العميل: well done/);
  assert.match(m, /2- 1 × Fries/); // no Arabic name: the English one
  assert.match(m, /عدد القطع: 3/);
  assert.match(m, /المندوب هيدفع لكم: 260 جنيه/);
});

test('older orders without Arabic option names still read well', () => {
  assert.equal(optionKind({ name: 'Removable Ingredients', valueName: 'Without Onion' }), 'REMOVE');
  assert.equal(optionKind({ name: 'Extras', valueName: 'Cheese' }), 'EXTRA');
  assert.equal(optionKind({ name: 'Size', valueName: 'L' }), 'CHOICE');
  const m = buildStoreMessage('1', { ...seg, items: [{ productNameSnapshot: 'Crepe', quantity: 1, options: [{ name: 'Removable Ingredients', valueName: 'Without Onion' }] }] });
  assert.match(m, /• من غير: Onion/);
});

test('a weighed item shows its weight; a Hatly request from a known store shows the request', () => {
  const w = buildStoreMessage('1', { ...seg, payStoreMinor: null, items: [{ productNameSnapshot: 'Kofta', productNameArSnapshot: 'كفتة', quantity: 1, requestedWeightGrams: 1500 }] });
  assert.match(w, /1- 1.5 كيلو كفتة/);
  assert.doesNotMatch(w, /الحساب/);
  const req = { groupType: 'AD_HOC_SERVICE', vendorBranchId: 'b1', vendorName: 'Tarweqa', items: [{ productNameSnapshot: null, freeTextDescription: 'كريب فراخ كبير بدون مخلل', quantity: 1 }] };
  assert.equal(segmentHasStoreMessage(req), true);
  assert.match(buildStoreMessage('7', req), /1- طلب خاص: كريب فراخ كبير بدون مخلل/);
  assert.equal(segmentHasStoreMessage({ ...req, vendorBranchId: null }), false); // a plain Hatly / Wasally errand
  // A "Hatly request" typed inside a store's page: an item with no product in the store's own part.
  const custom = buildStoreMessage('8', { ...seg, payStoreMinor: null, items: [{ productId: null, productNameSnapshot: null, freeTextDescription: 'ساندوتش كبدة سبايسي', quantity: 1 }] });
  assert.match(custom, /1- طلب خاص: ساندوتش كبدة سبايسي/);
  assert.doesNotMatch(custom, /عدد القطع/);
  assert.equal(isSpecialItem({ productId: null, productNameSnapshot: null, quantity: 1 }), true);
});

test('special items and WhatsApp numbers', () => {
  assert.equal(isSpecialItem(seg.items[0]), true);
  assert.equal(isSpecialItem(seg.items[1]), false);
  assert.equal(isSpecialItem({ productNameSnapshot: 'x', quantity: 1, notes: '  ' }), false);
  assert.equal(whatsappNumber('010 1234 5678'), '201012345678');
  assert.equal(whatsappNumber('+201012345678'), '201012345678');
  assert.equal(whatsappNumber('00201012345678'), '201012345678');
  assert.match(whatsappLink('01012345678', 'سلام'), /^https:\/\/wa\.me\/201012345678\?text=%D8%B3/);
});

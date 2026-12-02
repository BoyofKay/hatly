/**
 * Owner decision 2026-12-02 — "everything customers see, or that is created or uploaded, must be editable in the admin panel".
 * The gaps the audit found, proven end to end: a product switches between piece and per kg (and leaves carts), an offer's discount
 * and targets are edited (with the same checks as a new offer), a customer's details are edited, and a store's subcategories are read.
 */
import { bootWorld, World } from './support/world';
import { Scenario, expectData } from './support/actors';

describe('E2E — admin can edit what used to be fixed', () => {
  let world: World;
  let s: Scenario;
  let admin: any;
  let vendor: any;
  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    const area = await s.serviceArea({ name: 'Edit Area', lat: 30.42, lng: 31.56 });
    await s.configureDeliveryPricing();
    vendor = await s.vendor({ serviceAreaId: area.id, lat: 30.42, lng: 31.56 });
    admin = await s.superAdmin();
  });
  afterAll(async () => {
    await world.close();
  });
  const call = (method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, body?: unknown) => world.api(method, path, { token: admin.accessToken, body });

  it('a product switches from piece to per kg: price must come with it, carts drop it, the customer menu shows the new unit', async () => {
    const product = await s.product(vendor, { name: 'Cheese', priceMinor: 5000, pricingUnit: 'PIECE', inventoryMode: 'OPEN' });
    const customer = await s.customer('Unit Change Customer');
    await s.addToCart(customer, product.id, 2);
    const refused = await call('patch', `/admin/products/${product.id}`, { pricingUnit: 'WEIGHT' });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('PRICE_REQUIRED_FOR_UNIT_CHANGE');

    const ok = expectData<any>(await call('patch', `/admin/products/${product.id}`, { pricingUnit: 'WEIGHT', priceMinor: 32000 }));
    expect(ok.pricingUnit).toBe('WEIGHT');
    expect(Number(ok.priceMinor)).toBe(32000);
    expect(Number((await world.ds.query(`SELECT count(*) AS n FROM cart_items WHERE product_id = $1`, [product.id]))[0].n)).toBe(0);
    const menu = expectData<any[]>(await world.api('get', `/vendor-branches/${vendor.branchId}/products`, {}));
    expect(menu.find((p) => p.id === product.id)?.pricingUnit).toBe('WEIGHT');

    // and back, for a counted product the stock must be given again in the new unit
    await call('patch', `/admin/products/${product.id}`, { inventoryMode: 'TRACKED', quantity: 5000 });
    const needsQty = await call('patch', `/admin/products/${product.id}`, { pricingUnit: 'PIECE', priceMinor: 6000 });
    expect(JSON.stringify(needsQty.body)).toContain('QUANTITY_REQUIRED_FOR_UNIT_CHANGE');
    const back = expectData<any>(await call('patch', `/admin/products/${product.id}`, { pricingUnit: 'PIECE', priceMinor: 6000, quantity: 12 }));
    expect([back.pricingUnit, back.quantity]).toEqual(['PIECE', 12]);
  });

  it('an offer’s discount, minimum, coupon and targets can be edited; a used offer keeps its kind', async () => {
    const product = await s.product(vendor, { name: 'Offer Item', priceMinor: 10000 });
    const now = Date.now();
    const offer = expectData<any>(await call('post', '/admin/offers', {
      vendorBranchId: vendor.branchId, name: 'Weekend 10%', mechanism: 'SUBTOTAL_DISCOUNT', discountType: 'PERCENTAGE', discountValue: 1000,
      minimumEligibleSubtotalMinor: 5000, startAt: new Date(now - 3600e3).toISOString(), endAt: new Date(now + 86400e3).toISOString(),
    }), 201);
    const edited = expectData<any>(await call('put', `/admin/offers/${offer.id}/rules`, { discountValue: 1500, minimumEligibleSubtotalMinor: 8000, couponCode: 'WEEKEND15', productIds: [product.id], nameAr: 'خصم الويكند' }));
    expect([edited.discountValue, Number(edited.minimumEligibleSubtotalMinor), edited.couponCode, edited.productIds, edited.nameAr]).toEqual([1500, 8000, 'WEEKEND15', [product.id], 'خصم الويكند']);
    // the same checks as a new offer
    expect((await call('put', `/admin/offers/${offer.id}/rules`, { endAt: new Date(now - 7200e3).toISOString() })).status).toBe(400);
    // once used (a real order took the discount), the kind of offer stays — clone for that — while the amount can still change
    const other = await s.product(vendor, { name: 'Used Offer Item', priceMinor: 10000 });
    const used = expectData<any>(await call('post', '/admin/offers', {
      vendorBranchId: vendor.branchId, name: 'Used 5%', mechanism: 'SUBTOTAL_DISCOUNT', discountType: 'PERCENTAGE', discountValue: 500,
      productIds: [other.id], startAt: new Date(now - 3600e3).toISOString(), endAt: new Date(now + 86400e3).toISOString(),
    }), 201);
    const buyer = await s.customer('Offer Buyer');
    await s.addToCart(buyer, other.id, 1);
    await s.checkout(buyer, { lat: 30.421, lng: 31.561 }, 'COD');
    expect(Number((await world.ds.query(`SELECT count(*) AS n FROM offer_consumptions WHERE offer_id = $1`, [used.id]))[0].n)).toBeGreaterThan(0);
    const locked = await call('put', `/admin/offers/${used.id}/rules`, { discountType: 'FIXED' });
    expect(JSON.stringify(locked.body)).toContain('OFFER_FIELD_LOCKED');
    expect(expectData<any>(await call('put', `/admin/offers/${used.id}/rules`, { discountValue: 700 })).discountValue).toBe(700);
    // the coupon customers hold stays fixed after use too
    const couponOffer = expectData<any>(await call('put', `/admin/offers/${offer.id}/rules`, { couponCode: 'WEEKEND20' }));
    expect(couponOffer.couponCode).toBe('WEEKEND20'); // unused: still free to change
    expect(JSON.stringify((await call('put', `/admin/offers/${used.id}/rules`, { couponCode: 'NEWCODE1' })).body)).toContain('OFFER_FIELD_LOCKED');

    // an unfinished order holds the product: piece / per kg cannot switch until it is delivered or cancelled
    const blocked = await call('patch', `/admin/products/${other.id}`, { pricingUnit: 'WEIGHT', priceMinor: 20000 });
    expect(JSON.stringify(blocked.body)).toContain('UNIT_CHANGE_OPEN_ORDERS');
  });

  it('a customer’s name, phone and email are edited by staff; a phone already used is refused', async () => {
    const c = await s.customer('Old Name');
    const other = await s.customer('Other');
    const newPhone = `+2010${String(Date.now()).slice(-8)}`;
    const ok = expectData<any>(await call('patch', `/admin/customers/${c.id}/profile`, { fullName: 'New Name', phone: newPhone, email: `c${Date.now()}@example.com` }));
    expect([ok.fullName, ok.phone]).toEqual(['New Name', newPhone]);
    const taken = await call('patch', `/admin/customers/${c.id}/profile`, { phone: other.phone });
    expect(JSON.stringify(taken.body)).toContain('PHONE_IN_USE');
  });

  it('a store’s subcategories can be read back for the admin page', async () => {
    const sector = await s.sector('Edit Sector');
    await s.assignSector(vendor, sector.id);
    const sub = expectData<any>(await call('post', '/admin/subcategories', { sectorId: sector.id, name: 'Burgers', nameAr: 'برجر' }), 201);
    await s.assignSubcategories(vendor, [sub.id]);
    const read = expectData<any>(await call('get', `/admin/vendor-branches/${vendor.branchId}/subcategories`));
    expect(read.subcategoryIds).toEqual([sub.id]);
  });
});

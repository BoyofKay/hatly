/**
 * PD-056 (owner 2026-12-23): one flash-sale offer for several products, each with its OWN price after discount or its own % off.
 * Products without their own price keep the offer's shared price. Shown to customers, charged at checkout, frozen on the order,
 * kept by edits and clones; invalid combinations are refused.
 */
import { bootWorld, World } from './support/world';
import { Actor, Scenario, VendorFixture, expectData, withQuoteToken } from './support/actors';

const HOUR = 3600_000;
const window = () => ({ startAt: new Date(Date.now() - HOUR).toISOString(), endAt: new Date(Date.now() + 24 * HOUR).toISOString() });

describe('E2E — one offer, a different sale price per product (PD-056)', () => {
  let world: World;
  let s: Scenario;
  let admin: Actor;
  let v: VendorFixture;
  let big: { id: string };   // 100 EGP — own price 75
  let mid: { id: string };   // 60 EGP — 20% off -> 48
  let small: { id: string }; // 25 EGP — the offer's shared price 20
  let offerId: string;
  const home = { lat: 30.425, lng: 31.565 };
  const addr = { line1: 'Offers St', latitude: home.lat, longitude: home.lng };
  const offers = (method: 'post' | 'put' | 'get', path: string, body?: Record<string, unknown>) =>
    world.api(method, `/admin/offers${path}`, { token: admin.accessToken, ...(body ? { body } : {}) });

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing({ per100mMinor: 100, minimumMinor: 3500 });
    const area = await s.serviceArea({ radiusMeters: 50000 });
    v = await s.vendor({ name: 'Offer Prices Store', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
    big = await s.product(v, { priceMinor: 10000, inventoryMode: 'OPEN' });
    mid = await s.product(v, { priceMinor: 6000, inventoryMode: 'OPEN' });
    small = await s.product(v, { priceMinor: 2500, inventoryMode: 'OPEN' });
    admin = await s.superAdmin();
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('refuses unclear prices', async () => {
    const base = { vendorBranchId: v.branchId, name: 'Bad', mechanism: 'FLASH_SALE', productIds: [big.id, small.id], ...window() };
    // a product with no own price and no shared price
    let res = await offers('post', '', { ...base, productPrices: [{ productId: big.id, specialPriceMinor: 7500 }] });
    expect(res.status).toBe(400);
    expect(res.body.error.details.code).toBe('MISSING_FLASH_SALE_FIELDS');
    // a price that is not below the product's price
    res = await offers('post', '', { ...base, specialPriceMinor: 2000, productPrices: [{ productId: big.id, specialPriceMinor: 10000 }] });
    expect(res.body.error.details.code).toBe('OFFER_PRICE_NOT_BELOW_PRODUCT_PRICE');
    // both a price and a %
    res = await offers('post', '', { ...base, specialPriceMinor: 2000, productPrices: [{ productId: big.id, specialPriceMinor: 7500, discountPercent: 10 }] });
    expect(res.body.error.details.code).toBe('OFFER_PRICE_ONE_OF');
    // a price for a product that is not in the offer
    res = await offers('post', '', { ...base, specialPriceMinor: 2000, productPrices: [{ productId: mid.id, discountPercent: 10 }] });
    expect(res.body.error.details.code).toBe('OFFER_PRICE_PRODUCT_NOT_IN_OFFER');
    // own prices on another kind of offer
    res = await offers('post', '', { ...base, mechanism: 'SUBTOTAL_DISCOUNT', discountType: 'PERCENTAGE', discountValue: 1000, productPrices: [{ productId: big.id, discountPercent: 10 }] });
    expect(res.body.error.details.code).toBe('UNEXPECTED_FLASH_SALE_FIELD');
    // a % above 99
    res = await offers('post', '', { ...base, specialPriceMinor: 2000, productPrices: [{ productId: big.id, discountPercent: 100 }] });
    expect(res.status).toBe(400);
  });

  it('every product priced: no shared price is needed', async () => {
    const res = await offers('post', '', {
      vendorBranchId: v.branchId, name: 'Own prices only', mechanism: 'FLASH_SALE', productIds: [big.id, mid.id], ...window(),
      productPrices: [{ productId: big.id, specialPriceMinor: 7500 }, { productId: mid.id, discountPercent: 20 }],
    });
    expect(res.status).toBe(201);
    // switched off again so the next offer can cover the same products
    expectData(await world.api('patch', `/admin/offers/${res.body.data.id}/deactivate`, { token: admin.accessToken }));
  });

  it('one offer: own price, own %, and the shared price — shown per product', async () => {
    const created = expectData<any>(await offers('post', '', {
      vendorBranchId: v.branchId, name: 'Weekend prices', mechanism: 'FLASH_SALE', specialPriceMinor: 2000,
      productIds: [big.id, mid.id, small.id], ...window(),
      productPrices: [{ productId: big.id, specialPriceMinor: 7500 }, { productId: mid.id, discountPercent: 20 }],
    }), 201);
    offerId = created.id;
    const view = expectData<any>(await offers('get', `/${offerId}`));
    expect(view.productPrices).toEqual(expect.arrayContaining([
      { productId: big.id, specialPriceMinor: 7500 },
      { productId: mid.id, discountPercent: 20 },
    ]));
    expect(view.productPrices).toHaveLength(2);

    const shown = async (id: string) => expectData<any>(await world.api('get', `/products/${id}`)).activeOffer?.specialPriceMinor;
    expect(await shown(big.id)).toBe(7500);
    expect(await shown(mid.id)).toBe(4800);
    expect(await shown(small.id)).toBe(2000);
    const list = expectData<any[]>(await world.api('get', `/vendor-branches/${v.branchId}/products`));
    expect(list.find((p) => p.id === mid.id).activeOffer.specialPriceMinor).toBe(4800);
  });

  it('checkout charges each product its own sale price and freezes it on the order', async () => {
    const c = await s.customer('Offer buyer');
    await s.addToCart(c, big.id, 1);
    await s.addToCart(c, mid.id, 2);
    await s.addToCart(c, small.id, 1);
    const body = { deliveryAddress: addr, paymentMethod: 'COD' };
    const q = expectData<any>(await world.api('post', '/checkout/quote', { token: c.accessToken, body }), 201);
    // (100 - 75) + 2 × (60 - 48) + (25 - 20) = 25 + 24 + 5 = 54 EGP
    expect(Number(q.summary.discountMinor)).toBe(5400);
    const order = expectData<any>(await world.api('post', '/orders', { token: c.accessToken, body: await withQuoteToken(world, c.accessToken, body) }), 201);
    const items: any[] = await world.ds.query(
      `SELECT i.product_id, i.offer_special_price_minor_snapshot::int AS price, i.offer_discount_amount_minor::int AS discount
         FROM order_items i JOIN order_vendor_segments g ON g.id = i.order_vendor_segment_id WHERE g.order_id = $1`, [order.id]);
    const byId = (id: string) => items.find((i) => i.product_id === id);
    expect(byId(big.id)).toMatchObject({ price: 7500, discount: 2500 });
    expect(byId(mid.id)).toMatchObject({ price: 4800, discount: 2400 });
    expect(byId(small.id)).toMatchObject({ price: 2000, discount: 500 });
    const snaps: any[] = await world.ds.query(`SELECT special_price_minor_snapshot::int AS p FROM offer_consumptions WHERE order_id = $1 ORDER BY p`, [order.id]);
    expect(snaps.map((r) => r.p)).toEqual([2000, 4800, 7500]);
  });

  it('an edit keeps the product prices unless they are sent, and a clone copies them', async () => {
    expectData(await offers('put', `/${offerId}/rules`, { name: 'Weekend prices (renamed)' }));
    let view = expectData<any>(await offers('get', `/${offerId}`));
    expect(view.productPrices).toHaveLength(2);
    expectData(await offers('put', `/${offerId}/rules`, { productPrices: [{ productId: big.id, specialPriceMinor: 7000 }] }));
    view = expectData<any>(await offers('get', `/${offerId}`));
    expect(view.productPrices).toEqual([{ productId: big.id, specialPriceMinor: 7000 }]);

    const clone = expectData<any>(await world.api('post', `/admin/offers/${offerId}/clone`, { token: admin.accessToken, body: {} }), 201);
    const rows: any[] = await world.ds.query(`SELECT product_id, special_price_minor::int AS p, discount_percent FROM offer_products WHERE offer_id = $1 AND special_price_minor IS NOT NULL`, [clone.id]);
    expect(rows).toEqual([{ product_id: big.id, p: 7000, discount_percent: null }]);
  });

  it('removing a product drops its own price; the shared price can be cleared once every product has its own', async () => {
    // big keeps 7000; taking `small` and `mid` out leaves only big — then the shared price is no longer needed
    expectData(await offers('put', `/${offerId}/rules`, { productIds: [big.id] }));
    let view = expectData<any>(await offers('get', `/${offerId}`));
    expect(view.productIds).toEqual([big.id]);
    expect(view.productPrices).toEqual([{ productId: big.id, specialPriceMinor: 7000 }]);
    expectData(await offers('put', `/${offerId}/rules`, { specialPriceMinor: null }));
    view = expectData<any>(await offers('get', `/${offerId}`));
    expect(view.specialPriceMinor).toBeNull();
    // adding a product without its own price while there is no shared price is refused
    const res = await offers('put', `/${offerId}/rules`, { productIds: [big.id, small.id] });
    expect(res.status).toBe(400);
    expect(res.body.error.details.code).toBe('MISSING_FLASH_SALE_FIELDS');
    expect(expectData<any>(await world.api('get', `/products/${big.id}`)).activeOffer?.specialPriceMinor).toBe(7000);
  });
});

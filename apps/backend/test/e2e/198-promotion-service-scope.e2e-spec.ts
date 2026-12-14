/**
 * PD-047 (owner 2026-12-14), over real HTTP: a delivery-fee code applies to Hatly / Wasaly requests only when its service box is ticked,
 * and a "services only" code never applies to a store order.
 */
import { bootWorld, World } from './support/world';
import { Scenario, Actor, expectData, withQuoteToken } from './support/actors';

describe('E2E — PD-047 where a deal applies: the Hatly and Wasaly services', () => {
  let world: World;
  let s: Scenario;
  let ops: Actor;
  let serviceAddress: Record<string, unknown>;
  const day = 86_400_000;
  const hatlyItem = { adHocPlaceName: 'Corner Pharmacy', adHocServiceType: 'BUY_FROM_PLACE', freeTextDescription: 'Panadol', quantity: 1 };
  const wasalyItem = { adHocPlaceName: "Mom's house", adHocServiceType: 'DELIVER_TO_PLACE', destinationLatitude: 30.45, destinationLongitude: 31.59, freeTextDescription: 'A key', quantity: 1 };
  const code = (c: string, extra: Record<string, unknown>) => ({
    name: c, nameAr: c, kind: 'CODE', code: c, target: 'DELIVERY_FEE', discountType: 'PERCENTAGE', discountValue: 100, scopeType: 'NONE',
    startsAt: new Date(Date.now() - day).toISOString(), endsAt: new Date(Date.now() + 30 * day).toISOString(), ...extra,
  });

  async function place(item: Record<string, unknown>, couponCode: string) {
    const c = await s.customer();
    expectData(await world.api('post', '/cart/adhoc-items', { token: c.accessToken, body: item }), 201);
    return world.api('post', '/orders', { token: c.accessToken, body: await withQuoteToken(world, c.accessToken, { deliveryAddress: serviceAddress, paymentMethod: 'COD', couponCode }) });
  }

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing();
    const area = await s.serviceArea({ radiusMeters: 50000 });
    ops = await s.superAdmin();
    serviceAddress = { line1: 'Customer Home', latitude: 30.42, longitude: 31.56, deliveryZoneId: (await s.deliveryZone({ serviceAreaId: area.id, feeMinor: 1500 })).id };
    await s.setConfig('AUTOMATIC_DISPATCH_ENABLED', false);
    await s.setConfig('HATLY_SERVICE_DEFAULT_PICKUP_LOCATION', { latitude: 30.41, longitude: 31.55, label: 'Hatly start' });
    expectData(await world.api('post', '/admin/promotions', { token: ops.accessToken, body: code('WASALYFREE', { appliesWasallyService: true, appliesHatlyService: false }) }), 201);
    expectData(await world.api('post', '/admin/promotions', { token: ops.accessToken, body: code('HATLYFREE', { appliesHatlyService: true, appliesWasallyService: false }) }), 201);
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  const fee = async (id: string) => Number((await world.ds.query('SELECT delivery_fee_minor FROM orders WHERE id = $1', [id]))[0].delivery_fee_minor);

  it('a Wasaly-only code makes a Wasaly request free to deliver, and is refused on a Hatly request', async () => {
    const ok = await place(wasalyItem, 'WASALYFREE');
    expect(ok.status).toBe(201);
    expect(await fee(ok.body.data.id)).toBe(0);
    const refused = await place(hatlyItem, 'WASALYFREE');
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('PROMO_NOT_IN_SCOPE');
  });

  it('a Hatly-only code makes a Hatly request free to deliver, and is refused on a Wasaly request', async () => {
    const ok = await place(hatlyItem, 'HATLYFREE');
    expect(ok.status).toBe(201);
    expect(await fee(ok.body.data.id)).toBe(0);
    expect((await place(wasalyItem, 'HATLYFREE')).status).toBe(400);
  });
});

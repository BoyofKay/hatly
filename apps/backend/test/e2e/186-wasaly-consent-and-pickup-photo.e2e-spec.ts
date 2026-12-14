/**
 * F-17 (owner 2026-12-10), over real HTTP against real PostgreSQL:
 *  - a Wasaly request is placed only with the customer's consent to the current conditions (every group ticked);
 *    the consent is stored with the server's own text, its fingerprint, time, customer name/phone and app/device details;
 *  - the consent record can never be changed or deleted;
 *  - the driver must take at least one photo of a Wasaly item before marking it picked up (both "picked up" paths);
 *  - Settings switches turn either rule off in an emergency;
 *  - the admin order page shows the consent summary and the pickup photos.
 */
import { bootWorld, World } from './support/world';
import { Scenario, Actor, DriverFixture, expectData, withQuoteToken, FULL_WASALY_CONSENT } from './support/actors';
import { boundary } from './support/external-boundary';
import { Permission } from '../../src/modules/permissions/permission.enum';
import { WASALY_CONSENT, WASALY_CONSENT_CODES, WASALY_CONSENT_SHA256 } from '../../src/modules/orders/wasaly/wasaly-consent';

describe('E2E — Wasaly consent and pickup photo (F-17)', () => {
  let world: World;
  let s: Scenario;
  let address: Record<string, unknown>;
  let dispatcher: Actor;
  let viewer: Actor;
  let driver: DriverFixture; // the driver of the latest assignedWasaly()
  let area: { id: string; lat: number; lng: number };
  const wasaly = { adHocPlaceName: "Mom's house", adHocServiceType: 'DELIVER_TO_PLACE', pickupLatitude: 30.35, pickupLongitude: 31.5, destinationLatitude: 30.36, destinationLongitude: 31.51, freeTextDescription: 'A key', quantity: 1 };

  const placeWasaly = async (consent: unknown | undefined, c?: Actor) => {
    const customer = c ?? (await s.customer('Wasaly Customer'));
    expectData(await world.api('post', '/cart/adhoc-items', { token: customer.accessToken, body: wasaly }), 201);
    const body = await withQuoteToken(world, customer.accessToken, { deliveryAddress: address, paymentMethod: 'COD', wasalyConsent: consent });
    if (consent === undefined) delete (body as Record<string, unknown>).wasalyConsent;
    return { c: customer, res: await world.api('post', '/orders', { token: customer.accessToken, body }) };
  };
  const consents = (orderId: string) => world.ds.query('SELECT * FROM wasaly_consents WHERE order_id = $1', [orderId]);

  /** A placed Wasaly order assigned to `driver`, with the driver's delivery and the Wasaly part. */
  const assignedWasaly = async () => {
    const { res } = await placeWasaly(FULL_WASALY_CONSENT);
    const order = expectData<any>(res, 201);
    driver = await s.driver({ lat: 30.35, lng: 31.5 }); // a free driver (a busy one is not eligible)
    expectData(await world.api('post', `/admin/orders/${order.id}/assign-driver`, { token: dispatcher.accessToken, body: { driverId: driver.driverId } }), 201);
    const delivery = expectData<any[]>(await world.api('get', '/driver/deliveries', { token: driver.accessToken })).find((d) => d.orderId === order.id);
    const segmentId = (await world.ds.query('SELECT id FROM order_vendor_segments WHERE order_id = $1', [order.id]))[0].id;
    return { order, delivery, segmentId };
  };
  const addPhoto = (deliveryId: string, segmentId: string, photoUrl: string, token = driver.accessToken) =>
    world.api('post', `/driver/deliveries/${deliveryId}/segments/${segmentId}/pickup-photos`, { token, body: { photoUrl } });
  const pickUp = (deliveryId: string) => world.api('patch', `/driver/deliveries/${deliveryId}/status`, { token: driver.accessToken, body: { status: 'PICKED_UP' } });

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing();
    area = await s.serviceArea({ radiusMeters: 50000 });
    address = { line1: 'Customer Home', latitude: 30.42, longitude: 31.56, deliveryZoneId: (await s.deliveryZone({ serviceAreaId: area.id, feeMinor: 1500 })).id };
    await s.setConfig('HATLY_SERVICE_DELIVERY_FEE_MULTIPLIER', 1.5);
    await s.setConfig('AUTOMATIC_DISPATCH_ENABLED', false);
    dispatcher = await s.admin([Permission.ASSIGN_REASSIGN_ORDERS, Permission.VIEW_ORDERS], 'Wasaly Dispatcher');
    viewer = await s.admin([Permission.VIEW_ORDERS], 'Wasaly Viewer');
  });
  beforeEach(() => boundary.reset());
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  describe('customer consent', () => {
    it('GET /orders/wasaly-consent returns the current conditions with every group and the fingerprint', async () => {
      const c = await s.customer();
      const data = expectData<any>(await world.api('get', '/orders/wasaly-consent', { token: c.accessToken }));
      expect(data.version).toBe(WASALY_CONSENT.version);
      expect(data.sha256).toBe(WASALY_CONSENT_SHA256);
      expect(data.groups.map((g: any) => g.code)).toEqual(WASALY_CONSENT_CODES);
      expect(data.groups.every((g: any) => g.titleEn && g.titleAr && g.textEn && g.textAr)).toBe(true);
    });

    it('without consent (an older app) the order is refused with a clear message and nothing is created', async () => {
      const { c, res } = await placeWasaly(undefined);
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toContain('WASALY_CONSENT_REQUIRED');
      expect(await world.ds.query('SELECT id FROM orders WHERE customer_id = $1', [c.id])).toEqual([]);
    });

    it('an outdated version or a missing group is refused', async () => {
      const outdated = await placeWasaly({ ...FULL_WASALY_CONSENT, version: 'wasaly-consent-v0' });
      expect(outdated.res.status).toBe(400);
      expect(JSON.stringify(outdated.res.body)).toContain('WASALY_CONSENT_OUTDATED');
      const incomplete = await placeWasaly({ ...FULL_WASALY_CONSENT, acceptedGroups: WASALY_CONSENT_CODES.slice(1) });
      expect(incomplete.res.status).toBe(400);
      expect(JSON.stringify(incomplete.res.body)).toContain('WASALY_CONSENT_INCOMPLETE');
    });

    it('with full consent the order is placed and the record keeps the server text, fingerprint, customer and device details', async () => {
      const { c, res } = await placeWasaly(FULL_WASALY_CONSENT);
      const order = expectData<any>(res, 201);
      const [row] = await consents(order.id);
      expect(row.customer_id).toBe(c.id);
      expect(row.consent_version).toBe(WASALY_CONSENT.version);
      expect(row.text_sha256).toBe(WASALY_CONSENT_SHA256);
      expect(row.text_snapshot.version).toBe(WASALY_CONSENT.version);
      expect([...row.accepted_group_codes].sort()).toEqual([...WASALY_CONSENT_CODES].sort());
      expect(row.customer_name_snapshot).toBe('Wasaly Customer');
      expect(row.customer_phone_snapshot).toBeTruthy();
      expect(row.app_version).toBe('1.8.0+45');
      expect(row.platform).toBe('android');
      expect(row.locale).toBe('ar');
      expect(row.accepted_at).toBeTruthy();
    });

    it('the consent record can never be changed or deleted', async () => {
      const { res } = await placeWasaly(FULL_WASALY_CONSENT);
      const order = expectData<any>(res, 201);
      await expect(world.ds.query("UPDATE wasaly_consents SET locale = 'en' WHERE order_id = $1", [order.id])).rejects.toThrow();
      await expect(world.ds.query('DELETE FROM wasaly_consents WHERE order_id = $1', [order.id])).rejects.toThrow();
      await expect(world.ds.query("UPDATE wasaly_consents SET customer_name_snapshot = 'Someone else' WHERE order_id = $1", [order.id])).rejects.toThrow();
      await expect(world.ds.query('UPDATE wasaly_consents SET customer_name_snapshot = NULL, accepted_at = now() WHERE order_id = $1', [order.id])).rejects.toThrow();
      expect(await consents(order.id)).toHaveLength(1);
      // the only change allowed: clearing the personal details (a privacy erase), the legal part untouched
      await world.ds.query('UPDATE wasaly_consents SET customer_name_snapshot = NULL, customer_phone_snapshot = NULL, ip_address = NULL, user_agent = NULL WHERE order_id = $1', [order.id]);
      const [row] = await consents(order.id);
      expect([row.customer_name_snapshot, row.customer_phone_snapshot, row.ip_address, row.user_agent]).toEqual([null, null, null, null]);
      expect(row.text_sha256).toBe(WASALY_CONSENT_SHA256);
    });

    it('a normal store order needs no consent and stores none', async () => {
      const v = await s.vendor({ name: 'Consent Free', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
      const p = await s.product(v, { priceMinor: 5000, inventoryMode: 'OPEN' });
      const c = await s.customer();
      await s.addToCart(c, p.id, 1);
      const body = await withQuoteToken(world, c.accessToken, { deliveryAddress: address, paymentMethod: 'COD', wasalyConsent: undefined });
      delete (body as Record<string, unknown>).wasalyConsent;
      const order = expectData<any>(await world.api('post', '/orders', { token: c.accessToken, body }), 201);
      expect(await consents(order.id)).toEqual([]);
    });

    it('the Settings switch turned off lets an older app place the order (no record without consent)', async () => {
      await s.setConfig('WASALY_CONSENT_REQUIRED', false);
      try {
        const { res } = await placeWasaly(undefined);
        const order = expectData<any>(res, 201);
        expect(await consents(order.id)).toEqual([]);
      } finally {
        await s.setConfig('WASALY_CONSENT_REQUIRED', true);
      }
    });
  });

  describe('driver pickup photo', () => {
    // PD-042: the photo is optional by default; these checks cover the switch turned ON.
    beforeAll(() => s.setConfig('WASALY_PICKUP_PHOTO_REQUIRED', true));
    afterAll(() => s.setConfig('WASALY_PICKUP_PHOTO_REQUIRED', false));

    it('"picked up" is refused until a photo is added; the driver sees the step; then pickup works', async () => {
      const { order, delivery, segmentId } = await assignedWasaly();
      const part = delivery.segments.find((x: any) => x.id === segmentId);
      expect(part.pickupPhotoRequired).toBe(true);
      expect(part.pickupPhotoUrls).toEqual([]);

      const refused = await pickUp(delivery.id);
      expect(refused.status).toBe(409);
      expect(JSON.stringify(refused.body)).toContain('PICKUP_PHOTO_REQUIRED');

      const url = await s.uploadFakePhoto(driver.accessToken);
      expect(expectData<any>(await addPhoto(delivery.id, segmentId, url), 201).photoCount).toBe(1);
      expect(expectData<any>(await addPhoto(delivery.id, segmentId, url), 201).photoCount).toBe(1); // a retry stores nothing twice
      const again = expectData<any[]>(await world.api('get', '/driver/deliveries', { token: driver.accessToken })).find((d) => d.orderId === order.id);
      expect(again.segments.find((x: any) => x.id === segmentId).pickupPhotoUrls).toEqual([url]);

      expectData(await pickUp(delivery.id));
      // after pickup no more photos
      const late = await addPhoto(delivery.id, segmentId, await s.uploadFakePhoto(driver.accessToken));
      expect(late.status).toBe(409);

      const detail = expectData<any>(await world.api('get', `/admin/orders/${order.id}`, { token: viewer.accessToken }));
      expect(detail.pickupPhotos[segmentId]).toEqual([url]);
      expect(detail.wasalyConsent.version).toBe(WASALY_CONSENT.version);
      expect(detail.wasalyConsent.acceptedGroups).toHaveLength(WASALY_CONSENT_CODES.length);
      expect(detail.wasalyConsent).not.toHaveProperty('ipAddress');
    });

    it('the per-store "picked up" is refused the same way until a photo is added', async () => {
      const { delivery, segmentId } = await assignedWasaly();
      const path = `/driver/deliveries/${delivery.id}/segments/${segmentId}/picked-up`;
      const refused = await world.api('post', path, { token: driver.accessToken });
      expect(refused.status).toBe(409);
      expect(JSON.stringify(refused.body)).toContain('PICKUP_PHOTO_REQUIRED');
      expectData(await addPhoto(delivery.id, segmentId, await s.uploadFakePhoto(driver.accessToken)), 201);
      expect((await world.api('post', path, { token: driver.accessToken })).status).toBeLessThan(300);
    });

    it('a photo must be the driver\'s own upload; another driver cannot add to this delivery; at most 5 photos', async () => {
      const { delivery, segmentId } = await assignedWasaly();
      const stranger = await s.customer();
      const foreign = await s.uploadFakePhoto(stranger.accessToken);
      expect((await addPhoto(delivery.id, segmentId, foreign)).status).toBe(400);
      expect((await addPhoto(delivery.id, segmentId, '')).status).toBe(400);

      const other = await s.driver({ lat: 30.35, lng: 31.5 });
      const own = await s.uploadFakePhoto(other.accessToken);
      expect((await addPhoto(delivery.id, segmentId, own, other.accessToken)).status).toBeGreaterThanOrEqual(400);

      for (let i = 0; i < 5; i += 1) expectData(await addPhoto(delivery.id, segmentId, await s.uploadFakePhoto(driver.accessToken)), 201);
      const sixth = await addPhoto(delivery.id, segmentId, await s.uploadFakePhoto(driver.accessToken));
      expect(sixth.status).toBe(409);
      expect(JSON.stringify(sixth.body)).toContain('TOO_MANY_PICKUP_PHOTOS');
    });

    it('an old photo (taken before the order) or one already used on another item is refused; no photos once the order is finished', async () => {
      const first = await assignedWasaly();
      const firstDriver = driver;
      const used = await s.uploadFakePhoto(firstDriver.accessToken);
      expectData(await addPhoto(first.delivery.id, first.segmentId, used, firstDriver.accessToken), 201);
      const old = await s.uploadFakePhoto(firstDriver.accessToken);
      // a photo uploaded before the order existed
      await world.ds.query("UPDATE uploads SET created_at = now() - interval '1 hour' WHERE url = $1", [old]);
      const before = await addPhoto(first.delivery.id, first.segmentId, old, firstDriver.accessToken);
      expect(before.status).toBe(400);
      expect(JSON.stringify(before.body)).toContain('PICKUP_PHOTO_NOT_NEW');

      const second = await assignedWasaly();
      // the same photo, even if it were this driver's own upload, cannot serve a second item
      await world.ds.query('UPDATE uploads SET uploaded_by_user_id = $1 WHERE url = $2', [driver.id, used]);
      const reused = await addPhoto(second.delivery.id, second.segmentId, used);
      expect(reused.status).toBe(400);
      expect(JSON.stringify(reused.body)).toContain('PICKUP_PHOTO_NOT_NEW');
      expectData(await addPhoto(second.delivery.id, second.segmentId, await s.uploadFakePhoto(driver.accessToken)), 201);

      await world.ds.query("UPDATE orders SET status = 'CANCELLED' WHERE id = $1", [first.order.id]);
      const finished = await addPhoto(first.delivery.id, first.segmentId, await s.uploadFakePhoto(firstDriver.accessToken), firstDriver.accessToken);
      expect(finished.status).toBe(409);
      expect(JSON.stringify(finished.body)).toContain('ORDER_FINISHED');
    });

    it('the Settings switch turned off lets an older driver app mark pickup without a photo', async () => {
      const { delivery } = await assignedWasaly();
      await s.setConfig('WASALY_PICKUP_PHOTO_REQUIRED', false);
      try {
        expectData(await pickUp(delivery.id));
      } finally {
        await s.setConfig('WASALY_PICKUP_PHOTO_REQUIRED', true);
      }
    });

    it('PD-042: with the setting never saved, the photo is optional and the driver app is told so', async () => {
      await world.ds.query("DELETE FROM business_config WHERE key = 'WASALY_PICKUP_PHOTO_REQUIRED'");
      try {
        const { delivery, segmentId } = await assignedWasaly();
        const part = delivery.segments.find((x: any) => x.id === segmentId);
        expect(part.pickupPhotoRequired).toBe(false);
        expectData(await pickUp(delivery.id));
      } finally {
        await s.setConfig('WASALY_PICKUP_PHOTO_REQUIRED', true);
      }
    });
  });

  describe('PD-044 (owner 2026-12-14): a Wasaly order placed with a neighbourhood and no map pin is assigned automatically', () => {
    it('starts from the neighbourhood (else its service area) centre, so an online driver gets it; the price is unchanged', async () => {
      await s.setConfig('AUTOMATIC_DISPATCH_ENABLED', true);
      // every earlier driver of this suite goes offline, so only the new one can be chosen
      await world.ds.query('UPDATE drivers SET is_online = false');
      const near = await s.driver({ lat: area.lat, lng: area.lng });
      const customer = await s.customer('Wasaly Zone Customer');
      const zoneOnly = { line1: 'Customer Home', deliveryZoneId: address.deliveryZoneId };
      expectData(await world.api('post', '/cart/adhoc-items', { token: customer.accessToken, body: wasaly }), 201);
      const body = await withQuoteToken(world, customer.accessToken, { deliveryAddress: zoneOnly, paymentMethod: 'COD', wasalyConsent: FULL_WASALY_CONSENT });
      const order = expectData<any>(await world.api('post', '/orders', { token: customer.accessToken, body }), 201);
      const [row] = await world.ds.query('SELECT status, delivery_address_snapshot FROM orders WHERE id = $1', [order.id]);
      expect(row.delivery_address_snapshot.latitude ?? null).toBeNull(); // really no pin
      const [delivery] = await world.ds.query('SELECT driver_id FROM deliveries WHERE order_id = $1 AND deleted_at IS NULL', [order.id]);
      expect(delivery?.driver_id).toBe(near.driverId);
      expect(await world.ds.query(`SELECT 1 FROM dispatch_alerts WHERE order_id = $1 AND resolved_at IS NULL`, [order.id])).toHaveLength(0);
      await s.setConfig('AUTOMATIC_DISPATCH_ENABLED', false);
    });
  });
});

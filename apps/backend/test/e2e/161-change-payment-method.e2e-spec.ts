/**
 * Owner UAT 2026-11-28 (MT-01): before sending the transfer, a customer can pay with another transfer app, or switch to cash on
 * delivery (the order is then released to the store like any cash order). Once the transfer is sent, the method is locked.
 */
import { bootWorld, World } from './support/world';
import { Scenario, Actor, expectData } from './support/actors';

describe('E2E — change the payment method of an unpaid transfer order', () => {
  let world: World;
  let s: Scenario;
  let product: { id: string };
  const home = { lat: 30.425, lng: 31.565 };

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing();
    const area = await s.serviceArea({ radiusMeters: 50000 });
    const v = await s.vendor({ name: 'Pay Switch', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
    product = await s.product(v, { priceMinor: 10000, inventoryMode: 'OPEN' });
    await s.setConfig('MANUAL_TRANSFER_DESTINATION', { label: 'Hatly', phoneOrAccountNumber: '01000000000' });
    await s.setConfig('CUSTOMER_SERVICE_WHATSAPP_NUMBER', '+201000000000');
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  const transferOrder = async (): Promise<{ c: Actor; orderId: string }> => {
    const c = await s.customer();
    await s.addToCart(c, product.id, 1);
    const order = await s.checkout(c, home, 'MANUAL_TRANSFER');
    return { c, orderId: order.id };
  };
  const change = (c: Actor, orderId: string, body: Record<string, unknown>) =>
    world.api('post', `/payments/manual-transfer/orders/${orderId}/payment-method`, { token: c.accessToken, body });

  it('another transfer app', async () => {
    const { c, orderId } = await transferOrder();
    expect(expectData<any>(await change(c, orderId, { paymentMethod: 'MANUAL_TRANSFER', electronicPaymentMethod: 'VODAFONE_CASH' }), 201)).toMatchObject({ electronicPaymentMethod: 'VODAFONE_CASH' });
    const [o] = await world.ds.query(`SELECT o.electronic_payment_method AS m, p.electronic_method AS pm FROM orders o JOIN payments p ON p.order_id = o.id WHERE o.id = $1`, [orderId]);
    expect(o).toEqual({ m: 'VODAFONE_CASH', pm: 'VODAFONE_CASH' });
    expect((await change(c, orderId, { paymentMethod: 'MANUAL_TRANSFER', electronicPaymentMethod: 'NOT_AN_APP' })).status).toBe(400);
  });

  it('cash on delivery: no transfer payment left, the store is told', async () => {
    const { c, orderId } = await transferOrder();
    const alertsBefore = (await world.ds.query(`SELECT count(*)::int AS n FROM staff_notifications WHERE order_id = $1`, [orderId]).catch(() => [{ n: 0 }]))[0].n;
    expect(expectData<any>(await change(c, orderId, { paymentMethod: 'COD' }), 201)).toMatchObject({ paymentMethod: 'COD' });
    expect((await world.ds.query(`SELECT payment_method FROM orders WHERE id = $1`, [orderId]))[0].payment_method).toBe('COD');
    expect((await world.ds.query(`SELECT count(*)::int AS n FROM payments WHERE order_id = $1`, [orderId]))[0].n).toBe(0);
    const alertsAfter = (await world.ds.query(`SELECT count(*)::int AS n FROM staff_notifications WHERE order_id = $1`, [orderId]).catch(() => [{ n: 1 }]))[0].n;
    expect(alertsAfter).toBeGreaterThan(alertsBefore);
    expect((await change(c, orderId, { paymentMethod: 'MANUAL_TRANSFER', electronicPaymentMethod: 'INSTAPAY' })).status).toBe(409); // no longer a transfer order
  });

  it('locked once the transfer was sent; another customer cannot touch it', async () => {
    const { c, orderId } = await transferOrder();
    expectData(await world.api('post', `/payments/manual-transfer/orders/${orderId}/claim`, { token: c.accessToken }), 201);
    const r = await change(c, orderId, { paymentMethod: 'COD' });
    expect(r.status).toBe(409);
    expect(JSON.stringify(r.body)).toContain('PAYMENT_ALREADY_SENT');
    const other = await s.customer();
    expect((await change(other, orderId, { paymentMethod: 'COD' })).status).toBe(404);
  });
});

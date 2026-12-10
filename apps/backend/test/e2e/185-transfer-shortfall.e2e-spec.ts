/**
 * F-06 / F-14 (owner 2026-12-10): rejecting a Manual Transfer says why (nothing arrived / a smaller amount arrived, with the amount),
 * the customer chooses — send the rest, pay the rest in cash, or cancel (the received money is refunded) — Operations may also convert to
 * cash or cancel, the review window cancels an unanswered order with the same refund, and nobody (store or Operations) can accept the
 * order before the payment is settled.
 */
import { bootWorld, World } from './support/world';
import { Scenario, Actor, VendorFixture, expectData } from './support/actors';
import { Permission } from '../../src/modules/permissions/permission.enum';
import { ManualTransferExpiryService } from '../../src/modules/admin-platform/orders/manual-transfer-expiry.service';

describe('E2E — short or missing Manual Transfer (F-06) and acceptance gate (F-14)', () => {
  let world: World;
  let s: Scenario;
  let superAdmin: Actor;
  let reviewer: Actor;
  let v1: VendorFixture;
  let product: { id: string };
  const home = { lat: 30.425, lng: 31.565 };
  const q = (sql: string, params: unknown[] = []) => world.ds.query(sql, params);
  const num = (v: unknown) => Number(v);
  const orderRow = async (id: string) => (await q('SELECT * FROM orders WHERE id = $1', [id]))[0];
  const paymentOf = async (orderId: string) => (await q('SELECT * FROM payments WHERE order_id = $1', [orderId]))[0];
  const refunds = async (orderId: string) =>
    (await q("SELECT amount_minor FROM financial_events WHERE order_id = $1 AND type = 'MANUAL_TRANSFER_REFUND_RECORDED'", [orderId])).map((r: any) => num(r.amount_minor));
  const claim = (c: Actor, orderId: string) => world.api('post', `/payments/manual-transfer/orders/${orderId}/claim`, { token: c.accessToken, body: {} });
  const approve = (paymentId: string) => world.api('post', `/admin/manual-transfer-payments/${paymentId}/approve`, { token: reviewer.accessToken });
  const reject = (paymentId: string, body: Record<string, unknown>) => world.api('post', `/admin/manual-transfer-payments/${paymentId}/reject`, { token: reviewer.accessToken, body });
  const sendRest = (c: Actor, orderId: string) => world.api('post', `/payments/manual-transfer/orders/${orderId}/send-rest`, { token: c.accessToken, body: {} });
  const restAsCash = (c: Actor, orderId: string) => world.api('post', `/payments/manual-transfer/orders/${orderId}/rest-as-cash`, { token: c.accessToken, body: {} });
  const opsRestAsCash = (orderId: string) => world.api('post', `/admin/manual-transfer-payments/orders/${orderId}/rest-as-cash`, { token: reviewer.accessToken, body: {} });
  const segmentOf = async (orderId: string): Promise<string> => (await q('SELECT id FROM order_vendor_segments WHERE order_id = $1', [orderId]))[0].id;
  const opsAccept = async (orderId: string) => world.api('patch', `/admin/orders/segments/${await segmentOf(orderId)}/status`, { token: superAdmin.accessToken, body: { status: 'CONFIRMED' } });
  const sweep = () => world.app.get(ManualTransferExpiryService).cancelExpired();

  /** A Manual Transfer order the customer says was sent, now under review. */
  const underReview = async () => {
    const c = await s.customer();
    await s.addToCart(c, product.id, 1);
    const order = await s.checkout(c, home, 'MANUAL_TRANSFER');
    expectData(await claim(c, order.id), 201);
    const payment = await paymentOf(order.id);
    expect(payment.status).toBe('UNDER_REVIEW');
    return { c, order, payment, due: num((await orderRow(order.id)).amount_due_minor) };
  };

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    await s.configureDeliveryPricing();
    const area = await s.serviceArea({ radiusMeters: 50000 });
    superAdmin = await s.superAdmin();
    reviewer = await s.admin([Permission.VERIFY_MANUAL_PAYMENTS]);
    v1 = await s.vendor({ name: 'Shortfall Vendor', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
    product = await s.product(v1, { priceMinor: 10000, inventoryMode: 'OPEN' });
    await s.setConfig('MANUAL_TRANSFER_DESTINATION', { label: 'Hatly', phoneOrAccountNumber: '01000000000' });
    await s.setConfig('CUSTOMER_SERVICE_WHATSAPP_NUMBER', '+201000000000');
  });
  beforeEach(async () => {
    await q("DELETE FROM business_config WHERE key = 'MANUAL_TRANSFER_VERIFICATION_WINDOW_MINUTES'");
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('a wrong amount must be entered and be less than expected; the customer is told; nobody can accept the order meanwhile (F-14)', async () => {
    const { order, payment, due } = await underReview();
    expect((await opsAccept(order.id)).status).toBe(409); // under review: not accepted for the store
    expect((await reject(payment.id, { code: 'WRONG_AMOUNT' })).status).toBe(400);
    const tooMuch = await reject(payment.id, { code: 'WRONG_AMOUNT', receivedMinor: due });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.details?.code ?? tooMuch.body.error?.details?.code ?? JSON.stringify(tooMuch.body)).toContain('RECEIVED_NOT_LESS_THAN_EXPECTED');
    expectData(await reject(payment.id, { code: 'WRONG_AMOUNT', receivedMinor: 4000, reason: 'only 40 arrived' }), 201);
    const p = await paymentOf(order.id);
    expect(p).toMatchObject({ status: 'AWAITING_CUSTOMER', rejection_code: 'WRONG_AMOUNT', rejection_reason: 'only 40 arrived' });
    expect(num(p.received_minor)).toBe(4000);
    expect(await q("SELECT 1 FROM customer_notifications WHERE order_id = $1 AND type = 'ORDER_TRANSFER_ACTION_NEEDED'", [order.id])).toHaveLength(1);
    expect((await opsAccept(order.id)).status).toBe(409); // still not settled
    expect((await approve(payment.id)).status).toBe(409); // nothing to approve until the customer acts
  });

  it('send the rest: the payment asks only for what is missing; once approved the order can be accepted', async () => {
    const { c, order, payment, due } = await underReview();
    expectData(await reject(payment.id, { code: 'WRONG_AMOUNT', receivedMinor: 3000 }), 201);
    const detail = expectData<any>(await world.api('get', `/orders/${order.id}`, { token: c.accessToken }));
    expect(detail.payment).toMatchObject({ status: 'AWAITING_CUSTOMER', rejectionCode: 'WRONG_AMOUNT', receivedMinor: 3000, amountToSendMinor: due - 3000 });
    const sent = expectData<any>(await sendRest(c, order.id), 201);
    expect(sent).toMatchObject({ amountToSendMinor: due - 3000, status: 'PENDING' });
    expect((await sendRest(c, order.id)).status).toBe(409); // once
    expectData(await claim(c, order.id), 201);
    expect((await paymentOf(order.id)).status).toBe('UNDER_REVIEW');
    expectData(await approve(payment.id), 201);
    const p = await paymentOf(order.id);
    expect(p.status).toBe('PAID');
    expect(num(p.amount_minor)).toBe(due);
    expect((await opsAccept(order.id)).status).toBeLessThan(300);
  });

  it('rest in cash (customer): the received money stays as a PAID transfer, cash due is the rest, the store can accept; a later cancellation refunds the transfer', async () => {
    const { c, order, payment, due } = await underReview();
    expectData(await reject(payment.id, { code: 'WRONG_AMOUNT', receivedMinor: 4000 }), 201);
    const r = expectData<any>(await restAsCash(c, order.id), 201);
    expect(r).toMatchObject({ paymentMethod: 'COD', receivedMinor: 4000, amountDueMinor: due - 4000 });
    const row = await orderRow(order.id);
    expect(row.payment_method).toBe('COD');
    expect(num(row.amount_due_minor)).toBe(due - 4000);
    const p = await paymentOf(order.id);
    expect(p.status).toBe('PAID');
    expect(num(p.amount_minor)).toBe(4000);
    const detail = expectData<any>(await world.api('get', `/orders/${order.id}`, { token: c.accessToken }));
    expect(detail.payment).toMatchObject({ method: 'COD', transferPaidMinor: 4000, amountDueMinor: due - 4000 });
    expect((await restAsCash(c, order.id)).status).toBe(409);
    expect((await opsAccept(order.id)).status).toBeLessThan(300);
    expectData(await world.api('post', `/orders/${order.id}/cancel`, { token: c.accessToken, body: {} }), 201);
    expect(await refunds(order.id)).toEqual([4000]);
  });

  it('nothing arrived → Operations convert to cash: the rejection stands, the whole amount is cash on delivery', async () => {
    const { order, payment, due } = await underReview();
    expectData(await reject(payment.id, { code: 'NO_TRANSFER' }), 201);
    expect(num((await paymentOf(order.id)).received_minor)).toBe(0);
    expectData(await opsRestAsCash(order.id), 201);
    const row = await orderRow(order.id);
    expect(row.payment_method).toBe('COD');
    expect(num(row.amount_due_minor)).toBe(due);
    expect((await paymentOf(order.id)).status).toBe('REJECTED');
  });

  it('cancel (customer) after a wrong amount: exactly the received money goes to Refund Requests', async () => {
    const { c, order, payment } = await underReview();
    expectData(await reject(payment.id, { code: 'WRONG_AMOUNT', receivedMinor: 2500 }), 201);
    expectData(await world.api('post', `/orders/${order.id}/cancel`, { token: c.accessToken, body: {} }), 201);
    expect((await orderRow(order.id)).status).toBe('CANCELLED');
    const p = await paymentOf(order.id);
    expect(p.status).toBe('PAID');
    expect(num(p.amount_minor)).toBe(2500);
    expect(await refunds(order.id)).toEqual([2500]);
    const listed = expectData<any[]>(await world.api('get', '/admin/manual-transfer-payments/refunds?sent=false', { token: reviewer.accessToken }));
    expect(listed.filter((x) => x.orderId === order.id).map((x) => x.amountMinor)).toEqual([2500]);
  });

  it('no transfer, cancelled by Operations: nothing is refunded', async () => {
    const { order, payment } = await underReview();
    expectData(await reject(payment.id, { code: 'NO_TRANSFER' }), 201);
    expect((await world.api('post', `/admin/orders/${order.id}/cancel`, { token: superAdmin.accessToken, body: { reasonCode: 'OTHER', reasonText: 'no transfer' } })).status).toBeLessThan(300);
    expect((await paymentOf(order.id)).status).toBe('REJECTED');
    expect(await refunds(order.id)).toEqual([]);
  });

  it('no answer within the review window (counted from the rejection) cancels the order and refunds the received money', async () => {
    expectData(await world.api('put', '/admin/business-config/MANUAL_TRANSFER_VERIFICATION_WINDOW_MINUTES', { token: superAdmin.accessToken, body: { value: 60 } }));
    const { order, payment } = await underReview();
    expectData(await reject(payment.id, { code: 'WRONG_AMOUNT', receivedMinor: 1500 }), 201);
    await q(`UPDATE orders SET created_at = now() - interval '3 hours' WHERE id = $1`, [order.id]);
    expect((await sweep()).cancelled).not.toContain(order.id); // the window started at the rejection, not at the order
    await q(`UPDATE payments SET window_started_at = now() - interval '61 minutes' WHERE id = $1`, [payment.id]);
    expect((await sweep()).cancelled).toContain(order.id);
    expect((await orderRow(order.id)).status).toBe('CANCELLED');
    expect(await refunds(order.id)).toEqual([1500]);
  });

  it('"send the rest" then switching to cash before sending keeps the received money', async () => {
    const { c, order, payment, due } = await underReview();
    expectData(await reject(payment.id, { code: 'WRONG_AMOUNT', receivedMinor: 5000 }), 201);
    expectData(await sendRest(c, order.id), 201);
    const r = expectData<any>(await world.api('post', `/payments/manual-transfer/orders/${order.id}/payment-method`, { token: c.accessToken, body: { paymentMethod: 'COD' } }), 201);
    expect(r.paymentMethod).toBe('COD');
    expect(num((await orderRow(order.id)).amount_due_minor)).toBe(due - 5000);
    const p = await paymentOf(order.id);
    expect(p.status).toBe('PAID');
    expect(num(p.amount_minor)).toBe(5000);
  });

  it('an older client rejecting without a reason code still records the terminal rejection', async () => {
    const { order, payment } = await underReview();
    expectData(await reject(payment.id, { reason: 'no money received' }), 201);
    expect((await paymentOf(order.id)).status).toBe('REJECTED');
    expect((await opsAccept(order.id)).status).toBe(409);
  });

  const cancelByCustomer = async (c: Actor, orderId: string) => expectData(await world.api('post', `/orders/${orderId}/cancel`, { token: c.accessToken, body: {} }), 201);
  const recordRefund = (paymentId: string, amountMinor: number) =>
    world.api('post', `/admin/manual-transfer-payments/${paymentId}/refund`, { token: reviewer.accessToken, body: { amountMinor, reason: 'overpaid excess' } });

  it('a transfer reviewed AFTER the customer cancelled: a wrong amount refunds exactly what arrived, nobody is asked to act; nothing arrived refunds nothing', async () => {
    const a = await underReview();
    await cancelByCustomer(a.c, a.order.id);
    expectData(await reject(a.payment.id, { code: 'WRONG_AMOUNT', receivedMinor: 2000 }), 201);
    const pa = await paymentOf(a.order.id);
    expect(pa.status).toBe('PAID');
    expect(num(pa.amount_minor)).toBe(2000);
    expect(pa.pending_refund_status).not.toBe('PENDING');
    expect(await refunds(a.order.id)).toEqual([2000]);
    expect(await q("SELECT 1 FROM customer_notifications WHERE order_id = $1 AND type = 'ORDER_TRANSFER_ACTION_NEEDED'", [a.order.id])).toHaveLength(0);

    const b = await underReview();
    await cancelByCustomer(b.c, b.order.id);
    expectData(await reject(b.payment.id, { code: 'NO_TRANSFER' }), 201);
    expect((await paymentOf(b.order.id)).status).toBe('REJECTED');
    expect(await refunds(b.order.id)).toEqual([]);
  });

  it('cancelled while "the rest" is under review: the confirmed part is refunded now; approving the rest later refunds the rest (PD-004)', async () => {
    const { c, order, payment, due } = await underReview();
    expectData(await reject(payment.id, { code: 'WRONG_AMOUNT', receivedMinor: 3000 }), 201);
    expectData(await sendRest(c, order.id), 201);
    expectData(await claim(c, order.id), 201);
    await cancelByCustomer(c, order.id);
    const p = await paymentOf(order.id);
    expect(p.status).toBe('UNDER_REVIEW'); // still reviewed — never dropped
    expect(p.pending_refund_status).toBe('PENDING');
    expect(num(p.pending_refund_minor)).toBe(due - 3000);
    expect(await refunds(order.id)).toEqual([3000]);
    expectData(await approve(payment.id), 201);
    expect((await refunds(order.id)).sort((x: number, y: number) => x - y)).toEqual([3000, due - 3000].sort((x: number, y: number) => x - y));
  });

  it('cancelled while "the rest" is under review, and the rest never arrived (even rejected by an older client without a reason): only the confirmed part is refunded', async () => {
    const { c, order, payment } = await underReview();
    expectData(await reject(payment.id, { code: 'WRONG_AMOUNT', receivedMinor: 3500 }), 201);
    expectData(await sendRest(c, order.id), 201);
    expectData(await claim(c, order.id), 201);
    await cancelByCustomer(c, order.id);
    expectData(await reject(payment.id, { reason: 'the rest did not arrive' }), 201); // no code: treated as "nothing more arrived"
    const p = await paymentOf(order.id);
    expect(p.status).toBe('PAID');
    expect(num(p.amount_minor)).toBe(3500);
    expect(await refunds(order.id)).toEqual([3500]);
  });

  it('an older client rejecting "the rest" of an open order without a reason never makes the confirmed money disappear', async () => {
    const { c, order, payment } = await underReview();
    expectData(await reject(payment.id, { code: 'WRONG_AMOUNT', receivedMinor: 2200 }), 201);
    expectData(await sendRest(c, order.id), 201);
    expectData(await claim(c, order.id), 201);
    expectData(await reject(payment.id, { reason: 'nothing more' }), 201);
    const p = await paymentOf(order.id);
    expect(p.status).toBe('AWAITING_CUSTOMER');
    expect(num(p.received_minor)).toBe(2200);
  });

  it('more than the total arrived (manual): approve, refund the excess; a later cancellation still refunds the rest of the transfer', async () => {
    const { c, order, payment, due } = await underReview();
    expectData(await approve(payment.id), 201);
    expectData(await recordRefund(payment.id, 500), 201);
    await cancelByCustomer(c, order.id);
    expect((await refunds(order.id)).sort((x: number, y: number) => x - y)).toEqual([500, due - 500].sort((x: number, y: number) => x - y));
  });

  it('F-42: a second manual refund of the same transfer is really recorded (not silently skipped); a retry of the same form records once; an older page is told', async () => {
    const { payment } = await underReview();
    expectData(await approve(payment.id), 201);
    const refundWith = (amountMinor: number, requestId?: string) =>
      world.api('post', `/admin/manual-transfer-payments/${payment.id}/refund`, { token: reviewer.accessToken, body: { amountMinor, reason: 'goodwill', ...(requestId ? { requestId } : {}) } });
    const recorded = async () => (await q("SELECT amount_minor FROM financial_events WHERE payment_id = $1 AND type = 'MANUAL_TRANSFER_REFUND_RECORDED' ORDER BY created_at", [payment.id])).map((r: any) => num(r.amount_minor));

    expectData(await refundWith(500, '11111111-1111-4111-8111-111111111111'), 201);
    expectData(await refundWith(500, '11111111-1111-4111-8111-111111111111'), 201); // the first form sent twice
    expect(await recorded()).toEqual([500]);
    expectData(await refundWith(300, '22222222-2222-4222-8222-222222222222'), 201);
    expect(await recorded()).toEqual([500, 300]);
    // The same form sent again (double click, retry): nothing new.
    expectData(await refundWith(300, '22222222-2222-4222-8222-222222222222'), 201);
    expect(await recorded()).toEqual([500, 300]);
    // An older page without an id: its first refund is recorded as before; a second one is told a refund already exists, instead of
    // "recorded" with nothing saved.
    expectData(await refundWith(200), 201);
    expect(await recorded()).toEqual([500, 300, 200]);
    const old = await refundWith(100);
    expect(old.status).toBe(409);
    expect(JSON.stringify(old.body)).toContain('REFUND_ALREADY_RECORDED');
    // Still never more than was paid (F-15).
    expect((await refundWith(num(payment.amount_minor), '33333333-3333-4333-8333-333333333333')).status).toBe(400);
    expect((await refundWith(100, 'not-a-uuid')).status).toBe(400);
    expect(await recorded()).toEqual([500, 300, 200]);
  });

  it('another customer cannot act on the order', async () => {
    const { order, payment } = await underReview();
    expectData(await reject(payment.id, { code: 'NO_TRANSFER' }), 201);
    const other = await s.customer();
    expect((await sendRest(other, order.id)).status).toBe(404);
    expect((await restAsCash(other, order.id)).status).toBe(404);
  });
});

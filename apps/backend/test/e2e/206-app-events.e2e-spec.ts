/**
 * Customer app journey events (owner 2026-12-23, analytics phase 2 on Hatly's own server): guests and signed-in customers send
 * batches; only allowlisted names and details are kept (no free text); Insights shows the journey funnel and where visits end.
 */
import { randomUUID } from 'crypto';
import { bootWorld, World } from './support/world';
import { Actor, Scenario, expectData } from './support/actors';
import { AppEventsService } from '../../src/modules/app-events/app-events.service';

describe('E2E — customer app journey events', () => {
  let world: World;
  let s: Scenario;
  let admin: Actor;
  let customer: Actor;
  const sessionA = randomUUID();
  const sessionB = randomUUID();
  const store = randomUUID();
  const at = () => new Date().toISOString();

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    admin = await s.superAdmin();
    customer = await s.customer('Journey customer');
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('a guest batch is kept; unknown names, free text and bad ids are dropped', async () => {
    const res = await world.api('post', '/app-events', {
      headers: { 'x-hatly-app': 'customer-android/71' },
      body: { events: [
        { name: 'app_open', sessionId: sessionA, at: at(), props: { source: 'cold' } },
        { name: 'screen_view', sessionId: sessionA, at: at(), screen: '/home' },
        { name: 'store_view', sessionId: sessionA, at: at(), screen: '/vendors/:id', props: { vendorBranchId: store, phone: '+201000000000', note: 'free text' } },
        { name: 'screen_view', sessionId: sessionA, at: at(), screen: '/vendors/:id' },
        { name: 'made_up_event', sessionId: sessionA, at: at() },
        { name: 'search', sessionId: 'not-a-uuid', at: at() },
      ] },
    });
    expect(res.status).toBe(202);
    expect(res.body.data.kept).toBe(4);
    const [row] = await world.ds.query(`SELECT props, app, customer_id FROM app_events WHERE session_id = $1 AND name = 'store_view'`, [sessionA]);
    expect(row).toEqual({ props: { vendorBranchId: store }, app: 'customer-android/71', customer_id: null });
  });

  it('a signed-in batch is linked to the customer', async () => {
    const res = await world.api('post', '/me/app-events', {
      token: customer.accessToken,
      body: { events: [
        { name: 'app_open', sessionId: sessionB, at: at() },
        { name: 'screen_view', sessionId: sessionB, at: at(), screen: '/home' },
        { name: 'store_view', sessionId: sessionB, at: at(), props: { vendorBranchId: store } },
        { name: 'add_to_cart', sessionId: sessionB, at: at(), props: { quantity: 2 } },
        { name: 'screen_view', sessionId: sessionB, at: at(), screen: '/checkout' },
        { name: 'checkout_view', sessionId: sessionB, at: at(), props: { subtotalMinor: 12000 } },
        { name: 'order_placed', sessionId: sessionB, at: at(), props: { orderId: randomUUID() } },
      ] },
    });
    expect(res.status).toBe(202);
    const [{ n }] = await world.ds.query(`SELECT count(*)::int AS n FROM app_events WHERE session_id = $1 AND customer_id = $2`, [sessionB, customer.id]);
    expect(n).toBe(7);
    // an admin token cannot post as a customer
    expect((await world.api('post', '/me/app-events', { token: admin.accessToken, body: { events: [] } })).status).toBe(403);
  });

  it('limits: more than 50 events or a non-list is refused', async () => {
    const many = Array.from({ length: 51 }, () => ({ name: 'app_open', sessionId: sessionA, at: at() }));
    expect((await world.api('post', '/app-events', { body: { events: many } })).status).toBe(400);
    expect((await world.api('post', '/app-events', { body: { events: 'x' } })).status).toBe(400);
  });

  it('Insights: journey funnel and where visits end', async () => {
    const j = expectData<any>(await world.api('get', '/admin/insights/journey', { token: admin.accessToken }));
    expect(j.sessions).toBe(2);
    expect(j.androidSessions).toBe(1);
    const step = (k: string) => j.steps.find((x: any) => x.step === k).sessions;
    expect([step('app_open'), step('store_view'), step('add_to_cart'), step('order_placed')]).toEqual([2, 2, 1, 1]);
    const sc = expectData<any>(await world.api('get', '/admin/insights/screens', { token: admin.accessToken }));
    expect(sc.screens.find((x: any) => x.screen === '/vendors/:id')).toMatchObject({ sessions: 1, leftHere: 1 }); // the guest left on the store page
    expect(sc.screens.find((x: any) => x.screen === '/checkout')).toMatchObject({ sessions: 1, leftHere: 0 }); // that visit ordered
    expect((await world.api('get', '/admin/insights/journey', { token: customer.accessToken })).status).toBe(403);
  });

  it('past the hourly cap a batch is accepted but not stored (a flood cannot fill the disk)', async () => {
    const before = process.env.APP_EVENTS_MAX_PER_HOUR;
    process.env.APP_EVENTS_MAX_PER_HOUR = '1';
    try {
      const res = await world.api('post', '/app-events', { body: { events: [{ name: 'app_open', sessionId: randomUUID(), at: at() }] } });
      expect(res.status).toBe(202);
      expect(res.body.data.kept).toBe(0);
    } finally {
      if (before === undefined) delete process.env.APP_EVENTS_MAX_PER_HOUR;
      else process.env.APP_EVENTS_MAX_PER_HOUR = before;
    }
  });

  it('old events are pruned after the retention window', async () => {
    await world.ds.query(`INSERT INTO app_events (occurred_at, session_id, name) VALUES (now() - interval '200 days', $1, 'app_open')`, [randomUUID()]);
    expect(await world.app.get(AppEventsService).prune()).toBeGreaterThanOrEqual(1);
    const [{ n }] = await world.ds.query(`SELECT count(*)::int AS n FROM app_events WHERE occurred_at < now() - interval '150 days'`);
    expect(n).toBe(0);
  });
});

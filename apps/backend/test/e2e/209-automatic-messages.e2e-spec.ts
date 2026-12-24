import * as request from 'supertest';
/**
 * PD-059 (owner 2026-12-24): automatic customer messages — admin controls, the cart reminder, the "never ordered" nudge, the
 * customer's "Offers & reminders" switch, quiet hours, the daily limit for promotional messages (cart reminders and the voucher-ending
 * message never count; a cart reminder and a promotional message never go out the same day), test send and the rating popup.
 */
import { bootWorld, World } from './support/world';
import { Actor, Scenario, VendorFixture, expectData } from './support/actors';
import { Permission } from '../../src/modules/permissions/permission.enum';
import { AutoMessagesService, inQuiet, notificationImageUrl } from '../../src/modules/admin-platform/auto-messages/auto-messages.service';

describe('E2E — automatic messages (PD-059)', () => {
  let world: World;
  let s: Scenario;
  let marketer: Actor;
  let v: VendorFixture;
  let item: { id: string };
  let auto: AutoMessagesService;
  const admin = (method: 'get' | 'patch' | 'post', path: string, body?: any) => world.api(method, `/admin/auto-messages${path}`, { token: marketer.accessToken, body });
  const phone = async (c: Actor) => world.ds.query(`INSERT INTO device_tokens (user_id, token, platform) VALUES ($1, $2, 'android')`, [c.id, `tok-${c.id}`]);
  const inbox = (c: Actor) => world.ds.query(`SELECT * FROM customer_inbox_messages WHERE customer_user_id = $1 ORDER BY created_at`, [c.id]);
  const pushes = (c: Actor) => world.ds.query(`SELECT * FROM notification_outbox WHERE recipient_user_id = $1 AND category = 'AUTO_MESSAGE'`, [c.id]);
  const onlyRule = async (key: string | null) => {
    await world.ds.query(`UPDATE auto_message_rules SET enabled = (key = $1)`, [key ?? '']);
  };
  /** A customer whose cart (one item of `v`) was last touched `minutes` ago. */
  const cartCustomer = async (minutes: number, name = 'Cart Customer') => {
    const c = await s.customer(name);
    await phone(c);
    await s.addToCart(c, item.id, 1);
    const [cart] = await world.ds.query(`SELECT id FROM carts WHERE customer_id = $1 AND status = 'ACTIVE'`, [c.id]);
    const ago = `now() - interval '${minutes} minutes'`;
    await world.ds.query(`UPDATE carts SET updated_at = ${ago}, created_at = ${ago} WHERE id = $1`, [cart.id]);
    await world.ds.query(`UPDATE cart_vendor_groups SET updated_at = ${ago} WHERE cart_id = $1`, [cart.id]);
    await world.ds.query(`UPDATE cart_items SET updated_at = ${ago} WHERE cart_vendor_group_id IN (SELECT id FROM cart_vendor_groups WHERE cart_id = $1)`, [cart.id]);
    return c;
  };
  const noQuiet = () => world.ds.query(`UPDATE auto_message_settings SET quiet_start_hour = 0, quiet_end_hour = 0, paused = false, daily_promo_limit = 1`);

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    const area = await s.serviceArea({ radiusMeters: 50000 });
    v = await s.vendor({ name: 'Auto Grill', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
    item = await s.product(v, { priceMinor: 5000, inventoryMode: 'OPEN' });
    marketer = await s.admin([Permission.MANAGE_BROADCASTS, Permission.MARKETING_VIEW]);
    auto = world.app.get(AutoMessagesService);
    await noQuiet();
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('quiet hours work across midnight and can be switched off', () => {
    expect([0, 1, 9, 10, 23].map((h) => inQuiet(h, 1, 10))).toEqual([false, true, true, false, false]);
    expect([23, 0, 7, 8].map((h) => inQuiet(h, 22, 8))).toEqual([true, true, true, false]);
    expect(inQuiet(5, 3, 3)).toBe(false);
  });

  it('admin: every message starts off; text, timing, picture and link are checked; marketing permission only', async () => {
    const o = expectData<any>(await admin('get', ''));
    expect(o.rules.map((r: any) => r.key)).toEqual(['RATING', 'CART_1', 'VOUCHER_ENDING', 'CART_2', 'FAVOURITE_OFFER', 'NEVER_ORDERED', 'IDLE']);
    expect(o.rules.every((r: any) => r.enabled === false)).toBe(true);
    expect(o.settings).toEqual(expect.objectContaining({ dailyPromoLimit: 1, paused: false })); // the test setup sets 1; the season migration sets 10 (owner 2026-12-24)
    expect((await admin('patch', '/rules/CART_1', { deepLink: 'https://evil.example' })).status).toBe(400);
    expect((await admin('patch', '/rules/CART_1', { imageUrl: 'http://not-https.example/a.png' })).status).toBe(400);
    expect((await admin('patch', '/rules/CART_1', { delayMinutes: 0 })).status).toBe(400);
    expect((await admin('patch', '/rules/CART_1', { titleEn: '' })).status).toBe(400);
    expect((await admin('patch', '/rules/NOPE', { enabled: true })).status).toBe(404);
    expect((await admin('patch', '/settings', { dailyPromoLimit: 11 })).status).toBe(400);
    expectData(await admin('patch', '/settings', { dailyPromoLimit: 10 }));
    await world.ds.query(`UPDATE auto_message_settings SET daily_promo_limit = 1`);
    const r = expectData<any>(await admin('patch', '/rules/CART_1', { imageUrl: 'https://cdn.example/cart.png', delayMinutes: 30 }));
    expect(r).toEqual(expect.objectContaining({ key: 'CART_1', imageUrl: 'https://cdn.example/cart.png', delayMinutes: 30, enabled: false }));
    const outsider = await s.admin([Permission.VIEW_ORDERS]);
    expect((await world.api('get', '/admin/auto-messages', { token: outsider.accessToken })).status).toBe(403);
    const viewer = await s.admin([Permission.MARKETING_VIEW]);
    expect((await world.api('patch', '/admin/auto-messages/settings', { token: viewer.accessToken, body: { paused: true } })).status).toBe(403);
  });

  it('cart reminder: once per cart change, with the store name, the picture and the Android channel; never in quiet hours or when paused', async () => {
    await onlyRule('CART_1');
    const c = await cartCustomer(40);
    const fresh = await cartCustomer(10, 'Fresh Cart');
    // paused / quiet hours: nothing
    await world.ds.query(`UPDATE auto_message_settings SET paused = true`);
    expect(await auto.tick()).toEqual({});
    await world.ds.query(`UPDATE auto_message_settings SET paused = false, quiet_start_hour = extract(hour FROM now() AT TIME ZONE 'Africa/Cairo')::int,
                          quiet_end_hour = (extract(hour FROM now() AT TIME ZONE 'Africa/Cairo')::int + 1) % 24`);
    expect(await auto.tick()).toEqual({});
    await noQuiet();
    expect((await auto.tick()).CART_1).toBeGreaterThanOrEqual(1);
    const [msg] = await inbox(c);
    expect(msg).toEqual(expect.objectContaining({ title_en: 'Your cart is waiting 🛒', deep_link: 'cart' }));
    expect(msg.body_en).toContain('Auto Grill');
    const [push] = await pushes(c);
    expect(push.data).toEqual(expect.objectContaining({ type: 'BROADCAST', messageId: msg.id, channel: 'offers_reminders', imageUrl: 'https://cdn.example/cart.png' }));
    expect(push.title).toBe('سلتك مستنياك 🛒'); // the customer's language (Arabic by default)
    expect(await inbox(fresh)).toEqual([]); // touched 10 minutes ago: not yet
    await auto.tick();
    expect(await inbox(c)).toHaveLength(1); // never twice for the same cart change
  });

  it('the "Offers & reminders" switch stops every automatic message', async () => {
    await onlyRule('CART_1');
    const c = await cartCustomer(45, 'Opted Out');
    expect(expectData<any>(await world.api('get', '/customer/notification-preferences', { token: c.accessToken }))).toEqual({ offersAndReminders: true });
    expect(expectData<any>(await world.api('put', '/customer/notification-preferences', { token: c.accessToken, body: { offersAndReminders: false } }))).toEqual({ offersAndReminders: false });
    expect((await world.api('put', '/customer/notification-preferences', { token: c.accessToken, body: { offersAndReminders: 'no' } })).status).toBe(400);
    await auto.tick();
    expect(await inbox(c)).toEqual([]);
  });

  it('never ordered: promotional, counted in the daily limit, and never on a day the customer got a cart reminder', async () => {
    await onlyRule('NEVER_ORDERED');
    await world.ds.query(`UPDATE auto_message_rules SET delay_minutes = 60 WHERE key = 'NEVER_ORDERED'`);
    const fresh = await s.customer('New One');
    await phone(fresh);
    await world.ds.query(`UPDATE users SET created_at = now() - interval '2 days' WHERE id = $1`, [fresh.id]);
    const hadCart = await cartCustomer(40, 'Had Cart');
    await world.ds.query(`UPDATE users SET created_at = now() - interval '2 days' WHERE id = $1`, [hadCart.id]);
    await world.ds.query(`INSERT INTO auto_message_sends (rule_key, customer_user_id, subject_key, status) VALUES ('CART_1', $1, 'x', 'SENT')`, [hadCart.id]);
    const limited = await s.customer('Limit Zero');
    await phone(limited);
    await world.ds.query(`UPDATE users SET created_at = now() - interval '2 days' WHERE id = $1`, [limited.id]);
    await world.ds.query(`UPDATE auto_message_settings SET daily_promo_limit = 0`);
    await auto.tick();
    expect(await inbox(limited)).toEqual([]);
    await world.ds.query(`UPDATE auto_message_settings SET daily_promo_limit = 1`);
    await auto.tick();
    expect((await inbox(fresh)).map((m: any) => m.deep_link)).toEqual(['home']);
    expect(await inbox(hadCart)).toEqual([]);
    // the limit is now used up for `fresh`: a cart reminder still may not follow a promotional message the same day
    await onlyRule('CART_1');
    await s.addToCart(fresh, item.id, 1);
    await world.ds.query(`UPDATE carts SET updated_at = now() - interval '40 minutes' WHERE customer_id = $1`, [fresh.id]);
    await world.ds.query(`UPDATE cart_items SET updated_at = now() - interval '40 minutes' WHERE cart_vendor_group_id IN (SELECT g.id FROM cart_vendor_groups g JOIN carts c ON c.id = g.cart_id WHERE c.customer_id = $1)`, [fresh.id]);
    await world.ds.query(`UPDATE cart_vendor_groups SET updated_at = now() - interval '40 minutes' WHERE cart_id IN (SELECT id FROM carts WHERE customer_id = $1)`, [fresh.id]);
    await auto.tick();
    expect(await inbox(fresh)).toHaveLength(1);
  });

  it('test send reaches the customer with that phone, ignores the rules, and is not counted in the results', async () => {
    await onlyRule(null);
    const c = await s.customer('Owner Phone');
    await phone(c);
    const number = c.phone;
    expect(expectData<any>(await admin('post', '/rules/IDLE/test', { phone: number }))).toEqual({ sent: true, phonesRegistered: 1 });
    expect((await inbox(c)).map((m: any) => m.title_en)).toEqual(['We miss you 💛']);
    expect((await admin('post', '/rules/IDLE/test', { phone: '0100000000099' })).status).toBe(404);
    expect((await admin('post', '/rules/RATING/test', { phone: number })).status).toBe(400);
    const idle = expectData<any>(await admin('get', '')).rules.find((r: any) => r.key === 'IDLE');
    expect(idle.sent).toBe(0);
  });

  it('rating popup: the latest delivered, unrated order once, after the set minutes; off when the rule is off', async () => {
    const c = await s.customer('Rater');
    const [order] = await world.ds.query(
      `INSERT INTO orders (customer_id, subtotal_minor, order_number, status, created_at) VALUES ($1, 1000, $2, 'DELIVERED', now() - interval '2 hours') RETURNING id`,
      [c.id, `AM-${Math.random().toString(36).slice(2, 8)}`],
    );
    await world.ds.query(`INSERT INTO order_vendor_segments (order_id, group_type, vendor_branch_id) VALUES ($1, 'CATALOG', $2)`, [order.id, v.branchId]);
    await world.ds.query(`INSERT INTO order_status_events (order_id, from_status, to_status, actor_role, created_at) VALUES ($1, 'ON_THE_WAY', 'DELIVERED', 'DRIVER', now() - interval '1 hour')`, [order.id]);
    const prompt = () => world.api('get', '/customer/rating-prompt', { token: c.accessToken });
    await onlyRule(null);
    expect(expectData<any>(await prompt())).toBeNull();
    await onlyRule('RATING');
    expect(expectData<any>(await prompt())).toEqual(expect.objectContaining({ orderId: order.id }));
    await world.ds.query(`UPDATE auto_message_rules SET delay_minutes = 120 WHERE key = 'RATING'`);
    expect(expectData<any>(await prompt())).toBeNull(); // delivered 1 h ago, the rule waits 2 h
    await world.ds.query(`UPDATE auto_message_rules SET delay_minutes = 30 WHERE key = 'RATING'`);
    const other = await s.customer('Not Mine');
    expect((await world.api('post', `/customer/rating-prompt/${order.id}/seen`, { token: other.accessToken, body: {} })).status).toBe(404);
    expect((await world.api('post', `/customer/rating-prompt/${order.id}/seen`, { token: c.accessToken, body: { dismissed: true } })).status).toBe(200);
    expect(expectData<any>(await prompt())).toBeNull();
  });

  it('picture: JPEG, PNG or WebP may be uploaded; it is always stored as a JPEG (owner 2026-12-24); other files are refused', async () => {
    const sharp = require('sharp');
    const webp: Buffer = await sharp({ create: { width: 800, height: 400, channels: 4, background: { r: 255, g: 120, b: 0, alpha: 0.5 } } }).webp().toBuffer();
    const post = () => request(world.baseUrl).post('/api/v1/admin/auto-messages/rules/CART_1/image').set('Authorization', `Bearer ${marketer.accessToken}`);
    const ok = expectData<any>(await post().attach('image', webp, { filename: 'offer.webp', contentType: 'image/webp' }), 201);
    expect(ok.imageUrl).toMatch(/\.jpg$/);
    const png: Buffer = await sharp({ create: { width: 400, height: 200, channels: 3, background: '#00aa00' } }).png().toBuffer();
    expect(expectData<any>(await post().attach('image', png, { filename: 'a.png', contentType: 'image/png' }), 201).imageUrl).toMatch(/\.jpg$/);
    expect((await post().attach('image', Buffer.from('not an image'), { filename: 'a.gif', contentType: 'image/gif' })).status).toBe(400);
    expect((await post().attach('image', Buffer.from('<html>pretending</html>'), { filename: 'a.webp', contentType: 'image/webp' })).status).toBe(400);
  });

  it('a stored picture becomes a full https address for the phone (owner 2026-12-25: the picture did not show)', () => {
    expect(notificationImageUrl('/uploads/files/a.jpg', { PROD_PUBLIC_API_URL: 'https://api.hatly.dev/api/v1' })).toBe('https://api.hatly.dev/uploads/files/a.jpg');
    expect(notificationImageUrl('/uploads/files/a.jpg', { STAGING_PUBLIC_API_URL: 'https://api-qa.example.dev/api/v1' })).toBe('https://api-qa.example.dev/uploads/files/a.jpg');
    expect(notificationImageUrl('https://cdn.example/a.jpg', {})).toBe('https://cdn.example/a.jpg');
    expect(notificationImageUrl('/uploads/files/a.jpg', {})).toBeNull();
    expect(notificationImageUrl('/uploads/files/a.jpg', { PUBLIC_API_URL: 'http://localhost:3000/api/v1' })).toBeNull();
    expect(notificationImageUrl(null, {})).toBeNull();
  });
});

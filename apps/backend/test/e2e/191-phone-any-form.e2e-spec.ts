/**
 * Owner request 2026-12-11: people type their number without the country code. Sign-in, "forgot password" (request form) and staff /
 * driver records accept "010…", "10…", "0020…" and Arabic digits for an Egyptian mobile number — the server turns it into +20….
 */
import { bootWorld, World } from './support/world';
import { Scenario, DEFAULT_PASSWORD } from './support/actors';

const local = (e164: string) => '0' + e164.slice(3); // +2010… -> 010…
const bare = (e164: string) => e164.slice(3); // +2010… -> 10…
const arabic = (s: string) => s.replace(/\d/g, (d) => String.fromCharCode(0x0660 + Number(d)));

describe('E2E — phone numbers without the country code', () => {
  let world: World;
  let s: Scenario;
  const api = (path: string, body: unknown) => world.api('post', path, { body });

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
  });
  afterAll(async () => {
    try {
      expect(world.unhandledServerErrors()).toEqual([]);
    } finally {
      await world.close();
    }
  });

  it('customer signs in with 010…, 10… and Arabic digits', async () => {
    const c = await s.customer();
    for (const typed of [local(c.phone), bare(c.phone), arabic(local(c.phone)), `0020${bare(c.phone)}`]) {
      expect((await api('/auth/customer/password/login', { phone: typed, password: DEFAULT_PASSWORD })).status).toBe(200);
    }
  });

  it('driver signs in and asks for a reset with 010…', async () => {
    const area = await s.serviceArea();
    const d = await s.driver({ lat: area.lat, lng: area.lng });
    expect((await api('/auth/driver/login', { phone: local(d.phone), password: DEFAULT_PASSWORD })).status).toBe(200);
    expect((await api('/auth/driver/password-reset-request', { phone: bare(d.phone) })).status).toBeLessThan(300);
    const [row] = await world.ds.query(`SELECT count(*)::int AS n FROM password_reset_requests r JOIN users u ON u.id = r.user_id WHERE u.phone = $1 AND r.resolved_at IS NULL`, [d.phone]);
    expect(row.n).toBe(1);
  });

  it('store staff signs in to the panel and uses the request form with 010…', async () => {
    const area = await s.serviceArea();
    const v = await s.vendor({ serviceAreaId: area.id, lat: area.lat, lng: area.lng });
    expect((await api('/auth/password/login', { phone: local(v.manager.phone), password: DEFAULT_PASSWORD })).status).toBe(200);
    expect((await api('/auth/password-reset/request', { phone: local(v.manager.phone), accountType: 'DASHBOARD' })).status).toBeLessThan(300);
    const [row] = await world.ds.query(`SELECT count(*)::int AS n FROM password_reset_requests r JOIN users u ON u.id = r.user_id WHERE u.phone = $1 AND r.resolved_at IS NULL`, [v.manager.phone]);
    expect(row.n).toBe(1);
  });

  it('an account saved as 010… is found from +20… too', async () => {
    const c = await s.customer();
    await world.ds.query(`UPDATE users SET phone = $2 WHERE id = $1`, [c.id, local(c.phone)]);
    expect((await api('/auth/customer/password/login', { phone: c.phone, password: DEFAULT_PASSWORD })).status).toBe(200);

  });

  it('a non-Egyptian or broken number is left for the normal checks (refused, no crash)', async () => {
    expect((await api('/auth/customer/password/login', { phone: '12345', password: 'x' })).status).toBe(400);
  });
});

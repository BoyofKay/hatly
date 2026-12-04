/**
 * A phone number is unique per ACCOUNT TYPE, not system-wide (owner decision 2026-12-04): the same person can be a customer, a driver
 * and Hatly staff (or store staff) at the same time — each a separate account with its own password. Within one type it stays unique.
 */
import { bootWorld, World } from './support/world';
import { Scenario, expectData } from './support/actors';

describe('E2E — one phone, one account per type', () => {
  let world: World;
  let s: Scenario;

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
  });
  afterAll(async () => {
    await world.close();
  });

  it('the same phone signs in as a customer, a driver and staff — each with its own password', async () => {
    const ops = await s.superAdmin();
    const customer = await s.customer('Same Person');
    const phone = customer.phone;

    // Operations add the same number as a driver and as a staff member (separate passwords)
    expectData(await world.api('post', '/admin/drivers', { token: ops.accessToken, body: { phone, fullName: 'Same Person (driver)', password: 'Driver-Pass-123' } }), 201);
    expectData(await world.api('post', '/admin/staff', { token: ops.accessToken, body: { phone, fullName: 'Same Person (ops)', password: 'Staff-Pass-12345!', level: 'OPS_TEAM' } }), 201);

    // a second account of the same type is still refused
    const twiceDriver = await world.api('post', '/admin/drivers', { token: ops.accessToken, body: { phone, fullName: 'Again', password: 'Driver-Pass-123' } });
    expect(twiceDriver.status).toBe(409);
    const twiceStaff = await world.api('post', '/admin/staff', { token: ops.accessToken, body: { phone, fullName: 'Again', password: 'Staff-Pass-12345!', level: 'OPS_TEAM' } });
    expect(twiceStaff.status).toBe(409);
    const twiceCustomer = await world.api('post', '/auth/customer/password/register', { body: { phone, fullName: 'Again', password: 'Another-123' } });
    expect([400, 401]).toContain(twiceCustomer.status);

    // each app signs in to its own account, with its own password
    const asCustomer = expectData<any>(await world.api('post', '/auth/customer/password/login', { body: { phone, password: customer.password } }));
    const asDriver = expectData<any>(await world.api('post', '/auth/driver/login', { body: { phone, password: 'Driver-Pass-123' } }));
    const asStaff = expectData<any>(await world.api('post', '/auth/password/login', { body: { phone, password: 'Staff-Pass-12345!' } }));
    const sub = (t: string) => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()).sub;
    expect(new Set([sub(asCustomer.accessToken), sub(asDriver.accessToken), sub(asStaff.accessToken)]).size).toBe(3);
    // another account's password does not open this one
    expect((await world.api('post', '/auth/customer/password/login', { body: { phone, password: 'Driver-Pass-123' } })).status).toBe(401);

    // "Forgot password?" from the driver app asks only for the driver account
    await world.api('post', '/auth/password-reset/request', { body: { phone, accountType: 'DRIVER' } });
    const reqs = await world.ds.query(
      `SELECT u.role::text AS role FROM password_reset_requests r JOIN users u ON u.id = r.user_id WHERE u.phone = $1 AND r.resolved_at IS NULL`,
      [phone],
    );
    expect(reqs.map((r: any) => r.role)).toEqual(['DRIVER']);

    // an older mobile app that does not say which account: customer and driver, never the dashboard account
    await world.api('post', '/auth/password-reset/request', { body: { phone } });
    const all = await world.ds.query(
      `SELECT u.account_kind FROM password_reset_requests r JOIN users u ON u.id = r.user_id WHERE u.phone = $1 AND r.resolved_at IS NULL ORDER BY 1`,
      [phone],
    );
    expect(all.map((r: any) => r.account_kind)).toEqual(['CUSTOMER', 'DRIVER']);
  });
});

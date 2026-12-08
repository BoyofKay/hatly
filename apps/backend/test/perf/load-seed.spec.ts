/**
 * Load-test world (owner request 2026-12-08). Builds a production-sized marketplace in the DISPOSABLE e2e database through the real
 * API, then writes the logins the load generator needs. It does NOT drop the data at the end (no global teardown), so a real server
 * process can be started on it afterwards. Never point this at any other database (the e2e guards refuse).
 *
 *   npx jest --config test/perf/jest-load-seed.json      (then see test/perf/README.md)
 */
import * as fs from 'fs';
import { bootWorld, World } from '../e2e/support/world';
import { Scenario, DEFAULT_PASSWORD, expectData } from '../e2e/support/actors';
import { Permission } from '../../src/modules/permissions/permission.enum';

const STORES = Number(process.env.LOAD_STORES ?? 40);
const ITEMS_PER_STORE = Number(process.env.LOAD_ITEMS ?? 15);
const CUSTOMERS = Number(process.env.LOAD_CUSTOMERS ?? 1200);
const DRIVERS = Number(process.env.LOAD_DRIVERS ?? 10);
const OPS = Number(process.env.LOAD_OPS ?? 5);
const OUT = process.env.LOAD_FIXTURES ?? '/tmp/hatly-load-fixtures.json';
const CENTER = { lat: 30.425, lng: 31.565 };

let phoneSeq = 0;
const phone = (prefix: string) => `+20${prefix}${String(++phoneSeq).padStart(8, '0')}`;

async function pool<T>(items: T[], size: number, fn: (x: T, i: number) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length) { const i = next++; await fn(items[i], i); }
  }));
}

describe('load-test world', () => {
  let world: World;
  afterAll(async () => world?.close());

  it(`builds ${STORES} stores x ${ITEMS_PER_STORE} items, ${CUSTOMERS} customers, ${DRIVERS} drivers, ${OPS} operations staff`, async () => {
    world = await bootWorld({ throttling: 'relaxed' });
    const s = new Scenario(world);
    const admin = await s.superAdmin();
    await s.configureDeliveryPricing();
    await s.setConfig('CUSTOMER_OTP_ENABLED', false);
    const area = await s.serviceArea({ lat: CENTER.lat, lng: CENTER.lng, radiusMeters: 30000 });
    const zone = await s.deliveryZone({ serviceAreaId: area.id, feeMinor: 1500, center: CENTER });
    const sector = await s.sector('Restaurants');

    const stores: any[] = [];
    await pool(Array.from({ length: STORES }), 4, async (_x, i) => {
      const v = await s.vendor({ name: `Load Store ${i + 1}`, serviceAreaId: area.id, lat: CENTER.lat + (i % 8) * 0.002, lng: CENTER.lng + Math.floor(i / 8) * 0.002 });
      await s.assignSector(v, sector.id);
      const products: string[] = [];
      for (let k = 0; k < ITEMS_PER_STORE; k++) products.push((await s.product(v, { name: `Item ${k + 1} of store ${i + 1}`, priceMinor: 5000 + k * 1000, inventoryMode: 'OPEN' })).id);
      stores.push({ branchId: v.branchId, managerPhone: v.manager.phone, products });
    });

    const drivers: string[] = [];
    for (let i = 0; i < DRIVERS; i++) drivers.push((await s.driver({ lat: CENTER.lat + (i % 20) * 0.001, lng: CENTER.lng + Math.floor(i / 20) * 0.001 })).phone);

    const ops: string[] = [];
    for (let i = 0; i < OPS; i++) ops.push((await s.admin(Object.values(Permission) as Permission[], `Load Ops ${i + 1}`)).phone);

    const customers: Array<{ phone: string; addressId: string }> = [];
    await pool(Array.from({ length: CUSTOMERS }), 8, async () => {
      const p = phone('10');
      const tokens = expectData<any>(await world.api('post', '/auth/customer/password/register', { body: { phone: p, fullName: 'Load Customer', password: DEFAULT_PASSWORD } }));
      const address = expectData<any>(await world.api('post', '/addresses', {
        token: tokens.accessToken,
        body: { label: 'Home', line1: '9 Load Street', latitude: CENTER.lat + 0.004, longitude: CENTER.lng + 0.004, deliveryZoneId: zone.id },
      }), 201);
      customers.push({ phone: p, addressId: address.id });
    });

    fs.writeFileSync(OUT, JSON.stringify({ password: DEFAULT_PASSWORD, superAdminPhone: admin.phone, zoneId: zone.id, sectorId: sector.id, stores, drivers, ops, customers }, null, 1));
    // eslint-disable-next-line no-console
    console.log(`load world written to ${OUT}: ${stores.length} stores, ${customers.length} customers, ${drivers.length} drivers, ${ops.length} ops`);
  });
});

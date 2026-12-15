/**
 * PD-049 (owner 2026-12-15), over real HTTP: "Pause all stores" closes every store for customers WITHOUT touching each store's own open
 * switch — so resuming brings each store back exactly as it was (a store closed on purpose stays closed). Each store can still be
 * opened / closed on its own while paused. Only staff with "Open or close branches" may pause.
 */
import { bootWorld, World } from './support/world';
import { Scenario, Actor, expectData, VendorFixture, withQuoteToken } from './support/actors';

describe('E2E — PD-049 pause all stores', () => {
  let world: World;
  let s: Scenario;
  let superAdmin: Actor;
  let a: VendorFixture;
  let closedOnPurpose: VendorFixture;
  let productId: string;

  const pause = (paused: boolean, token = superAdmin.accessToken) => world.api('patch', '/admin/vendor-branches/pause', { token, body: { paused } });
  const summary = async () => expectData<any>(await world.api('get', '/admin/vendor-branches/open-summary', { token: superAdmin.accessToken }));
  const shownOpen = async (c: Actor, branchId: string) => (await world.api('get', `/vendor-branches/${branchId}`, { token: c.accessToken })).body.data?.isOpen;

  beforeAll(async () => {
    world = await bootWorld();
    s = new Scenario(world);
    superAdmin = await s.superAdmin();
    await s.configureDeliveryPricing();
    const area = await s.serviceArea();
    a = await s.vendor({ name: 'Pause A', serviceAreaId: area.id, lat: 30.421, lng: 31.561 });
    closedOnPurpose = await s.vendor({ name: 'Pause Closed', serviceAreaId: area.id, lat: 30.422, lng: 31.562 });
    expectData(await world.api('patch', `/admin/vendor-branches/${closedOnPurpose.branchId}/close`, { token: superAdmin.accessToken }));
    productId = (await s.product(a, { priceMinor: 5000 })).id;
  });
  afterAll(async () => {
    await pause(false);
    await world?.close();
  });

  it('pausing closes every store for customers; resuming brings each back exactly as it was', async () => {
    const c = await s.customer();
    await s.addToCart(c, productId); // a cart filled before the pause
    expect(await shownOpen(c, a.branchId)).toBe(true);

    const paused = expectData<any>(await pause(true));
    expect(paused.paused).toBe(true);
    // each store's own switch is untouched
    expect(paused.branches.find((b: any) => b.id === a.branchId).isOpen).toBe(true);
    expect(paused.branches.find((b: any) => b.id === closedOnPurpose.branchId).isOpen).toBe(false);

    expect(await shownOpen(c, a.branchId)).toBe(false);
    const add = await world.api('post', '/cart/items', { token: (await s.customer()).accessToken, body: { productId, quantity: 1 } });
    expect(add.body.error?.details?.code).toBe('STORE_CLOSED');
    const order = await world.api('post', '/orders', { token: c.accessToken, body: await withQuoteToken(world, c.accessToken, { deliveryAddress: { line1: 'Street 1', latitude: 30.425, longitude: 31.565 }, paymentMethod: 'COD' }) });
    expect(order.status).toBe(400);
    expect(order.body.error?.details?.code).toBe('BRANCH_TEMPORARILY_CLOSED');
    expect(expectData<any>(await world.api('get', '/admin/operations/board', { token: superAdmin.accessToken })).storesPaused).toBe(true);

    const resumed = expectData<any>(await pause(false));
    expect(resumed.paused).toBe(false);
    expect(await shownOpen(c, a.branchId)).toBe(true);
    expect(await shownOpen(c, closedOnPurpose.branchId)).toBe(false); // closed on purpose: still closed
  });

  it('a store can be opened or closed on its own while paused; it takes effect when the pause ends', async () => {
    expectData(await pause(true));
    expectData(await world.api('patch', `/admin/vendor-branches/${closedOnPurpose.branchId}/open`, { token: superAdmin.accessToken }));
    const c = await s.customer();
    expect(await shownOpen(c, closedOnPurpose.branchId)).toBe(false); // still paused
    expect((await summary()).branches.find((b: any) => b.id === closedOnPurpose.branchId).isOpen).toBe(true);
    expectData(await pause(false));
    expect(await shownOpen(c, closedOnPurpose.branchId)).toBe(true);
  });

  it('needs the "open or close branches" permission and a true / false value', async () => {
    const plain = await s.admin([]);
    expect((await pause(true, plain.accessToken)).status).toBe(403);
    expect((await world.api('get', '/admin/vendor-branches/open-summary', { token: plain.accessToken })).status).toBe(403);
    expect((await world.api('patch', '/admin/vendor-branches/pause', { token: superAdmin.accessToken, body: { paused: 'yes' } })).status).toBe(400);
    expect((await summary()).paused).toBe(false);
  });
});

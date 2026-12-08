// Hatly load test (owner request 2026-12-08). Simulates the three apps against a running API built by load-seed.spec.ts:
//   - customers: browse Home, a store, an item; a share of them order (cart -> quote -> place -> follow the order),
//   - stores: accept and prepare new orders (CONFIRMED -> PREPARING -> READY_FOR_PICKUP),
//   - drivers (10): send location, follow their deliveries and complete them (acknowledge -> picked up -> on the way -> delivered),
//   - Operations (5): poll the board, the order list, the control tower and the alerts, like the admin panel does.
// Customers ramp up in stages until the API is too slow or failing. Plain Node (no extra tools); nothing outside the target API is called.
//
//   node test/perf/load-run.mjs --base http://localhost:3900 --fixtures /tmp/hatly-load-fixtures.json \
//        --stages 100,250,500,1000,1500,2000,3000 --stage-seconds 120 --server-pid <pid> --out /tmp/load-report.json
import fs from 'node:fs';
import { execSync } from 'node:child_process';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []));
// --base may list several API copies (comma-separated): each simulated person sticks to one, as a load balancer would spread them.
const BASES = String(args.base ?? 'http://localhost:3900').split(',').map((b) => b + '/api/v1');
const BASE = BASES[0];
let baseSeq = 0;
const FX = JSON.parse(fs.readFileSync(args.fixtures ?? '/tmp/hatly-load-fixtures.json', 'utf8'));
const STAGES = String(args.stages ?? '100,250,500,1000,1500,2000,3000').split(',').map(Number);
const STAGE_S = Number(args['stage-seconds'] ?? 120);
const ORDER_SHARE = Number(args['order-share'] ?? 0.1); // share of browsing sessions that end in an order
const STOP_P95_MS = Number(args['stop-p95'] ?? 3000);
const STOP_ERR = Number(args['stop-errors'] ?? 0.05);
const SERVER_PID = args['server-pid'];
const OUT = args.out ?? '/tmp/hatly-load-report.json';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const pick = (xs) => xs[Math.floor(Math.random() * xs.length)];
let stopping = false;

// ---------- metrics (per stage, per group) ----------
let stage = { name: 'setup', t0: Date.now(), groups: {}, ordersPlaced: 0, ordersDelivered: 0, orderFailures: {} };
const stageResults = [];
function record(group, ms, ok, status) {
  const g = (stage.groups[group] ??= { n: 0, err: 0, lat: [], statuses: {} });
  g.n++;
  if (!ok) { g.err++; g.statuses[status] = (g.statuses[status] ?? 0) + 1; }
  g.lat.push(ms);
}
const pct = (xs, p) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]); };

async function call(group, method, path, { token, body, ip, okStatuses, base } = {}) {
  if (!base && ip) base = stickyBase(ip);
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  if (ip) headers['x-forwarded-for'] = ip;
  const t = performance.now();
  let status = 0, json = null;
  try {
    const res = await fetch((base ?? BASE) + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
    status = res.status;
    const text = await res.text();
    try { json = JSON.parse(text); } catch { /* not JSON */ }
  } catch (e) {
    status = e?.name === 'TimeoutError' ? 'timeout' : 'network';
  }
  const ms = performance.now() - t;
  const ok = typeof status === 'number' && (status < 400 || (okStatuses ?? []).includes(status));
  record(group, ms, ok, status);
  return { status, json, data: json?.data };
}

const sticky = new Map();
function stickyBase(ip) {
  if (!sticky.has(ip)) sticky.set(ip, BASES[baseSeq++ % BASES.length]);
  return sticky.get(ip);
}

// ---------- actors ----------
const loginPath = { customer: '/auth/customer/password/login', driver: '/auth/driver/login', staff: '/auth/password/login' };
async function login(kind, phone, ip) {
  for (let i = 0; i < 5 && !stopping; i++) {
    const r = await call('login', 'POST', loginPath[kind], { body: { phone, password: FX.password }, ip });
    if (r.data?.accessToken) return r.data.accessToken;
    await sleep(rand(1000, 3000));
  }
  return null;
}

const stores = FX.stores;
async function customer(i, startDelayMs) {
  await sleep(startDelayMs);
  const acct = FX.customers[i % FX.customers.length];
  const canOrder = i < FX.customers.length; // a shared account never orders (one basket per account)
  const ip = `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
  let token = await login('customer', acct.phone, ip);
  while (!stopping && token) {
    // Home
    await Promise.all([
      call('home', 'GET', '/home/product-sections', { token, ip }),
      call('home', 'GET', '/home-banners', { token, ip }),
      call('home', 'GET', '/sectors', { token, ip }),
    ]);
    await sleep(rand(2000, 5000));
    await call('browse', 'GET', `/vendors?sectorId=${FX.sectorId}`, { token, ip });
    await sleep(rand(2000, 5000));
    const store = pick(stores);
    await Promise.all([
      call('browse', 'GET', `/vendor-branches/${store.branchId}`, { token, ip }),
      call('browse', 'GET', `/vendor-branches/${store.branchId}/categories`, { token, ip }),
      call('browse', 'GET', `/vendor-branches/${store.branchId}/products`, { token, ip }),
    ]);
    await sleep(rand(3000, 8000));
    const productId = pick(store.products);
    const item = await call('browse', 'GET', `/products/${productId}`, { token, ip });
    if (item.status === 401) { token = await login('customer', acct.phone, ip); continue; }
    await sleep(rand(2000, 5000));
    if (canOrder && Math.random() < ORDER_SHARE) await order(token, ip, acct, productId);
    await sleep(rand(5000, 15000));
  }
}

async function order(token, ip, acct, productId) {
  await call('order', 'DELETE', '/cart', { token, ip, okStatuses: [404] });
  const add = await call('order', 'POST', '/cart/items', { token, ip, body: { productId, quantity: 1 } });
  if (add.status >= 400) { stage.orderFailures[`cart:${add.status}:${add.json?.error?.details?.code ?? ''}`] = (stage.orderFailures[`cart:${add.status}:${add.json?.error?.details?.code ?? ''}`] ?? 0) + 1; return; }
  await call('order', 'GET', '/cart', { token, ip });
  await sleep(rand(2000, 4000));
  const body = { addressId: acct.addressId, paymentMethod: 'COD' };
  const quote = await call('order', 'POST', '/checkout/quote', { token, ip, body });
  await sleep(rand(2000, 4000));
  const placed = await call('order', 'POST', '/orders', { token, ip, body: { ...body, ...(quote.data?.quoteToken ? { quoteToken: quote.data.quoteToken } : {}) } });
  if (!placed.data?.id) { const k = `place:${placed.status}:${placed.json?.error?.details?.code ?? ''}`; stage.orderFailures[k] = (stage.orderFailures[k] ?? 0) + 1; return; }
  stage.ordersPlaced++;
  for (let k = 0; k < 4 && !stopping; k++) { await sleep(15000); await call('track', 'GET', `/orders/${placed.data.id}`, { token, ip }); }
}

async function storeWorker(store, n) {
  const ip = `10.200.0.${n}`; // every phone has its own address, as in real life (per-address login limits)
  let token = await login('staff', store.managerPhone, ip);
  while (!stopping && token) {
    const list = await call('store', 'GET', '/vendor/orders', { token, ip });
    if (list.status === 401) { token = await login('staff', store.managerPhone, ip); continue; }
    const rows = Array.isArray(list.data) ? list.data : (list.data?.items ?? list.data?.orders ?? []);
    // The list already carries each order's store parts and their status (as the store panel uses it): act only on what needs a step.
    for (const row of rows) {
      for (const seg of row.segments ?? []) {
        const next = { PENDING: 'CONFIRMED', CONFIRMED: 'PREPARING', PREPARING: 'READY_FOR_PICKUP' }[seg.status];
        if (next) await call('store', 'PATCH', `/vendor/orders/segments/${seg.id}/status`, { token, ip, body: { status: next }, okStatuses: [400, 409] });
      }
    }
    await sleep(rand(6000, 10000));
  }
}

async function driverWorker(phone, n) {
  const ip = `10.201.0.${n}`;
  let token = await login('driver', phone, ip);
  const at = { latitude: 30.425 + n * 0.001, longitude: 31.565 };
  let lastPing = 0;
  while (!stopping && token) {
    if (Date.now() - lastPing > 10000) { lastPing = Date.now(); await call('driver', 'PATCH', '/driver/location', { token, body: at }); }
    const list = await call('driver', 'GET', '/driver/deliveries?scope=active', { token });
    if (list.status === 401) { token = await login('driver', phone, ip); continue; }
    const rows = Array.isArray(list.data) ? list.data : (list.data?.items ?? []);
    for (const d of rows) {
      if (d.needsAcknowledgement || d.acknowledgementRequired) await call('driver', 'POST', `/driver/deliveries/${d.id}/acknowledge`, { token, okStatuses: [400, 409] });
      const os = d.orderStatus ?? d.order?.status ?? d.status;
      const step = (status, extra = {}) => call('driver', 'PATCH', `/driver/deliveries/${d.id}/status`, { token, body: { status, ...extra }, okStatuses: [400, 409] });
      if (os === 'ASSIGNED_TO_DRIVER') await step('PICKED_UP');
      else if (os === 'PICKED_UP') await step('ON_THE_WAY');
      else if (os === 'ON_THE_WAY') {
        const up = await call('driver', 'POST', '/uploads', { token, body: { base64Content: PNG, filename: 'proof.png' } });
        const r = await step('DELIVERED', { proofPhotoUrl: up.data?.url, recipientName: 'Load' });
        if (r.status < 300) stage.ordersDelivered++;
      }
    }
    await sleep(rand(4000, 6000));
  }
}

async function opsWorker(phone, n) {
  // Mirrors the Operations board screen (2026-12-08): a tiny "anything changed?" check every 8 s, the full board only when something did
  // (or once a minute), the summary every 20 s, open alarms every 8 s, notifications every 60 s, and one order opened now and then.
  const ip = `10.202.0.${n}`;
  let token = await login('staff', phone, ip);
  let cursor; let lastBoard = 0; let lastSummary = 0; let lastAlerts = 0; let tick = 0;
  while (!stopping && token) {
    const now = Date.now();
    const feed = await call('ops', 'GET', `/admin/changes?topics=orders,exceptions${cursor ? `&since=${encodeURIComponent(cursor)}` : ''}`, { token });
    if (feed.status === 401) { token = await login('staff', phone, ip); continue; }
    const page = feed.data ?? {};
    const changed = !cursor || (page.changes?.length ?? 0) > 0 || page.reset;
    if (page.cursor) cursor = page.cursor;
    const r = [call('ops', 'GET', '/admin/ops-alerts', { token })];
    if (changed || now - lastBoard >= 60_000) { r.push(call('ops', 'GET', '/admin/operations/board', { token })); lastBoard = now; }
    if (now - lastSummary >= 20_000) { r.push(call('ops', 'GET', '/admin/control-tower/summary', { token })); lastSummary = now; }
    if (now - lastAlerts >= 60_000) { r.push(call('ops', 'GET', '/admin/alerts', { token })); lastAlerts = now; }
    await Promise.all(r);
    if (++tick % 4 === 0) {
      const list = await call('ops', 'GET', '/admin/orders?limit=20', { token });
      const first = (Array.isArray(list.data) ? list.data : list.data?.items ?? [])[0];
      if (first?.id) await call('ops', 'GET', `/admin/orders/${first.id}`, { token });
    }
    await sleep(8000);
  }
}

// ---------- server resource sampling ----------
const samples = [];
function sampleServer() {
  if (!SERVER_PID) return;
  try {
    // --server-pid may list several processes (comma-separated): CPU and memory are summed.
    let cpu = 0, rss = 0;
    for (const line of execSync(`ps -o %cpu=,rss= -p ${SERVER_PID}`).toString().trim().split('\n')) {
      const [c, r] = line.trim().split(/\s+/).map(Number); cpu += c; rss += r;
    }
    let pg = null;
    try { pg = Number(execSync(`psql -At -d postgres://hatly:hatly@localhost:5432/hatly_e2e_test -c "select count(*) from pg_stat_activity where datname='hatly_e2e_test'"`).toString().trim()); } catch { /* ignore */ }
    samples.push({ stage: stage.name, cpu, rssMb: Math.round(rss / 1024), pgConnections: pg });
  } catch { /* server gone */ }
}

function closeStage() {
  const groups = {};
  let n = 0, err = 0; const all = [];
  for (const [k, g] of Object.entries(stage.groups)) {
    groups[k] = { requests: g.n, errors: g.err, p50: pct(g.lat, 50), p95: pct(g.lat, 95), p99: pct(g.lat, 99), statuses: g.statuses };
    if (k !== 'login') { n += g.n; err += g.err; all.push(...g.lat); }
  }
  const secs = (Date.now() - stage.t0) / 1000;
  const mine = samples.filter((s) => s.stage === stage.name);
  const res = {
    stage: stage.name, seconds: Math.round(secs), requestsPerSecond: Math.round(n / secs), errorRate: n ? +(err / n).toFixed(4) : 0,
    p50: pct(all, 50), p95: pct(all, 95), p99: pct(all, 99), ordersPlaced: stage.ordersPlaced, ordersDelivered: stage.ordersDelivered,
    orderFailures: stage.orderFailures, serverCpuMaxPct: Math.max(0, ...mine.map((s) => s.cpu)), serverCpuAvgPct: mine.length ? Math.round(mine.reduce((a, s) => a + s.cpu, 0) / mine.length) : 0,
    serverRssMaxMb: Math.max(0, ...mine.map((s) => s.rssMb)), pgConnectionsMax: Math.max(0, ...mine.map((s) => s.pgConnections ?? 0)), groups,
  };
  stageResults.push(res);
  console.log(`[${res.stage}] ${res.requestsPerSecond} req/s, p50 ${res.p50} ms, p95 ${res.p95} ms, p99 ${res.p99} ms, errors ${(res.errorRate * 100).toFixed(2)}%, orders ${res.ordersPlaced} placed / ${res.ordersDelivered} delivered, server CPU avg ${res.serverCpuAvgPct}% max ${res.serverCpuMaxPct}%, RAM ${res.serverRssMaxMb} MB, DB conns ${res.pgConnectionsMax}`);
  fs.writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), base: BASE, stageSeconds: STAGE_S, orderShare: ORDER_SHARE, stages: stageResults }, null, 1));
  return res;
}

// ---------- run ----------
const sampler = setInterval(sampleServer, 3000);
const background = [...stores.map((s, i) => storeWorker(s, i)), ...FX.drivers.map((p, i) => driverWorker(p, i)), ...FX.ops.map((p, i) => opsWorker(p, i))];
let running = 0;
const vus = [];
for (const target of STAGES) {
  stage = { name: `${target} customers`, t0: Date.now(), groups: {}, ordersPlaced: 0, ordersDelivered: 0, orderFailures: {} };
  const ramp = Math.min(30000, STAGE_S * 250);
  for (; running < target; running++) vus.push(customer(running, Math.random() * ramp));
  await sleep(STAGE_S * 1000);
  const res = closeStage();
  if (res.p95 > STOP_P95_MS || res.errorRate > STOP_ERR) { console.log(`stopping: limit reached at ${target} customers (p95 ${res.p95} ms, errors ${(res.errorRate * 100).toFixed(1)}%)`); break; }
}
stopping = true;
clearInterval(sampler);
console.log(`report written to ${OUT}`);
setTimeout(() => process.exit(0), 20000);
await Promise.race([Promise.allSettled([...vus, ...background]), sleep(20000)]);
process.exit(0);

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupAlertsByOrder } from './group.ts';

const alert = (id: string, orderId: string | null, extra: Record<string, unknown> = {}) => ({
  id, category: 'NEW_ORDER', priority: 'HIGH', orderId, orderNumber: orderId ? `HT-${orderId}` : null, detail: null,
  openedAt: '2026-11-29T10:00:00Z', acknowledgedAt: null, acknowledgedBy: null, resolvedAt: null, resolution: null, pushRounds: 0, href: '/x',
  ...extra,
}) as any;

test('alerts of one order become ONE card; driver alerts stay on their own', () => {
  const groups = groupAlertsByOrder([
    alert('a1', '117', { category: 'ACCEPTANCE_OVERDUE', priority: 'CRITICAL', pendingParts: [{ segmentId: 's1' }] }),
    alert('d1', null, { category: 'DRIVER_LONG_SHIFT' }),
    alert('a2', '117', { pendingParts: [{ segmentId: 's1' }] }),
    alert('a3', '115'),
  ]);
  assert.equal(groups.length, 3);
  assert.deepEqual(groups[0].groupIds, ['a1', 'a2']);
  assert.equal(groups[0].also.length, 1);
  assert.equal(groups[0].pendingParts!.length, 1, 'each store part once');
  assert.equal(groups[0].priority, 'CRITICAL');
});

test('a group is seen only when every alert is; PD-038: an order waiting for the customer keeps its store actions', () => {
  const [g] = groupAlertsByOrder([
    alert('a1', '9', { acknowledgedAt: '2026-11-29T10:01:00Z', pendingParts: [{ segmentId: 's1' }] }),
    alert('a2', '9', { priceHold: 'AWAITING_CUSTOMER' }),
  ]);
  assert.equal(g.acknowledgedAt, null);
  assert.equal(g.priceHold, 'AWAITING_CUSTOMER');
  assert.equal(g.pendingParts!.length, 1);
});

test('PD-037: an order not held (price acceptance off) keeps its store actions while the price is entered', () => {
  const [g] = groupAlertsByOrder([
    alert('a1', '10', { pendingParts: [{ segmentId: 's1' }] }),
    alert('a2', '10', { priceHold: 'PRICE_NEEDED' }),
  ]);
  assert.equal(g.priceHold, 'PRICE_NEEDED');
  assert.equal(g.pendingParts!.length, 1);
});

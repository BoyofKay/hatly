import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesWorkspaceQueue, isActiveWorkspaceOrder, type WorkspaceRow } from './workspace-queues.ts';
const base: WorkspaceRow = { id: 'order', status: 'PREPARING', reason: 'PREPARING', segments: [{ status: 'PREPARING' }], fulfillmentType: 'DELIVERY' };
test('independent active blockers are discoverable even when the primary reason is preparation', () => {
  const row = { ...base, priceHold: 'PRICE_NEEDED', unverifiedTransfer: true, exceptions: [{ id: 'case', status: 'OPEN', type: 'ITEM_UNAVAILABLE' }] };
  for (const q of ['urgent', 'PRICE', 'VERIFY_TRANSFER', 'EXCEPTIONS', 'STORES', 'PREPARING'] as const) assert.equal(matchesWorkspaceQueue(row, q), true, q);
  assert.equal(matchesWorkspaceQueue(row, 'NEEDS_DRIVER'), false);
});
test('terminal orders never appear in processing even with open exceptions or transfer work', () => {
  for (const status of ['FAILED_DELIVERY', 'DELIVERED', 'CANCELLED', 'COLLECTED']) {
    const row = { ...base, status, priceHold: 'PRICE_NEEDED' };
    assert.equal(isActiveWorkspaceOrder(row), false);
    assert.equal(matchesWorkspaceQueue(row, 'urgent'), false);
    assert.equal(matchesWorkspaceQueue(row, 'all'), false);
  }
});
test('bulk assignment relies only on the existing assignable reason', () => {
  assert.equal(matchesWorkspaceQueue({ ...base, openDispatchAlerts: ['ASSIGNMENT_ERROR'] }, 'NEEDS_DRIVER'), false);
  assert.equal(matchesWorkspaceQueue({ ...base, status: 'READY_FOR_PICKUP', reason: 'NEEDS_DRIVER' }, 'NEEDS_DRIVER'), true);
});

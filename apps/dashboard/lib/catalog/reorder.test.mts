import test from 'node:test';
import assert from 'node:assert/strict';
import { menuOrder, moveItem } from './reorder.ts';

test('moveItem moves one item and keeps the rest in order', () => {
  assert.deepEqual(moveItem(['a', 'b', 'c', 'd'], 0, 2), ['b', 'c', 'a', 'd']);
  assert.deepEqual(moveItem(['a', 'b', 'c', 'd'], 3, 0), ['d', 'a', 'b', 'c']);
  assert.deepEqual(moveItem(['a', 'b'], 1, 1), ['a', 'b']);
  assert.deepEqual(moveItem(['a', 'b'], 0, 5), ['a', 'b']);
});

test('menuOrder groups products by category order, then their own order; ties keep the server order', () => {
  const cats = [{ id: 'drinks' }, { id: 'mains' }];
  const ps = [
    { id: 'burger', categoryId: 'mains', sortOrder: 2 },
    { id: 'cola', categoryId: 'drinks', sortOrder: 0 },
    { id: 'pizza', categoryId: 'mains', sortOrder: 1 },
    { id: 'tea', categoryId: 'drinks', sortOrder: 0 },
  ];
  assert.deepEqual(menuOrder(ps, cats).map((p) => p.id), ['cola', 'tea', 'pizza', 'burger']);
});

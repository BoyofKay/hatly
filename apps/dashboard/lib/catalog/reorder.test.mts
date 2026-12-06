import test from 'node:test';
import assert from 'node:assert/strict';
import { menuOrder, moveItem, moveMany, rangeOf } from './reorder.ts';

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

test('moveMany moves the selected rows together, keeping their order, next to the target', () => {
  const l = ['a', 'b', 'c', 'd', 'e', 'f'];
  assert.deepEqual(moveMany(l, ['b', 'd'], 'f'), ['a', 'c', 'e', 'f', 'b', 'd']); // downwards: after the target
  assert.deepEqual(moveMany(l, ['e', 'c'], 'a'), ['c', 'e', 'a', 'b', 'd', 'f']); // upwards: before it; list order kept
  assert.deepEqual(moveMany(l, ['b', 'c'], 'c'), l); // target inside the selection
  assert.deepEqual(moveMany(l, [], 'c'), l);
  assert.deepEqual(moveMany(l, ['a'], 'zz'), l);
});

test('rangeOf returns the rows between two clicks, either direction', () => {
  assert.deepEqual(rangeOf(['a', 'b', 'c', 'd'], 'd', 'b'), ['b', 'c', 'd']);
  assert.deepEqual(rangeOf(['a', 'b'], 'x', 'b'), ['b']);
});

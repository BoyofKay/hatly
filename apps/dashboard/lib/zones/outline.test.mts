import test from 'node:test';
import assert from 'node:assert/strict';
import { labelPoint, pointInPolygon, polygonsOverlap, selfCrosses, type LatLng } from './outline.ts';

const sq = (y: number, x: number, s = 1): LatLng[] => [[y, x], [y, x + s], [y + s, x + s], [y + s, x]];

test('pointInPolygon: inside, outside, and on the border', () => {
  assert.equal(pointInPolygon([0.5, 0.5], sq(0, 0)), true);
  assert.equal(pointInPolygon([1.5, 0.5], sq(0, 0)), false);
  assert.equal(pointInPolygon([0, 0.5], sq(0, 0)), true);
  assert.equal(pointInPolygon([0.5, 0.5], [[0, 0], [1, 1]]), false);
});

test('polygonsOverlap: crossing borders and containment overlap; a shared border or a gap does not', () => {
  assert.equal(polygonsOverlap(sq(0, 0), sq(0.5, 0.5)), true);
  assert.equal(polygonsOverlap(sq(0, 0, 3), sq(1, 1)), true);
  assert.equal(polygonsOverlap(sq(0, 0), sq(0, 1)), false);
  assert.equal(polygonsOverlap(sq(0, 0), sq(5, 5)), false);
  assert.equal(polygonsOverlap(sq(0, 0), sq(0, 0)), true); // drawn twice on top of each other
  assert.equal(polygonsOverlap(sq(0, 0, 2), [[0, 1], [1, 2], [2, 1], [1, 0]]), true); // corners on the other's border
});

test('selfCrosses spots a bow tie, not a normal shape', () => {
  assert.equal(selfCrosses(sq(0, 0)), false);
  assert.equal(selfCrosses([[0, 0], [1, 1], [1, 0], [0, 1]]), true);
});

test('labelPoint is the average corner', () => {
  assert.deepEqual(labelPoint(sq(0, 0, 2)), [1, 1]);
});

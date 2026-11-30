import test from 'node:test';
import assert from 'node:assert/strict';
import { environmentForHost, qaTitle } from './environment.ts';

test('the QA address is QA; the real admin address is Production; anything else is local (no banner)', () => {
  assert.equal(environmentForHost('sales.hatly.dev'), 'qa');
  assert.equal(environmentForHost('SALES.hatly.dev:443'), 'qa');
  assert.equal(environmentForHost('admin.hatly.dev'), 'production');
  assert.equal(environmentForHost('localhost:3001'), 'local');
  assert.equal(environmentForHost(undefined), 'local');
});

test('the tab title carries the QA marker exactly once', () => {
  assert.equal(qaTitle('Hatly Dashboard'), '[QA] Hatly Dashboard');
  assert.equal(qaTitle('[QA] Hatly Dashboard'), '[QA] Hatly Dashboard');
});

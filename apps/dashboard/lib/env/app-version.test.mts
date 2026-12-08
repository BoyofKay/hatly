import test from 'node:test';
import assert from 'node:assert/strict';
import { versionText } from './app-version.ts';

test('a release id becomes date · short commit; anything else is "dev"', () => {
  assert.equal(versionText('20261207T170026Z-ba37d531b7eb'), '2026.12.07 · ba37d53');
  assert.equal(versionText(' 20261207T170509Z-828c8b4c53e3 '), '2026.12.07 · 828c8b4');
  assert.equal(versionText('local'), 'dev');
  assert.equal(versionText(''), 'dev');
  assert.equal(versionText(undefined), 'dev');
});

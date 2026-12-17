import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseCode, versionText } from './app-version.ts';

test('a release id becomes a readable Cairo date and time; anything else is "dev"', () => {
  assert.equal(versionText('20261207T170026Z-ba37d531b7eb'), '7 Dec 2026, 7:00 pm');
  assert.match(versionText('20261216T191846Z-5fdb9401fb4c', 'ar'), /ديسمبر/);
  assert.equal(versionText(' 20261207T170509Z-828c8b4c53e3 '), '7 Dec 2026, 7:05 pm');
  assert.equal(versionText('local'), 'dev');
  assert.equal(versionText(''), 'dev');
  assert.equal(versionText(undefined), 'dev');
  assert.equal(releaseCode('20261207T170026Z-ba37d531b7eb'), 'ba37d53');
  assert.equal(releaseCode('local'), null);
});

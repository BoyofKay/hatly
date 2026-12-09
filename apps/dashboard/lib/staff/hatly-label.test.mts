import test from 'node:test';
import assert from 'node:assert/strict';
import { hatlyLabel } from './hatly-label.ts';

test('staff labels: English as sent, the brand in Arabic, other names untouched (PD-028 A)', () => {
  assert.equal(hatlyLabel('Hatly – Mona', 'en'), 'Hatly – Mona');
  assert.equal(hatlyLabel('Hatly – Mona', 'ar'), 'هاتلي – Mona');
  assert.equal(hatlyLabel('Hatly', 'ar'), 'هاتلي');
  assert.equal(hatlyLabel('Hatlyville store', 'ar'), 'Hatlyville store');
  assert.equal(hatlyLabel(null, 'ar'), null);
});

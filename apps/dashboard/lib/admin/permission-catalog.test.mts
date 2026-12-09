import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PERMISSION_GROUPS, groupPermissions, permissionInfo } from './permission-catalog.ts';

// The server's own list: every enum value, minus the retired ones (backend permission.enum.ts).
const source = readFileSync(new URL('../../../backend/src/modules/permissions/permission.enum.ts', import.meta.url), 'utf8');
const all = [...source.matchAll(/^\s+([A-Z_]+) = '\1',/gm)].map((m) => m[1]);
const retiredBlock = /RETIRED_PERMISSIONS[^=]*=\s*new Set\(\[([^\]]*)\]/.exec(source)?.[1] ?? '';
const retired = [...retiredBlock.matchAll(/Permission\.([A-Z_]+)/g)].map((m) => m[1]);
const grantable = all.filter((p) => !retired.includes(p));

test('every permission the server can give has an English and Arabic name and description, exactly once', () => {
  assert.ok(grantable.length > 60);
  const listed = PERMISSION_GROUPS.flatMap((g) => g.items.map((i) => i.code));
  assert.deepEqual([...listed].sort(), [...grantable].sort());
  for (const g of PERMISSION_GROUPS) for (const i of g.items) {
    assert.ok(i.name[0] && i.name[1] && i.description[0] && i.description[1], i.code);
    assert.match(i.name[1] + i.description[1], /[؀-ۿ]/, `${i.code} Arabic`);
  }
});

test('grouping keeps catalogue order and puts unknown codes last', () => {
  const groups = groupPermissions(['MANAGE_OFFERS', 'VIEW_ORDERS', 'SOMETHING_NEW']);
  assert.deepEqual(groups.map((g) => g.key), ['orders', 'marketing', 'other']);
  assert.equal(permissionInfo('SOMETHING_NEW').name[0], 'SOMETHING_NEW');
});

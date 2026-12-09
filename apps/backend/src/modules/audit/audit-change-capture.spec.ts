import { auditTableFor, diffRows } from './audit-change-capture';
import { AdminAuditService } from './admin-audit.service';

const ID = '4a5db5cb-ced8-42f4-97a9-6dbddd3fa9a4';

describe('audit change capture (Step C)', () => {
  it('maps a single-record route to its table, only by uuid :id', () => {
    expect(auditTableFor('/api/v1/admin/offers/:id', { id: ID })).toEqual({ table: 'offers', id: ID });
    expect(auditTableFor('/api/v1/admin/offers/:id/pause', { id: ID })).toEqual({ table: 'offers', id: ID });
    expect(auditTableFor('/api/v1/vendor/products/:id', { id: ID })).toEqual({ table: 'products', id: ID });
    expect(auditTableFor('/api/v1/admin/offers/:id', { id: "1; DROP TABLE x" })).toBeNull();
    expect(auditTableFor('/api/v1/admin/offers', {})).toBeNull();
    expect(auditTableFor('/api/v1/admin/unknown/:id', { id: ID })).toBeNull();
    expect(auditTableFor('/api/v1/admin/users/:userId/permissions', { userId: ID })).toBeNull();
  });

  it('lists changed fields before → after, hides personal details, drops secrets and bookkeeping', () => {
    const before = { id: ID, name: 'Pizza', price: '50.00', phone: '010', password_hash: 'a', updated_at: '1', is_active: true, tags: ['a'] };
    const after = { id: ID, name: 'Pizza XL', price: '60.00', phone: '011', password_hash: 'b', updated_at: '2', is_active: true, tags: ['a', 'b'] };
    expect(diffRows(before, after)).toEqual([
      { field: 'name', before: 'Pizza', after: 'Pizza XL' },
      { field: 'price', before: '50.00', after: '60.00' },
      { field: 'phone', before: null, after: null, hidden: true },
      { field: 'tags', before: '["a"]', after: '["a","b"]' },
    ]);
  });

  it('records nothing when there is no before, nothing changed, or the row was deleted', () => {
    expect(diffRows(null, { a: 1 })).toEqual([]);
    expect(diffRows({ a: 1 }, { a: 1 })).toEqual([]);
    expect(diffRows({ a: 1 }, null)).toEqual([]);
  });

  it('long values are shortened', () => {
    const [c] = diffRows({ note: 'x' }, { note: 'y'.repeat(500) });
    expect(c.after!.length).toBeLessThanOrEqual(121);
  });

  it('sanitize keeps the change list and still drops secret-looking fields', () => {
    const out = AdminAuditService.sanitize({ route: '/x', changes: [{ field: 'price', before: '1', after: '2' }, { field: 'api_key', before: 'k', after: 'k2' }], token: 't' });
    expect(out).toEqual({ route: '/x', changes: [{ field: 'price', before: '1', after: '2' }] });
  });
});

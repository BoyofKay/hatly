import { priceDeclineScope } from './price-decline-scope';

const seg = (id: string, items: Array<{ id: string; productId: string | null; removedAt?: Date | null }>, extra: Record<string, unknown> = {}) => ({
  id, status: 'PENDING', groupType: 'CATALOG', vendorNameSnapshot: `Store ${id}`, items, ...extra,
});

describe('priceDeclineScope (owner 2026-12-13: a decline removes only the custom items)', () => {
  it('a store with menu items and a custom item: only the custom item leaves; nothing is cancelled', () => {
    expect(priceDeclineScope([seg('a', [{ id: 'm1', productId: 'p1' }, { id: 'c1', productId: null }]), seg('b', [{ id: 'm2', productId: 'p2' }])])).toEqual({
      partial: true, cancelSegmentIds: [], removeItems: [{ segmentId: 'a', itemIds: ['c1'] }], declinedSegmentIds: ['a'], declinedStoreNames: ['Store a'],
    });
  });
  it('a store with only custom items is cancelled; the other store continues', () => {
    expect(priceDeclineScope([seg('a', [{ id: 'c1', productId: null }]), seg('b', [{ id: 'm2', productId: 'p2' }])])).toMatchObject({ partial: true, cancelSegmentIds: ['a'], removeItems: [] });
  });
  it('no menu item would be left: the whole order is cancelled', () => {
    expect(priceDeclineScope([seg('a', [{ id: 'c1', productId: null }]), seg('b', [{ id: 'c2', productId: null }])]).partial).toBe(false);
    expect(priceDeclineScope([seg('a', [{ id: 'c1', productId: null }, { id: 'm1', productId: 'p1', removedAt: new Date() }])]).partial).toBe(false);
  });
  it('a Hatly / Wasaly request is always the whole order; a cancelled part is ignored', () => {
    expect(priceDeclineScope([seg('h', [{ id: 'x', productId: null }], { groupType: 'AD_HOC_SERVICE' })]).partial).toBe(false);
    expect(priceDeclineScope([seg('a', [{ id: 'm1', productId: 'p1' }], { status: 'CANCELLED' }), seg('b', [{ id: 'c1', productId: null }])]).partial).toBe(false);
  });
});

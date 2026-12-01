import { sameOptionGroup } from './menu-import.service';

const values = [{ name: 'Single', nameAr: 'سنجل', priceDeltaMinor: 0 }, { name: 'Double', nameAr: 'دبل', priceDeltaMinor: 4000 }];
/** As stored. */
const saved = { name: 'Size', nameAr: 'الحجم', isRequired: true, allowsMultiple: false, minSelections: 1, maxSelections: null as number | null, values };
/** As read from the sheet (an empty max is "not given"). */
const sheet = { name: 'Size', nameAr: 'الحجم', isRequired: true, allowsMultiple: false, minSelections: 1 as number | undefined, maxSelections: undefined as number | undefined, values };

describe('menu sheet — a saved option group re-uploaded unchanged is recognised (owner request 2026-12-01)', () => {
  it('same group (any choice order, case of the group name, limits written or left to the defaults) → unchanged', () => {
    expect(sameOptionGroup({ ...sheet, values: [...saved.values].reverse() }, saved)).toBe(true);
    expect(sameOptionGroup({ ...sheet, name: 'size', minSelections: undefined, maxSelections: undefined }, saved)).toBe(true);
  });
  it('a different price, Arabic name, choice or setting → not the same', () => {
    expect(sameOptionGroup({ ...sheet, values: [saved.values[0], { ...saved.values[1], priceDeltaMinor: 4500 }] }, saved)).toBe(false);
    expect(sameOptionGroup({ ...sheet, nameAr: 'المقاس' }, saved)).toBe(false);
    expect(sameOptionGroup({ ...sheet, values: [saved.values[0]] }, saved)).toBe(false);
    expect(sameOptionGroup({ ...sheet, allowsMultiple: true, maxSelections: 2 }, saved)).toBe(false);
  });
});

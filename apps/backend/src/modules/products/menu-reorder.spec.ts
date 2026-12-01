import { BadRequestException, NotFoundException } from '@nestjs/common';
import { assertSameSet } from './products.service';

describe('menu drag to sort — the new order must list every current item exactly once', () => {
  it('accepts the same items in any order', () => {
    expect(() => assertSameSet(['a', 'b', 'c'], ['c', 'a', 'b'], 'products')).not.toThrow();
  });
  it('refuses a missing, extra or duplicated item (the menu changed meanwhile)', () => {
    expect(() => assertSameSet(['a', 'b'], ['a'], 'products')).toThrow(BadRequestException);
    expect(() => assertSameSet(['a', 'b'], ['a', 'b', 'x'], 'products')).toThrow(BadRequestException);
    expect(() => assertSameSet(['a', 'b'], ['a', 'x'], 'products')).toThrow(BadRequestException);
    expect(() => assertSameSet(['a', 'b'], ['a', 'a'], 'products')).toThrow(BadRequestException);
  });
  it('an empty or unknown list is "not found"', () => {
    expect(() => assertSameSet([], ['a'], 'categories')).toThrow(NotFoundException);
  });
});

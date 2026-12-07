import { piecesToNextRound, planBuyXGetY } from './buy-x-get-y';

const rule = (buy: number, get: number, pct: number, extra: Record<string, number | null> = {}) => ({ buyQuantity: buy, getQuantity: get, getDiscountPercent: pct, ...extra });

describe('Buy X get Y (PD-027)', () => {
  it('buy 1 get 1 free: the cheaper piece is free', () => {
    const p = planBuyXGetY([{ cartItemId: 'a', quantity: 1, unitPriceMinor: 10000 }, { cartItemId: 'b', quantity: 1, unitPriceMinor: 8000 }], rule(1, 1, 100));
    expect(p.totalDiscountMinor).toBe(8000);
    expect(p.lines.get('b')).toEqual({ pieces: 1, discountMinor: 8000 });
    expect(p.lines.has('a')).toBe(false);
  });

  it('repeats per round, cheapest pieces first; an incomplete round gives nothing', () => {
    // 5 pieces under 1+1 → 2 rounds → the 2 cheapest pieces free
    const p = planBuyXGetY([{ cartItemId: 'a', quantity: 3, unitPriceMinor: 5000 }, { cartItemId: 'b', quantity: 2, unitPriceMinor: 3000 }], rule(1, 1, 100));
    expect(p.rounds).toBe(2);
    expect(p.lines.get('b')).toEqual({ pieces: 2, discountMinor: 6000 });
    expect(planBuyXGetY([{ cartItemId: 'a', quantity: 1, unitPriceMinor: 5000 }], rule(1, 1, 100)).totalDiscountMinor).toBe(0);
  });

  it('50% off the second piece, and the 3rd piece free (buy 2 get 1)', () => {
    expect(planBuyXGetY([{ cartItemId: 'a', quantity: 2, unitPriceMinor: 4500 }], rule(1, 1, 50)).totalDiscountMinor).toBe(2250);
    const p = planBuyXGetY([{ cartItemId: 'a', quantity: 3, unitPriceMinor: 6000 }], rule(2, 1, 100));
    expect(p.totalDiscountMinor).toBe(6000);
    expect(p.pieces).toBe(1);
  });

  it('respects the per-order rounds, the pieces still allowed and the budget', () => {
    const lines = [{ cartItemId: 'a', quantity: 6, unitPriceMinor: 1000 }];
    expect(planBuyXGetY(lines, rule(1, 1, 100, { maxRoundsPerOrder: 1 })).totalDiscountMinor).toBe(1000);
    expect(planBuyXGetY(lines, rule(1, 1, 100, { maxDiscountedPieces: 2 })).totalDiscountMinor).toBe(2000);
    expect(planBuyXGetY(lines, rule(1, 1, 100, { budgetLeftMinor: 2500 })).totalDiscountMinor).toBe(2000);
    expect(planBuyXGetY(lines, rule(1, 1, 100, { maxDiscountedPieces: 0 })).totalDiscountMinor).toBe(0);
  });

  it('rounds the discount of a piece and never passes its price', () => {
    expect(planBuyXGetY([{ cartItemId: 'a', quantity: 2, unitPriceMinor: 999 }], rule(1, 1, 33)).totalDiscountMinor).toBe(330);
  });

  it('tells how many more pieces complete the next round', () => {
    expect(piecesToNextRound(1, 1, 1)).toBe(1);
    expect(piecesToNextRound(2, 1, 1)).toBe(2);
    expect(piecesToNextRound(2, 2, 1)).toBe(1);
    expect(piecesToNextRound(0, 2, 1)).toBe(3);
  });
});

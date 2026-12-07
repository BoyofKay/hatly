/**
 * PD-027 (owner 2026-12-07) — Buy X get Y at Z% off. Pure (no I/O) so the rule is tested on its own.
 *
 *  - The qualifying pieces of the cart (every unit of every eligible line, each at the price the customer pays for it, options included)
 *    form rounds of X + Y pieces. Each complete round gives Y pieces the discount: buy 4 under "buy 1 get 1" → 2 pieces discounted.
 *  - The discounted pieces are always the CHEAPEST qualifying pieces of the cart (owner: the cheapest piece gets the discount).
 *  - Limits, all optional: rounds per order (the offer's "per order" limit), discounted pieces still allowed (per customer / overall),
 *    and the budget left (a piece that would pass it is not discounted).
 *  - The discount of one piece is Z% of its price, rounded to the nearest piastre; never more than the piece.
 */
export interface BxgyLine {
  cartItemId: string;
  quantity: number;
  unitPriceMinor: number;
}

export interface BxgyRule {
  buyQuantity: number;
  getQuantity: number;
  getDiscountPercent: number;
  maxRoundsPerOrder?: number | null;
  maxDiscountedPieces?: number | null;
  budgetLeftMinor?: number | null;
}

export interface BxgyPlan {
  rounds: number;
  pieces: number;
  totalDiscountMinor: number;
  /** Per cart line: discounted pieces and their discount. Lines with no discounted piece are absent. */
  lines: Map<string, { pieces: number; discountMinor: number }>;
}

export function planBuyXGetY(lines: BxgyLine[], rule: BxgyRule): BxgyPlan {
  const empty: BxgyPlan = { rounds: 0, pieces: 0, totalDiscountMinor: 0, lines: new Map() };
  const x = Math.floor(rule.buyQuantity);
  const y = Math.floor(rule.getQuantity);
  const pct = Math.min(100, Math.max(0, Math.floor(rule.getDiscountPercent)));
  if (x < 1 || y < 1 || pct <= 0) return empty;

  const units: Array<{ cartItemId: string; price: number }> = [];
  for (const l of lines) {
    const price = Math.max(0, Math.floor(l.unitPriceMinor));
    for (let i = 0; i < Math.max(0, Math.floor(l.quantity)); i++) units.push({ cartItemId: l.cartItemId, price });
  }
  let rounds = Math.floor(units.length / (x + y));
  if (rule.maxRoundsPerOrder != null) rounds = Math.min(rounds, Math.max(0, rule.maxRoundsPerOrder));
  let pieces = rounds * y;
  if (rule.maxDiscountedPieces != null) pieces = Math.min(pieces, Math.max(0, rule.maxDiscountedPieces));
  if (pieces <= 0) return empty;

  // Cheapest first (ties: the cart line order, so the result is stable).
  const order = new Map(lines.map((l, i) => [l.cartItemId, i]));
  units.sort((a, b) => a.price - b.price || (order.get(a.cartItemId)! - order.get(b.cartItemId)!));

  const out = new Map<string, { pieces: number; discountMinor: number }>();
  let total = 0;
  let given = 0;
  for (const u of units) {
    if (given >= pieces) break;
    const d = Math.min(u.price, Math.round((u.price * pct) / 100));
    if (d <= 0) {
      given++; // a free piece still counts as one of the round's pieces
      continue;
    }
    if (rule.budgetLeftMinor != null && total + d > rule.budgetLeftMinor) break;
    total += d;
    given++;
    const e = out.get(u.cartItemId) ?? { pieces: 0, discountMinor: 0 };
    e.pieces += 1;
    e.discountMinor += d;
    out.set(u.cartItemId, e);
  }
  if (total <= 0) return empty;
  const discountedPieces = [...out.values()].reduce((t, e) => t + e.pieces, 0);
  return { rounds: Math.ceil(discountedPieces / y), pieces: discountedPieces, totalDiscountMinor: total, lines: out };
}

/** How many more qualifying pieces complete the next round (for "add 1 more to get…"), given the pieces already in the cart. */
export function piecesToNextRound(qualifyingPieces: number, buyQuantity: number, getQuantity: number): number {
  const size = buyQuantity + getQuantity;
  const r = qualifyingPieces % size;
  return r === 0 ? size : size - r;
}

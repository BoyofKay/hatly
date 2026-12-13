import { mayContinueWithoutPrice, totalsWithoutPrice, unpricedStoreCustomItemCount } from './hatly-no-price';

describe('PD-042 Hatly request without a price', () => {
  const off = { hasPendingAdHocPricing: true, priceAcknowledgementOnly: true, requiresPriceConfirmation: false };

  it('may continue only when the switch was OFF and no store custom item is unpriced', () => {
    expect(mayContinueWithoutPrice(off, 0)).toBe(true);
    expect(mayContinueWithoutPrice(off, 1)).toBe(false); // a registered store's custom item still needs its price
    expect(mayContinueWithoutPrice({ ...off, priceAcknowledgementOnly: false, requiresPriceConfirmation: true }, 0)).toBe(false); // switch ON
    expect(mayContinueWithoutPrice({ ...off, requiresPriceConfirmation: true }, 0)).toBe(false);
    expect(mayContinueWithoutPrice({ ...off, priceAcknowledgementOnly: null }, 0)).toBe(false); // an older order
    expect(mayContinueWithoutPrice({ ...off, hasPendingAdHocPricing: false }, 0)).toBe(false); // nothing to price
  });

  it('totals count the unpriced goods as 0: fee − discount, then the wallet', () => {
    expect(totalsWithoutPrice({ subtotalMinor: 0, deliveryFeeMinor: 1500 })).toEqual({ totalMinor: 1500, amountDueMinor: 1500 });
    expect(totalsWithoutPrice({ subtotalMinor: '2000', deliveryFeeMinor: '1500', discountMinor: '500', walletAmountMinor: '700' })).toEqual({ totalMinor: 3000, amountDueMinor: 2300 });
    expect(totalsWithoutPrice({ subtotalMinor: 0, deliveryFeeMinor: 1000, discountMinor: 3000, walletAmountMinor: 100 })).toEqual({ totalMinor: 0, amountDueMinor: 0 });
    expect(totalsWithoutPrice({ subtotalMinor: 0, deliveryFeeMinor: null })).toBeNull();
  });

  it('counts unpriced store custom items through the given query', async () => {
    const query = jest.fn().mockResolvedValue([{ n: 2 }]);
    expect(await unpricedStoreCustomItemCount(query, 'o1')).toBe(2);
    expect(query.mock.calls[0][1]).toEqual(['o1']);
    expect(await unpricedStoreCustomItemCount(jest.fn().mockResolvedValue([]), 'o1')).toBe(0);
  });
});

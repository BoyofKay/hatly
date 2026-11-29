import { HatlyServicePricingService, RouteEndpoint } from './hatly-service-pricing.service';
import { AdHocServiceType } from '../cart/ad-hoc-service-type.enum';
import { AddressMode } from '../addresses/address-mode';

/**
 * Owner decision 2026-11-29: Hatly / Wasally are ALWAYS priced on the route From → To (no longer by the address's zone fee): the road
 * distance when a routing service is connected, else the straight-line distance × 1.3 — same rate per 100 m, minimum and rounding — then
 * × HATLY_SERVICE_DELIVERY_FEE_MULTIPLIER once.
 */
function buildHarness(opts: { multiplier?: number; road?: boolean } = {}) {
  const multiplier = opts.multiplier ?? 1.5;
  const businessConfigService = { getHatlyServiceDeliveryFeeMultiplier: jest.fn(async () => multiplier) };
  const roadBase = { rawDistanceMeters: 1840, roundedDistanceMeters: 1800, pricePer100mMinorUsed: 100, minimumDeliveryFeeMinorUsed: 1500, baseFeeMinor: 2000 };
  const lineBase = { ...roadBase, rawDistanceMeters: 2392, roundedDistanceMeters: 2400, baseFeeMinor: 2400, distanceMethod: 'STRAIGHT_LINE', roadFactorUsed: 1.3 };
  const deliveryFee = {
    roadDistancePricingAvailable: opts.road ?? false,
    calculateRouteBaseFee: jest.fn(async () => roadBase),
    straightLineRouteBaseFee: jest.fn(async () => lineBase),
  };
  return { service: new HatlyServicePricingService(businessConfigService as any, deliveryFee as any), deliveryFee };
}

const origin: RouteEndpoint = { latitude: 30.415, longitude: 31.565, label: 'Corner Pharmacy', source: 'CUSTOMER' };
const destination: RouteEndpoint = { latitude: 30.43, longitude: 31.58, label: 'Home', source: 'ADDRESS' };
const buy = (extra: object = {}) => ({ serviceType: AdHocServiceType.BUY_FROM_PLACE, origin, destination, deliveryZone: { id: 'z', deliveryFeeMinor: 1500 }, ...extra });
const deliver = (extra: object = {}) => ({ ...buy(), serviceType: AdHocServiceType.DELIVER_TO_PLACE, ...extra });

describe('HatlyServicePricingService — priced on the route From → To (owner 2026-11-29)', () => {
  it('no routing service: straight line × 1.3 priced per 100 m, × multiplier once; the zone fee is not used', async () => {
    const { service, deliveryFee } = buildHarness();
    const charge = await service.calculateCharge(buy({ addressMode: AddressMode.MANUAL }));
    expect(deliveryFee.straightLineRouteBaseFee).toHaveBeenCalledWith(origin, destination);
    expect(deliveryFee.calculateRouteBaseFee).not.toHaveBeenCalled();
    expect(charge).toMatchObject({ chargeMinor: 3600, baseFeeMinor: 2400, multiplierUsed: 1.5, pricingSource: 'DISTANCE', distanceMethod: 'STRAIGHT_LINE', roadFactorUsed: 1.3, service: 'HATLY', route: { origin, destination } });
    expect(charge.zoneDeliveryFeeMinorUsed).toBeUndefined();
  });

  it('with a routing service: the real road distance', async () => {
    const { service, deliveryFee } = buildHarness({ road: true });
    const charge = await service.calculateCharge(deliver());
    expect(deliveryFee.calculateRouteBaseFee).toHaveBeenCalledWith(origin, destination);
    expect(charge).toMatchObject({ chargeMinor: 3000, baseFeeMinor: 2000, distanceMethod: 'ROAD', service: 'WASALLY' });
  });

  it('rounds a fractional multiplier result to an integer piastre', async () => {
    const { service } = buildHarness({ multiplier: 1.333 });
    expect((await service.calculateCharge(buy())).chargeMinor).toBe(Math.round(2400 * 1.333));
  });

  it('refuses a missing end instead of inventing one', async () => {
    const { service } = buildHarness();
    await expect(service.calculateCharge(buy({ origin: null }))).rejects.toMatchObject({ response: { details: { code: 'BUY_FROM_PLACE_PICKUP_REQUIRED' } } });
    await expect(service.calculateCharge(deliver({ origin: null }))).rejects.toMatchObject({ response: { details: { code: 'DELIVER_TO_PLACE_ORIGIN_REQUIRED' } } });
    await expect(service.calculateCharge(buy({ destination: null }))).rejects.toMatchObject({ response: { details: { code: 'SERVICE_DESTINATION_REQUIRED' } } });
  });
});

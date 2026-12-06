import { UnavailableMapProvider } from '../location/providers/unavailable-map.provider';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConflictException } from '@nestjs/common';
import { composeDeliveryFee, DeliveryFeeCalculationService, distanceFeeFormula, hubOf, isLongDistanceFromMeters } from './delivery-fee-calculation.service';

/**
 * Keys by the actual latitude/longitude values, not by object
 * identity — the real service always reconstructs plain
 * `{ latitude, longitude }` objects before calling MapProvider (see
 * DeliveryFeeCalculationService.calculate()'s leg-distance calls), so
 * any test metadata attached to an input object would be silently
 * dropped. Matching on coordinates is what the real call sites
 * actually preserve.
 */
function buildMapProvider(distances: Record<string, number>) {
  return {
    distanceAndEta: jest.fn(async (from: any, to: any) => {
      const key = `${from.latitude},${from.longitude}->${to.latitude},${to.longitude}`;
      if (!(key in distances)) {
        throw new Error(`no fixture distance for ${key}`);
      }
      return { distanceMeters: distances[key], etaSeconds: 0 };
    }),
  };
}

function point(lat: number, lng: number) {
  return { latitude: lat, longitude: lng };
}

function buildBusinessConfigService(values: Partial<Record<string, number>>) {
  return {
    getRequired: jest.fn(async (key: string) => {
      if (!(key in values)) {
        throw new NotFoundException({ details: { code: 'BUSINESS_CONFIG_NOT_SET' } });
      }
      return values[key];
    }),
    get: jest.fn(async (key: string, fallback: unknown) => (key in values ? values[key] : fallback)),
  };
}

const customer = point(0, 0);

describe('DeliveryFeeCalculationService', () => {
  it('single vendor: no additional-vendor fee, one leg (vendor->customer)', async () => {
    const branchA = { id: 'a', latitude: 1, longitude: 1 };
    const mapProvider = buildMapProvider({ '1,1->0,0': 840 });
    const businessConfig = buildBusinessConfigService({
      REGISTERED_VENDOR_PRICE_PER_100M_MINOR: 100,
      REGISTERED_VENDOR_MINIMUM_DELIVERY_FEE_MINOR: 500,
      REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR: 300,
    });
    const service = new DeliveryFeeCalculationService(mapProvider as any, businessConfig as any);

    const result = await service.calculate([branchA], customer);

    expect(result.roundedTotalDistanceMeters).toBe(900); // 840 -> rounds up (remainder 40 > 20)
    expect(result.additionalVendorChargeMinor).toBe(0); // single vendor: (1-1)=0
    expect(result.deliveryFeeMinor).toBe(900); // 9 * 100 = 900, above the 500 minimum
  });

  it('multi-vendor: sums legs in farthest-to-nearest order and applies the additional-vendor fee per extra vendor', async () => {
    // A is farthest (700m), B is nearer (300m) — pricing route must be A -> B -> Customer.
    const branchA = { id: 'a', latitude: 1, longitude: 1 };
    const branchB = { id: 'b', latitude: 2, longitude: 2 };
    const mapProvider = buildMapProvider({
      '1,1->0,0': 700,
      '2,2->0,0': 300,
      '1,1->2,2': 400,
    });
    const businessConfig = buildBusinessConfigService({
      REGISTERED_VENDOR_PRICE_PER_100M_MINOR: 100,
      REGISTERED_VENDOR_MINIMUM_DELIVERY_FEE_MINOR: 0,
      REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR: 300,
    });
    const service = new DeliveryFeeCalculationService(mapProvider as any, businessConfig as any);

    const result = await service.calculate([branchA, branchB], customer);

    expect(result.vendorSequence.map((s) => s.vendorBranchId)).toEqual(['a', 'b']); // farthest first
    expect(result.legDistancesMeters).toEqual([400, 300]); // a->b, then b->customer
    expect(result.rawTotalDistanceMeters).toBe(700);
    expect(result.roundedTotalDistanceMeters).toBe(700); // remainder 0
    expect(result.additionalVendorChargeMinor).toBe(300); // (2-1) * 300
    expect(result.deliveryFeeMinor).toBe(700 + 300); // distance fee + one additional-vendor charge
  });

  it('applies the configured minimum fee when the distance-based fee is lower', async () => {
    const branchA = { id: 'a', latitude: 1, longitude: 1 };
    const mapProvider = buildMapProvider({ '1,1->0,0': 100 });
    const businessConfig = buildBusinessConfigService({
      REGISTERED_VENDOR_PRICE_PER_100M_MINOR: 50, // distance fee would be 1*50=50
      REGISTERED_VENDOR_MINIMUM_DELIVERY_FEE_MINOR: 500, // minimum wins
      REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR: 0,
    });
    const service = new DeliveryFeeCalculationService(mapProvider as any, businessConfig as any);

    const result = await service.calculate([branchA], customer);
    expect(result.deliveryFeeMinor).toBe(500);
  });

  it('fails closed (never fabricates a fee) when MapProvider throws', async () => {
    const branchA = { id: 'a', latitude: 1, longitude: 1 };
    const mapProvider = {
      distanceAndEta: jest.fn(async () => {
        throw new Error('stub not implemented');
      }),
    };
    const businessConfig = buildBusinessConfigService({
      REGISTERED_VENDOR_PRICE_PER_100M_MINOR: 100,
      REGISTERED_VENDOR_MINIMUM_DELIVERY_FEE_MINOR: 0,
      REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR: 0,
    });
    const service = new DeliveryFeeCalculationService(mapProvider as any, businessConfig as any);

    await expect(service.calculate([branchA], customer)).rejects.toThrow(BadRequestException);
  });

  it('fails closed when a required BusinessConfig value has never been set — never defaults to 0', async () => {
    const branchA = { id: 'a', latitude: 1, longitude: 1 };
    const mapProvider = buildMapProvider({ '1,1->0,0': 500 });
    const businessConfig = buildBusinessConfigService({}); // nothing configured
    const service = new DeliveryFeeCalculationService(mapProvider as any, businessConfig as any);

    await expect(service.calculate([branchA], customer)).rejects.toThrow(NotFoundException);
  });

  it('rejects an empty vendor branch list', async () => {
    const service = new DeliveryFeeCalculationService({} as any, {} as any);
    await expect(service.calculate([], customer)).rejects.toThrow(BadRequestException);
  });

  it('breaks ties deterministically by vendorBranchId when two vendors are exactly equidistant', async () => {
    const branchZ = { id: 'z', latitude: 1, longitude: 1 };
    const branchA = { id: 'a', latitude: 2, longitude: 2 };
    const mapProvider = buildMapProvider({
      '1,1->0,0': 500,
      '2,2->0,0': 500, // exact tie
      '2,2->1,1': 100,
      '1,1->2,2': 100,
    });
    const businessConfig = buildBusinessConfigService({
      REGISTERED_VENDOR_PRICE_PER_100M_MINOR: 10,
      REGISTERED_VENDOR_MINIMUM_DELIVERY_FEE_MINOR: 0,
      REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR: 0,
    });
    const service = new DeliveryFeeCalculationService(mapProvider as any, businessConfig as any);

    // Passed in [z, a] order — result must still be sorted [a, z] by id
    // ascending, since distance alone can't break the tie.
    const result = await service.calculate([branchZ, branchA], customer);
    expect(result.vendorSequence.map((s) => s.vendorBranchId)).toEqual(['a', 'z']);
  });
});

describe('DeliveryFeeCalculationService — partial vendor cancellation (PD-002 / PD-003)', () => {
  const service = new DeliveryFeeCalculationService({} as any, {} as any);
  // A frozen breakdown of a 3-vendor order: base 2000 (= max(minimum, distance fee)), additional fee 500 per extra vendor.
  const snapshot = (vendors: number, base = 2000, additional = 500) => ({
    deliveryFeeMinor: base + additional * (vendors - 1),
    additionalVendorChargeMinor: additional * (vendors - 1),
    additionalVendorFeeMinorUsed: additional,
  });

  it('composeDeliveryFee is the one formula: base + additionalVendorFee * (vendorCount - 1)', () => {
    expect(composeDeliveryFee({ baseFeeMinor: 2000, additionalVendorFeeMinor: 500, vendorCount: 1 }).deliveryFeeMinor).toBe(2000);
    expect(composeDeliveryFee({ baseFeeMinor: 2000, additionalVendorFeeMinor: 500, vendorCount: 3 })).toEqual({
      additionalVendorChargeMinor: 1000,
      deliveryFeeMinor: 3000,
    });
  });

  it('2 vendors → 1: removes exactly one additional-vendor fee', () => {
    expect(service.recalculateForRemainingVendors(snapshot(2), 1)).toBe(2000);
  });

  it('3 vendors → 2: removes exactly one additional-vendor fee (3000 → 2500), and → 1 removes two (2000)', () => {
    expect(service.recalculateForRemainingVendors(snapshot(3), 2)).toBe(2500);
    expect(service.recalculateForRemainingVendors(snapshot(3), 1)).toBe(2000);
  });

  it('the base fee (max(minimum, distance)) stays exactly what the customer was quoted — it is not re-measured', () => {
    // A long-distance order whose base is far above any minimum: only the additional part moves.
    expect(service.recalculateForRemainingVendors(snapshot(2, 987654, 500), 1)).toBe(987654);
  });

  it('re-deriving from the ORIGINAL frozen breakdown is stable across successive cancellations (3 → 2 → 1)', () => {
    const frozen = snapshot(3);
    expect(service.recalculateForRemainingVendors(frozen, 2)).toBe(2500);
    expect(service.recalculateForRemainingVendors(frozen, 1)).toBe(2000);
  });

  it('no vendor left → fee 0', () => {
    expect(service.recalculateForRemainingVendors(snapshot(2), 0)).toBe(0);
  });

  it('a zero additional-vendor fee changes nothing', () => {
    expect(service.recalculateForRemainingVendors(snapshot(3, 2000, 0), 1)).toBe(2000);
  });

  it.each([[null], [undefined], [{}], [{ deliveryFeeMinor: 'x' }]])(
    'fails closed (DELIVERY_FEE_SNAPSHOT_UNAVAILABLE) when the frozen breakdown is missing or malformed: %p',
    (bad) => {
      expect(() => service.recalculateForRemainingVendors(bad, 1)).toThrow(ConflictException);
      try {
        service.recalculateForRemainingVendors(bad, 1);
      } catch (e: any) {
        expect(e.getResponse().details.code).toBe('DELIVERY_FEE_SNAPSHOT_UNAVAILABLE');
      }
    },
  );
});

describe('DeliveryFeeCalculationService — travel-time estimate frozen with the fee (PD-006)', () => {
  const cfg = () => buildBusinessConfigService({ REGISTERED_VENDOR_PRICE_PER_100M_MINOR: 100, REGISTERED_VENDOR_MINIMUM_DELIVERY_FEE_MINOR: 500, REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR: 300 });
  const etaProvider = (etas: Record<string, number>) => ({
    distanceAndEta: jest.fn(async (from: any, to: any) => {
      const key = `${from.latitude},${from.longitude}->${to.latitude},${to.longitude}`;
      return { distanceMeters: 1000, etaSeconds: etas[key] };
    }),
  });

  it('records the ETA of every leg of the SAME route the fee is measured on, and their sum', async () => {
    const a = { id: 'a', latitude: 1, longitude: 1 };
    const b = { id: 'b', latitude: 2, longitude: 2 };
    // b is farther from the customer (equal 1000 m here → tie broken by id: a first), so the route is a→b→customer
    const provider = etaProvider({ '1,1->0,0': 300, '2,2->0,0': 420, '1,1->2,2': 180, '2,2->1,1': 180 });
    const result = await new DeliveryFeeCalculationService(provider as any, cfg() as any).calculate([a, b], customer);
    expect(result.legEtaSeconds).toHaveLength(2);
    expect(result.totalEtaSeconds).toBe(result.legEtaSeconds!.reduce((x, y) => x + y, 0));
    expect(result.totalEtaSeconds).toBeGreaterThan(0);
  });

  it('a missing / zero provider ETA is UNKNOWN — the fee is unaffected and no fake ETA is recorded', async () => {
    const a = { id: 'a', latitude: 1, longitude: 1 };
    for (const eta of [0, undefined as unknown as number, NaN]) {
      const result = await new DeliveryFeeCalculationService(etaProvider({ '1,1->0,0': eta }) as any, cfg() as any).calculate([a], customer);
      expect(result.totalEtaSeconds).toBeUndefined();
      expect(result.legEtaSeconds).toBeUndefined();
      expect(result.deliveryFeeMinor).toBeGreaterThan(0);
    }
  });

  it('the ETA fields never change the fee or the additional-vendor arithmetic', async () => {
    const a = { id: 'a', latitude: 1, longitude: 1 };
    const withEta = await new DeliveryFeeCalculationService(etaProvider({ '1,1->0,0': 600 }) as any, cfg() as any).calculate([a], customer);
    const withoutEta = await new DeliveryFeeCalculationService(etaProvider({ '1,1->0,0': 0 }) as any, cfg() as any).calculate([a], customer);
    expect(withEta.deliveryFeeMinor).toBe(withoutEta.deliveryFeeMinor);
  });
});

describe('DeliveryFeeCalculationService.calculateForZone (PD-009)', () => {
  const cfg = () => buildBusinessConfigService({ REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR: 500 });
  const zone = { id: 'zone-1', deliveryFeeMinor: 1800 };

  it('single vendor: the zone fee IS the delivery fee — no map call, no distance, no invented ETA', async () => {
    const mapProvider = { distanceAndEta: jest.fn() };
    const result = await new DeliveryFeeCalculationService(mapProvider as any, cfg() as any).calculateForZone([{ id: 'b1' }], zone);
    expect(mapProvider.distanceAndEta).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      pricingSource: 'DELIVERY_ZONE',
      deliveryZoneId: 'zone-1',
      zoneDeliveryFeeMinorUsed: 1800,
      deliveryFeeMinor: 1800,
      additionalVendorChargeMinor: 0,
      rawTotalDistanceMeters: null,
      roundedTotalDistanceMeters: null,
      pricePer100mMinorUsed: null,
      minimumDeliveryFeeMinorUsed: null,
      legDistancesMeters: [],
    });
    expect(result.totalEtaSeconds).toBeUndefined();
  });

  it('multi-vendor: zone fee + additionalVendorFee × (vendorCount − 1) — the same composeDeliveryFee formula', async () => {
    const service = new DeliveryFeeCalculationService({} as any, cfg() as any);
    const result = await service.calculateForZone([{ id: 'z' }, { id: 'a' }, { id: 'm' }], zone);
    expect(result).toMatchObject({ deliveryFeeMinor: 1800 + 2 * 500, additionalVendorChargeMinor: 1000, additionalVendorFeeMinorUsed: 500 });
    expect(result.vendorSequence.map((s) => s.vendorBranchId)).toEqual(['a', 'm', 'z']); // deterministic, no fake distances
  });

  it('partial cancellation re-derives from a ZONE breakdown exactly like a distance one (base stays the frozen zone fee)', async () => {
    const service = new DeliveryFeeCalculationService({} as any, cfg() as any);
    const frozen = await service.calculateForZone([{ id: 'a' }, { id: 'b' }, { id: 'c' }], zone);
    expect(service.recalculateForRemainingVendors(frozen, 2)).toBe(2300);
    expect(service.recalculateForRemainingVendors(frozen, 1)).toBe(1800);
  });

  it('a zero-fee zone is a real, allowed price (0), not an error', async () => {
    const result = await new DeliveryFeeCalculationService({} as any, cfg() as any).calculateForZone([{ id: 'b1' }], { id: 'z', deliveryFeeMinor: 0 });
    expect(result.deliveryFeeMinor).toBe(0);
  });

  it('fails closed when the additional-vendor fee is not configured, or the zone fee is malformed', async () => {
    await expect(new DeliveryFeeCalculationService({} as any, buildBusinessConfigService({}) as any).calculateForZone([{ id: 'b1' }], zone)).rejects.toThrow(NotFoundException);
    await expect(new DeliveryFeeCalculationService({} as any, cfg() as any).calculateForZone([{ id: 'b1' }], { id: 'z', deliveryFeeMinor: 12.5 })).rejects.toThrow(BadRequestException);
    await expect(new DeliveryFeeCalculationService({} as any, cfg() as any).calculateForZone([], zone)).rejects.toThrow(BadRequestException);
  });

  it('the distance path is unchanged and now labels itself DISTANCE', async () => {
    const mapProvider = buildMapProvider({ '1,1->0,0': 840 });
    const businessConfig = buildBusinessConfigService({ REGISTERED_VENDOR_PRICE_PER_100M_MINOR: 100, REGISTERED_VENDOR_MINIMUM_DELIVERY_FEE_MINOR: 500, REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR: 300 });
    const result = await new DeliveryFeeCalculationService(mapProvider as any, businessConfig as any).calculate([{ id: 'a', latitude: 1, longitude: 1 }], customer);
    expect(result).toMatchObject({ pricingSource: 'DISTANCE', deliveryFeeMinor: 900 });
  });
});

describe('DeliveryFeeCalculationService — Maps disabled (PD-009 G)', () => {
  const config = { getRequired: jest.fn(async () => 500), get: jest.fn(async (_k: string, d: unknown) => d) };

  it('reports road-distance pricing as unavailable only for the disabled provider', () => {
    expect(new DeliveryFeeCalculationService(new UnavailableMapProvider(), config as any).roadDistancePricingAvailable).toBe(false);
    expect(new DeliveryFeeCalculationService({ distanceAndEta: jest.fn() } as any, config as any).roadDistancePricingAvailable).toBe(true);
  });

  it('PD-024: distance pricing uses the straight line × 1.3 (no map call, no travel time)', async () => {
    const service = new DeliveryFeeCalculationService(new UnavailableMapProvider(), config as any);
    const b = await service.calculate([{ id: 'b1', latitude: 30.4, longitude: 31.5 }], { latitude: 30.41, longitude: 31.51 });
    expect(b).toMatchObject({ pricingSource: 'DISTANCE', distanceMethod: 'STRAIGHT_LINE', roadFactorUsed: 1.3, farStoreSurcharge: null });
    // ~1,450 m straight × 1.3 ≈ 1,887 m → 1,900 m; 19 × 500 = 9,500 (above the 500 minimum)
    expect(b.roundedTotalDistanceMeters).toBe(1900);
    expect(b.deliveryFeeMinor).toBe(9500);
    expect(b.totalEtaSeconds).toBeUndefined();
  });

  it('zone pricing needs no map: zone fee + additional-vendor fee, no distance, no ETA', async () => {
    const service = new DeliveryFeeCalculationService(new UnavailableMapProvider(), config as any);
    const b = await service.calculateForZone([{ id: 'b2' }, { id: 'b1' }], { id: 'zone-1', deliveryFeeMinor: 2000 });
    expect(b).toMatchObject({
      pricingSource: 'DELIVERY_ZONE',
      deliveryZoneId: 'zone-1',
      zoneDeliveryFeeMinorUsed: 2000,
      additionalVendorChargeMinor: 500,
      deliveryFeeMinor: 2500,
      rawTotalDistanceMeters: null,
      legDistancesMeters: [],
    });
    expect(b.totalEtaSeconds).toBeUndefined();
  });
});

describe('DeliveryFeeCalculationService — PD-024 far-store surcharge (hub)', () => {
  // rate 100 / 100 m, minimum 1,000, extra store 500
  const config = { getRequired: jest.fn(async (k: string) => (k.includes('PRICE_PER_100M') ? 100 : k.includes('MINIMUM') ? 1000 : 500)), get: jest.fn(async (_k: string, d: unknown) => d) };
  const map = (meters: Record<string, number>) => ({
    distanceAndEta: jest.fn(async (a: any, b: any) => ({ distanceMeters: meters[`${a.latitude}>${b.latitude}`] ?? 0, etaSeconds: 60 })),
  });
  const hub = { serviceAreaId: 'area-1', latitude: 1, longitude: 0, freeRadiusMeters: 3000, perKmMinor: 500 };

  it('fee = max(min, route × rate) + (hub → farthest store − free radius) × per km + extra stores; the surcharge is part of the base', async () => {
    // stores at lat 2 (far) and 3 (near the customer at 9); hub at 1
    const svc = new DeliveryFeeCalculationService(map({ '2>9': 4000, '3>9': 1000, '2>3': 3000, '1>2': 7240 }) as any, config as any);
    const b = await svc.calculate([{ id: 's3', latitude: 3, longitude: 0 }, { id: 's2', latitude: 2, longitude: 0 }], { latitude: 9, longitude: 0 }, { hub });
    expect(b.vendorSequence[0].vendorBranchId).toBe('s2');
    expect(b.distanceFeeMinor).toBe(4000); // 3,000 + 1,000 m = 40 × 100
    // 7,240 − 3,000 = 4,240 → 4,300 m charged × 500/km = 2,150
    expect(b.farStoreSurcharge).toMatchObject({ hubDistanceMeters: 7240, chargedMeters: 4300, perKmMinorUsed: 500, surchargeMinor: 2150 });
    expect(b.deliveryFeeMinor).toBe(4000 + 2150 + 500);
    // PD-003: cancelling a store keeps the base (distance + surcharge) and drops only the extra-store fee
    expect(svc.recalculateForRemainingVendors(b, 1)).toBe(4000 + 2150);
  });

  it('no surcharge inside the free radius, without a hub, or with a 0 rate', async () => {
    const svc = new DeliveryFeeCalculationService(map({ '2>9': 4000, '1>2': 2900 }) as any, config as any);
    expect((await svc.calculate([{ id: 's2', latitude: 2, longitude: 0 }], { latitude: 9, longitude: 0 }, { hub })).farStoreSurcharge).toBeNull();
    expect((await svc.calculate([{ id: 's2', latitude: 2, longitude: 0 }], { latitude: 9, longitude: 0 })).farStoreSurcharge).toBeNull();
    expect(hubOf({ id: 'a', hubLatitude: 1, hubLongitude: 0, hubFreeRadiusMeters: 0, farStoreSurchargePerKmMinor: 0 })).toBeNull();
    expect(hubOf({ id: 'a', hubLatitude: null, hubLongitude: null, farStoreSurchargePerKmMinor: 500 })).toBeNull();
    expect(hubOf({ id: 'a', hubLatitude: 1, hubLongitude: 0, hubFreeRadiusMeters: null, farStoreSurchargePerKmMinor: 500 })).toMatchObject({ freeRadiusMeters: 0, perKmMinor: 500 });
  });
});

describe('PD-026 long-distance rate and maximum fee', () => {
  const base = { pricePer100mMinor: 100, minimumDeliveryFeeMinor: 1500 };

  it('unset: one rate for the whole distance (unchanged)', () => {
    expect(distanceFeeFormula({ ...base, roundedDistanceMeters: 15_600 })).toBe(15_600);
    expect(distanceFeeFormula({ ...base, roundedDistanceMeters: 900 })).toBe(1500); // minimum
  });

  it('option A: 10 EGP/km for the first 3 km, 4 EGP/km after (owner table 2026-12-06)', () => {
    const longDistance = { fromMeters: 3000, pricePer100mMinor: 40 };
    expect(distanceFeeFormula({ ...base, longDistance, roundedDistanceMeters: 2_900 })).toBe(2_900); // inside 3 km: unchanged
    expect(distanceFeeFormula({ ...base, longDistance, roundedDistanceMeters: 5_100 })).toBe(3_840); // كفر أيوب سليمان 38
    expect(distanceFeeFormula({ ...base, longDistance, roundedDistanceMeters: 15_600 })).toBe(8_040); // البلاشون 80
    expect(distanceFeeFormula({ ...base, longDistance, roundedDistanceMeters: 18_900 })).toBe(9_360); // كفر مسعود حجازي 94
  });

  it('the maximum caps the fee after the minimum; unset = the real calculation', () => {
    const longDistance = { fromMeters: 3000, pricePer100mMinor: 40 };
    expect(distanceFeeFormula({ ...base, longDistance, maximumDeliveryFeeMinor: 8000, roundedDistanceMeters: 18_900 })).toBe(8000);
    expect(distanceFeeFormula({ ...base, longDistance, maximumDeliveryFeeMinor: 8000, roundedDistanceMeters: 5_100 })).toBe(3_840);
    expect(distanceFeeFormula({ ...base, maximumDeliveryFeeMinor: null, roundedDistanceMeters: 18_900 })).toBe(18_900);
  });

  it('checkout freezes the settings it used; a blank "full rate up to" is 3 km', async () => {
    const mapProvider = buildMapProvider({ '1,1->0,0': 5_100 });
    const businessConfig = buildBusinessConfigService({
      REGISTERED_VENDOR_PRICE_PER_100M_MINOR: 100,
      REGISTERED_VENDOR_MINIMUM_DELIVERY_FEE_MINOR: 1500,
      REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR: 500,
      REGISTERED_VENDOR_LONG_DISTANCE_PRICE_PER_100M_MINOR: 40,
    });
    const b = await new DeliveryFeeCalculationService(mapProvider as any, businessConfig as any).calculate([{ id: 'a', latitude: 1, longitude: 1 }], customer);
    expect(b).toMatchObject({ distanceFeeMinor: 3_840, deliveryFeeMinor: 3_840, longDistance: { fromMeters: 3000, pricePer100mMinor: 40 } });
    expect(b.maximumDeliveryFeeMinorUsed).toBeUndefined();
  });

  it('without the new settings the breakdown carries no new fields (earlier orders read the same)', async () => {
    const mapProvider = buildMapProvider({ '1,1->0,0': 5_100 });
    const businessConfig = buildBusinessConfigService({ REGISTERED_VENDOR_PRICE_PER_100M_MINOR: 100, REGISTERED_VENDOR_MINIMUM_DELIVERY_FEE_MINOR: 1500, REGISTERED_VENDOR_ADDITIONAL_VENDOR_FEE_MINOR: 500 });
    const b = await new DeliveryFeeCalculationService(mapProvider as any, businessConfig as any).calculate([{ id: 'a', latitude: 1, longitude: 1 }], customer);
    expect(b.deliveryFeeMinor).toBe(5_100);
    expect('longDistance' in b).toBe(false);
  });

  it('full-rate distance must be whole 100 m steps from 100 m to 100 km', () => {
    expect(isLongDistanceFromMeters(3000)).toBe(true);
    for (const v of [0, 50, 3050, 100_100, '3000', null]) expect(isLongDistanceFromMeters(v)).toBe(false);
  });
});

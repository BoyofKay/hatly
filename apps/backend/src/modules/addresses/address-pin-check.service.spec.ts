import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { AddressesService } from './addresses.service';
import { AddressPinCheckService, distanceMeters, evaluatePin, PinCheckZone, pinPricesOrders } from './address-pin-check.service';
import { ADDRESS_CHECK_DEFAULTS } from '../business-config/business-config.service';
import { AddressMode } from './address-mode';
import { customerPricingPoint } from '../orders/checkout/checkout-planner.service';

// ~111 m per 0.001° of latitude.
const BASE = { latitude: 30.4, longitude: 31.56 };
const north = (m: number) => ({ latitude: BASE.latitude + m / 111_195, longitude: BASE.longitude });

const T = ADDRESS_CHECK_DEFAULTS;

describe('evaluatePin (PD-035)', () => {
  const town = (id: string, p: { latitude: number; longitude: number }): PinCheckZone => ({ id, areaType: 'TOWN', ...p });
  const village = (id: string, p: { latitude: number; longitude: number }): PinCheckZone => ({ id, areaType: 'VILLAGE', ...p });

  it('distanceMeters is about right', () => {
    expect(Math.round(distanceMeters(BASE.latitude, BASE.longitude, north(1000).latitude, BASE.longitude))).toBe(1000);
  });

  it('town: near its own centre is OK even when another centre is nearer', () => {
    // own centre 250 m away (under 300), other centre 50 m away
    const zones = [town('own', north(0)), town('other', north(300))];
    expect(evaluatePin(north(250), 'own', zones, T)).toMatchObject({ status: 'OK', suggestedZoneId: 'other' });
  });

  it('town: far from its own and clearly nearer another → MISMATCH with that suggestion', () => {
    const zones = [town('own', north(0)), town('other', north(500))];
    expect(evaluatePin(north(400), 'own', zones, T)).toMatchObject({ status: 'MISMATCH', suggestedZoneId: 'other', ownDistanceMeters: 400, suggestedDistanceMeters: 100 });
  });

  it('town: far from its own but the other is less than 100 m nearer → OK', () => {
    const zones = [town('own', north(0)), town('other', north(750))];
    // 350 m from own, 400 m from other: other is not nearer
    expect(evaluatePin(north(350), 'own', zones, T).status).toBe('OK');
    // 400 m from own, 340 m from other: only 60 m nearer
    const z2 = [town('own', north(0)), town('other', north(740))];
    expect(evaluatePin(north(400), 'own', z2, T).status).toBe('OK');
  });

  it('village: 700 m / 300 m nearer, and always beyond 1.5 km', () => {
    const zones = [village('own', north(0)), village('other', north(2000))];
    expect(evaluatePin(north(650), 'own', zones, T).status).toBe('OK');
    expect(evaluatePin(north(1200), 'own', zones, T)).toMatchObject({ status: 'MISMATCH', suggestedZoneId: 'other' }); // 1200 vs 800
    expect(evaluatePin(north(900), 'own', zones, T).status).toBe('OK'); // 900 vs 1100: other is farther
    const lonely = [village('own', north(0))];
    expect(evaluatePin(north(1600), 'own', lonely, T)).toMatchObject({ status: 'MISMATCH', suggestedZoneId: null });
  });

  it('a neighborhood without a centre is not checked', () => {
    expect(evaluatePin(north(5000), 'no-centre', [town('other', north(0))], T)).toMatchObject({ status: 'NOT_CHECKED', suggestedZoneId: null });
  });

  it('the thresholds come from the settings', () => {
    const zones = [town('own', north(0)), town('other', north(500))];
    expect(evaluatePin(north(400), 'own', zones, { ...T, townFarMeters: 450 }).status).toBe('OK');
  });
});

describe('pinPricesOrders / customerPricingPoint (PD-035)', () => {
  const centre = { deliveryZone: { centerLatitude: 30.41, centerLongitude: 31.57 } };
  const pin = { latitude: 30.4, longitude: 31.56 };

  it('a MANUAL pin prices only once confirmed; otherwise the neighborhood centre', () => {
    expect(customerPricingPoint({ mode: AddressMode.MANUAL, ...pin }, centre)).toEqual({ latitude: 30.41, longitude: 31.57, source: 'ZONE_CENTER' });
    expect(customerPricingPoint({ mode: AddressMode.MANUAL, ...pin, pinConfirmed: true }, centre)).toEqual({ ...pin, source: 'PIN' });
  });

  it('GPS and legacy pins always price; no pin uses the centre', () => {
    expect(pinPricesOrders({ mode: AddressMode.GPS, ...pin })).toBe(true);
    expect(pinPricesOrders({ mode: null, ...pin })).toBe(true);
    expect(customerPricingPoint({ mode: AddressMode.MANUAL, pinConfirmed: true }, centre)?.source).toBe('ZONE_CENTER');
  });
});

describe('AddressesService with the pin check (PD-035)', () => {
  const area = { id: 'area-1', isActive: true };
  const mk = (id: string, areaType: 'TOWN' | 'VILLAGE', p: { latitude: number; longitude: number }) => ({
    id, name: id, nameAr: id, city: 'Belbeis', cityAr: 'بلبيس', governorate: 'Sharqia', governorateAr: 'الشرقية',
    deliveryFeeMinor: 1500, isActive: true, isSelectable: true, parentIsActive: true, serviceAreaId: 'area-1', serviceArea: area,
    areaType, representativeLatitude: p.latitude, representativeLongitude: p.longitude,
  });

  function harness() {
    const zones = new Map([mk('own', 'TOWN', north(0)), mk('other', 'TOWN', north(500))].map((z) => [z.id, z]));
    const zonesRepository = { findOne: async (o: any) => zones.get(o.where.id) ?? null, find: async () => [...zones.values()] };
    const addresses = new Map<string, any>();
    const repository = {
      create: (d: any) => ({ ...d }),
      save: async (e: any) => { const w = { id: e.id ?? randomUUID(), ...e }; addresses.set(w.id, w); return w; },
      find: async (o: any) => [...addresses.values()].filter((a) => a.customerId === o.where.customerId && a.isActive),
      findOne: async (o: any) => addresses.get(o.where.id) ?? null,
      count: async () => addresses.size,
      update: async () => undefined,
    };
    const businessConfig = { get: async (_k: string, d: unknown) => d };
    const pinCheck = new AddressPinCheckService(zonesRepository as any, { getAddressCheckThresholds: async () => ADDRESS_CHECK_DEFAULTS } as any);
    const service = new AddressesService(repository as any, zonesRepository as any, { count: async () => 1 } as any,
      { resolveForPoint: async () => ({ id: 'area-1' }) } as any, { roadDistancePricingAvailable: true } as any, businessConfig as any, pinCheck);
    return { service, addresses, zones };
  }
  const dto = (p: { latitude: number; longitude: number }, extra: any = {}) =>
    ({ mode: AddressMode.MANUAL, line1: 'Street 1', deliveryZoneId: 'own', ...p, ...extra }) as any;

  it('CHECK: a pin that agrees is confirmed', async () => {
    const { service } = harness();
    const saved = await service.create('c1', dto(north(100), { pinDecision: 'CHECK' }));
    expect(saved.pinConfirmed).toBe(true);
    expect(service.toView(saved).routePoint).toMatchObject({ fromPin: true });
  });

  it('CHECK: a pin nearer another neighborhood is refused with the suggestion, nothing saved', async () => {
    const { service, addresses } = harness();
    const err = await service.create('c1', dto(north(400), { pinDecision: 'CHECK' })).catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse().details).toMatchObject({ code: 'PIN_NEIGHBORHOOD_MISMATCH', suggestedZone: { id: 'other', distanceMeters: 100 } });
    expect(addresses.size).toBe(0);
  });

  it('KEEP confirms; no decision (older app) does not, and the driver still goes to the pin', async () => {
    const { service } = harness();
    expect((await service.create('c1', dto(north(400), { pinDecision: 'KEEP' }))).pinConfirmed).toBe(true);
    const old = await service.create('c1', dto(north(400)));
    expect(old.pinConfirmed).toBe(false);
    const view = service.toView({ ...old, deliveryZone: mk('own', 'TOWN', north(0)) } as any);
    expect(view.pinConfirmed).toBe(false);
    expect(view.routePoint).toMatchObject({ fromPin: true });
  });

  it('moving the pin from an older app resets the confirmation; the list asks about a disagreeing pin', async () => {
    const { service } = harness();
    const saved = await service.create('c1', dto(north(100), { pinDecision: 'CHECK' }));
    const moved = await service.update('c1', saved.id, { latitude: north(400).latitude, longitude: north(400).longitude } as any);
    expect(moved.pinConfirmed).toBe(false);
    const checks = await service.pinChecksFor([moved]);
    expect(checks.get(saved.id)).toMatchObject({ status: 'MISMATCH', suggestedZone: { id: 'other' } });
    // The one-time question: "keep" on the unchanged address confirms it.
    const kept = await service.update('c1', saved.id, { pinDecision: 'KEEP' } as any);
    expect(kept.pinConfirmed).toBe(true);
  });

  it('switching to the suggested neighborhood with CHECK confirms the pin', async () => {
    const { service } = harness();
    const old = await service.create('c1', dto(north(400)));
    const switched = await service.update('c1', old.id, { deliveryZoneId: 'other', pinDecision: 'CHECK' } as any);
    expect(switched.deliveryZoneId).toBe('other');
    expect(switched.pinConfirmed).toBe(true);
  });

  it('pin-check endpoint: the nearest neighborhood, and the check against the chosen one', async () => {
    const { service } = harness();
    const r = await service.checkPin(north(400).latitude, north(400).longitude, 'own');
    expect(r.nearestZone).toMatchObject({ id: 'other', distanceMeters: 100 });
    expect(r.check).toMatchObject({ status: 'MISMATCH', ownDistanceMeters: 400 });
    expect((await service.checkPin(north(10).latitude, north(10).longitude)).check).toBeNull();
  });
});

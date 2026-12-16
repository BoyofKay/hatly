import { AddressCheckZone, checkOrderAddress, normalizePlaceText, parseClientBuild } from './order-address-check';

const T = { townFarMeters: 300, townMarginMeters: 100, villageFarMeters: 700, villageMarginMeters: 300, villageAlwaysMeters: 1500 };

const zones: AddressCheckZone[] = [
  { id: 'station', name: 'Station', nameAr: 'المحطة', zoneName: 'Belbeis NE', zoneNameAr: 'مدينة بلبيس - الشمال الشرقي', areaType: 'TOWN', deliveryFeeMinor: 2000, latitude: 30.42, longitude: 31.56 },
  { id: 'downtown', name: 'Bata', nameAr: 'منطقة باتا (وسط البلد)', zoneName: 'Belbeis NE', zoneNameAr: 'مدينة بلبيس - الشمال الشرقي', areaType: 'TOWN', deliveryFeeMinor: 1500, latitude: 30.415, longitude: 31.565 },
  { id: 'salam', name: 'Al Salam', nameAr: 'السلام', zoneName: 'Belbeis SW', zoneNameAr: 'مدينة بلبيس - الجنوب الغربي', areaType: 'TOWN', deliveryFeeMinor: 1500, latitude: 30.41, longitude: 31.55 },
  { id: 'kafr', name: 'Kafr Ayoub Suleiman', nameAr: 'كفر أيوب سليمان', zoneName: 'Kafr Ayoub Suleiman', zoneNameAr: 'كفر أيوب سليمان', areaType: 'VILLAGE', deliveryFeeMinor: 3800, latitude: 30.45, longitude: 31.6 },
  { id: 'kafr-katiba', name: 'Al Katiba', nameAr: 'الكتيبة', zoneName: 'Kafr Ayoub Suleiman', zoneNameAr: 'كفر أيوب سليمان', areaType: 'VILLAGE', deliveryFeeMinor: 4700, latitude: 30.46, longitude: 31.61 },
  { id: 'hafna', name: 'Hafna', nameAr: 'حفنا', zoneName: 'Hafna', zoneNameAr: 'حفنا', areaType: 'VILLAGE', deliveryFeeMinor: 3000, latitude: 30.38, longitude: 31.5 },
];

const manual = (over: Record<string, unknown> = {}) => ({ mode: 'MANUAL', deliveryZoneId: 'station', line1: 'شارع 10', ...over });

describe('PD-050 order address check', () => {
  it('order HT-100217: a city neighborhood with "كفر أيوب" typed, an unchecked pin and an app that did not say its build', () => {
    const r = checkOrderAddress({
      address: manual({ line1: 'كفر ايوب بجوار المسجد', latitude: 30.415, longitude: 31.565 }),
      zones, thresholds: T, clientApp: null,
    })!;
    expect(r.flags).toEqual(['TEXT_NAMES_OTHER_PLACE', 'PIN_FAR', 'PIN_NOT_CHECKED', 'OLD_APP']);
    expect(r.pinNearer?.id).toBe('downtown'); // the pin sits on the town centre, not near the chosen neighborhood
    expect(r.review).toBe(true);
    expect(r.placesNamed.map((p) => p.id)).toEqual(['kafr']); // one entry per village, not one per part
    expect(r.chosen?.id).toBe('station');
  });

  it('a clean address from a current app has no flags', () => {
    const r = checkOrderAddress({ address: manual({ latitude: 30.4201, longitude: 31.5601, pinConfirmed: true }), zones, thresholds: T, clientApp: 'customer-android/68' })!;
    expect(r.flags).toEqual([]);
    expect(r.review).toBe(false);
  });

  it('two town neighborhoods are not compared (street names repeat across the town)', () => {
    const r = checkOrderAddress({ address: manual({ line1: 'شارع السلام' }), zones, thresholds: T, clientApp: 'customer-ios/68' })!;
    expect(r.flags).toEqual([]);
  });

  it('a village address naming another village is flagged; a part of the same village is not', () => {
    const other = checkOrderAddress({ address: manual({ deliveryZoneId: 'kafr', line1: 'حفنا الشارع الرئيسي' }), zones, thresholds: T, clientApp: 'customer-android/68' })!;
    expect(other.flags).toContain('TEXT_NAMES_OTHER_PLACE');
    const same = checkOrderAddress({ address: manual({ deliveryZoneId: 'kafr', line1: 'الكتيبة' }), zones, thresholds: T, clientApp: 'customer-android/68' })!;
    expect(same.flags).toEqual([]);
  });

  it('a pin clearly nearer another place is flagged even when the customer kept it', () => {
    const r = checkOrderAddress({ address: manual({ latitude: 30.45, longitude: 31.6, pinConfirmed: true }), zones, thresholds: T, clientApp: 'customer-android/68' })!;
    expect(r.flags).toEqual(['PIN_FAR']);
    expect(r.pinNearer?.id).toBe('kafr');
    expect(r.review).toBe(true);
  });

  it('old app alone is a note, not a review', () => {
    const r = checkOrderAddress({ address: manual(), zones, thresholds: T, clientApp: 'customer-android/51' })!;
    expect(r.flags).toEqual(['OLD_APP']);
    expect(r.review).toBe(false);
  });

  it('helpers', () => {
    expect(normalizePlaceText('كفر أيوب  سليمان')).toBe('كفر ايوب سليمان');
    expect(parseClientBuild('customer-android/68')).toBe(68);
    expect(parseClientBuild('nonsense')).toBeNull();
    expect(checkOrderAddress({ address: null, zones, thresholds: T, clientApp: null })).toBeNull();
  });
});

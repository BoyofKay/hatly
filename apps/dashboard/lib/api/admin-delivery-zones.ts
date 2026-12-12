import { apiErrorMessage } from './errors';
import { apiClient } from './client';

/** PD-009 — a Delivery Zone as the admin API returns it. Fees are integer minor units. */
export interface DeliveryZone {
  id: string;
  serviceAreaId: string;
  governorate: string;
  governorateAr: string;
  city: string;
  cityAr: string;
  /** Parent delivery zone, null on unclassified pre-migration records. */
  zoneName: string | null;
  zoneNameAr: string | null;
  /** Exactly one priced neighborhood/village. */
  name: string;
  nameAr: string;
  deliveryFeeMinor: number;
  displayOrder: number;
  /** Order inside its delivery zone (admin-arranged). */
  areaOrder?: number;
  isActive: boolean;
  parentIsActive: boolean;
  /** PD-035: the delivery zone is a TOWN or VILLAGE zone (older backends: absent). */
  areaType?: 'TOWN' | 'VILLAGE';
  isSelectable: boolean;
  representativeLatitude: number | null;
  representativeLongitude: number | null;
}

export interface DeliveryZoneDetailsInput {
  serviceAreaId: string;
  governorate: string;
  governorateAr: string;
  city: string;
  cityAr: string;
  zoneName: string;
  zoneNameAr: string;
  name: string;
  nameAr: string;
  displayOrder: number;
  /** Both or neither; `null` removes the point (metadata only — never used for pricing). */
  representativeLatitude: number | null;
  representativeLongitude: number | null;
}

/** Zones are structure (MANAGE_SERVICE_AREAS); a price also needs this delivery-pricing permission. */
export const MANAGE_SERVICE_AREAS = 'MANAGE_SERVICE_AREAS';
export const MANAGE_DELIVERY_FEE_MULTIPLIER = 'MANAGE_DELIVERY_FEE_MULTIPLIER';

export async function listDeliveryZones(): Promise<DeliveryZone[]> {
  const res = await apiClient.get('/admin/delivery-zones');
  return res.data.data;
}

export async function createDeliveryZone(input: DeliveryZoneDetailsInput & { deliveryFeeMinor: number }): Promise<DeliveryZone> {
  const { representativeLatitude, representativeLongitude, ...rest } = input;
  // On create an absent point is simply omitted (the API takes "both or neither").
  const body = representativeLatitude == null ? rest : { ...rest, representativeLatitude, representativeLongitude };
  const res = await apiClient.post('/admin/delivery-zones', body);
  return res.data.data;
}

export async function updateDeliveryZone(id: string, input: Partial<DeliveryZoneDetailsInput>): Promise<DeliveryZone> {
  const res = await apiClient.patch(`/admin/delivery-zones/${id}`, input);
  return res.data.data;
}

export async function updateDeliveryZoneFee(id: string, deliveryFeeMinor: number): Promise<DeliveryZone> {
  const res = await apiClient.patch(`/admin/delivery-zones/${id}/delivery-fee`, { deliveryFeeMinor });
  return res.data.data;
}

export async function setDeliveryZoneActive(id: string, active: boolean): Promise<DeliveryZone> {
  const res = await apiClient.patch(`/admin/delivery-zones/${id}/${active ? 'activate' : 'deactivate'}`);
  return res.data.data;
}

/** The backend's reason for a failed call, in the screen's language (Arabic text per error code; see apiErrorMessage). */
export function zoneErrorMessage(err: any, fallback: string): string {
  if (err?.response?.status === 409) {
    return typeof document !== 'undefined' && document.documentElement.lang === 'ar'
      ? 'يوجد حي / قرية بهذا الاسم في منطقة التوصيل هذه.'
      : 'A neighborhood/village with this name already exists in this delivery zone.';
  }
  return apiErrorMessage(err, fallback);
}

/** One atomic save for a parent zone and all its independently priced children. */
export interface ZoneGroupSaveInput {
  originalServiceAreaId?: string;
  originalZoneName?: string;
  originalZoneNameAr?: string;
  serviceAreaId: string;
  zoneName: string;
  zoneNameAr: string;
  displayOrder: number;
  isActive: boolean;
  areaType?: 'TOWN' | 'VILLAGE';
  /** centerLatitude/Longitude (owner 2026-11-29): the neighborhood's centre point — both or neither; null clears; inside the service area. */
  neighborhoods: Array<{ id?: string; name: string; nameAr: string; deliveryFeeMinor: number; isActive: boolean; centerLatitude: number | null; centerLongitude: number | null }>;
}

export async function saveDeliveryZoneGroup(input: ZoneGroupSaveInput): Promise<DeliveryZone[]> {
  const res = await apiClient.post('/admin/delivery-zones/group/save', input);
  return res.data.data;
}

export async function removeDeliveryZoneGroup(group: {serviceAreaId:string;zoneName:string;zoneNameAr:string}): Promise<void> {
  await apiClient.delete('/admin/delivery-zones/group', {params:group});
}

/** Owner 2026-12-06 (zones map): a delivery zone's drawn outline — guidance only; points are [latitude, longitude]. */
export interface ZoneOutline {
  serviceAreaId: string;
  zoneName: string;
  zoneNameAr: string;
  points: Array<[number, number]>;
}

/** Owner 2026-12-06: distance and fee of a village centre point from its area's hub, as if the store were at the hub (feeMinor null: pricing not set). */
export interface ZoneFeeEstimate {
  zoneId: string;
  roadMeters: number;
  feeMinor: number | null;
}

export async function listZoneFeeEstimates(): Promise<ZoneFeeEstimate[]> {
  const res = await apiClient.get('/admin/delivery-zones/fee-estimates');
  return res.data.data;
}

/** Where the cheaper long-distance rate starts around a hub; null while that rate is not set. */
export interface LongDistanceCircle {
  fromRoadMeters: number;
  straightRadiusMeters: number;
  pricePer100mMinor: number;
}

export async function getLongDistanceCircle(): Promise<LongDistanceCircle | null> {
  const res = await apiClient.get('/admin/delivery-zones/long-distance-circle');
  return res.data.data ?? null;
}

export async function listZoneOutlines(): Promise<ZoneOutline[]> {
  const res = await apiClient.get('/admin/delivery-zones/outlines');
  return res.data.data;
}

/** Save an outline, or clear it with `points: null`. */
export async function saveZoneOutline(input: { serviceAreaId: string; zoneName: string; zoneNameAr: string; points: Array<[number, number]> | null }): Promise<ZoneOutline | null> {
  const res = await apiClient.put('/admin/delivery-zones/outline', input);
  return res.data.data.points ? res.data.data : null;
}

import { apiClient } from './client';

/** PD-051 (owner 2026-12-17): Operations with CORRECT_ORDER_ADDRESS correct an order's delivery address before pickup. */
export const CORRECT_ORDER_ADDRESS = 'CORRECT_ORDER_ADDRESS';

/** Statuses before pickup (the backend also refuses once a store's part or the "From" place was picked up). */
export const ADDRESS_CORRECTABLE_STATUSES = ['PENDING', 'CONFIRMED', 'PREPARING', 'READY_FOR_PICKUP', 'ASSIGNED_TO_DRIVER'];

export interface CorrectionZone {
  id: string;
  name: string;
  nameAr: string;
  zoneName: string | null;
  zoneNameAr: string | null;
  city: string;
  cityAr: string;
  deliveryFeeMinor: number;
}

export interface AddressCorrectionInput {
  deliveryZoneId: string;
  line1?: string;
  keepPin?: boolean;
  reason: string;
  /** From the preview: saving is refused if the result changed since. */
  expectedNewNetFeeMinor?: number | null;
  expectedNewTotalMinor?: number | null;
}

type ZoneRef = { id: string | null; name: string | null; nameAr: string | null };

export interface AddressCorrectionResult {
  correctionId: string | null;
  orderId: string;
  orderNumber: string;
  oldZone: ZoneRef;
  newZone: ZoneRef;
  oldFeeMinor: number | null;
  newFeeMinor: number | null;
  oldFeeDiscountMinor: number;
  newFeeDiscountMinor: number;
  oldNetFeeMinor: number | null;
  newNetFeeMinor: number | null;
  oldTotalMinor: number | null;
  newTotalMinor: number | null;
  customerStep: 'ACCEPT' | 'NOTICE' | 'NONE';
  refundedMinor: number;
  extraCashMinor: number;
  pinKept: boolean;
}

export interface AddressCorrectionRecord {
  id: string;
  reason: string;
  actorName: string | null;
  createdAt: string;
  oldZone: ZoneRef;
  newZone: ZoneRef;
  oldLine1: string | null;
  newLine1: string | null;
  pinRemoved: boolean;
  oldFeeMinor: number | null;
  newFeeMinor: number | null;
  oldFeeDiscountMinor: number;
  newFeeDiscountMinor: number;
  oldTotalMinor: number | null;
  newTotalMinor: number | null;
  customerStep: 'ACCEPT' | 'NOTICE' | 'NONE';
  refundedMinor: number;
}

export async function listCorrectionZones(): Promise<CorrectionZone[]> {
  return (await apiClient.get('/admin/orders/address-correction/zones')).data.data;
}

export async function previewAddressCorrection(orderId: string, input: AddressCorrectionInput): Promise<AddressCorrectionResult> {
  return (await apiClient.post(`/admin/orders/${orderId}/address-correction/preview`, input)).data.data;
}

export async function correctOrderAddress(orderId: string, input: AddressCorrectionInput): Promise<AddressCorrectionResult> {
  return (await apiClient.post(`/admin/orders/${orderId}/address-correction`, input)).data.data;
}

export async function listAddressCorrections(orderId: string): Promise<AddressCorrectionRecord[]> {
  return (await apiClient.get(`/admin/orders/${orderId}/address-corrections`)).data.data;
}

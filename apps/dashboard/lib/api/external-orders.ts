import { apiClient } from './client';

/** PD-039 (owner 2026-12-13): External orders (a store needs a Hatly driver) and Direct orders (phone / WhatsApp customers). */
export type ExternalKind = 'EXTERNAL' | 'DIRECT';

export interface ExternalOrderFormOptions {
  stores: Array<{ id: string; name: string; nameAr: string | null; branchName: string; branchNameAr?: string | null }>;
  zones: Array<{ id: string; name: string; nameAr: string; areaName: string | null; areaNameAr: string | null; city: string; cityAr: string }>;
}

export interface ExternalOrderPlace {
  text: string;
  latitude?: number | null;
  longitude?: number | null;
  vendorBranchId?: string | null;
  deliveryZoneId?: string | null;
}

export interface CreateExternalOrderBody {
  kind: ExternalKind;
  contactName?: string | null;
  contactPhone?: string | null;
  description: string;
  pickup: ExternalOrderPlace;
  dropoff: ExternalOrderPlace;
}

export async function getExternalOrderFormOptions(): Promise<ExternalOrderFormOptions> {
  const res = await apiClient.get('/admin/external-orders/form-options');
  return res.data.data;
}

export async function createExternalOrder(body: CreateExternalOrderBody): Promise<{ orderId: string; orderNumber: string; deliveryFeeMinor: number }> {
  const res = await apiClient.post('/admin/external-orders', body);
  return res.data.data;
}

export async function updateExternalOrder(orderId: string, body: { contactName?: string | null; contactPhone?: string | null; description?: string; pickupText?: string; dropoffText?: string }): Promise<void> {
  await apiClient.patch(`/admin/external-orders/${orderId}`, body);
}

export async function cancelExternalOrder(orderId: string, reasonCode: string, reasonText?: string): Promise<void> {
  await apiClient.post(`/admin/external-orders/${orderId}/cancel`, { reasonCode, reasonText });
}

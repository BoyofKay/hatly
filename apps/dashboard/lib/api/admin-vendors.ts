import { apiClient } from './client';

export interface Vendor {
  id: string;
  name: string;
  nameAr: string | null;
  logoUrl: string | null;
  coverImageUrl?: string | null;
  /** PD-036: how the store's menu categories appear in the customer app. */
  categoryView?: StoreCategoryView;
  isActive: boolean;
  /** PD-045: place in the admin-arranged store order (1 = first); null = not arranged yet (after, newest first). */
  displayOrder?: number | null;
  /** PD-058: place in the customer Home's "Recommended" row (1 = first); null = not recommended. */
  recommendedOrder?: number | null;
}

/** PD-036 (owner 2026-12-12): AUTO = large tiles when the store has 8 or more categories, small chips otherwise. */
export type StoreCategoryView = 'AUTO' | 'CHIPS' | 'TILES';

export interface VendorBranch {
  id: string;
  vendorId: string;
  name: string;
  nameAr?: string | null;
  address: string;
  latitude: number;
  longitude: number;
  serviceAreaId: string | null;
  openingHours: Record<string, { open: string; close: string }>;
  deliveryEnabled: boolean;
  pickupEnabled: boolean;
  commissionRateBasisPoints: number | null;
  isActive: boolean;
  isOpen: boolean;
  marketplaceSectorId: string | null;
  /** Automatic acceptance (accepted only — never preparing or ready). Per-branch; manual by default. */
  autoAcceptEnabled?: boolean;
  /** R12: AUTO / VENDOR / HATLY. */
  acceptanceMode?: 'AUTO' | 'VENDOR' | 'HATLY';
  preparationTimeMinutes?: number | null;
  /** PD-022 B: the store has its own delivery drivers (not used yet; Hatly drivers deliver). */
  hasOwnDrivers?: boolean;
  /** 2026-12-07: the store's phone numbers, WhatsApp marked. */
  contactPhones?: ContactPhone[];
}

export interface ContactPhone {
  number: string;
  whatsapp: boolean;
  label: string | null;
}

/** Only `name`/`nameAr`/`logoUrl` — `category`/`commissionPercent` are excluded, per the closed decision. */
export interface CreateVendorInput {
  name: string;
  nameAr?: string;
  logoUrl?: string;
}

export interface CreateVendorBranchInput {
  vendorId: string;
  name: string;
  nameAr?: string;
  address: string;
  latitude: number;
  longitude: number;
  serviceAreaId?: string;
  openingHours?: Record<string, { open: string; close: string }>;
  deliveryEnabled?: boolean;
  pickupEnabled?: boolean;
  commissionRateBasisPoints?: number;
  hasOwnDrivers?: boolean;
  contactPhones?: ContactPhone[];
  preparationTimeMinutes?: number | null;
}

export async function listVendors(): Promise<Vendor[]> {
  const res = await apiClient.get('/admin/vendors');
  return res.data.data;
}

export async function getVendor(id: string): Promise<Vendor> {
  const res = await apiClient.get(`/admin/vendors/${id}`);
  return res.data.data;
}

export async function createVendor(input: CreateVendorInput): Promise<Vendor> {
  const res = await apiClient.post('/admin/vendors', input);
  return res.data.data;
}

export async function updateVendor(id: string, input: Partial<CreateVendorInput> & { categoryView?: StoreCategoryView }): Promise<Vendor> {
  const res = await apiClient.patch(`/admin/vendors/${id}`, input);
  return res.data.data;
}

/** Multipart, field name "image" (JPEG/PNG/WebP, up to 5 MB) — the same contract as a product / banner image. The API stores the stable `/uploads/files/...` reference as the vendor's `logoUrl`. */
export async function uploadVendorLogo(id: string, file: File): Promise<Vendor> {
  const formData = new FormData();
  formData.append('image', file);
  const res = await apiClient.post(`/admin/vendors/${id}/logo`, formData);
  return res.data.data;
}

export async function activateVendor(id: string): Promise<Vendor> {
  const res = await apiClient.patch(`/admin/vendors/${id}/activate`);
  return res.data.data;
}

export async function deactivateVendor(id: string): Promise<Vendor> {
  const res = await apiClient.patch(`/admin/vendors/${id}/deactivate`);
  return res.data.data;
}

export async function listVendorBranches(vendorId?: string): Promise<VendorBranch[]> {
  const res = await apiClient.get('/admin/vendor-branches', { params: vendorId ? { vendorId } : undefined });
  return res.data.data;
}

export async function getVendorBranch(id: string): Promise<VendorBranch> {
  const res = await apiClient.get(`/admin/vendor-branches/${id}`);
  return res.data.data;
}

export async function createVendorBranch(input: CreateVendorBranchInput): Promise<VendorBranch> {
  const res = await apiClient.post('/admin/vendor-branches', input);
  return res.data.data;
}

export async function updateVendorBranch(
  id: string,
  input: Partial<Omit<CreateVendorBranchInput, 'vendorId'>> & { preparationTimeMinutes?: number | null },
): Promise<VendorBranch> {
  const res = await apiClient.patch(`/admin/vendor-branches/${id}`, input);
  return res.data.data;
}

export async function activateVendorBranch(id: string): Promise<VendorBranch> {
  const res = await apiClient.patch(`/admin/vendor-branches/${id}/activate`);
  return res.data.data;
}

export async function deactivateVendorBranch(id: string): Promise<VendorBranch> {
  const res = await apiClient.patch(`/admin/vendor-branches/${id}/deactivate`);
  return res.data.data;
}

/**
 * M1 (Launch-Readiness Gap Audit, G-01). `isOpen` previously had no
 * write path at all — mirrors `activateVendorBranch`/
 * `deactivateVendorBranch` exactly. Gated backend-side by the
 * `OPEN_CLOSE_VENDOR_BRANCHES` permission, not `MANAGE_VENDORS`.
 */
export async function openVendorBranch(id: string): Promise<VendorBranch> {
  const res = await apiClient.patch(`/admin/vendor-branches/${id}/open`);
  return res.data.data;
}

export async function closeVendorBranch(id: string): Promise<VendorBranch> {
  const res = await apiClient.patch(`/admin/vendor-branches/${id}/close`);
  return res.data.data;
}

/** Reuses the EXISTING, untouched Sectors-module endpoint — not duplicated here. */
export async function assignVendorBranchSector(branchId: string, marketplaceSectorId: string): Promise<VendorBranch> {
  const res = await apiClient.patch(`/admin/vendor-branches/${branchId}/sector`, { marketplaceSectorId });
  return res.data.data;
}

/** The store banner (wide image at the top of the store page in the customer app). Same contract as the logo. */
export async function uploadVendorCover(id: string, file: File): Promise<Vendor> {
  const formData = new FormData();
  formData.append('image', file);
  const res = await apiClient.post(`/admin/vendors/${id}/cover`, formData);
  return res.data.data;
}

/** Owner UAT 2026-11-28 (BP-04): remove the store logo. */
export async function removeVendorLogo(id: string): Promise<Vendor> {
  const res = await apiClient.patch(`/admin/vendors/${id}`, { logoUrl: '' });
  return res.data.data;
}

export async function removeVendorCover(id: string): Promise<Vendor> {
  const res = await apiClient.patch(`/admin/vendors/${id}`, { coverImageUrl: '' });
  return res.data.data;
}

/** PD-045: saves the complete new order of the stores (first store first); returns the list in its new order. */
export async function reorderVendors(ids: string[]): Promise<Vendor[]> {
  const res = await apiClient.post('/admin/vendors/reorder', { ids });
  return res.data.data;
}

/** PD-058: saves the complete "Recommended" list (first store first; empty = no Recommended row). */
export async function setRecommendedVendors(ids: string[]): Promise<Vendor[]> {
  const res = await apiClient.post('/admin/vendors/recommended', { ids });
  return res.data.data;
}

/** Owner 2026-12-15 (PD-049). Permission OPEN_CLOSE_VENDOR_BRANCHES. */
export interface StoresOpenSummary {
  /** PD-049: the global "Pause all stores" switch. It never changes a store's own open / closed switch. */
  paused: boolean;
  active: number;
  open: number;
  branches: Array<{ id: string; branchName: string; vendorName: string; vendorNameAr: string | null; isOpen: boolean }>;
}

/** PD-049: active branches of active stores with their own open / closed switch, and whether all stores are paused. */
export async function getBranchesOpenSummary(): Promise<StoresOpenSummary> {
  const res = await apiClient.get('/admin/vendor-branches/open-summary');
  return res.data.data;
}

/** PD-049: pause or resume all stores at once. Each store keeps its own switch, so resuming brings it back exactly as it was. */
export async function setStoresPaused(paused: boolean): Promise<StoresOpenSummary> {
  const res = await apiClient.patch('/admin/vendor-branches/pause', { paused });
  return res.data.data;
}

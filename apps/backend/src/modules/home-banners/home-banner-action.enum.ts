/**
 * Where tapping a Home banner leads. Deliberately limited to destinations the customer app already has (no free-form URL, so a banner
 * can never send a customer to an external site): a product page, a vendor branch page, a sector's vendor listing, or the general
 * Hatly / Wasaly request form (SERVICE, owner 2026-12-12; no target). NONE = a purely informative banner (not tappable).
 */
export enum HomeBannerActionType {
  NONE = 'NONE',
  PRODUCT = 'PRODUCT',
  VENDOR = 'VENDOR',
  SECTOR = 'SECTOR',
  /** The general Hatly / Wasaly request form (the customer chooses Hatly or Wasaly there). Has no target. */
  SERVICE = 'SERVICE',
}

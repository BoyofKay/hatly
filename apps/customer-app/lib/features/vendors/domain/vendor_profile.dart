/// Brand-level vendor identity — mirrors the backend's `Vendor` entity
/// exactly (name, nameAr, category, logoUrl). Deliberately does NOT
/// include anything branch-specific (address, hours, open/closed,
/// minimum order) — those belong to [VendorBranchSummary]. A vendor
/// can have multiple branches; this class represents the one thing
/// that's shared across all of them.
class VendorProfile {
  const VendorProfile({
    required this.id,
    required this.name,
    this.nameAr,
    required this.category,
    this.logoUrl,
    this.coverImageUrl,
    this.categoryView = 'AUTO',
  });

  final String id;
  final String name;
  final String? nameAr;
  final String category;
  final String? logoUrl;

  /// The store's wide banner (admin › Stores › Banner). Null → the header falls back to the logo.
  final String? coverImageUrl;

  /// PD-036: how the store's menu sections appear — AUTO, CHIPS or TILES (admin › Stores › Menu look in the app).
  final String categoryView;
}

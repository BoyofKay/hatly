/// A vendor's own menu/catalog section (e.g. "Starters", "Mains") —
/// mirrors the backend's proposed `ProductCategory` entity (not yet
/// implemented — see the Phase 2C assessment). This is a DIFFERENT
/// concept from `home/data/category_fixture.dart`'s marketplace-wide
/// categories (Restaurants, Groceries, ...): those filter WHICH
/// vendors show up on Home; these filter WHICH products show up
/// within one already-chosen vendor's menu. Keeping them as separate
/// types (not sharing a model) avoids conflating "kind of vendor" with
/// "section of one vendor's menu".
class ProductCategoryInfo {
  const ProductCategoryInfo(
      {required this.id,
      required this.name,
      this.nameAr,
      this.tileImageUrl,
      this.hasItems = true,
      this.isOffers = false});

  final String id;
  final String name;
  final String? nameAr;

  /// PD-036: the picture on this section's large tile — its own picture, else the first product photo (chosen by the server); null = an icon.
  final String? tileImageUrl;

  /// PD-036: the section has items the customer can see; an empty section never becomes a tile (nor counts towards AUTO).
  final bool hasItems;

  /// The store marked this section as its "Offers" section: it and every item in it carry the offer tag (owner 2026-12-24).
  final bool isOffers;
}

/// PD-036: the selection behind the "All items" tile — the whole menu, without leaving the store's sections mode.
const String kAllItemsSelection = '*all-items*';

/// PD-036 (owner 2026-12-12): in AUTO, a store with at least this many sections opens on large tiles (same number as the server).
const int kStoreTilesFrom = 8;

/// PD-036: whether a store's menu opens on large section tiles. `categoryView` is the store's setting (AUTO / CHIPS / TILES); an unknown
/// value (a newer server) behaves like AUTO. A store with no sections always shows its products.
bool storeUsesCategoryTiles(String categoryView, int categoryCount) {
  if (categoryCount == 0) return false;
  switch (categoryView) {
    case 'CHIPS':
      return false;
    case 'TILES':
      return true;
    default:
      return categoryCount >= kStoreTilesFrom;
  }
}

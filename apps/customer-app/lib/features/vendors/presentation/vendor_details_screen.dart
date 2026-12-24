import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../core/localization/l10n/app_localizations.dart';
import '../../../core/theme/hatly_theme.dart';
import '../../../shared_widgets/hatly_badge.dart';
import '../../../shared_widgets/filter_action_button.dart';
import '../../../shared_widgets/hatly_loading_view.dart';
import '../../../shared_widgets/hatly_state_view.dart';
import '../../../shared_widgets/hatly_soft_image.dart';
import '../../../shared_widgets/hatly_service_invite.dart';
import '../../../shared_widgets/greyscale.dart';
import '../../hatly_service/data/service_availability.dart';
import '../../../shared_widgets/hatly_cta_button.dart';
import '../../../shared_widgets/hatly_text_field.dart';
import '../../../shared_widgets/store_cover_image.dart';
import '../../../shared_widgets/hatly_rating_inline.dart';
import '../../../shared_widgets/availability_badge.dart';
import '../../../shared_widgets/cart_summary_bar.dart';
import '../../../shared_widgets/sort_menu_button.dart';
import '../../products/data/product_providers.dart';
import '../../products/domain/product_category.dart';
import '../../products/domain/product_filters.dart';
import '../../products/presentation/widgets/product_filter_sheet.dart';
import '../../products/presentation/widgets/product_list_tile.dart';
import '../../products/presentation/widgets/product_list_tile_skeleton.dart';
import '../data/vendor_providers.dart';
import '../domain/vendor_branch_summary.dart';
import '../domain/opening_hours.dart';
import '../domain/vendor_details.dart';
import '../../cart/presentation/widgets/cart_icon_button.dart';
import '../../auth/presentation/auth_gate.dart';
import '../../home/presentation/widgets/home_promo_actions.dart'
    show handleQuickAdd;
import '../../favorites/data/favorites_providers.dart';
import 'widgets/custom_request_action.dart';
import '../../hatly_service/domain/store_hatly_route.dart';

/// Real Vendor Details screen (Phase 2C) — was a placeholder in Phase
/// 2B. Composed of: vendor identity header, branch info section
/// (kept visually and structurally distinct from the vendor identity
/// — see vendor_details.dart), a category filter row scoped to this
/// vendor's own menu, and the filtered product list. No cart/checkout
/// entry point anywhere on this screen — out of scope for this phase.
/// The menu's own order (the server default; never sent as a `sort` value).
const String storeMenuSortValue = 'menu';

class VendorDetailsScreen extends ConsumerStatefulWidget {
  const VendorDetailsScreen(
      {super.key, required this.vendorId, this.initialCategoryId});

  final String vendorId;

  /// Opens the menu on this category (a message link, owner 2026-12-23); the customer can still pick another one.
  final String? initialCategoryId;

  @override
  ConsumerState<VendorDetailsScreen> createState() =>
      _VendorDetailsScreenState();
}

class _VendorDetailsScreenState extends ConsumerState<VendorDetailsScreen> {
  late String? _selectedCategoryId = widget.initialCategoryId;
  String? _sortOption;
  String _searchQuery = '';
  // Filters V1. The committed/active filter state — the filter sheet
  // only ever replaces this wholesale, on Apply.
  ProductFilters _filters = ProductFilters.empty;
  double? _customBubbleY;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final detailsAsync = ref.watch(vendorDetailsProvider(widget.vendorId));

    return detailsAsync.when(
      // Polish pass: the loading state was missing its AppBar (no back
      // button — a real navigation regression on a screen reached via
      // `context.push`, since the AppBar only appeared once loading
      // finished into the error branch) and used a raw
      // `CircularProgressIndicator` instead of the shared `HatlyLoadingView`.
      loading: () => Scaffold(appBar: AppBar(), body: const HatlyLoadingView()),
      error: (error, stackTrace) => Scaffold(
        appBar: AppBar(),
        body: HatlyStateView(
          icon: Icons.error_outline,
          title: l10n.somethingWentWrong,
          retryLabel: l10n.retry,
          onRetry: () => ref.invalidate(vendorDetailsProvider(widget.vendorId)),
        ),
      ),
      data: (details) {
        // PD-036: a store on large section tiles opens on its sections; back from a section returns to them, not out of the store.
        final sectionsAsync =
            ref.watch(productCategoriesProvider(details.branch.id));
        final sectionCount = (sectionsAsync.valueOrNull ?? const [])
            .where((c) => c.hasItems)
            .length;
        // Until the sections arrive a store that may open on tiles shows a skeleton, not its product list (no jump).
        final layoutPending =
            sectionsAsync.isLoading && details.vendor.categoryView != 'CHIPS';
        final tilesMode =
            storeUsesCategoryTiles(details.vendor.categoryView, sectionCount);
        return PopScope(
          canPop: !(tilesMode && _selectedCategoryId != null),
          onPopInvokedWithResult: (didPop, _) {
            if (!didPop) setState(() => _selectedCategoryId = null);
          },
          child: Scaffold(
            bottomNavigationBar: const CartSummaryBar(),
            body: LayoutBuilder(builder: (context, constraints) {
              // Owner decision 2026-12-04: a store with no items listed shows the "Order with Hatly Service" card and NOT the floating
              // custom-request bubble; a store with items shows the bubble only. (Same request as the unfiltered menu, so it is shared.)
              final storeHasNoItems = ref
                      .watch(productListProvider((
                        vendorBranchId: details.branch.id,
                        categoryId: null,
                        // "Highest rated" lists only items with 5+ ratings; it must not make a store with items look empty.
                        sort:
                            _sortOption == 'highestRated' ? null : _sortOption,
                        search: null,
                        page: null,
                        limit: null,
                        availableOnly: ProductFilters.empty.availableOnly,
                        hasOffers: ProductFilters.empty.hasOffers,
                        minPriceMinor: ProductFilters.empty.minPriceMinor,
                        maxPriceMinor: ProductFilters.empty.maxPriceMinor,
                      )))
                      .valueOrNull
                      ?.isEmpty ==
                  true;
              // Overlay never becomes a menu sliver: lazy paging and cached pages survive.
              final maxTop = (constraints.maxHeight - 80)
                  .clamp(0.0, double.infinity)
                  .toDouble();
              final minTop = maxTop < 80 ? 0.0 : 80.0;
              final top = (_customBubbleY ?? constraints.maxHeight * 0.50)
                  .clamp(minTop, maxTop)
                  .toDouble();
              return Stack(children: [
                Positioned.fill(
                    child: _VendorDetailsContent(
                  details: details,
                  tilesMode: tilesMode,
                  layoutPending: layoutPending,
                  selectedCategoryId: _selectedCategoryId,
                  onCategorySelected: (id) =>
                      setState(() => _selectedCategoryId = id),
                  sortOption: _sortOption,
                  onSortChanged: (sort) => setState(() => _sortOption = sort),
                  searchQuery: _searchQuery,
                  onSearchChanged: (query) =>
                      setState(() => _searchQuery = query),
                  filters: _filters,
                  onFiltersChanged: (filters) =>
                      setState(() => _filters = filters),
                )),
                if (details.branch.allowsCustomRequests &&
                    details.branch.isOpen &&
                    !storeHasNoItems)
                  PositionedDirectional(
                    end: HatlySpacing.sm,
                    top: top,
                    child: GestureDetector(
                      onVerticalDragUpdate: (d) => setState(() =>
                          _customBubbleY = (top + d.delta.dy)
                              .clamp(minTop, maxTop)
                              .toDouble()),
                      child: CustomRequestAction(
                        vendorBranchId: details.branch.id,
                        floating: true,
                      ),
                    ),
                  ),
              ]);
            }),
          ),
        );
      },
    );
  }
}

class _VendorDetailsContent extends ConsumerWidget {
  const _VendorDetailsContent({
    required this.details,
    required this.tilesMode,
    required this.layoutPending,
    required this.selectedCategoryId,
    required this.onCategorySelected,
    required this.sortOption,
    required this.onSortChanged,
    required this.searchQuery,
    required this.onSearchChanged,
    required this.filters,
    required this.onFiltersChanged,
  });

  final VendorDetails details;

  /// PD-036: this store's menu opens on large section tiles (store setting TILES, or AUTO with many sections).
  final bool tilesMode;

  /// PD-036: the sections are still loading and the store may open on tiles — show a skeleton rather than a list that then jumps.
  final bool layoutPending;
  final String? selectedCategoryId;
  final ValueChanged<String?> onCategorySelected;
  final String? sortOption;
  final ValueChanged<String?> onSortChanged;
  final String searchQuery;
  final ValueChanged<String> onSearchChanged;
  final ProductFilters filters;
  final ValueChanged<ProductFilters> onFiltersChanged;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final isArabic = Localizations.localeOf(context).languageCode == 'ar';
    final vendorName = isArabic && details.vendor.nameAr != null
        ? details.vendor.nameAr!
        : details.vendor.name;

    final categoriesAsync =
        ref.watch(productCategoriesProvider(details.branch.id));
    final productListParams = (
      vendorBranchId: details.branch.id,
      // The "All items" tile shows the whole menu (no section filter).
      categoryId:
          selectedCategoryId == kAllItemsSelection ? null : selectedCategoryId,
      sort: sortOption,
      search: searchQuery.isEmpty ? null : searchQuery,
      page: null,
      limit: null,
      availableOnly: filters.availableOnly,
      hasOffers: filters.hasOffers,
      minPriceMinor: filters.minPriceMinor,
      maxPriceMinor: filters.maxPriceMinor,
    );
    final productsAsync = ref.watch(productListProvider(productListParams));
    // The menu loads 20 at a time: the first page above, then the next pages as the customer nears the end of the list.
    final more = ref.watch(moreProductsProvider(productListParams));
    final firstPage = productsAsync.valueOrNull;
    // PD-036: the sections grid shows while the customer has not picked a section, searched, sorted or filtered — and the store has
    // items (an empty store keeps its "Order with Hatly Service" invite).
    final showTiles = tilesMode &&
        selectedCategoryId == null &&
        searchQuery.isEmpty &&
        filters.activeCount == 0 &&
        sortOption == null &&
        !(firstPage != null && firstPage.isEmpty);
    final canLoadMore = !showTiles &&
        firstPage != null &&
        firstPage.length >= kMenuPageSize &&
        !more.done;

    // Filters V1: real bounds derived from the vendor's own currently-loaded (unfiltered-by-price)
    // product list — never a hardcoded/arbitrary business limit, never a second network call.
    final loadedPrices =
        productsAsync.valueOrNull?.map((p) => p.priceMinor).toList() ??
            const <int>[];
    final minAvailablePriceMinor = loadedPrices.isEmpty
        ? null
        : loadedPrices.reduce((a, b) => a < b ? a : b);
    final maxAvailablePriceMinor = loadedPrices.isEmpty
        ? null
        : loadedPrices.reduce((a, b) => a > b ? a : b);

    return NotificationListener<ScrollNotification>(
      onNotification: (n) {
        if (canLoadMore && !more.loading && n.metrics.extentAfter < 600) {
          ref.read(moreProductsProvider(productListParams).notifier).loadMore();
        }
        return false;
      },
      child: CustomScrollView(
        slivers: [
          SliverToBoxAdapter(
              child: _VendorHeader(details: details, vendorName: vendorName)),
          if (!details.branch.isOpen)
            const SliverToBoxAdapter(child: _ClosedBanner()),
          // Visual UX (reference comparison): the menu search comes straight after the vendor/branch
          // info, then the menu sections, directly above the products they filter.
          const SliverToBoxAdapter(child: SizedBox(height: HatlySpacing.sm)),
          SliverToBoxAdapter(
            child: _ProductSearchAndSortBar(
              searchQuery: searchQuery,
              onSearchChanged: onSearchChanged,
              sortOption: sortOption,
              onSortChanged: onSortChanged,
              filters: filters,
              onFiltersChanged: onFiltersChanged,
              minAvailablePriceMinor: minAvailablePriceMinor,
              maxAvailablePriceMinor: maxAvailablePriceMinor,
            ),
          ),
          const SliverToBoxAdapter(child: SizedBox(height: HatlySpacing.sm)),
          SliverToBoxAdapter(
            child: categoriesAsync.when(
              loading: () => const SizedBox(height: 44),
              // Non-critical: the product list below still works
              // unfiltered even if this vendor's own category chips fail
              // to load — no need to block the whole screen on it.
              error: (error, stackTrace) => const SizedBox.shrink(),
              // PD-036: on the sections grid the tiles replace the chips; inside a section the chips switch sections, and their
              // first chip ("Sections") goes back to the grid.
              data: (categories) => showTiles
                  ? const SizedBox.shrink()
                  : _CategoryChipsRow(
                      categories: categories,
                      selectedCategoryId: selectedCategoryId,
                      onCategorySelected: onCategorySelected,
                      // In sections mode the first chip goes back to the tiles ("Sections") — except while a search, sort or
                      // filter already shows the whole menu, where it is the selected "All".
                      allLabel: tilesMode && selectedCategoryId != null
                          ? l10n.storeSections
                          : l10n.allProducts,
                    ),
            ),
          ),
          const SliverToBoxAdapter(child: SizedBox(height: 8)),
          if (layoutPending)
            const SliverToBoxAdapter(
              child: Padding(
                padding: EdgeInsets.symmetric(horizontal: 16),
                child: Column(children: [
                  ProductListTileSkeleton(),
                  ProductListTileSkeleton(),
                ]),
              ),
            )
          else if (showTiles)
            _CategoryTilesGrid(
              categories: (categoriesAsync.valueOrNull ?? const [])
                  .where((c) => c.hasItems)
                  .toList(),
              onCategorySelected: onCategorySelected,
            )
          else
            productsAsync.when(
              loading: () => const SliverToBoxAdapter(
                child: Padding(
                  padding: EdgeInsets.symmetric(horizontal: 16),
                  child: Column(
                    children: [
                      ProductListTileSkeleton(),
                      ProductListTileSkeleton(),
                      ProductListTileSkeleton(),
                    ],
                  ),
                ),
              ),
              error: (error, stackTrace) => SliverToBoxAdapter(
                child: SizedBox(
                  height: 200,
                  child: HatlyStateView(
                    icon: Icons.wifi_off_rounded,
                    title: l10n.somethingWentWrong,
                    retryLabel: l10n.retry,
                    onRetry: () =>
                        ref.invalidate(productListProvider(productListParams)),
                  ),
                ),
              ),
              data: (firstProducts) {
                final products = [...firstProducts, ...more.items];
                if (products.isEmpty) {
                  // Owner decision 2026-12-04: a store may have no items listed yet. Instead of "no results", invite the
                  // customer to order from it with Hatly Service. A search or filter with no result keeps the plain message.
                  // Hotfix 2026-12-05: "Highest rated" (5+ ratings) or "Offers" can empty a store that has items — that is
                  // "no matches", not "no items listed".
                  final browsingAll = (selectedCategoryId == null ||
                          selectedCategoryId == kAllItemsSelection) &&
                      searchQuery.isEmpty &&
                      filters.activeCount == 0 &&
                      sortOption != 'highestRated' &&
                      sortOption != 'offers';
                  if (browsingAll) {
                    // Owner 2026-12-10: also greyed out when Hatly Service itself is switched off in Settings.
                    final storeClosed = !details.branch.isOpen;
                    final serviceClosed =
                        !watchServiceAvailability(ref).hatlyService;
                    final cardClosed = storeClosed || serviceClosed;
                    return SliverToBoxAdapter(
                      child: Padding(
                        padding: const EdgeInsets.fromLTRB(HatlySpacing.md,
                            HatlySpacing.sm, HatlySpacing.md, 96),
                        // Owner 2026-12-10: a closed store takes no order of any kind — its Hatly Service card is greyed out too.
                        child: Opacity(
                          key: const Key('store-no-items-dim'),
                          opacity: cardClosed ? 0.55 : 1,
                          child: Greyscale(
                            enabled: cardClosed,
                            child: HatlyServiceInvite(
                              key: const Key('store-no-items-invite'),
                              icon: Icons.delivery_dining_outlined,
                              title: isArabic
                                  ? 'قول لهاتلي محتاج إيه من $vendorName وإحنا نجيبهولك.'
                                  : "Tell Hatly what you need from $vendorName and we'll bring it to you.",
                              description: serviceClosed && !storeClosed
                                  ? l10n.serviceClosedHatly
                                  : storeClosed
                                      ? (isArabic
                                          ? 'المتجر مقفول دلوقتي. تقدر تطلب منه لما يفتح.'
                                          : 'This store is closed now. You can order from it when it opens.')
                                      : isArabic
                                          ? 'خدمة هاتلي بتشتريهولك وتوصّلهولك لحد باب البيت.'
                                          : 'Hatly Service buys it for you and delivers it to your door.',
                              action: HatlyCtaButton(
                                key: const Key('store-no-items-hatly-service'),
                                label: isArabic
                                    ? 'اطلب بخدمة هاتلي'
                                    : 'Order with Hatly Service',
                                // Owner 2026-12-05: like the store's own bubble — From is this store, To the customer's address.
                                onPressed: cardClosed
                                    ? null
                                    : () => context.push(storeHatlyServiceRoute(
                                        placeName: vendorName,
                                        latitude: details.branch.latitude,
                                        longitude: details.branch.longitude)),
                              ),
                            ),
                          ),
                        ),
                      ),
                    );
                  }
                  return SliverToBoxAdapter(
                    child: SizedBox(
                      height: 180,
                      child: HatlyStateView(
                          icon: Icons.no_food_outlined,
                          title: l10n.noProductsFound),
                    ),
                  );
                }
                return SliverPadding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  sliver: SliverList(
                    delegate: SliverChildBuilderDelegate(
                      (context, index) {
                        final product = products[index];
                        return ProductListTile(
                          product: product,
                          onTap: () => context.push('/products/${product.id}'),
                          // Same one-tap add as Home (one unit via the cart controller; hands off to the product
                          // page when the backend needs an option/weight choice or the cart is another branch's).
                          onQuickAdd: details.branch.isOpen
                              ? () => handleQuickAdd(context, ref, product.id)
                              : null,
                          orderingDisabled: !details.branch.isOpen,
                        );
                      },
                      childCount: products.length,
                    ),
                  ),
                );
              },
            ),
          if (more.loading && !showTiles && !layoutPending)
            const SliverToBoxAdapter(
              child: Padding(
                padding: EdgeInsets.symmetric(horizontal: 16),
                child: ProductListTileSkeleton(),
              ),
            )
          else if (more.failed && canLoadMore)
            SliverToBoxAdapter(
              child: Center(
                child: TextButton(
                  key: const Key('menu-load-more-retry'),
                  onPressed: () => ref
                      .read(moreProductsProvider(productListParams).notifier)
                      .loadMore(),
                  child: Text(l10n.retry),
                ),
              ),
            ),
          const SliverToBoxAdapter(child: SizedBox(height: 24)),
        ],
      ),
    );
  }
}

class _VendorHeader extends StatelessWidget {
  const _VendorHeader({required this.details, required this.vendorName});
  final VendorDetails details;
  final String vendorName;

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Stack(clipBehavior: Clip.none, children: [
        ClipRRect(
          borderRadius:
              const BorderRadius.vertical(bottom: Radius.circular(14)),
          child: StoreCoverImage(
            coverUrl: details.vendor.coverImageUrl,
            logoUrl: details.vendor.logoUrl,
            width: double.infinity,
            height: MediaQuery.sizeOf(context).width * 9 / 16,
            radius: 0,
          ),
        ),
        PositionedDirectional(
          start: 12,
          top: 6,
          child: Material(
            color: const Color(0xAA000000),
            shape: const CircleBorder(),
            child: IconButton(
              key: const Key('store-hero-back'),
              icon: const Icon(Icons.arrow_back_rounded, color: Colors.white),
              tooltip: MaterialLocalizations.of(context).backButtonTooltip,
              onPressed: () => Navigator.of(context).maybePop(),
            ),
          ),
        ),
        PositionedDirectional(
          end: 12,
          top: 6,
          child: Material(
              color: const Color(0xAA000000),
              shape: const CircleBorder(),
              child: _FavoriteHeartButton(vendorId: details.vendor.id)),
        ),
        PositionedDirectional(
          start: 112,
          end: 12,
          bottom: 8,
          child: Align(
            alignment: AlignmentDirectional.centerEnd,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
              decoration: BoxDecoration(
                  color: Colors.white.withValues(alpha: .84),
                  borderRadius: BorderRadius.circular(8)),
              child: Text(vendorName,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.titleLarge?.copyWith(
                      color: Colors.black, fontWeight: FontWeight.w800)),
            ),
          ),
        ),
        PositionedDirectional(
          start: 20,
          bottom: -40,
          child: Container(
            padding: const EdgeInsets.all(4),
            decoration: BoxDecoration(
                color: p.surface,
                shape: BoxShape.circle,
                boxShadow: const [
                  BoxShadow(color: Color(0x30000000), blurRadius: 10)
                ]),
            child: HatlySoftImage(
                url: details.vendor.logoUrl,
                width: 78,
                height: 78,
                circular: true,
                placeholderIcon: Icons.store_outlined),
          ),
        ),
      ]),
      Padding(
        padding: const EdgeInsetsDirectional.fromSTEB(112, 4, 12, 0),
        child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 44),
            child: _BranchInfoSection(branch: details.branch)),
      ),
      Padding(
        padding: const EdgeInsetsDirectional.fromSTEB(20, 6, 20, 6),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (details.ratingCount > 0)
            Padding(
                padding: const EdgeInsets.only(top: 5),
                child: HatlyRatingInline(
                    key: const Key('vendor-details-rating'),
                    average: details.ratingAverage,
                    count: details.ratingCount)),
        ]),
      ),
    ]);
  }
}

/// Branch info kept in its own visually distinct section — reinforces
/// that this is the branch's data, not the vendor's, in the UI itself
/// and not just in code structure (see vendor_details.dart).
class _BranchInfoSection extends StatelessWidget {
  const _BranchInfoSection({required this.branch});

  final VendorBranchSummary branch;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    final hoursLabel = todayHoursLabel(branch.openingHours, l10n);

    return Container(
      margin: EdgeInsets.zero,
      padding: const EdgeInsets.symmetric(vertical: 3),
      // Polish pass: was `HatlyColors.background`/`HatlyColors.textMuted`
      // (fixed light-mode constants) — this container stayed a bright
      // off-white box on a dark screen in Dark Mode. `p.surfaceSoft`/
      // `p.textMuted` are the theme-aware equivalents.
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.location_on_rounded, size: 18, color: p.accent),
              const SizedBox(width: HatlySpacing.sm),
              Expanded(
                  child: Text(branch.address,
                      style: Theme.of(context).textTheme.bodyMedium)),
            ],
          ),
          const SizedBox(height: HatlySpacing.sm),
          // Wrap, not Row: at 320px with large text the hours drop to the next line instead of overflowing.
          Wrap(
            spacing: HatlySpacing.sm,
            runSpacing: HatlySpacing.xs,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              AvailabilityBadge(
                isOpen: branch.isOpen,
                openLabel: l10n.vendorOpenNow,
                closedLabel: l10n.vendorClosed,
              ),
              if (hoursLabel != null) ...[
                Icon(Icons.schedule_outlined, size: 14, color: p.textMuted),
                Text(
                  hoursLabel,
                  key: const Key('vendor-details-hours'),
                  style: Theme.of(context).textTheme.bodySmall,
                ),
              ],
            ],
          ),
        ],
      ),
    );
  }
}

/// Shown under the branch info when the store is closed (switched off, temporarily closed or outside its working hours):
/// the menu stays browsable, ordering is refused (owner request 2026-11-23).
class _ClosedBanner extends StatelessWidget {
  const _ClosedBanner();

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    return Container(
      key: const Key('vendor-closed-banner'),
      margin: const EdgeInsets.fromLTRB(
          HatlySpacing.md, HatlySpacing.sm, HatlySpacing.md, 0),
      padding: const EdgeInsets.all(HatlySpacing.ms),
      decoration: BoxDecoration(
          color: p.surface,
          border: Border.all(color: p.border),
          borderRadius: BorderRadius.circular(HatlyRadius.card)),
      child: Row(children: [
        Icon(Icons.lock_clock_outlined, color: p.textMuted),
        const SizedBox(width: HatlySpacing.sm),
        Expanded(child: Text(l10n.vendorClosedBanner)),
      ]),
    );
  }
}

/// CONFIRMED (Discovery & Ranking): a search field + sort control
/// scoped to THIS vendor's own menu — never a marketplace-wide search
/// (that's `vendor_list_screen.dart`'s own, separate control). Both
/// values flow straight into `productListProvider`'s real backend
/// query; neither is ever used to filter/sort/re-rank the already-
/// fetched list client-side.
class _ProductSearchAndSortBar extends StatelessWidget {
  const _ProductSearchAndSortBar({
    required this.searchQuery,
    required this.onSearchChanged,
    required this.sortOption,
    required this.onSortChanged,
    required this.filters,
    required this.onFiltersChanged,
    required this.minAvailablePriceMinor,
    required this.maxAvailablePriceMinor,
  });

  final String searchQuery;
  final ValueChanged<String> onSearchChanged;
  final String? sortOption;
  final ValueChanged<String?> onSortChanged;
  final ProductFilters filters;
  final ValueChanged<ProductFilters> onFiltersChanged;
  final int? minAvailablePriceMinor;
  final int? maxAvailablePriceMinor;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    // Dark Mode fix (audit F-D3): fixed `Colors.grey.shade100` search fill —
    // identical to the old constant in Light Mode.
    final searchField = HatlyTextField(
      isSearch: true,
      onChanged: onSearchChanged,
      hintText: Localizations.localeOf(context).languageCode == 'ar'
          ? 'ابحث عن منتج'
          : 'Search items',
    );
    final filterButton = FilterActionButton(
      key: const Key('product-filter-action'),
      label: l10n.filterAction,
      activeCount: filters.activeCount,
      onTap: () async {
        final result = await showModalBottomSheet<ProductFilters>(
          context: context,
          isScrollControlled: true,
          builder: (_) => ProductFilterSheet(
            initialFilters: filters,
            minAvailablePriceMinor: minAvailablePriceMinor,
            maxAvailablePriceMinor: maxAvailablePriceMinor,
          ),
        );
        if (result != null) onFiltersChanged(result);
      },
    );
    // Owner 2026-12-05: the default is the store's menu as arranged in the admin panel (category by category), not "Newest".
    final sortButton = SortMenuButton(
      key: const Key('product-sort-menu'),
      value: sortOption ?? storeMenuSortValue,
      label: l10n.sortStoreMenu,
      onChanged: (v) => onSortChanged(v == storeMenuSortValue ? null : v),
      options: [
        (storeMenuSortValue, l10n.sortStoreMenu),
        ('newest', l10n.sortNewest),
        ('highestRated', l10n.sortHighestRated),
        ('bestSelling', l10n.sortBestSelling),
        ('price_asc', l10n.sortPriceLowToHigh),
        ('price_desc', l10n.sortPriceHighToLow),
        ('offers', l10n.sortOffers),
      ],
    );

    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
      child: LayoutBuilder(builder: (context, constraints) {
        // A narrow screen or large text (320px at 2×) has no room for the field and both labelled
        // buttons on one line: the buttons then wrap under the field instead of overflowing it.
        final scale = MediaQuery.textScalerOf(context).scale(1);
        if (constraints.maxWidth / scale < 300) {
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              searchField,
              const SizedBox(height: 8),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [filterButton, sortButton],
              ),
            ],
          );
        }
        return Row(
          children: [
            Expanded(child: searchField),
            const SizedBox(width: 8),
            filterButton,
            const SizedBox(width: 8),
            sortButton,
          ],
        );
      }),
    );
  }
}

/// PD-036 (owner 2026-12-12): a store's menu sections as large picture tiles, two per row — for stores with many sections such as
/// supermarkets. Tapping a tile shows that section's products.
class _CategoryTilesGrid extends StatelessWidget {
  const _CategoryTilesGrid(
      {required this.categories, required this.onCategorySelected});

  final List<ProductCategoryInfo> categories;
  final ValueChanged<String?> onCategorySelected;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final isArabic = Localizations.localeOf(context).languageCode == 'ar';
    final p = context.palette;
    return SliverPadding(
      padding: const EdgeInsets.symmetric(horizontal: 16),
      sliver: SliverMainAxisGroup(slivers: [
        SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.only(bottom: HatlySpacing.sm),
            child: Text(l10n.storeSectionsHint,
                key: const Key('store-sections-hint'),
                style: TextStyle(fontSize: 13, color: p.textMuted)),
          ),
        ),
        SliverGrid(
          gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
            crossAxisCount: 2,
            mainAxisSpacing: 12,
            crossAxisSpacing: 12,
            childAspectRatio: 0.9,
          ),
          delegate: SliverChildBuilderDelegate(
            (context, index) {
              // The last tile opens the whole menu ("All items"), so items of no shown section are never out of reach.
              final allItems = index == categories.length;
              final category = allItems
                  ? ProductCategoryInfo(
                      id: kAllItemsSelection, name: l10n.storeAllItems)
                  : categories[index];
              final label = isArabic && category.nameAr != null
                  ? category.nameAr!
                  : category.name;
              return Semantics(
                button: true,
                label: l10n.storeSectionOpen(label),
                excludeSemantics: true,
                child: Material(
                  color: p.surfaceSoft,
                  borderRadius: BorderRadius.circular(16),
                  clipBehavior: Clip.antiAlias,
                  child: InkWell(
                    key: Key('category-tile-${category.id}'),
                    onTap: () => onCategorySelected(category.id),
                    // Owner 2026-12-12: the last tile is the words "See All Items" / «عرض كل المنتجات», not a blank picture.
                    child: allItems
                        ? Container(
                            key: const Key('category-tile-all-text'),
                            color: p.accentSoft,
                            alignment: Alignment.center,
                            padding: const EdgeInsets.all(HatlySpacing.md),
                            child: Text(
                              label,
                              maxLines: 3,
                              overflow: TextOverflow.ellipsis,
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                  fontSize: 18,
                                  fontWeight: FontWeight.w800,
                                  height: 1.3,
                                  color: p.accent),
                            ),
                          )
                        : Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              Expanded(
                                child: Stack(
                                  fit: StackFit.expand,
                                  children: [
                                    HatlySoftImage(
                                      url: category.tileImageUrl,
                                      radius: 0,
                                      placeholderIcon: Icons.category_outlined,
                                      placeholderIconSize: 40,
                                    ),
                                    // Owner 2026-12-24: the store's Offers section carries the offer tag.
                                    if (category.isOffers)
                                      PositionedDirectional(
                                        top: 8,
                                        start: 8,
                                        child: HatlyBadge(
                                            key: Key(
                                                'category-offer-tag-${category.id}'),
                                            kind: HatlyBadgeKind.offer,
                                            label: l10n.badgeOffer),
                                      ),
                                  ],
                                ),
                              ),
                              Padding(
                                padding: const EdgeInsets.symmetric(
                                    horizontal: 10, vertical: 10),
                                child: Text(
                                  label,
                                  maxLines: 2,
                                  overflow: TextOverflow.ellipsis,
                                  textAlign: TextAlign.center,
                                  style: TextStyle(
                                      fontSize: 14,
                                      fontWeight: FontWeight.w700,
                                      color: p.textPrimary),
                                ),
                              ),
                            ],
                          ),
                  ),
                ),
              );
            },
            childCount: categories.length + 1,
          ),
        ),
      ]),
    );
  }
}

class _CategoryChipsRow extends StatelessWidget {
  const _CategoryChipsRow({
    required this.categories,
    required this.selectedCategoryId,
    required this.onCategorySelected,
    required this.allLabel,
  });

  final List<ProductCategoryInfo> categories;
  final String? selectedCategoryId;
  final ValueChanged<String?> onCategorySelected;

  /// "All" — or "Sections" on a store with section tiles, where it goes back to the tiles.
  final String allLabel;

  @override
  Widget build(BuildContext context) {
    final isArabic = Localizations.localeOf(context).languageCode == 'ar';

    if (categories.isEmpty) return const SizedBox.shrink();

    return SizedBox(
      height: 40,
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 16),
        children: [
          _CategoryChip(
            label: allLabel,
            selected: selectedCategoryId == null,
            onTap: () => onCategorySelected(null),
          ),
          const SizedBox(width: 8),
          for (final category in categories) ...[
            _CategoryChip(
              key: category.isOffers
                  ? Key('category-chip-offer-${category.id}')
                  : null,
              label: isArabic && category.nameAr != null
                  ? category.nameAr!
                  : category.name,
              isOffers: category.isOffers,
              selected: selectedCategoryId == category.id,
              onTap: () => onCategorySelected(category.id),
            ),
            const SizedBox(width: 8),
          ],
        ],
      ),
    );
  }
}

class _CategoryChip extends StatelessWidget {
  const _CategoryChip(
      {super.key,
      required this.label,
      required this.selected,
      required this.onTap,
      this.isOffers = false});

  final String label;

  /// The store's Offers section: a tag icon before its name (owner 2026-12-24).
  final bool isOffers;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    // Dark Mode fix (audit F-D3): fixed `Colors.grey.shade100`/`textDark` —
    // identical to the old constants in Light Mode.
    // Polish pass: the selected state used to stay hardcoded white-on-orange
    // (2.6:1 contrast) — now `p.accentOn` (7:1), matching this chip's own two
    // "deliberately identical" twins (`_SubcategoryChip`, `_RatingChip`),
    // which were fixed the same way.
    final p = context.palette;
    return ChoiceChip(
      label: Text(label),
      avatar: isOffers
          ? Icon(Icons.local_offer,
              size: 14,
              color: selected ? p.accentOn : HatlyColors.primaryOrange)
          : null,
      showCheckmark: false,
      selected: selected,
      onSelected: (_) => onTap(),
      selectedColor: HatlyColors.primaryOrange,
      labelStyle: TextStyle(
        fontSize: 12,
        fontWeight: FontWeight.w600,
        color: selected ? p.accentOn : p.textPrimary,
      ),
      backgroundColor: p.surfaceSoft,
      shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(20), side: BorderSide.none),
    );
  }
}

/// Favorites Chunk 3. Same source-of-truth/no-per-card-request/
/// narrow-rebuild reasoning as VendorCard's own `_FavoriteHeartButton`
/// — kept as a separate private copy in this file, per this chunk's
/// own file-scope restriction (no new shared-widget file introduced
/// for this).
class _FavoriteHeartButton extends ConsumerWidget {
  const _FavoriteHeartButton({required this.vendorId});

  final String vendorId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final controller = ref.watch(favoritesControllerProvider.notifier);
    final isLoading = ref.watch(favoritesControllerProvider).isLoading;
    final isFavorited = controller.isFavorited(vendorId);

    return IconButton(
      icon: Icon(
        isFavorited ? Icons.favorite : Icons.favorite_border,
        color: isFavorited ? HatlyColors.primaryOrange : Colors.white,
      ),
      tooltip:
          isFavorited ? l10n.favoritesRemoveAction : l10n.favoritesAddAction,
      onPressed: isLoading
          ? null
          : () async {
              // Favourites belong to an account: a guest is sent to sign-in first (nothing is requested).
              if (!requireSignIn(context, ref)) return;
              final error = isFavorited
                  ? await controller.remove(vendorId)
                  : await controller.add(vendorId);
              if (error != null && context.mounted) {
                ScaffoldMessenger.of(context).showSnackBar(
                  SnackBar(
                      content: Text(error.message.isNotEmpty
                          ? error.message
                          : l10n.somethingWentWrong)),
                );
              }
            },
    );
  }
}

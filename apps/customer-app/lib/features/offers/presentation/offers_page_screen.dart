import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/localization/l10n/app_localizations.dart';
import '../../../core/theme/hatly_theme.dart';
import '../../../core/utils/money_formatter.dart';
import '../../../shared_widgets/hatly_loading_view.dart';
import '../../../shared_widgets/hatly_soft_image.dart';
import '../../../shared_widgets/hatly_state_view.dart';
import '../../auth/presentation/auth_gate.dart';
import '../../home/presentation/widgets/home_horizontal_row.dart';
import '../../home/presentation/widgets/home_promo_actions.dart';
import '../../products/domain/product.dart';
import '../../products/presentation/widgets/product_card.dart';
import '../../promotions/data/promotions_api.dart';
import '../../promotions/domain/deal.dart';
import '../../promotions/presentation/deals_section.dart';
import '../data/offers_page_api.dart';

enum OffersSort { recommended, rating, discount, newest }

/// PD-060 (owner 2026-12-24, approved proposal): Profile → Offers. No promotional banners (owner). From the top: search, sector chips,
/// the customer's vouchers, offers ending within 48 h, then every offer grouped by store (one cart is one store): the store's name,
/// open/closed, rating, its store-wide deal and its offer items — discounts, special prices, Buy X get Y and its "Offers" section.
/// Closed stores go to the bottom. Sort: recommended (open, most offers), top rated, biggest discount, newest.
class OffersPageScreen extends ConsumerStatefulWidget {
  const OffersPageScreen({super.key});

  @override
  ConsumerState<OffersPageScreen> createState() => _OffersPageScreenState();
}

class _OffersPageScreenState extends ConsumerState<OffersPageScreen> {
  String _query = '';
  String? _sectorId;
  OffersSort _sort = OffersSort.recommended;
  Timer? _tick;

  @override
  void initState() {
    super.initState();
    // the "Ends in …" labels stay current
    _tick = Timer.periodic(const Duration(minutes: 1), (_) {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  bool _matches(Product p, OffersPageStore? store, bool arabic) {
    final q = _query.trim().toLowerCase();
    if (q.isEmpty) return true;
    final names = [
      p.name,
      p.nameAr ?? '',
      p.storeName ?? '',
      p.storeNameAr ?? '',
      store?.vendor.name ?? '',
      store?.vendor.nameAr ?? '',
    ];
    return names.any((n) => n.toLowerCase().contains(q));
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final async = ref.watch(offersPageProvider);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.homeSeeAllOffersTitle)),
      body: SafeArea(
        child: async.when(
          loading: () => const HatlyLoadingView(),
          error: (_, __) => HatlyStateView(
            icon: Icons.error_outline,
            title: l10n.somethingWentWrong,
            retryLabel: l10n.retry,
            onRetry: () => ref.invalidate(offersPageProvider),
          ),
          data: (data) => RefreshIndicator(
            onRefresh: () async {
              ref.invalidate(offersPageProvider);
              ref.invalidate(myVouchersProvider);
              await ref
                  .read(offersPageProvider.future)
                  .catchError((_) => const OffersPageData());
            },
            child: _body(context, data),
          ),
        ),
      ),
    );
  }

  Widget _body(BuildContext context, OffersPageData data) {
    final l10n = AppLocalizations.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final storeById = {for (final s in data.stores) s.vendor.id: s};
    bool inSector(String branchId) =>
        _sectorId == null || storeById[branchId]?.sectorId == _sectorId;

    final items = data.products
        .where((p) =>
            inSector(p.vendorBranchId) &&
            _matches(p, storeById[p.vendorBranchId], arabic))
        .toList();
    final itemsByStore = <String, List<Product>>{};
    for (final p in items) {
      (itemsByStore[p.vendorBranchId] ??= []).add(p);
    }
    final q = _query.trim().toLowerCase();
    final stores = data.stores.where((s) {
      if (!inSector(s.vendor.id)) return false;
      if (itemsByStore.containsKey(s.vendor.id)) return true;
      // a store whose only offer is store-wide stays when its name matches (or there is no search)
      return s.deals.isNotEmpty &&
          (q.isEmpty ||
              s.vendor.name.toLowerCase().contains(q) ||
              (s.vendor.nameAr ?? '').toLowerCase().contains(q));
    }).toList();
    _sortStores(stores, itemsByStore);

    final now = DateTime.now();
    final endingSoon = items
        .where((p) =>
            p.activeOffer?.endAt != null &&
            p.activeOffer!.endAt!.isAfter(now) &&
            p.activeOffer!.endAt!.difference(now) <= const Duration(hours: 48))
        .toList()
      ..sort((a, b) => a.activeOffer!.endAt!.compareTo(b.activeOffer!.endAt!));

    final signedIn = ref.watch(isSignedInProvider);
    final vouchers = signedIn
        ? (ref.watch(myVouchersProvider).valueOrNull ?? const <Voucher>[])
        : const <Voucher>[];

    final nothing = data.products.isEmpty && data.stores.isEmpty;
    return ListView(
      key: const Key('offers-page'),
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.only(bottom: HatlySpacing.xl),
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(HatlySpacing.screenPadding,
              HatlySpacing.sm, HatlySpacing.screenPadding, 0),
          child: TextField(
            key: const Key('offers-search'),
            onChanged: (v) => setState(() => _query = v),
            textInputAction: TextInputAction.search,
            decoration: InputDecoration(
              hintText: l10n.offersSearchHint,
              prefixIcon: const Icon(Icons.search),
              isDense: true,
            ),
          ),
        ),
        if (data.sectors.length > 1)
          _Chips(
            keyPrefix: 'offers-sector',
            selected: _sectorId ?? '',
            options: [
              ('', l10n.offersAll),
              for (final s in data.sectors) (s.id, s.label(arabic)),
            ],
            onSelected: (id) =>
                setState(() => _sectorId = id.isEmpty ? null : id),
          ),
        if (vouchers.isNotEmpty || data.hatlyDeals.isNotEmpty) ...[
          _SectionTitle(l10n.offersVouchersTitle,
              onMore:
                  signedIn ? () => context.push('/profile/vouchers') : null),
          SizedBox(
            height: 104,
            child: ListView.separated(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(
                  horizontal: HatlySpacing.screenPadding),
              itemCount: vouchers.length + data.hatlyDeals.length,
              separatorBuilder: (_, __) =>
                  const SizedBox(width: HatlySpacing.sm),
              // the customer's own vouchers first, then Hatly's deals for everyone (free delivery, ...)
              itemBuilder: (context, i) => i < vouchers.length
                  ? _DealChip(
                      key: Key('offers-voucher-${vouchers[i].code}'),
                      deal: vouchers[i].deal,
                      onTap: () => context.push('/profile/vouchers'))
                  : _DealChip(
                      key: Key(
                          'offers-hatly-deal-${data.hatlyDeals[i - vouchers.length].promotionId}'),
                      deal: data.hatlyDeals[i - vouchers.length],
                      hatly: true),
            ),
          ),
        ],
        if (nothing)
          Padding(
            padding: const EdgeInsets.only(top: HatlySpacing.xl),
            child: HatlyStateView(
                key: const Key('offers-empty'),
                icon: Icons.local_offer_outlined,
                title: l10n.offersEmpty),
          )
        else ...[
          if (endingSoon.isNotEmpty) ...[
            _SectionTitle('⚡ ${l10n.offersEndingSoon}'),
            HomeHorizontalRow(
              key: const Key('offers-ending-soon'),
              itemCount: endingSoon.length,
              itemBuilder: (context, i, width) => Stack(
                children: [
                  ProductCard(
                    product: endingSoon[i],
                    width: width,
                    showStore: true,
                    elevated: false,
                    onTap: () => context.push(productRoute(endingSoon[i].id)),
                    onQuickAdd: () =>
                        handleQuickAdd(context, ref, endingSoon[i].id),
                  ),
                  PositionedDirectional(
                    top: HatlySpacing.xs,
                    start: HatlySpacing.xs,
                    child: _EndsIn(endAt: endingSoon[i].activeOffer!.endAt!),
                  ),
                ],
              ),
            ),
          ],
          _SectionTitle('🏪 ${l10n.offersByStore}'),
          _Chips(
            keyPrefix: 'offers-sort',
            selected: _sort.name,
            options: [
              (OffersSort.recommended.name, l10n.offersSortRecommended),
              (OffersSort.rating.name, l10n.offersSortRating),
              (OffersSort.discount.name, l10n.offersSortDiscount),
              (OffersSort.newest.name, l10n.offersSortNewest),
            ],
            onSelected: (v) =>
                setState(() => _sort = OffersSort.values.byName(v)),
          ),
          if (stores.isEmpty)
            Padding(
              padding: const EdgeInsets.all(HatlySpacing.lg),
              child: Text(l10n.offersNoMatch,
                  key: const Key('offers-no-match'),
                  textAlign: TextAlign.center,
                  style: context.type.body),
            ),
          for (final s in stores)
            _StoreOffersCard(
                store: s, items: itemsByStore[s.vendor.id] ?? const []),
        ],
      ],
    );
  }

  void _sortStores(
      List<OffersPageStore> stores, Map<String, List<Product>> itemsByStore) {
    int count(OffersPageStore s) =>
        (itemsByStore[s.vendor.id]?.length ?? 0) + s.deals.length;
    DateTime newest(OffersPageStore s) =>
        (itemsByStore[s.vendor.id] ?? const [])
            .map((p) => p.createdAt ?? DateTime(2000))
            .fold(DateTime(2000), (a, b) => b.isAfter(a) ? b : a);
    stores.sort((a, b) {
      // closed stores always go to the bottom
      if (a.vendor.isOpen != b.vendor.isOpen) return a.vendor.isOpen ? -1 : 1;
      switch (_sort) {
        case OffersSort.rating:
          return b.vendor.ratingAverage.compareTo(a.vendor.ratingAverage) != 0
              ? b.vendor.ratingAverage.compareTo(a.vendor.ratingAverage)
              : b.vendor.ratingCount.compareTo(a.vendor.ratingCount);
        case OffersSort.discount:
          return storeDiscountShare(b, itemsByStore[b.vendor.id] ?? const [])
              .compareTo(
                  storeDiscountShare(a, itemsByStore[a.vendor.id] ?? const []));
        case OffersSort.newest:
          return newest(b).compareTo(newest(a));
        case OffersSort.recommended:
          return count(b).compareTo(count(a));
      }
    });
  }
}

class _SectionTitle extends StatelessWidget {
  const _SectionTitle(this.text, {this.onMore});
  final String text;
  final VoidCallback? onMore;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(HatlySpacing.screenPadding,
          HatlySpacing.lg, HatlySpacing.screenPadding, HatlySpacing.sm),
      child: Row(
        children: [
          Expanded(child: Text(text, style: context.type.title)),
          if (onMore != null)
            TextButton(onPressed: onMore, child: Text(l10n.seeAll)),
        ],
      ),
    );
  }
}

class _Chips extends StatelessWidget {
  const _Chips(
      {required this.keyPrefix,
      required this.selected,
      required this.options,
      required this.onSelected});

  final String keyPrefix;
  final String selected;
  final List<(String, String)> options;
  final ValueChanged<String> onSelected;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      height: 48,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(
            horizontal: HatlySpacing.screenPadding, vertical: HatlySpacing.xs),
        itemCount: options.length,
        separatorBuilder: (_, __) => const SizedBox(width: HatlySpacing.xs),
        itemBuilder: (context, i) {
          final (id, label) = options[i];
          return ChoiceChip(
            key: Key('$keyPrefix-${id.isEmpty ? 'all' : id}'),
            label: Text(label),
            selected: selected == id,
            onSelected: (_) => onSelected(id),
          );
        },
      ),
    );
  }
}

class _EndsIn extends StatelessWidget {
  const _EndsIn({required this.endAt});
  final DateTime endAt;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final left = endAt.difference(DateTime.now());
    final text = left.inHours >= 1
        ? l10n.offersEndsInHours(left.inHours)
        : l10n.offersEndsInMinutes(left.inMinutes.clamp(1, 59));
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
          color: Colors.black.withValues(alpha: 0.72),
          borderRadius: BorderRadius.circular(6)),
      child: Text('⏱ $text',
          style: context.type.caption.copyWith(color: Colors.white)),
    );
  }
}

class _DealChip extends StatelessWidget {
  const _DealChip(
      {super.key, required this.deal, this.onTap, this.hatly = false});
  final Deal deal;
  final VoidCallback? onTap;
  final bool hatly;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final d = deal;
    return InkWell(
      borderRadius: BorderRadius.circular(14),
      onTap: onTap,
      child: Container(
        width: 210,
        padding: const EdgeInsets.all(HatlySpacing.sm),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(14),
          gradient: LinearGradient(
              colors: hatly
                  ? const [Color(0xFF6C4CFF), Color(0xFFA26BFF)]
                  : const [Color(0xFFFF7A1A), Color(0xFFFF4D4D)]),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text(d.displayName(arabic),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: context.type.caption.copyWith(color: Colors.white)),
            Text(dealValueText(context, l10n, d),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: context.type.title.copyWith(
                    color: Colors.white, fontWeight: FontWeight.w800)),
            Text(dealConditionsText(context, l10n, d),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: context.type.caption
                    .copyWith(color: Colors.white.withValues(alpha: 0.9))),
          ],
        ),
      ),
    );
  }
}

class _StoreOffersCard extends ConsumerWidget {
  const _StoreOffersCard({required this.store, required this.items});

  final OffersPageStore store;
  final List<Product> items;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final v = store.vendor;
    final name = arabic && (v.nameAr ?? '').isNotEmpty ? v.nameAr! : v.name;
    String dealText(StoreDeal d) {
      final value = d.isPercentage
          ? l10n.dealPercentOff(d.percentText)
          : l10n.dealAmountOff(formatMinorUnits(d.discountValue, context));
      final capped = d.isPercentage && d.maximumDiscountMinor != null
          ? '$value · ${l10n.dealUpTo(formatMinorUnits(d.maximumDiscountMinor!, context))}'
          : value;
      return (d.minimumSubtotalMinor ?? 0) > 0
          ? l10n.offersStoreDealOver(
              capped, formatMinorUnits(d.minimumSubtotalMinor!, context))
          : l10n.offersStoreDealAny(capped);
    }

    return Opacity(
      opacity: v.isOpen ? 1 : 0.6,
      child: Card(
        key: Key('offers-store-${v.id}'),
        margin: const EdgeInsets.fromLTRB(HatlySpacing.screenPadding, 0,
            HatlySpacing.screenPadding, HatlySpacing.md),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: HatlySpacing.sm),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              InkWell(
                onTap: () => context.push(vendorRoute(v.id)),
                child: Padding(
                  padding:
                      const EdgeInsets.symmetric(horizontal: HatlySpacing.sm),
                  child: Row(
                    children: [
                      HatlySoftImage(
                          url: v.logoUrl,
                          width: 44,
                          height: 44,
                          radius: 10,
                          placeholderIcon: Icons.storefront_outlined),
                      const SizedBox(width: HatlySpacing.sm),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(name,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: context.type.title),
                            Text(
                              [
                                v.isOpen
                                    ? '● ${l10n.offersStoreOpen}'
                                    : '● ${l10n.offersStoreClosed}',
                                if (v.ratingCount > 0)
                                  '⭐ ${v.ratingAverage.toStringAsFixed(1)}',
                              ].join(' · '),
                              style: context.type.caption.copyWith(
                                  color: v.isOpen ? p.success : p.textMuted),
                            ),
                          ],
                        ),
                      ),
                      Text(l10n.offersCount(store.offerCount),
                          style:
                              context.type.caption.copyWith(color: p.accent)),
                    ],
                  ),
                ),
              ),
              for (final d in store.deals)
                Container(
                  key: Key('offers-store-deal-${d.id}'),
                  margin: const EdgeInsets.fromLTRB(
                      HatlySpacing.sm, HatlySpacing.sm, HatlySpacing.sm, 0),
                  padding: const EdgeInsets.symmetric(
                      horizontal: HatlySpacing.sm, vertical: 6),
                  decoration: BoxDecoration(
                    color: p.accentSoft,
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: p.accent.withValues(alpha: 0.4)),
                  ),
                  child: Text('🏷️ ${dealText(d)}',
                      style: context.type.small.copyWith(color: p.accent)),
                ),
              if (items.isNotEmpty) ...[
                const SizedBox(height: HatlySpacing.sm),
                HomeHorizontalRow(
                  itemCount: items.length,
                  itemBuilder: (context, i, width) => ProductCard(
                    product: items[i],
                    width: width,
                    elevated: false,
                    onTap: () => context.push(productRoute(items[i].id)),
                    onQuickAdd: () => handleQuickAdd(context, ref, items[i].id),
                  ),
                ),
              ],
              Align(
                alignment: AlignmentDirectional.centerStart,
                child: TextButton(
                  onPressed: () => context.push(vendorRoute(v.id)),
                  child: Text('${l10n.offersSeeStore} ›'),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

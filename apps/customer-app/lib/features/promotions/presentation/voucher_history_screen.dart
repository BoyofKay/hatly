import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../../core/localization/l10n/app_localizations.dart';
import '../../../core/theme/hatly_theme.dart';
import '../../../core/utils/money_formatter.dart';
import '../../../shared_widgets/hatly_surface.dart';
import '../../../shared_widgets/ltr_text.dart';
import '../data/promotions_api.dart';
import '../domain/voucher_history.dart';

/// "Voucher history" (owner 2026-12-10), opened from the icon next to the "My vouchers" title: every voucher the customer ever took,
/// newest first, with its status (used, partially used, expired, available). Shows the latest 10; scrolling down loads the next 10.
class VoucherHistoryScreen extends ConsumerStatefulWidget {
  const VoucherHistoryScreen({super.key});

  @override
  ConsumerState<VoucherHistoryScreen> createState() =>
      _VoucherHistoryScreenState();
}

class _VoucherHistoryScreenState extends ConsumerState<VoucherHistoryScreen> {
  final _scroll = ScrollController();
  final List<VoucherHistoryItem> _items = [];
  String? _cursor;
  bool _hasMore = true;
  bool _loading = false;
  bool _failed = false;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(_onScroll);
    WidgetsBinding.instance.addPostFrameCallback((_) => _loadMore());
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  void _onScroll() {
    if (_scroll.position.extentAfter < 300) _loadMore();
  }

  Future<void> _loadMore() async {
    if (_loading || !_hasMore) return;
    setState(() {
      _loading = true;
      _failed = false;
    });
    try {
      final page = await ref
          .read(promotionsApiProvider)
          .voucherHistory(cursor: _cursor);
      if (!mounted) return;
      setState(() {
        _items.addAll(page.items);
        _cursor = page.nextCursor;
        _hasMore = page.nextCursor != null;
      });
    } catch (_) {
      if (mounted) setState(() => _failed = true);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
    // A short first page may not fill the screen, so no scroll would ever ask for more.
    if (mounted && _hasMore && !_failed) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted &&
            _scroll.hasClients &&
            _scroll.position.maxScrollExtent <= 0) {
          _loadMore();
        }
      });
    }
  }

  Future<void> _refresh() async {
    setState(() {
      _items.clear();
      _cursor = null;
      _hasMore = true;
    });
    await _loadMore();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final showEmpty = !_loading && !_failed && !_hasMore && _items.isEmpty;
    return Scaffold(
      appBar: AppBar(title: Text(l10n.voucherHistoryTitle)),
      body: RefreshIndicator(
        onRefresh: _refresh,
        child: ListView.separated(
          key: const Key('voucher-history-list'),
          controller: _scroll,
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.all(HatlySpacing.screenPadding),
          itemCount: _items.length + 1,
          separatorBuilder: (_, __) => const SizedBox(height: HatlySpacing.sm),
          itemBuilder: (context, i) {
            if (i < _items.length) return _HistoryTile(item: _items[i]);
            if (showEmpty) {
              return Padding(
                padding: const EdgeInsets.all(HatlySpacing.lg),
                child: Text(l10n.voucherHistoryEmpty,
                    key: const Key('voucher-history-empty'),
                    textAlign: TextAlign.center,
                    style: context.type.caption),
              );
            }
            if (_failed) {
              return Column(children: [
                Text(l10n.somethingWentWrong, style: context.type.caption),
                TextButton(
                    key: const Key('voucher-history-retry'),
                    onPressed: _loadMore,
                    child: Text(l10n.retry)),
              ]);
            }
            if (_loading) {
              return const Padding(
                  padding: EdgeInsets.all(HatlySpacing.lg),
                  child: Center(child: CircularProgressIndicator()));
            }
            return const SizedBox.shrink();
          },
        ),
      ),
    );
  }
}

class _HistoryTile extends StatelessWidget {
  const _HistoryTile({required this.item});
  final VoucherHistoryItem item;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    final locale = Localizations.localeOf(context);
    final arabic = locale.languageCode == 'ar';
    String money(int v) => formatMinorUnits(v, context);
    String date(DateTime d) =>
        DateFormat.yMMMd(locale.toLanguageTag()).format(d.toLocal());

    final (String label, Color color) = switch (item.status) {
      'USED' => (l10n.voucherStatusUsed, p.neutralStatus),
      'PARTIALLY_USED' => (l10n.voucherStatusPartlyUsed, p.warning),
      'EXPIRED' => (l10n.voucherStatusExpired, p.urgent),
      _ => (l10n.voucherStatusAvailable, p.success),
    };
    final value = item.isCredit || item.discountType != 'PERCENTAGE'
        ? money(item.discountValue)
        : '${item.discountValue}%';
    final details = <String>[
      if (item.isCredit &&
          (item.creditUsedMinor ?? 0) > 0 &&
          item.status != 'USED')
        l10n.voucherHistoryCreditUsed(
            money(item.creditUsedMinor!), money(item.discountValue)),
      if (!item.isCredit && item.usedOnOrderNumber != null)
        l10n.voucherHistoryUsedOn(item.usedOnOrderNumber!),
      if (item.endsAt != null && item.status == 'EXPIRED')
        l10n.voucherHistoryExpiredOn(date(item.endsAt!)),
      if (item.endsAt != null &&
          (item.status == 'AVAILABLE' || item.status == 'PARTIALLY_USED'))
        l10n.voucherHistoryValidUntil(date(item.endsAt!)),
    ];

    return HatlySurface(
      key: Key('voucher-history-${item.code}'),
      padding: const EdgeInsets.all(HatlySpacing.md),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Icon(
            item.isCredit
                ? Icons.account_balance_wallet_outlined
                : Icons.confirmation_number_outlined,
            color: p.textMuted),
        const SizedBox(width: HatlySpacing.sm),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(item.displayName(arabic),
                  style: context.type.body
                      .copyWith(fontWeight: FontWeight.w700)),
              LtrText(value,
                  style: context.type.small.copyWith(
                      color: p.accent, fontWeight: FontWeight.w600)),
              for (final d in details) Text(d, style: context.type.caption),
              LtrText(item.code,
                  style: context.type.caption
                      .copyWith(fontWeight: FontWeight.w700)),
            ],
          ),
        ),
        const SizedBox(width: HatlySpacing.sm),
        Container(
          key: Key('voucher-history-status-${item.code}'),
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
          decoration: BoxDecoration(
            color: color.withValues(alpha: 0.12),
            borderRadius: BorderRadius.circular(999),
          ),
          child: Text(label,
              style: context.type.caption
                  .copyWith(color: color, fontWeight: FontWeight.w700)),
        ),
      ]),
    );
  }
}

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../core/localization/bilingual.dart';
import '../../core/utils/money.dart';
import '../../shared_widgets/driver_ui.dart';
import '../history/presentation/history_screen.dart';
import 'overview_api.dart';
import 'overview_widgets.dart';
import '../shift/shift_api.dart';

/// Driver app round 2 (owner decision 2026-11-22): the order history in two tabs.
///  - Today: everything of the current, not-yet-closed shift (orders still with you + finished ones not settled yet).
///  - Previous: settled orders — this week by default; date range and status in the filter, search by order number or store.
/// KPIs on both: completed · cancelled · ignored · accepted vs ignored. Falls back to the previous History screen on an older server.
class OrdersScreen extends ConsumerStatefulWidget {
  const OrdersScreen({super.key});
  @override
  ConsumerState<OrdersScreen> createState() => _OrdersScreenState();
}

class _OrdersScreenState extends ConsumerState<OrdersScreen> {
  bool _legacy = false;

  @override
  Widget build(BuildContext context) {
    if (_legacy) return const HistoryScreen();
    return Scaffold(
      backgroundColor: const Color(0xFFFAFAFA),
      body: ShiftOrdersList(
          tab: 'previous', onUnavailable: () => setState(() => _legacy = true)),
    );
  }
}

class ShiftOrdersList extends ConsumerStatefulWidget {
  const ShiftOrdersList(
      {super.key,
      required this.tab,
      required this.onUnavailable,
      this.activeCard});
  final Widget? Function(OrderRow)? activeCard;
  final String tab;
  final VoidCallback onUnavailable;
  @override
  ConsumerState<ShiftOrdersList> createState() => _OrdersTabState();
}

class _OrdersTabState extends ConsumerState<ShiftOrdersList>
    with AutomaticKeepAliveClientMixin {
  final _search = TextEditingController();
  Timer? _debounce;
  Timer? _poll;
  int _request = 0;
  String? _status;
  DateTimeRange? _range; // null = this week (server default)
  OrdersOverview? _data;
  final List<OrderRow> _items = [];
  bool _loading = false;
  bool _failed = false;

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _load(reset: true);
    });
    if (widget.tab == 'today') {
      _poll = Timer.periodic(const Duration(seconds: 30), (_) {
        if (mounted && !_loading && (_data?.page ?? 1) == 1) _load(reset: true);
      });
    }
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _poll?.cancel();
    _search.dispose();
    super.dispose();
  }

  Future<void> _load({bool reset = false}) async {
    if (!mounted || (_loading && !reset)) return;
    final request = ++_request;
    setState(() {
      _loading = true;
      _failed = false;
    });
    try {
      final page = reset ? 1 : (_data?.page ?? 0) + 1;
      final r = await ref.read(overviewApiProvider).orders(
            tab: widget.tab,
            from: _range == null ? null : ymd(_range!.start),
            to: _range == null ? null : ymd(_range!.end),
            status: _status,
            search: _search.text.trim(),
            page: page,
          );
      if (!mounted || request != _request) return;
      setState(() {
        if (reset) _items.clear();
        _items.addAll(r.items);
        _data = r;
        _loading = false;
      });
    } on OverviewUnavailable {
      if (mounted && request == _request) widget.onUnavailable();
    } catch (_) {
      if (!mounted || request != _request) return;
      setState(() {
        _failed = true;
        _loading = false;
      });
    }
  }

  Future<void> _openSearch() async {
    String query = _search.text;
    final value = await showDialog<String>(
        context: context,
        builder: (ctx) => AlertDialog(
              title: Text(ctx.t('Search orders', 'البحث عن الطلبات')),
              content: TextFormField(
                  initialValue: query,
                  autofocus: true,
                  decoration: InputDecoration(
                      hintText: ctx.t(
                          'Order number or store', 'رقم الطلب أو المتجر')),
                  onChanged: (v) => query = v,
                  onFieldSubmitted: (v) => Navigator.pop(ctx, v)),
              actions: [
                TextButton(
                    onPressed: () => Navigator.pop(ctx, ''),
                    child: Text(ctx.t('Clear', 'مسح'))),
                TextButton(
                    onPressed: () => Navigator.pop(ctx, query),
                    child: Text(ctx.t('Search', 'بحث'))),
              ],
            ));
    if (value != null && mounted) {
      _search.text = value;
      await _load(reset: true);
    }
  }

  void _onSearch(String _) {
    _debounce?.cancel();
    _debounce =
        Timer(const Duration(milliseconds: 400), () => _load(reset: true));
  }

  Future<void> _openFilter() async {
    final statuses = <String?, String>{
      null: context.t('All', 'الكل'),
      'completed': context.t('Completed', 'مكتمل'),
      'cancelled': context.t('Cancelled', 'ملغي'),
      'failed': context.t('Failed', 'فشل'),
      if (widget.tab == 'today') ...{
        'acknowledge': context.t('Needs acknowledgment', 'بانتظار التأكيد'),
        'ready': context.t('Ready', 'جاهزة للاستلام'),
        'on_way': context.t('On the way', 'في الطريق'),
        'active': context.t('In progress', 'قيد التنفيذ'),
      },
    };
    String? status = _status;
    DateTimeRange? range = _range;
    final apply = await showModalBottomSheet<bool>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheet) => Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 24),
          child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(ctx.t('Status', 'الحالة'),
                    style: const TextStyle(fontWeight: FontWeight.w700)),
                const SizedBox(height: 8),
                Wrap(spacing: 8, runSpacing: 8, children: [
                  for (final e in statuses.entries)
                    ChoiceChip(
                        key: Key('orders-status-${e.key ?? 'all'}'),
                        label: Text(e.value),
                        selected: status == e.key,
                        onSelected: (_) => setSheet(() => status = e.key)),
                ]),
                if (widget.tab == 'previous') ...[
                  const SizedBox(height: 16),
                  Text(ctx.t('Dates', 'التاريخ'),
                      style: const TextStyle(fontWeight: FontWeight.w700)),
                  const SizedBox(height: 8),
                  Wrap(spacing: 8, children: [
                    ChoiceChip(
                        label: Text(ctx.t('This week', 'هذا الأسبوع')),
                        selected: range == null,
                        onSelected: (_) => setSheet(() => range = null)),
                    ActionChip(
                      key: const Key('orders-pick-dates'),
                      avatar: const Icon(Icons.date_range, size: 18),
                      label: Text(range == null
                          ? ctx.t('Choose dates', 'اختر التاريخ')
                          : '${shortDate(range!.start)} – ${shortDate(range!.end)}'),
                      onPressed: () async {
                        final picked = await pickRange(ctx, initial: range);
                        if (picked != null) setSheet(() => range = picked);
                      },
                    ),
                  ]),
                ],
                const SizedBox(height: 16),
                SizedBox(
                  width: double.infinity,
                  child: FilledButton(
                      key: const Key('orders-filter-apply'),
                      onPressed: () => Navigator.of(ctx).pop(true),
                      child: Text(ctx.t('Apply', 'تطبيق'))),
                ),
              ]),
        ),
      ),
    );
    if (apply == true) {
      setState(() {
        _status = status;
        _range = range;
      });
      await _load(reset: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    // A shift close can happen from Home or Operations. Once server state
    // changes, refresh both cached tabs: finished orders leave Current shift
    // and enter Previous, without asking the driver to restart the app.
    ref.listen<AsyncValue<ShiftState?>>(shiftStateProvider, (before, after) {
      final oldDuty = before?.valueOrNull?.onDuty;
      final newDuty = after.valueOrNull?.onDuty;
      if (oldDuty != null && newDuty != null && oldDuty != newDuty) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) _load(reset: true);
        });
      }
    });
    final d = _data;
    final k = d?.kpis;
    final ar = context.isArabic;
    final filtered = _status != null || _range != null;
    return RefreshIndicator(
      onRefresh: () => _load(reset: true),
      child: ListView(
        key: Key('orders-list-${widget.tab}'),
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
        children: [
          Row(children: [
            if (widget.tab == 'today')
              Expanded(
                child: TextField(
                  key: Key('orders-search-${widget.tab}'),
                  controller: _search,
                  onChanged: _onSearch,
                  textInputAction: TextInputAction.search,
                  style: const TextStyle(fontSize: 13),
                  decoration: InputDecoration(
                    isDense: true,
                    prefixIcon: const Icon(Icons.search, size: 18),
                    prefixIconConstraints:
                        const BoxConstraints(minWidth: 36, minHeight: 40),
                    contentPadding: const EdgeInsets.symmetric(vertical: 9),
                    hintStyle: const TextStyle(fontSize: 12),
                    hintText: context.t(
                        'Order number or store', 'رقم الطلب أو المتجر'),
                    border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(999)),
                  ),
                ),
              ),
            if (widget.tab == 'previous') ...[
              Expanded(
                  child: DateRangeBox(from: d?.range?.from, to: d?.range?.to)),
              IconButton(
                  key: const Key('orders-search-previous'),
                  onPressed: _openSearch,
                  tooltip: context.t('Search', 'بحث'),
                  icon: Badge(
                      isLabelVisible: _search.text.isNotEmpty,
                      child: const Icon(Icons.search))),
            ],
            const SizedBox(width: 8),
            IconButton.filledTonal(
              key: Key('orders-filter-${widget.tab}'),
              tooltip: context.t('Filter', 'تصفية'),
              onPressed: _openFilter,
              icon: Badge(
                  isLabelVisible: filtered, child: const Icon(Icons.tune)),
            ),
          ]),
          const SizedBox(height: 12),
          if (k != null)
            LayoutBuilder(builder: (context, constraints) {
              Widget chip(
                      String? filter, String label, int count, int columns) =>
                  Semantics(
                    button: true,
                    selected: _status == filter,
                    child: InkWell(
                      key: Key('orders-quick-${filter ?? 'all'}'),
                      borderRadius: BorderRadius.circular(12),
                      onTap: () {
                        setState(() => _status = filter);
                        _load(reset: true);
                      },
                      child: Container(
                        decoration: BoxDecoration(
                            borderRadius: BorderRadius.circular(12),
                            border: Border.all(
                                color: _status == filter
                                    ? Theme.of(context).colorScheme.primary
                                    : Colors.transparent,
                                width: 1.5)),
                        child: MiniKpi(
                            label: label,
                            value: '$count',
                            width: (constraints.maxWidth - (columns - 1) * 4) /
                                    columns -
                                3),
                      ),
                    ),
                  );
              return Column(key: Key('orders-kpis-${widget.tab}'), children: [
                if (widget.tab == 'today') ...[
                  Wrap(spacing: 4, runSpacing: 4, children: [
                    chip(null, context.t('All', 'الكل'), k.all, 4),
                    chip(
                        'acknowledge',
                        context.t('Needs acknowledgment', 'بانتظار التأكيد'),
                        k.acknowledge,
                        4),
                    chip('ready', context.t('Ready', 'جاهزة للاستلام'), k.ready,
                        4),
                    chip('on_way', context.t('On the way', 'في الطريق'),
                        k.onWay, 4),
                  ]),
                  const SizedBox(height: 4),
                ],
                Wrap(spacing: 4, runSpacing: 4, children: [
                  chip(
                      'completed',
                      context.t('Delivered orders', 'طلبات تم توصيلها'),
                      k.completed,
                      3),
                  chip('cancelled', context.t('Cancelled', 'ملغاة'),
                      k.cancelled, 3),
                  chip('failed', context.t('Failed', 'فشل التوصيل'), k.failed,
                      3),
                ]),
                if (widget.tab == 'previous' && _status != null)
                  TextButton(
                      onPressed: () {
                        setState(() => _status = null);
                        _load(reset: true);
                      },
                      child: Text(context.t(
                          'Clear status filter', 'إلغاء تصفية الحالة'))),
              ]);
            }),
          const SizedBox(height: 12),
          if (_failed && _items.isEmpty)
            MessageView(
                icon: Icons.cloud_off_outlined,
                message: context.t(
                    'Could not load your orders.', 'تعذّر تحميل طلباتك.'),
                onRetry: () => _load(reset: true))
          else if (d != null && _items.isEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 32),
              child: Center(
                child: Text(
                  widget.tab == 'today'
                      ? context.t('No orders in this shift yet.',
                          'لا توجد طلبات في هذه الوردية بعد.')
                      : context.t('No orders in these dates.',
                          'لا توجد طلبات في هذه الفترة.'),
                  key: Key('orders-empty-${widget.tab}'),
                  style: const TextStyle(color: Color(0xFF6B6B6B)),
                ),
              ),
            ),
          for (final o in _items)
            widget.activeCard?.call(o) ??
                Card(
                  margin: const EdgeInsets.only(bottom: 8),
                  elevation: 0,
                  color: Colors.white,
                  shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(12),
                      side: const BorderSide(color: Color(0xFFEDEDED))),
                  child: ListTile(
                    key: Key('order-row-${o.orderNumber}'),
                    dense: true,
                    onTap: o.canOpen
                        ? () => context.push('/deliveries/${o.deliveryId}')
                        : null,
                    title: Row(children: [
                      Text(o.orderNumber,
                          style: const TextStyle(fontWeight: FontWeight.w700)),
                      const SizedBox(width: 8),
                      Text(orderStatusLabel(context, o.status),
                          style: TextStyle(
                              fontSize: 12,
                              color: orderStatusColor(o.status),
                              fontWeight: FontWeight.w600)),
                    ]),
                    subtitle: Text(
                      [
                        if (o.vendors != null) o.vendors!,
                        if (o.at != null) shortDateTime(o.at!),
                        if (o.settlementReference != null)
                          o.settlementReference!
                      ].join(' · '),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    trailing: o.earnedMinor == null
                        ? null
                        : Text(formatMinor(o.earnedMinor, arabic: ar),
                            style:
                                const TextStyle(fontWeight: FontWeight.w700)),
                  ),
                ),
          if (_loading)
            const Padding(
                padding: EdgeInsets.all(16),
                child: Center(child: CircularProgressIndicator())),
          if (!_loading && (d?.hasMore ?? false))
            TextButton(
                key: Key('orders-more-${widget.tab}'),
                onPressed: _load,
                child: Text(context.t('Load more', 'تحميل المزيد'))),
        ],
      ),
    );
  }
}

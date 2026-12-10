/// One voucher in "Voucher history" (owner 2026-12-10) — `GET /customer/vouchers/history`.
class VoucherHistoryItem {
  const VoucherHistoryItem({
    required this.code,
    required this.name,
    required this.nameAr,
    required this.benefit,
    required this.discountType,
    required this.discountValue,
    required this.status,
    this.endsAt,
    this.usedOnOrderNumber,
    this.creditUsedMinor,
  });

  final String code;
  final String name;
  final String? nameAr;

  /// DISCOUNT or CREDIT (Hatly credit).
  final String benefit;
  final String discountType;
  final int discountValue;

  /// USED, PARTIALLY_USED, EXPIRED or AVAILABLE.
  final String status;
  final DateTime? endsAt;
  final String? usedOnOrderNumber;
  final int? creditUsedMinor;

  bool get isCredit => benefit == 'CREDIT';
  String displayName(bool arabic) =>
      arabic && (nameAr ?? '').trim().isNotEmpty ? nameAr! : name;

  factory VoucherHistoryItem.fromJson(Map<String, dynamic> j) =>
      VoucherHistoryItem(
        code: j['code'] as String? ?? '',
        name: j['name'] as String? ?? '',
        nameAr: j['nameAr'] as String?,
        benefit: j['benefit'] as String? ?? 'DISCOUNT',
        discountType: j['discountType'] as String? ?? 'FIXED',
        discountValue: (j['discountValue'] as num?)?.toInt() ?? 0,
        status: j['status'] as String? ?? 'AVAILABLE',
        endsAt: DateTime.tryParse(j['endsAt'] as String? ?? ''),
        usedOnOrderNumber: j['usedOnOrderNumber'] as String?,
        creditUsedMinor: (j['creditUsedMinor'] as num?)?.toInt(),
      );
}

/// One page of the history: up to 10 vouchers, and the cursor of the next page (null = no more).
class VoucherHistoryPage {
  const VoucherHistoryPage({required this.items, this.nextCursor});
  final List<VoucherHistoryItem> items;
  final String? nextCursor;
}

/// One deal shown to the customer (owner decisions 2026-12-04, PD-020): a running campaign, a typed code, or one of the customer's own
/// vouchers — with its state for this order: applied, available (a voucher not chosen yet), needs more spend, or locked (fixable).
class Deal {
  const Deal({
    required this.promotionId,
    required this.name,
    this.nameAr,
    required this.kind,
    this.code,
    required this.target,
    required this.discountType,
    required this.discountValue,
    this.maxDiscountMinor,
    this.minSubtotalMinor,
    this.maxDeliveredOrders,
    this.maxOrderSharePercent,
    this.newCustomersOnly = false,
    this.endsAt,
    required this.status,
    this.discountMinor,
    this.shortByMinor,
    this.reason,
    this.benefit = 'DISCOUNT',
    this.creditLeftMinor,
    this.zoneLimited = false,
  });

  /// PD-024: DISCOUNT (an ordinary voucher) or CREDIT (Hatly credit: a balance used across orders until it runs out or expires).
  final String benefit;
  final int? creditLeftMinor;

  /// Limited to some delivery zones / villages.
  final bool zoneLimited;
  bool get isCredit => benefit == 'CREDIT';

  final String promotionId;
  final String name;
  final String? nameAr;

  /// AUTOMATIC, CODE or VOUCHER.
  final String kind;
  final String? code;

  /// ITEMS or DELIVERY_FEE.
  final String target;

  /// PERCENTAGE, FIXED or FIXED_FEE.
  final String discountType;
  final int discountValue;
  final int? maxDiscountMinor;
  final int? minSubtotalMinor;
  final int? maxDeliveredOrders;

  /// The discount is at most this % of the order's items (welcome vouchers).
  final int? maxOrderSharePercent;
  final bool newCustomersOnly;
  final DateTime? endsAt;

  /// APPLIED, AVAILABLE, NEEDS_MORE or LOCKED.
  final String status;
  final int? discountMinor;
  final int? shortByMinor;
  final String? reason;

  bool get isApplied => status == 'APPLIED';
  bool get isAvailable => status == 'AVAILABLE';
  bool get needsMore => status == 'NEEDS_MORE';
  bool get isLocked => status == 'LOCKED';
  bool get isVoucher => kind == 'VOUCHER';
  bool get isDelivery => target == 'DELIVERY_FEE';

  String displayName(bool arabic) =>
      arabic && nameAr != null && nameAr!.isNotEmpty ? nameAr! : name;

  /// Progress towards the minimum spend (0–1), when the deal needs more.
  double? get progress {
    final min = minSubtotalMinor;
    final short = shortByMinor;
    if (min == null || min <= 0 || short == null) return null;
    return ((min - short) / min).clamp(0.0, 1.0);
  }

  factory Deal.fromJson(Map<String, dynamic> j) => Deal(
        promotionId: j['promotionId'] as String? ?? '',
        name: j['name'] as String? ?? '',
        nameAr: j['nameAr'] as String?,
        kind: j['kind'] as String? ?? 'AUTOMATIC',
        code: j['code'] as String?,
        target: j['target'] as String? ?? 'ITEMS',
        discountType: j['discountType'] as String? ?? 'PERCENTAGE',
        discountValue: (j['discountValue'] as num?)?.toInt() ?? 0,
        maxDiscountMinor: (j['maxDiscountMinor'] as num?)?.toInt(),
        minSubtotalMinor: (j['minSubtotalMinor'] as num?)?.toInt(),
        maxDeliveredOrders: (j['maxDeliveredOrders'] as num?)?.toInt(),
        maxOrderSharePercent: (j['maxOrderSharePercent'] as num?)?.toInt(),
        newCustomersOnly: j['newCustomersOnly'] as bool? ?? false,
        endsAt: DateTime.tryParse(j['endsAt'] as String? ?? '')?.toLocal(),
        status: j['status'] as String? ?? 'LOCKED',
        discountMinor: (j['discountMinor'] as num?)?.toInt(),
        shortByMinor: (j['shortByMinor'] as num?)?.toInt(),
        reason: j['reason'] as String?,
        benefit: j['benefit'] as String? ?? 'DISCOUNT',
        creditLeftMinor: (j['creditLeftMinor'] as num?)?.toInt(),
        zoneLimited: j['zoneLimited'] as bool? ?? false,
      );
}

/// A voucher in "My vouchers".
class Voucher {
  const Voucher({required this.code, required this.deal});
  final String code;
  final Deal deal;

  factory Voucher.fromJson(Map<String, dynamic> j) => Voucher(
        code: j['code'] as String? ?? '',
        deal: Deal.fromJson({...j, 'kind': 'VOUCHER', 'status': 'AVAILABLE'}),
      );
}

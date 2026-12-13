/// Owner 2026-12-13: «تعذّر تحديث الحالة» told the driver nothing. The server always says WHY it refused, as
/// `{ "error": { "code", "message", "details": { "code", ... } } }` — the app used to look for a top-level `message` that does not
/// exist, so every refusal fell back to the generic text. This turns the server's reason into a sentence the driver can act on, in the
/// app's language. Unknown reasons still show the server's own words (the Arabic half of a two-language message when the app is in
/// Arabic), never the bare generic line.
String serverRefusalText(
  Object? data, {
  int? httpStatus,
  required bool arabic,
  required String fallback,
}) {
  String t(String en, String ar) => arabic ? ar : en;
  final error = data is Map && data['error'] is Map ? data['error'] as Map : (data is Map ? data : const {});
  final details = error['details'] is Map ? error['details'] as Map : (data is Map && data['details'] is Map ? data['details'] as Map : const {});
  final code = (details['code'] ?? error['code'])?.toString();

  switch (code) {
    case 'PRICE_NOT_ENTERED':
      return t('Operations have not entered the price yet. Wait, or call Operations, before leaving the shop.',
          'لم يُدخل فريق العمليات السعر بعد. انتظر أو اتصل بفريق العمليات قبل مغادرة المحل.');
    case 'PRICE_NOT_CONFIRMED':
      return t('The customer has not accepted the price yet. Wait, or call Operations, before leaving the shop.',
          'لم يوافق العميل على السعر بعد. انتظر أو اتصل بفريق العمليات قبل مغادرة المحل.');
    case 'WEIGHT_NOT_RECORDED':
      return t('Enter the actual weight of the weighed items first.', 'سجّل الوزن الفعلي للأصناف الموزونة أولًا.');
    case 'PICKUP_PHOTO_REQUIRED':
    case 'PICKUP_PHOTO_MISSING':
      return t('Take a photo of the item first.', 'صوّر الشحنة أولًا.');
    case 'PICKUP_PHOTO_NOT_NEW':
    case 'PICKUP_PHOTO_NOT_OWNED':
      return t('Take a new photo of the item now.', 'التقط صورة جديدة للشحنة الآن.');
    case 'TOO_MANY_PICKUP_PHOTOS':
      return t('You have taken the maximum number of photos for this item.', 'وصلت للحد الأقصى من الصور لهذه الشحنة.');
    case 'INVALID_PROOF_PHOTO':
      return t('The delivery photo was not saved. Take it again.', 'لم تُحفظ صورة التسليم. صوّرها مرة أخرى.');
    case 'SEGMENT_CANCELLED':
      return t('This store part was cancelled — do not pick it up. Pull down to refresh.',
          'تم إلغاء هذا الجزء من الطلب — لا تستلمه. اسحب للأسفل للتحديث.');
    case 'SEGMENT_NOT_IN_ORDER':
      return t('This store is no longer part of the order. Pull down to refresh.', 'هذا المتجر لم يعد ضمن الطلب. اسحب للأسفل للتحديث.');
    case 'ALREADY_PICKED_UP':
      return t('Already marked as picked up.', 'تم تسجيل الاستلام بالفعل.');
    case 'ORDER_FINISHED':
      return t('This order is already finished.', 'هذا الطلب انتهى بالفعل.');
    case 'INVALID_STATUS_FOR_PICKUP':
      return t('This store is not ready yet. Wait until the store marks it ready, or call Operations.',
          'المتجر لم يجهّز الطلب بعد. انتظر حتى يجهّزه المتجر، أو اتصل بفريق العمليات.');
    case 'REASON_REQUIRED':
    case 'INVALID_FAILURE_REASON':
      return t('Choose a reason first.', 'اختر السبب أولًا.');
    case 'NO_OPEN_SHIFT':
      return t('Start your shift first.', 'ابدأ الوردية أولًا.');
    case 'INVALID_TRANSITION':
      return _wrongStatus(details['from']?.toString(), details['to']?.toString(), t);
  }
  if (httpStatus == 404) {
    return t('This order is no longer assigned to you. Pull down to refresh, or call Operations.',
        'هذا الطلب لم يعد مُسندًا إليك. اسحب للأسفل للتحديث، أو اتصل بفريق العمليات.');
  }
  final message = error['message'];
  if (message is String && message.trim().isNotEmpty) {
    // Two-language server messages are "English — عربي".
    final parts = message.split(' — ');
    final text = arabic && parts.length > 1 ? parts.sublist(1).join(' — ') : parts.first;
    return code != null && code.isNotEmpty ? '$text ($code)' : text;
  }
  return fallback;
}

String _wrongStatus(String? from, String? to, String Function(String en, String ar) t) {
  switch (from) {
    case 'CANCELLED':
      return t('This order was cancelled. Do not continue it; call Operations if you have the goods.',
          'تم إلغاء هذا الطلب. لا تكمله، واتصل بفريق العمليات إذا كانت الشحنة معك.');
    case 'DELIVERED':
    case 'FAILED_DELIVERY':
    case 'RETURNED':
      return t('This order is already finished.', 'هذا الطلب انتهى بالفعل.');
    case 'PICKED_UP':
    case 'ON_THE_WAY':
      return to == 'PICKED_UP'
          ? t('Already marked as picked up.', 'تم تسجيل الاستلام بالفعل.')
          : t('The order is already on the way. Pull down to refresh.', 'الطلب في الطريق بالفعل. اسحب للأسفل للتحديث.');
    case 'PENDING':
    case 'CONFIRMED':
    case 'PREPARING':
    case 'READY_FOR_PICKUP':
      return t('The order is not assigned to you yet, or the store has not finished preparing it. Wait, or call Operations.',
          'الطلب لم يُسند إليك بعد، أو المتجر لم ينتهِ من تجهيزه. انتظر أو اتصل بفريق العمليات.');
  }
  return t('This step is not possible now (order status: ${from ?? '?'}). Pull down to refresh, or call Operations.',
      'لا يمكن تنفيذ هذه الخطوة الآن (حالة الطلب: ${from ?? '؟'}). اسحب للأسفل للتحديث، أو اتصل بفريق العمليات.');
}

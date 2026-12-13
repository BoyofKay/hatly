import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_driver/core/error/server_refusal.dart';

Map<String, dynamic> refusal(String code, String message, [Map<String, dynamic> extra = const {}]) => {
      'error': {
        'code': code,
        'message': message,
        'details': {'code': code, ...extra},
        'correlationId': 'x',
      },
    };

void main() {
  const fallback = 'تعذّر تحديث الحالة.';

  test('HT-100158: price not accepted by the customer → says so, in Arabic', () {
    final text = serverRefusalText(
        refusal('PRICE_NOT_CONFIRMED', 'The customer has not accepted the price yet. — لم يوافق العميل على السعر بعد.'),
        httpStatus: 409,
        arabic: true,
        fallback: fallback);
    expect(text, contains('لم يوافق العميل على السعر'));
  });

  test('the order was cancelled meanwhile → a clear sentence, not the generic line', () {
    final data = refusal('INVALID_TRANSITION', 'Cannot transition order from CANCELLED to PICKED_UP.', {'from': 'CANCELLED', 'to': 'PICKED_UP'});
    expect(serverRefusalText(data, httpStatus: 400, arabic: true, fallback: fallback), contains('تم إلغاء هذا الطلب'));
    expect(serverRefusalText(data, httpStatus: 400, arabic: false, fallback: fallback), contains('was cancelled'));
  });

  test('reassigned to another driver (404) → no longer yours', () {
    final data = {
      'error': {'code': 'NOT_FOUND', 'message': 'Delivery not found.'}
    };
    expect(serverRefusalText(data, httpStatus: 404, arabic: true, fallback: fallback), contains('لم يعد مُسندًا إليك'));
  });

  test('an unknown reason shows the server message (Arabic half when two-language) with its code', () {
    final two = refusal('SOMETHING_NEW', 'Do X first. — افعل كذا أولًا.');
    expect(serverRefusalText(two, httpStatus: 409, arabic: true, fallback: fallback), 'افعل كذا أولًا. (SOMETHING_NEW)');
    expect(serverRefusalText(two, httpStatus: 409, arabic: false, fallback: fallback), 'Do X first. (SOMETHING_NEW)');
  });

  test('no body at all → the fallback', () {
    expect(serverRefusalText(null, httpStatus: 400, arabic: true, fallback: fallback), fallback);
  });
}

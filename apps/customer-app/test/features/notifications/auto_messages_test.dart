import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/features/notifications/data/auto_messages_api.dart';
import 'package:hatly_customer/features/notifications/domain/message_link.dart';

void main() {
  group('PD-059 automatic messages', () {
    test('a cart reminder opens the cart', () {
      expect(messageLinkRoute('cart'), '/cart');
    });

    test('the rating prompt is read from the server, and nothing to ask is null', () {
      final p = RatingPrompt.fromJson({
        'orderId': 'o-1',
        'orderNumber': 'H-100',
        'titleEn': 'How was your order?',
        'titleAr': 'إيه رأيك في طلبك؟',
        'bodyEn': 'Rate it',
        'bodyAr': 'قيّمه',
      });
      expect(p!.orderId, 'o-1');
      expect(p.titleAr, 'إيه رأيك في طلبك؟');
      expect(RatingPrompt.fromJson(null), isNull);
      expect(RatingPrompt.fromJson({'orderId': ''}), isNull);
    });
  });
}

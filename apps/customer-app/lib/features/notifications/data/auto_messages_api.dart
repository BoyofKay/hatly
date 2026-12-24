import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_client.dart';
import '../../../core/network/providers.dart';

/// PD-059: the order to ask a rating for when the app opens (null: nothing to ask).
class RatingPrompt {
  const RatingPrompt({
    required this.orderId,
    required this.orderNumber,
    required this.titleEn,
    required this.titleAr,
    required this.bodyEn,
    required this.bodyAr,
  });

  final String orderId;
  final String orderNumber;
  final String titleEn;
  final String titleAr;
  final String bodyEn;
  final String bodyAr;

  static RatingPrompt? fromJson(Object? json) {
    if (json is! Map<String, dynamic>) return null;
    final id = json['orderId'];
    if (id is! String || id.isEmpty) return null;
    String s(String k) => json[k] is String ? json[k] as String : '';
    return RatingPrompt(
        orderId: id,
        orderNumber: s('orderNumber'),
        titleEn: s('titleEn'),
        titleAr: s('titleAr'),
        bodyEn: s('bodyEn'),
        bodyAr: s('bodyAr'));
  }
}

/// PD-059 (owner 2026-12-24): the customer's "Offers & reminders" switch and the rating popup. Additive server endpoints; the session
/// is the owner, no customer id is ever sent.
class AutoMessagesApi {
  AutoMessagesApi(this._client);

  final ApiClient _client;

  Future<bool> offersAndReminders() => _client.request(
        (dio) => dio.get('/customer/notification-preferences'),
        (data) =>
            (data['data'] as Map<String, dynamic>)['offersAndReminders'] !=
            false,
      );

  Future<bool> setOffersAndReminders(bool on) => _client.request(
        (dio) => dio.put('/customer/notification-preferences',
            data: {'offersAndReminders': on}),
        (data) =>
            (data['data'] as Map<String, dynamic>)['offersAndReminders'] !=
            false,
      );

  Future<RatingPrompt?> ratingPrompt() => _client.request(
        (dio) => dio.get('/customer/rating-prompt'),
        (data) => RatingPrompt.fromJson(data['data']),
      );

  Future<void> ratingPromptSeen(String orderId, {required bool dismissed}) =>
      _client.request(
        (dio) => dio.post('/customer/rating-prompt/$orderId/seen',
            data: {'dismissed': dismissed}),
        (_) {},
      );
}

final autoMessagesApiProvider = Provider<AutoMessagesApi>(
    (ref) => AutoMessagesApi(ref.watch(apiClientProvider)));

final offersAndRemindersProvider = FutureProvider.autoDispose<bool>(
    (ref) => ref.watch(autoMessagesApiProvider).offersAndReminders());

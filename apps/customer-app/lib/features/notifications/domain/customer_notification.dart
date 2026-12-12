/// One in-app notification (`GET /customer/notifications?include=messages`): about one of the customer's orders, or a message from
/// Hatly ([isMessage], a broadcast: it has its own title and text in both languages and no order). The server only sends facts
/// (`type`, order reference, state); the wording shown is rendered by the app from `type` (see notification_text.dart) —
/// [title]/[body] are the server's English fallback for a type this app version does not know yet.
class CustomerNotification {
  const CustomerNotification({
    required this.id,
    required this.type,
    required this.orderId,
    required this.orderNumber,
    required this.title,
    required this.body,
    required this.isRead,
    required this.createdAt,
    this.isMessage = false,
    this.titleAr,
    this.bodyAr,
    this.deepLink,
  });

  final String id;
  final String type;
  /// Empty for a message.
  final String orderId;
  final String orderNumber;
  final String title;
  final String body;
  final bool isRead;
  final DateTime createdAt;
  final bool isMessage;
  final String? titleAr;
  final String? bodyAr;
  /// Where the message's button leads (`home`, `vendor/<id>`, …), or null.
  final String? deepLink;

  String messageTitle(bool arabic) =>
      arabic && (titleAr ?? '').trim().isNotEmpty ? titleAr! : title;
  String messageBody(bool arabic) =>
      arabic && (bodyAr ?? '').trim().isNotEmpty ? bodyAr! : body;

  CustomerNotification asRead() => CustomerNotification(
        id: id,
        type: type,
        orderId: orderId,
        orderNumber: orderNumber,
        title: title,
        body: body,
        isRead: true,
        createdAt: createdAt,
        isMessage: isMessage,
        titleAr: titleAr,
        bodyAr: bodyAr,
        deepLink: deepLink,
      );

  factory CustomerNotification.fromJson(Map<String, dynamic> json) {
    return CustomerNotification(
      id: json['id'] as String,
      type: json['type'] as String,
      orderId: (json['orderId'] as String?) ?? '',
      orderNumber: (json['orderNumber'] as String?) ?? '',
      title: (json['title'] as String?) ?? '',
      body: (json['body'] as String?) ?? '',
      isRead: json['isRead'] as bool? ?? false,
      createdAt: DateTime.parse(json['createdAt'] as String),
      isMessage: json['kind'] == 'MESSAGE',
      titleAr: json['titleAr'] as String?,
      bodyAr: json['bodyAr'] as String?,
      deepLink: json['deepLink'] as String?,
    );
  }
}

class NotificationsPage {
  const NotificationsPage({
    required this.items,
    required this.page,
    required this.total,
    required this.unreadCount,
    required this.limit,
  });

  final List<CustomerNotification> items;
  final int page;
  final int limit;
  final int total;
  final int unreadCount;

  factory NotificationsPage.fromJson(Map<String, dynamic> json) {
    final meta = (json['meta'] as Map<String, dynamic>?) ?? const {};
    return NotificationsPage(
      items: [
        for (final e in (json['data'] as List? ?? const []))
          CustomerNotification.fromJson(e as Map<String, dynamic>),
      ],
      page: (meta['page'] as num?)?.toInt() ?? 1,
      limit: (meta['limit'] as num?)?.toInt() ?? 20,
      total: (meta['total'] as num?)?.toInt() ?? 0,
      unreadCount: (meta['unreadCount'] as num?)?.toInt() ?? 0,
    );
  }
}

/// Where the button of a Hatly message (a broadcast) leads. The link comes from the server in a closed form (`home`, `inbox`, `vouchers`, or
/// `order|vendor|sector|offer|product/<uuid>`, checked by the server when the message is written); it is checked again here and only
/// ever mapped onto the app's own existing routes, so a message can never open an external site or an invented path. Null: no button.
String? messageLinkRoute(String? link) {
  if (link == null) return null;
  final v = link.trim();
  if (v == 'home') return '/';
  if (v == 'inbox') return null; // the customer is already looking at it
  if (v == 'vouchers') return '/profile/vouchers'; // a voucher announcement (owner 2026-12-22)
  final m = RegExp(
          r'^(order|vendor|sector|offer|product)/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$')
      .firstMatch(v);
  if (m == null) return null;
  final id = m.group(2)!;
  switch (m.group(1)) {
    case 'order':
      return '/orders/$id';
    case 'vendor':
      return '/vendors/$id';
    case 'sector':
      return '/vendors?sectorId=$id';
    case 'product':
      return '/products/$id';
    case 'offer':
      return '/home/products/offers';
  }
  return null;
}

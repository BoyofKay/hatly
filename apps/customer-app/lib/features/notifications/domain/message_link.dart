/// Where the button of a Hatly message (a broadcast) leads. The link comes from the server in a closed form (`home`, `inbox`, `vouchers`, or
/// `order|vendor|sector|offer|product/<uuid>`, checked by the server when the message is written); it is checked again here and only
/// ever mapped onto the app's own existing routes, so a message can never open an external site or an invented path. Null: no button.
String? messageLinkRoute(String? link) {
  if (link == null) return null;
  final v = link.trim();
  // Fixed places (owner 2026-12-23: the broadcast link picker).
  switch (v) {
    case 'home':
      return '/';
    case 'inbox':
      return null; // the customer is already looking at it
    case 'vouchers':
      return '/profile/vouchers'; // a voucher announcement (owner 2026-12-22)
    case 'offers':
      return '/home/products/offers';
    case 'hatly':
      return '/hatly-service?entry=sector'; // Hatly: buy from a place
    case 'wasaly':
      return '/hatly-service?type=deliver'; // Wasaly: deliver to a place
    case 'addresses':
      return '/profile/addresses';
    case 'cart':
      return '/cart'; // a cart reminder (PD-059)
  }
  const uuid =
      r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
  // A store's menu opened on one of its categories: category/<branch id>/<category id>.
  final c = RegExp('^category/($uuid)/($uuid)\$').firstMatch(v);
  if (c != null) return '/vendors/${c.group(1)}?category=${c.group(2)}';
  final m =
      RegExp('^(order|vendor|sector|offer|product)/($uuid)\$').firstMatch(v);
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

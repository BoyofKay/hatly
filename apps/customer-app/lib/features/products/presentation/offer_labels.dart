import '../../../core/localization/l10n/app_localizations.dart';
import '../domain/product.dart';

/// PD-027: the short label of a "Buy X get Y" offer ("Buy 1, get 1 free" / "اشتري 1 وخد 1 بخصم 50%"), or null for any other offer.
String? buyXGetYLabel(AppLocalizations l10n, ActiveOffer? offer) {
  if (offer == null || !offer.isBuyXGetY) return null;
  return buyXGetYText(l10n, offer.buyQuantity!, offer.getQuantity!,
      offer.getDiscountPercent ?? 100);
}

String buyXGetYText(AppLocalizations l10n, int buy, int get, int percent) =>
    percent >= 100
        ? l10n.offerBuyXGetYFree(buy, get)
        : l10n.offerBuyXGetYPercent(buy, get, percent);

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/features/auth/presentation/auth_gate.dart';
import 'package:hatly_customer/features/favorites/data/favorites_api.dart';
import 'package:hatly_customer/features/favorites/data/favorites_providers.dart';
import 'package:hatly_customer/features/vendors/domain/vendor.dart';
import 'package:hatly_customer/features/vendors/presentation/widgets/vendor_card.dart';
import 'package:hatly_customer/shared_widgets/store_cover_image.dart';

import '../../support/test_app.dart';

/// Owner request 2026-12-01: the stores list shows only the store's logo — no cover photo, no small logo badge on top of it.
class _NoFavoritesApi implements FavoritesApi {
  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError();
}

Vendor _vendor({String? logo, String? cover}) => Vendor(
    id: 'v1',
    name: 'Crispo',
    nameAr: 'كريسبو',
    category: '',
    ratingAverage: 0,
    ratingCount: 0,
    etaMinMinutes: 0,
    etaMaxMinutes: 0,
    deliveryFeeMinor: 0,
    isOpen: true,
    logoUrl: logo,
    coverImageUrl: cover);

Future<StoreCoverImage> _image(WidgetTester tester, Vendor v) async {
  await tester.pumpWidget(hatlyTestApp(
    VendorCard(vendor: v, onTap: () {}),
    overrides: [
      isSignedInProvider.overrideWithValue(false),
      favoritesApiProvider.overrideWithValue(_NoFavoritesApi()),
    ],
  ));
  await tester.pump();
  expect(find.byType(StoreCoverImage),
      findsOneWidget); // one image only: no logo badge on a cover
  return tester
      .widget<StoreCoverImage>(find.byKey(const Key('vendor-card-image-v1')));
}

void main() {
  testWidgets('a store with a logo and a cover shows only its logo',
      (tester) async {
    final img = await _image(tester,
        _vendor(logo: 'https://x/logo.png', cover: 'https://x/cover.jpg'));
    expect(img.coverUrl, isNull);
    expect(img.logoUrl, 'https://x/logo.png');
  });

  testWidgets(
      'a store without a logo still shows its cover rather than an empty tile',
      (tester) async {
    final img = await _image(tester, _vendor(cover: 'https://x/cover.jpg'));
    expect(img.coverUrl, 'https://x/cover.jpg');
  });
}

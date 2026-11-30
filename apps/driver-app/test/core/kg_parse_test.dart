import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_driver/core/utils/money.dart';

/// UAT 2026-11-28 (VN-13): the driver types the weight in kilograms.
void main() {
  test('kilograms to exact grams, Arabic digits and comma too; junk is refused',
      () {
    expect(parseKgToGrams('1.25'), 1250);
    expect(parseKgToGrams('1'), 1000);
    expect(parseKgToGrams('0.5'), 500);
    expect(parseKgToGrams('١٫٢٥'), 1250);
    expect(parseKgToGrams('2,1'), 2100);
    expect(parseKgToGrams('1.2345'), isNull);
    expect(parseKgToGrams('0'), isNull);
    expect(parseKgToGrams('abc'), isNull);
    expect(parseKgToGrams(''), isNull);
  });
}

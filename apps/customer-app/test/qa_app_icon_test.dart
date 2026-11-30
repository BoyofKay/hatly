import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// Owner request 2026-11-30: the QA app (built with -P hatlyQa=true) has its own purple "QA" launcher icon so it is never mistaken for the
/// real app; the real build keeps the real icon.
void main() {
  final manifest =
      File('android/app/src/main/AndroidManifest.xml').readAsStringSync();
  final gradle = File('android/app/build.gradle.kts').readAsStringSync();

  test(
      'the launcher icon is chosen per build: QA icon only for QA builds, the real icon otherwise',
      () {
    expect(manifest, contains(r'android:icon="${appIcon}"'));
    expect(
        gradle,
        contains(
            'manifestPlaceholders["appIcon"] = if (hatlyQa) "@mipmap/ic_launcher_qa" else "@mipmap/ic_launcher"'));
  });

  test(
      'every density has the QA icon and its adaptive foreground, plus the adaptive icon definition',
      () {
    for (final d in ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
      for (final n in ['ic_launcher_qa.png', 'ic_launcher_qa_foreground.png']) {
        expect(
            File('android/app/src/main/res/mipmap-$d/$n').existsSync(), isTrue,
            reason: 'mipmap-$d/$n');
      }
    }
    final adaptive =
        File('android/app/src/main/res/mipmap-anydpi-v26/ic_launcher_qa.xml')
            .readAsStringSync();
    expect(adaptive, contains('@mipmap/ic_launcher_qa_foreground'));
  });
}

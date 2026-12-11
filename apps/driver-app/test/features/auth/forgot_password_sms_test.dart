import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_driver/core/phone/phone_code_service.dart';
import 'package:hatly_driver/features/auth/presentation/forgot_password_screen.dart';
import 'package:hatly_driver/features/overview/overview_api.dart';

class _Api implements OverviewApi {
  _Api({this.smsOn = true});
  bool smsOn;
  DioException? startError;
  final calls = <String>[];
  final resetRequests = <String>[];

  @override
  Future<bool> smsDriverResetOn() async => smsOn;
  @override
  Future<String> smsResetStart(String firebaseIdToken) async {
    calls.add('start:$firebaseIdToken');
    if (startError != null) throw startError!;
    return 'reset-pass-0123456789abcdef';
  }

  @override
  Future<void> smsResetComplete(String resetToken, String newPassword) async =>
      calls.add('complete:$resetToken:$newPassword');
  @override
  Future<void> requestPasswordReset(String phone, {String? website}) async =>
      resetRequests.add(phone);
  @override
  dynamic noSuchMethod(Invocation i) => throw UnimplementedError();
}

class _Codes implements PhoneCodeService {
  PhoneCodeException? sendError;
  final sent = <String>[];
  @override
  Future<PhoneCodeStart> sendCode(String e164,
      {required String languageCode, int? resendToken}) async {
    sent.add('$e164|$languageCode');
    if (sendError != null) throw sendError!;
    return const PhoneCodeSent('v-1', 7);
  }

  @override
  Future<String> confirm(String verificationId, String smsCode) async {
    if (smsCode != '654321') throw const PhoneCodeException('SMS_CODE_WRONG');
    return 'google-proof-for-tests-000001';
  }
}

DioException _refusal(int status, String code) {
  final req = RequestOptions(path: '/x');
  return DioException(
      requestOptions: req,
      response: Response(requestOptions: req, statusCode: status, data: {
        'error': {
          'code': 'X',
          'details': {'code': code}
        }
      }));
}

/// PD-034 (owner decisions 2026-12-11): driver "Forgot password?" by an SMS code from Google Firebase, with the request form kept.
void main() {
  late _Api api;
  late _Codes codes;

  Future<void> pump(WidgetTester tester, {bool smsOn = true}) async {
    api = _Api(smsOn: smsOn);
    codes = _Codes();
    tester.view.physicalSize = const Size(390, 1400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ProviderScope(
        overrides: [
          overviewApiProvider.overrideWithValue(api),
          phoneCodeServiceProvider.overrideWithValue(codes),
        ],
        child: const MaterialApp(
            home: ForgotPasswordScreen(initialPhone: '01000000123'))));
    await tester.pumpAndSettle();
  }

  Future<void> tap(WidgetTester tester, String key) async {
    await tester.tap(find.byKey(Key(key)));
    await tester.pumpAndSettle();
  }

  testWidgets('switch OFF: the request form only', (tester) async {
    await pump(tester, smsOn: false);
    expect(find.byKey(const Key('forgot-send')), findsOneWidget);
    expect(find.byKey(const Key('forgot-sms-send')), findsNothing);
  });

  testWidgets('number → code (iPhone autofill) → new password → done',
      (tester) async {
    await pump(tester);
    await tap(tester, 'forgot-sms-send');
    expect(codes.sent.single, startsWith('+201000000123|'));
    final field =
        tester.widget<TextField>(find.byKey(const Key('forgot-sms-code')));
    expect(field.autofillHints, contains(AutofillHints.oneTimeCode));
    await tester.enterText(find.byKey(const Key('forgot-sms-code')), '654321');
    await tester.pumpAndSettle();
    expect(api.calls.single, 'start:google-proof-for-tests-000001');
    await tester.enterText(find.byKey(const Key('forgot-new')), 'driver-own-1');
    await tester.enterText(
        find.byKey(const Key('forgot-confirm')), 'driver-own-1');
    await tap(tester, 'forgot-sms-complete');
    expect(api.calls.last, 'complete:reset-pass-0123456789abcdef:driver-own-1');
    expect(find.byKey(const Key('forgot-done')), findsOneWidget);
    await tester.pump(const Duration(seconds: 61));
  });

  testWidgets('SMS fails: the request form opens by itself', (tester) async {
    await pump(tester);
    codes.sendError = const PhoneCodeException('SMS_UNAVAILABLE');
    await tap(tester, 'forgot-sms-send');
    expect(find.byKey(const Key('forgot-send')), findsOneWidget);
    await tap(tester, 'forgot-send');
    expect(api.resetRequests, ['01000000123']);
  });

  testWidgets('5 resets today: the request form opens by itself',
      (tester) async {
    await pump(tester);
    api.startError = _refusal(429, 'USE_REQUEST_FORM');
    await tap(tester, 'forgot-sms-send');
    await tester.enterText(find.byKey(const Key('forgot-sms-code')), '654321');
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('forgot-send')), findsOneWidget);
    await tester.pump(const Duration(seconds: 61));
  });

  testWidgets('"No access to this phone?" opens the request form',
      (tester) async {
    await pump(tester);
    await tap(tester, 'forgot-no-access');
    expect(find.byKey(const Key('forgot-send')), findsOneWidget);
  });
}

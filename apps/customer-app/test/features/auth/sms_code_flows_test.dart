import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hatly_customer/core/network/api_exception.dart';
import 'package:hatly_customer/core/phone/phone_code_service.dart';
import 'package:hatly_customer/features/auth/data/auth_api.dart';
import 'package:hatly_customer/features/auth/presentation/otp_flow_controller.dart';
import 'package:hatly_customer/features/auth/presentation/phone_verification_prompt_controller.dart';
import 'package:hatly_customer/features/auth/presentation/screens/forgot_password_screen.dart';
import 'package:hatly_customer/features/auth/presentation/session_controller.dart';

import '../../support/auth_fakes.dart';
import '../../support/test_app.dart';

/// PD-034 (owner decisions 2026-12-11): SMS codes sent by Google Firebase for customer sign-up, "Verify your phone number" and
/// "Forgot password?". Every switch is off by default, and then nothing changes for the customer.
void main() {
  test('resend waits 60 s, then 120 s, then 300 s', () {
    expect([1, 2, 3, 4, 9].map(resendWaitSeconds), [60, 120, 300, 300, 300]);
  });

  test(
      'only SMS failures that cannot be fixed by retyping send the customer to the request form',
      () {
    expect(const PhoneCodeException('SMS_UNAVAILABLE').useRequestForm, isTrue);
    expect(const PhoneCodeException('SMS_TOO_MANY').useRequestForm, isTrue);
    expect(const PhoneCodeException('SMS_CODE_WRONG').useRequestForm, isFalse);
    expect(
        const PhoneCodeException('SMS_CODE_EXPIRED').useRequestForm, isFalse);
  });

  group('sign-up', () {
    late FakeAuthApi api;
    late FakeAuthTokenStorage storage;
    late FakePhoneCodeService codes;
    late ProviderContainer container;
    const phone = '+201012345678';

    setUp(() async {
      api = FakeAuthApi();
      storage = FakeAuthTokenStorage();
      codes = FakePhoneCodeService();
      container = ProviderContainer(
          overrides: authOverrides(api, storage, phoneCodes: codes));
      addTearDown(container.dispose);
      container.read(sessionControllerProvider);
      await Future<void>.delayed(Duration.zero);
      container.listen(otpFlowControllerProvider, (_, __) {});
    });

    OtpFlowController flow() =>
        container.read(otpFlowControllerProvider.notifier);
    OtpFlowState state() => container.read(otpFlowControllerProvider);

    test('switch OFF: the existing flow, Firebase is never asked', () async {
      await flow().passwordRegister(
          normalizedPhone: phone, fullName: 'Mona', password: 'secret-pass');
      expect(codes.sent, isEmpty);
      expect(api.calls, contains('requestRegistrationCode'));
    });

    test(
        'switch ON: Firebase texts the code in the app language, the account is created only with Google\'s proof',
        () async {
      api.smsOptions = const SmsOptions(customerSignup: true);
      expect(
          await flow().passwordRegister(
              normalizedPhone: phone,
              fullName: 'Mona',
              password: 'secret-pass'),
          isTrue);
      expect(codes.sent.single.phone, phone);
      expect(codes.sent.single.lang, 'ar');
      expect(state().step, OtpFlowStep.otpSent);
      expect(state().resendCooldownSeconds, 60);
      expect(api.registeredAccounts, isEmpty);
      expect(api.calls, isNot(contains('requestRegistrationCode')));

      expect(await flow().confirmPhoneVerification('111111'), isFalse);
      expect(state().errorCode, 'SMS_CODE_WRONG');
      expect(api.registeredAccounts, isEmpty);

      expect(await flow().confirmPhoneVerification(FakePhoneCodeService.code),
          isTrue);
      expect(api.calls, contains('passwordRegister:firebase'));
      expect(api.registeredAccounts.single.phone, phone);
      expect(container.read(sessionControllerProvider).status,
          SessionStatus.authenticated);
    });

    test(
        'Android reads the SMS by itself: the account is created without typing the code',
        () async {
      api.smsOptions = const SmsOptions(customerSignup: true);
      codes.autoVerify = true;
      expect(
          await flow().passwordRegister(
              normalizedPhone: phone,
              fullName: 'Mona',
              password: 'secret-pass'),
          isTrue);
      expect(api.registeredAccounts, hasLength(1));
    });

    test('SMS cannot be sent: an honest error, nothing is created', () async {
      api.smsOptions = const SmsOptions(customerSignup: true);
      codes.sendError = const PhoneCodeException('SMS_UNAVAILABLE');
      expect(
          await flow().passwordRegister(
              normalizedPhone: phone,
              fullName: 'Mona',
              password: 'secret-pass'),
          isFalse);
      expect(state().errorCode, 'SMS_UNAVAILABLE');
      expect(api.registeredAccounts, isEmpty);
    });

    test('the bot-trap field reaches the server untouched', () async {
      api.otpEnabled = false;
      await flow().passwordRegister(
          normalizedPhone: phone,
          fullName: 'Mona',
          password: 'secret-pass',
          website: '');
      expect(api.registeredAccounts, hasLength(1));
    });
  });

  group('V3 "Verify now"', () {
    test('shown only while the customer is unverified and the SMS switch is on',
        () async {
      for (final on in [false, true]) {
        final api = FakeAuthApi()..smsOptions = SmsOptions(customerSignup: on);
        final storage = FakeAuthTokenStorage()
          ..access = 'a'
          ..refresh = 'r';
        final c = ProviderContainer(overrides: authOverrides(api, storage));
        addTearDown(c.dispose);
        c.read(sessionControllerProvider);
        await Future<void>.delayed(Duration.zero);
        c.listen(smsPhoneVerifyAvailableProvider, (_, __) {});
        await c.read(phoneVerificationDetailsProvider.future);
        expect(c.read(smsPhoneVerifyAvailableProvider), on);
      }
    });
  });

  group('Forgot password by SMS code', () {
    late FakeAuthApi api;
    late FakePhoneCodeService codes;

    Future<void> pump(WidgetTester tester, {bool on = true}) async {
      api = FakeAuthApi()..smsOptions = SmsOptions(customerReset: on);
      codes = FakePhoneCodeService();
      await tester.pumpWidget(hatlyTestApp(
          const ForgotPasswordScreen(initialPhone: '01012345678'),
          overrides:
              authOverrides(api, FakeAuthTokenStorage(), phoneCodes: codes)));
      await tester.pumpAndSettle();
    }

    Future<void> type(WidgetTester tester, String key, String text) =>
        tester.enterText(
            find.descendant(
                of: find.byKey(Key(key)), matching: find.byType(TextField)),
            text);
    Future<void> tap(WidgetTester tester, String key) async {
      await tester.ensureVisible(find.byKey(Key(key)));
      await tester.tap(find.byKey(Key(key)));
      await tester.pumpAndSettle();
    }

    Future<void> enterCode(WidgetTester tester, String code) async {
      await tester.enterText(
          find.descendant(
              of: find.byKey(const Key('forgot-sms-code')),
              matching: find.byType(TextField)),
          code);
      await tester.pumpAndSettle();
    }

    testWidgets('switch OFF: only the request form (no SMS)', (tester) async {
      await pump(tester, on: false);
      expect(find.byKey(const Key('forgot-send')), findsOneWidget);
      expect(find.byKey(const Key('forgot-sms-send')), findsNothing);
    });

    testWidgets('number → code → new password → done', (tester) async {
      await pump(tester);
      await tap(tester, 'forgot-sms-send');
      expect(codes.sent.single.phone, '+201012345678');
      await enterCode(tester, FakePhoneCodeService.code);
      expect(api.calls, contains('smsResetStart'));
      await type(tester, 'forgot-new', 'my-new-pass');
      await type(tester, 'forgot-confirm', 'my-new-pass');
      await tap(tester, 'forgot-sms-complete');
      expect(api.smsResetCompletions.single['new'], 'my-new-pass');
      expect(find.byKey(const Key('forgot-done')), findsOneWidget);
      // Let the resend timer finish.
      await tester.pump(const Duration(seconds: 61));
    });

    testWidgets('"No access to this phone?" opens the request form',
        (tester) async {
      await pump(tester);
      await tap(tester, 'forgot-no-access');
      expect(find.byKey(const Key('forgot-send')), findsOneWidget);
      await tap(tester, 'forgot-send');
      expect(api.resetRequests, ['+201012345678']);
    });

    testWidgets('SMS cannot be sent: the request form opens by itself',
        (tester) async {
      await pump(tester);
      codes.sendError = const PhoneCodeException('SMS_UNAVAILABLE');
      await tap(tester, 'forgot-sms-send');
      expect(find.byKey(const Key('forgot-send')), findsOneWidget);
    });

    testWidgets('5 resets today: the request form opens by itself',
        (tester) async {
      await pump(tester);
      api.smsResetStartError = const ApiException(
          code: 'TOO_MANY_REQUESTS',
          message: 'x',
          details: {'code': 'USE_REQUEST_FORM', 'reason': 'DAILY_LIMIT'},
          statusCode: 429);
      await tap(tester, 'forgot-sms-send');
      await enterCode(tester, FakePhoneCodeService.code);
      expect(find.byKey(const Key('forgot-send')), findsOneWidget);
      await tester.pump(const Duration(seconds: 61));
    });

    testWidgets('after the code, an unknown number is told there is no account',
        (tester) async {
      await pump(tester);
      api.smsResetStartError = const ApiException(
          code: 'NOT_FOUND',
          message: 'x',
          details: {'code': 'NO_ACCOUNT'},
          statusCode: 404);
      await tap(tester, 'forgot-sms-send');
      await enterCode(tester, FakePhoneCodeService.code);
      expect(find.byKey(const Key('forgot-error')), findsOneWidget);
      expect(find.byKey(const Key('forgot-sms-send')), findsOneWidget);
      await tester.pump(const Duration(seconds: 61));
    });
  });
}

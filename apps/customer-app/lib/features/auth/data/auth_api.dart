import '../../../core/network/api_client.dart';

/// `GET auth/customer/me`: is the phone verified, and can it be verified right now (the server's `CUSTOMER_OTP_ENABLED`).
/// With OTP off an unverified phone simply stays unverified — nothing is faked and nothing is asked of the customer.
class PhoneVerificationStatus {
  const PhoneVerificationStatus(
      {required this.isVerified,
      required this.available,
      this.smsAvailable = false,
      this.phone});

  final bool isVerified;
  final bool available;

  /// PD-034: the customer can verify with a Firebase SMS code right now (the Settings switch "Customer sign-up by SMS code").
  final bool smsAvailable;

  /// The customer's own number (`+20…`), sent only while the SMS check can be used: Firebase texts the code to it.
  final String? phone;

  /// Whether this app can verify with a Firebase SMS code right now.
  bool get canUseSms => smsAvailable && phone != null;

  /// The prompt ("verify your phone") is only worth showing when it can be acted on.
  bool get shouldPrompt => !isVerified && (available || smsAvailable);
}

/// PD-034: which flows use a Firebase SMS code right now (`GET auth/sms/options`); every switch is off until an admin turns it on.
class SmsOptions {
  const SmsOptions({this.customerSignup = false, this.customerReset = false});
  final bool customerSignup;
  final bool customerReset;

  static const off = SmsOptions();

  factory SmsOptions.fromJson(Map<String, dynamic> json) => SmsOptions(
        customerSignup: json['customerSignup'] == true,
        customerReset: json['customerReset'] == true,
      );
}

/// Step 1 of "Forgot password?" by SMS code: a reset pass valid for [expiresInSeconds] (10 minutes, one use).
class SmsResetPass {
  const SmsResetPass(
      {required this.resetToken, required this.expiresInSeconds});
  final String resetToken;
  final int expiresInSeconds;
}

/// Token pair returned by the customer password endpoints.
class AuthTokens {
  const AuthTokens(
      {required this.accessToken,
      required this.refreshToken,
      this.mustChangePassword = false});
  final String accessToken;
  final String refreshToken;

  /// Signed in with a temporary password set by Hatly operations — a new one must be chosen first.
  final bool mustChangePassword;

  factory AuthTokens.fromJson(Map<String, dynamic> json) {
    return AuthTokens(
      accessToken: json['accessToken'] as String,
      refreshToken: json['refreshToken'] as String,
      mustChangePassword: json['mustChangePassword'] == true,
    );
  }
}

/// Thin wrapper over the existing backend customer auth endpoints — no new API
/// surface is introduced here, only typed Dart calls onto the contract
/// documented in hatly-api-contract.md.
///
/// Sign-in is ALWAYS phone + password. The OTP-login endpoints (`/auth/register`, `/auth/login`, `/auth/otp/verify`) are
/// deliberately NOT wrapped: OTP is only used to verify a phone number during registration, through the authenticated
/// `/auth/customer/verify-phone/*` calls below — never to sign anyone in.
class AuthApi {
  AuthApi(this._client);

  final ApiClient _client;

  /// Phone + password sign-in. Works whether `CUSTOMER_OTP_ENABLED` is on or off and whether or not the phone is verified —
  /// the setting never gates or invalidates a password account.
  Future<AuthTokens> passwordLogin(
      {required String phone, required String password}) {
    return _client.request(
      (dio) => dio.post('/auth/customer/password/login',
          data: {'phone': phone, 'password': password}),
      (data) => AuthTokens.fromJson(data['data'] as Map<String, dynamic>),
    );
  }

  /// Registration step 1 while the backend has OTP on: texts a code to the phone being registered (the same answer for every
  /// phone). Fails with `CUSTOMER_OTP_DISABLED` while OTP is off — then no code is needed and [passwordRegister] works with the
  /// password alone.
  Future<void> requestRegistrationCode({required String phone}) {
    return _client.request(
      (dio) => dio
          .post('/auth/customer/register/request-code', data: {'phone': phone}),
      (_) {},
    );
  }

  /// Creates an account (always WITH a password) for a phone that has none. While the backend has OTP on, `code` (from
  /// [requestRegistrationCode]) is required and proves the caller holds the phone; the backend then creates the account with a
  /// verified phone. For ANY existing account the backend answers with the same generic 401 and changes nothing — registration
  /// never overwrites a password. The app never sends a "verified" flag: only the server decides.
  Future<AuthTokens> passwordRegister(
      {required String phone,
      required String fullName,
      required String password,
      String? code,
      String? firebaseIdToken,
      String? website}) {
    return _client.request(
      (dio) => dio.post(
        '/auth/customer/password/register',
        data: {
          'phone': phone,
          'fullName': fullName,
          'password': password,
          if (code != null) 'code': code,
          if (firebaseIdToken != null) 'firebaseIdToken': firebaseIdToken,
          if (website != null && website.isNotEmpty) 'website': website,
        },
      ),
      (data) => AuthTokens.fromJson(data['data'] as Map<String, dynamic>),
    );
  }

  /// Authenticated password CHANGE. The backend requires `currentPassword` (a session alone cannot change a password).
  Future<void> setPassword(
      {required String password, String? currentPassword}) {
    return _client.request(
      (dio) => dio.patch('/auth/customer/password', data: {
        'password': password,
        if (currentPassword != null && currentPassword.isNotEmpty)
          'currentPassword': currentPassword,
      }),
      (_) => null,
    );
  }

  /// Request-based "Forgot password?" (owner decision 2026-11-23): asks Hatly operations for a temporary password. Same answer for any
  /// phone (never reveals accounts).
  Future<void> requestPasswordReset({required String phone, String? website}) {
    return _client.request(
      (dio) => dio.post('/auth/password-reset/request', data: {
        'phone': phone,
        'accountType': 'CUSTOMER',
        if (website != null && website.isNotEmpty) 'website': website,
      }),
      (_) {},
    );
  }

  /// Completes it with the temporary password Hatly gave and a new password. Refusals: TEMP_PASSWORD_INVALID (with
  /// `attemptsLeft`), TEMP_PASSWORD_EXPIRED, TEMP_PASSWORD_LOCKED, WEAK_PASSWORD, PASSWORD_UNCHANGED.
  Future<void> completePasswordReset(
      {required String phone,
      required String tempPassword,
      required String newPassword}) {
    return _client.request(
      (dio) => dio.post('/auth/password-reset/complete', data: {
        'phone': phone,
        'tempPassword': tempPassword,
        'newPassword': newPassword,
        'accountType': 'CUSTOMER',
      }),
      (_) {},
    );
  }

  /// PD-034: which flows use an SMS code right now. Never cached: read at the start of every flow, so a Settings change applies at once.
  Future<SmsOptions> getSmsOptions() {
    return _client.request(
      (dio) => dio.get('/auth/sms/options'),
      (data) => SmsOptions.fromJson(data['data'] as Map<String, dynamic>),
    );
  }

  /// PD-034 "Forgot password?" step 1: Google's proof for the number -> a reset pass. Refusals: `USE_REQUEST_FORM` (switch off or
  /// 5 resets today — show the request form), `SMS_PROOF_INVALID`, `NO_ACCOUNT`.
  Future<SmsResetPass> smsResetStart({required String firebaseIdToken}) {
    return _client.request(
      (dio) => dio.post('/auth/password-reset/sms/start', data: {
        'accountType': 'CUSTOMER',
        'firebaseIdToken': firebaseIdToken
      }),
      (data) {
        final json = data['data'] as Map<String, dynamic>;
        return SmsResetPass(
            resetToken: json['resetToken'] as String,
            expiresInSeconds:
                (json['expiresInSeconds'] as num?)?.toInt() ?? 600);
      },
    );
  }

  /// Step 2: the reset pass and the new password. Signs the customer out on every device. Refusals: `RESET_PASS_INVALID`, `WEAK_PASSWORD`.
  Future<void> smsResetComplete(
      {required String resetToken, required String newPassword}) {
    return _client.request(
      (dio) => dio.post('/auth/password-reset/sms/complete',
          data: {'resetToken': resetToken, 'newPassword': newPassword}),
      (_) {},
    );
  }

  /// PD-034 "Verify your phone number" for the signed-in customer's OWN number, with Google's proof. Refused with
  /// `SMS_VERIFICATION_OFF` while the switch is off.
  Future<void> verifyPhoneWithFirebase({required String firebaseIdToken}) {
    return _client.request(
      (dio) => dio.post('/auth/customer/verify-phone/firebase',
          data: {'firebaseIdToken': firebaseIdToken}),
      (_) {},
    );
  }

  /// Deletes the signed-in customer's own account (store policy). The backend re-checks the password and refuses with
  /// `ACCOUNT_HAS_ACTIVE_ORDERS` / `ACCOUNT_HAS_WALLET_BALANCE` (409) or `PASSWORD_INVALID` (403).
  Future<void> deleteAccount({required String password}) {
    return _client.request(
      (dio) => dio
          .post('/auth/customer/delete-account', data: {'password': password}),
      (_) {},
    );
  }

  /// Authenticated phone verification — sends a code to the caller's OWN phone. Refused with
  /// `CUSTOMER_OTP_DISABLED` (HTTP 400) while the Admin has OTP switched off.
  Future<void> requestPhoneVerification() {
    return _client.request(
        (dio) => dio.post('/auth/customer/verify-phone/request'), (_) => null);
  }

  Future<void> confirmPhoneVerification({required String code}) {
    return _client.request(
      (dio) =>
          dio.post('/auth/customer/verify-phone/confirm', data: {'code': code}),
      (_) => null,
    );
  }

  /// Backs the dismissible post-login phone-verification prompt — the only way the client can know whether the current
  /// session is phone-verified (the JWT payload never carried this) AND whether verifying is possible right now.
  Future<PhoneVerificationStatus> getPhoneVerificationStatus() {
    return _client.request(
      (dio) => dio.get('/auth/customer/me'),
      (data) {
        final json = data['data'] as Map<String, dynamic>;
        return PhoneVerificationStatus(
          isVerified: json['isPhoneVerified'] as bool,
          // An older backend does not send it: verification was then always offered, so keep treating it as available.
          available: json['phoneVerificationAvailable'] as bool? ?? true,
          smsAvailable: json['smsVerificationAvailable'] == true,
          phone: json['phone'] as String?,
        );
      },
    );
  }

  /// Server-backed customer profile; older session-local names are only a fallback for offline use.
  Future<String> getCustomerName() {
    return _client.request(
      (dio) => dio.get('/auth/customer/profile'),
      (data) => (data['data'] as Map<String, dynamic>)['fullName'] as String,
    );
  }

  Future<String> updateCustomerName(String name) {
    return _client.request(
      (dio) => dio.patch('/auth/customer/profile', data: {'fullName': name}),
      (data) => (data['data'] as Map<String, dynamic>)['fullName'] as String,
    );
  }

  Future<void> logout() {
    return _client.request((dio) => dio.post('/auth/logout'), (_) => null);
  }

  /// PD-032: ends every device's session (this one included).
  Future<void> logoutAllDevices() {
    return _client.request(
        (dio) => dio.post('/auth/customer/logout-all'), (_) => null);
  }
}

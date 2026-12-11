import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../../core/localization/l10n/app_localizations.dart';
import '../../../../core/localization/locale_provider.dart';
import '../../../../core/network/api_exception.dart';
import '../../../../core/phone/phone_code_service.dart';
import '../../../../core/theme/hatly_theme.dart';
import '../../../../core/utils/egypt_phone_number.dart';
import '../../../../shared_widgets/hatly_button.dart';
import '../../../../shared_widgets/hatly_text_field.dart';
import '../../data/auth_providers.dart';
import '../auth_error_messages.dart';
import '../widgets/bot_trap_field.dart';
import '../widgets/otp_code_field.dart';
import 'otp_verify_screen.dart' show maskPhoneForDisplay;

/// "Forgot password?".
///
/// PD-034 (owner decisions 2026-12-11): while the Settings switch "Customer reset by SMS code" is on, the customer types the number,
/// Google Firebase texts a code, and after the code Hatly gives a reset pass (10 minutes, once) to set a new password. The request
/// form below stays for everyone: it opens by itself when the switch is off, when 5 resets were made today, or when the SMS fails,
/// and from the "No access to this phone?" link.
///
/// Request form (owner decision 2026-11-23): the customer sends a request, Hatly calls them and gives a temporary password (60
/// minutes, 5 tries), and they type it here with a new password — all on this one screen. "Cancel" goes back to sign-in: the old
/// password keeps working until the change succeeds.
class ForgotPasswordScreen extends ConsumerStatefulWidget {
  const ForgotPasswordScreen({super.key, this.initialPhone = ''});
  final String initialPhone;

  @override
  ConsumerState<ForgotPasswordScreen> createState() =>
      _ForgotPasswordScreenState();
}

enum _Step { smsPhone, smsCode, smsNew, ask, enter, done }

class _ForgotPasswordScreenState extends ConsumerState<ForgotPasswordScreen> {
  late final _phone = TextEditingController(text: widget.initialPhone);
  final _temp = TextEditingController();
  final _next = TextEditingController();
  final _confirm = TextEditingController();
  _Step _step = _Step.ask;
  bool _busy = false;
  bool _sent = false;
  String? _error;
  final _websiteTrap = TextEditingController(); // PD-034 bot trap, never shown

  // PD-034 SMS code path.
  bool _touched = false;
  String? _verificationId;
  int? _resendToken;
  int _codesSent = 0;
  int _wait = 0;
  Timer? _timer;
  String? _resetToken;

  @override
  void initState() {
    super.initState();
    _loadOptions();
  }

  Future<void> _loadOptions() async {
    final options = await ref.read(authRepositoryProvider).getSmsOptions();
    if (!mounted || _touched || !options.customerReset) return;
    setState(() => _step = _Step.smsPhone);
  }

  /// Falls back to the request form, keeping the number the customer typed.
  void _useRequestForm([String? why]) {
    _timer?.cancel();
    setState(() {
      _busy = false;
      _step = _Step.ask;
      _error = why;
      _verificationId = null;
      _resetToken = null;
    });
  }

  Future<void> _sendCode() async {
    final l10n = AppLocalizations.of(context);
    final phone = _normalized;
    _touched = true;
    if (phone == null) {
      setState(() => _error = l10n.phoneInvalid);
      return;
    }
    if (_busy || _wait > 0) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final start = await ref.read(phoneCodeServiceProvider).sendCode(phone,
          languageCode: ref.read(localeProvider).languageCode,
          resendToken: _resendToken);
      if (!mounted) return;
      if (start is PhoneCodeAutoVerified) {
        await _startReset(start.idToken);
        return;
      }
      final sent = start as PhoneCodeSent;
      _codesSent++;
      setState(() {
        _busy = false;
        _verificationId = sent.verificationId;
        _resendToken = sent.resendToken ?? _resendToken;
        _step = _Step.smsCode;
        _wait = resendWaitSeconds(_codesSent);
      });
      _timer?.cancel();
      _timer = Timer.periodic(const Duration(seconds: 1), (t) {
        if (!mounted) return t.cancel();
        setState(() => _wait = _wait > 0 ? _wait - 1 : 0);
        if (_wait == 0) t.cancel();
      });
    } on PhoneCodeException catch (e) {
      if (!mounted) return;
      if (e.useRequestForm) return _useRequestForm(l10n.forgotSmsFailedUseForm);
      setState(() {
        _busy = false;
        _error = smsCodeMessage(l10n, e.code);
      });
    }
  }

  Future<void> _confirmCode(String code) async {
    final l10n = AppLocalizations.of(context);
    final id = _verificationId;
    if (id == null || _busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final idToken =
          await ref.read(phoneCodeServiceProvider).confirm(id, code);
      if (!mounted) return;
      await _startReset(idToken);
    } on PhoneCodeException catch (e) {
      if (!mounted) return;
      if (e.useRequestForm) return _useRequestForm(l10n.forgotSmsFailedUseForm);
      setState(() {
        _busy = false;
        _error = smsCodeMessage(l10n, e.code);
      });
    }
  }

  Future<void> _startReset(String idToken) async {
    final l10n = AppLocalizations.of(context);
    try {
      final pass = await ref
          .read(authApiProvider)
          .smsResetStart(firebaseIdToken: idToken);
      if (!mounted) return;
      _timer?.cancel();
      setState(() {
        _busy = false;
        _resetToken = pass.resetToken;
        _step = _Step.smsNew;
      });
    } on ApiException catch (e) {
      if (!mounted) return;
      final code = e.businessCode ?? e.code;
      if (code == 'USE_REQUEST_FORM') {
        return _useRequestForm(l10n.forgotSmsUseForm);
      }
      setState(() {
        _busy = false;
        _step = _Step.smsPhone;
        _verificationId = null;
        _error = code == 'NO_ACCOUNT'
            ? l10n.forgotSmsNoAccount
            : code == 'NUMBER_ON_SEVERAL_ACCOUNTS'
                ? l10n.forgotSmsUseForm
                : (smsCodeMessage(l10n, code) ??
                    localizedPasswordChangeError(context, code));
      });
    }
  }

  Future<void> _completeSms() async {
    final l10n = AppLocalizations.of(context);
    final token = _resetToken;
    String? local;
    if (token == null) {
      local = l10n.forgotSmsPassExpired;
    } else if (_next.text.length < 8) {
      local = l10n.passwordTooShort;
    } else if (_next.text != _confirm.text) {
      local = l10n.passwordMismatch;
    }
    if (local != null) {
      setState(() => _error = local);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(authApiProvider)
          .smsResetComplete(resetToken: token!, newPassword: _next.text);
      if (!mounted) return;
      setState(() {
        _busy = false;
        _resetToken = null;
        _step = _Step.done;
      });
    } on ApiException catch (e) {
      if (!mounted) return;
      final code = e.businessCode ?? e.code;
      setState(() {
        _busy = false;
        if (code == 'RESET_PASS_INVALID') {
          _resetToken = null;
          _step = _Step.smsPhone;
          _error = l10n.forgotSmsPassExpired;
        } else if (code == 'WEAK_PASSWORD') {
          _error = l10n.passwordTooShort;
        } else {
          _error = localizedPasswordChangeError(context, code);
        }
      });
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    _websiteTrap.dispose();
    _phone.dispose();
    _temp.dispose();
    _next.dispose();
    _confirm.dispose();
    super.dispose();
  }

  String? get _normalized => EgyptPhoneNumber.normalize(_phone.text);

  Future<void> _ask() async {
    final l10n = AppLocalizations.of(context);
    final phone = _normalized;
    _touched = true;
    if (phone == null) {
      setState(() => _error = l10n.phoneInvalid);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(authApiProvider)
          .requestPasswordReset(phone: phone, website: _websiteTrap.text);
      if (!mounted) return;
      setState(() {
        _busy = false;
        _sent = true;
        _step = _Step.enter;
      });
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error =
            localizedPasswordChangeError(context, e.businessCode ?? e.code);
      });
    }
  }

  Future<void> _complete() async {
    final l10n = AppLocalizations.of(context);
    final phone = _normalized;
    String? local;
    if (phone == null) {
      local = l10n.phoneInvalid;
    } else if (_temp.text.trim().isEmpty) {
      local = l10n.forgotTempInvalid;
    } else if (_next.text.length < 8) {
      local = l10n.passwordTooShort;
    } else if (_next.text != _confirm.text) {
      local = l10n.passwordMismatch;
    }
    if (local != null) {
      setState(() => _error = local);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(authApiProvider).completePasswordReset(
          phone: phone!,
          tempPassword: _temp.text.trim(),
          newPassword: _next.text);
      if (!mounted) return;
      setState(() {
        _busy = false;
        _step = _Step.done;
      });
    } on ApiException catch (e) {
      if (!mounted) return;
      final code = e.businessCode ?? e.code;
      final left = e.details is Map ? (e.details as Map)['attemptsLeft'] : null;
      setState(() {
        _busy = false;
        switch (code) {
          case 'TEMP_PASSWORD_INVALID':
            _error =
                '${l10n.forgotTempInvalid}${left is num ? ' ${l10n.forgotTriesLeft('$left')}' : ''}';
          case 'TEMP_PASSWORD_EXPIRED':
            _error = l10n.forgotExpired;
            _step = _Step.ask;
          case 'TEMP_PASSWORD_LOCKED':
            _error = l10n.forgotLocked;
            _step = _Step.ask;
          case 'WEAK_PASSWORD':
            _error = l10n.passwordTooShort;
          case 'PASSWORD_UNCHANGED':
            _error = l10n.tempPasswordSameAsTemporary;
          default:
            _error = localizedPasswordChangeError(context, code);
        }
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    return Scaffold(
      appBar: AppBar(title: Text(l10n.forgotTitle)),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(HatlySpacing.screenPadding),
          children: [
            if (_step == _Step.done) ...[
              Icon(Icons.check_circle_outline, size: 48, color: p.success),
              const SizedBox(height: HatlySpacing.sm),
              Text(l10n.forgotDone,
                  key: const Key('forgot-done'),
                  textAlign: TextAlign.center,
                  style: Theme.of(context).textTheme.titleMedium),
              const SizedBox(height: HatlySpacing.lg),
              HatlyButton(
                  key: const Key('forgot-back'),
                  label: l10n.forgotBackToSignIn,
                  onPressed: () => Navigator.of(context).pop()),
            ] else if (_step == _Step.smsPhone ||
                _step == _Step.smsCode ||
                _step == _Step.smsNew) ...[
              Text(
                  _step == _Step.smsNew
                      ? l10n.forgotSmsNewExplain
                      : _step == _Step.smsCode
                          ? l10n.otpSubtitleWithPhone(
                              maskPhoneForDisplay(_phone.text.trim()))
                          : l10n.forgotSmsExplain,
                  style: Theme.of(context).textTheme.bodyLarge),
              const SizedBox(height: HatlySpacing.md),
              if (_step != _Step.smsNew) ...[
                Directionality(
                  textDirection: TextDirection.ltr,
                  child: HatlyTextField(
                      key: const Key('forgot-phone'),
                      controller: _phone,
                      keyboardType: TextInputType.phone,
                      enabled: _step != _Step.smsCode,
                      hintText: l10n.phoneNumberLabel),
                ),
                const SizedBox(height: HatlySpacing.sm),
              ],
              if (_step == _Step.smsPhone)
                HatlyButton(
                    key: const Key('forgot-sms-send'),
                    label: l10n.forgotSmsSend,
                    isLoading: _busy,
                    onPressed: _sendCode),
              if (_step == _Step.smsCode) ...[
                OtpCodeField(
                  key: const Key('forgot-sms-code'),
                  hasError: _error != null,
                  onChanged: (_) {},
                  onCompleted: _confirmCode,
                ),
                if (_busy) ...[
                  const SizedBox(height: HatlySpacing.sm),
                  const LinearProgressIndicator(),
                ],
                Center(
                  child: _wait > 0
                      ? Padding(
                          padding: const EdgeInsets.all(HatlySpacing.sm),
                          child: Text(l10n.otpResendIn(_wait),
                              style: Theme.of(context).textTheme.bodySmall),
                        )
                      : TextButton(
                          key: const Key('forgot-sms-resend'),
                          onPressed: _busy ? null : _sendCode,
                          child: Text(l10n.otpResendAction)),
                ),
              ],
              if (_step == _Step.smsNew) ...[
                HatlyTextField(
                    key: const Key('forgot-new'),
                    controller: _next,
                    obscureText: true,
                    passwordVisibility: true,
                    hintText: l10n.forgotNewLabel),
                const SizedBox(height: HatlySpacing.sm),
                HatlyTextField(
                    key: const Key('forgot-confirm'),
                    controller: _confirm,
                    obscureText: true,
                    passwordVisibility: true,
                    hintText: l10n.forgotConfirmLabel),
                const SizedBox(height: HatlySpacing.sm),
                HatlyButton(
                    key: const Key('forgot-sms-complete'),
                    label: l10n.forgotChange,
                    isLoading: _busy,
                    onPressed: _completeSms),
              ],
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.only(top: HatlySpacing.sm),
                  child: Text(_error!,
                      key: const Key('forgot-error'),
                      style: Theme.of(context)
                          .textTheme
                          .labelLarge
                          ?.copyWith(color: p.urgent)),
                ),
              if (_step != _Step.smsNew)
                TextButton(
                    key: const Key('forgot-no-access'),
                    onPressed: () => _useRequestForm(),
                    child: Text(l10n.forgotNoAccess)),
              TextButton(
                  key: const Key('forgot-cancel'),
                  onPressed: () => Navigator.of(context).pop(),
                  child: Text(l10n.forgotCancel)),
            ] else ...[
              BotTrapField(controller: _websiteTrap),
              Text(_sent ? l10n.forgotSent : l10n.forgotExplain,
                  style: Theme.of(context).textTheme.bodyLarge),
              const SizedBox(height: HatlySpacing.md),
              Directionality(
                textDirection: TextDirection.ltr,
                child: HatlyTextField(
                    key: const Key('forgot-phone'),
                    controller: _phone,
                    keyboardType: TextInputType.phone,
                    hintText: l10n.phoneNumberLabel),
              ),
              const SizedBox(height: HatlySpacing.sm),
              if (_step == _Step.ask) ...[
                HatlyButton(
                    key: const Key('forgot-send'),
                    label: l10n.forgotSend,
                    isLoading: _busy,
                    onPressed: _ask),
                TextButton(
                    key: const Key('forgot-have-temp'),
                    onPressed: () => setState(() {
                          _error = null;
                          _step = _Step.enter;
                        }),
                    child: Text(l10n.forgotHaveTemp)),
              ] else ...[
                HatlyTextField(
                    key: const Key('forgot-temp'),
                    controller: _temp,
                    obscureText: true,
                    passwordVisibility: true,
                    hintText: l10n.forgotTempLabel),
                const SizedBox(height: HatlySpacing.sm),
                HatlyTextField(
                    key: const Key('forgot-new'),
                    controller: _next,
                    obscureText: true,
                    passwordVisibility: true,
                    hintText: l10n.forgotNewLabel),
                const SizedBox(height: HatlySpacing.sm),
                HatlyTextField(
                    key: const Key('forgot-confirm'),
                    controller: _confirm,
                    obscureText: true,
                    passwordVisibility: true,
                    hintText: l10n.forgotConfirmLabel),
                const SizedBox(height: HatlySpacing.sm),
                HatlyButton(
                    key: const Key('forgot-complete'),
                    label: l10n.forgotChange,
                    isLoading: _busy,
                    onPressed: _complete),
              ],
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.only(top: HatlySpacing.sm),
                  child: Text(_error!,
                      key: const Key('forgot-error'),
                      style: Theme.of(context)
                          .textTheme
                          .labelLarge
                          ?.copyWith(color: p.urgent)),
                ),
              TextButton(
                  key: const Key('forgot-cancel'),
                  onPressed: () => Navigator.of(context).pop(),
                  child: Text(l10n.forgotCancel)),
            ],
          ],
        ),
      ),
    );
  }
}

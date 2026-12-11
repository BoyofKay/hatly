import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../../core/localization/l10n/app_localizations.dart';
import '../../../../core/localization/locale_provider.dart';
import '../../../../core/network/api_exception.dart';
import '../../../../core/phone/phone_code_service.dart';
import '../../../../core/theme/hatly_theme.dart';
import '../../data/auth_providers.dart';
import '../auth_error_messages.dart';
import '../phone_verification_prompt_controller.dart';
import '../screens/otp_verify_screen.dart' show maskPhoneForDisplay;
import 'otp_code_field.dart';

/// PD-034 "Verify your phone number" by an SMS code sent by Google Firebase, for the signed-in customer's OWN number. Opens a
/// bottom sheet; returns true once Hatly has marked the number verified (and given the welcome voucher when a promotion is on).
Future<bool> showSmsVerifySheet(BuildContext context, String phone) async {
  final ok = await showModalBottomSheet<bool>(
    context: context,
    isScrollControlled: true,
    builder: (_) => Padding(
      padding:
          EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
      child: SmsVerifySheet(phone: phone),
    ),
  );
  return ok == true;
}

class SmsVerifySheet extends ConsumerStatefulWidget {
  const SmsVerifySheet({super.key, required this.phone});
  final String phone;

  @override
  ConsumerState<SmsVerifySheet> createState() => _SmsVerifySheetState();
}

class _SmsVerifySheetState extends ConsumerState<SmsVerifySheet> {
  String? _verificationId;
  int? _resendToken;
  int _sent = 0;
  int _wait = 0;
  bool _busy = false;
  String? _error;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _send());
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _send() async {
    if (_busy || _wait > 0) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final start = await ref.read(phoneCodeServiceProvider).sendCode(
          widget.phone,
          languageCode: ref.read(localeProvider).languageCode,
          resendToken: _resendToken);
      if (!mounted) return;
      if (start is PhoneCodeAutoVerified) {
        await _finish(start.idToken);
        return;
      }
      final sent = start as PhoneCodeSent;
      _sent++;
      setState(() {
        _busy = false;
        _verificationId = sent.verificationId;
        _resendToken = sent.resendToken ?? _resendToken;
        _wait = resendWaitSeconds(_sent);
      });
      _timer?.cancel();
      _timer = Timer.periodic(const Duration(seconds: 1), (t) {
        if (!mounted) return t.cancel();
        setState(() => _wait = _wait > 0 ? _wait - 1 : 0);
        if (_wait == 0) t.cancel();
      });
    } on PhoneCodeException catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = e.code;
      });
    }
  }

  Future<void> _confirm(String code) async {
    final id = _verificationId;
    if (id == null || _busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await _finish(await ref.read(phoneCodeServiceProvider).confirm(id, code));
    } on PhoneCodeException catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = e.code;
      });
    }
  }

  Future<void> _finish(String idToken) async {
    try {
      await ref
          .read(authRepositoryProvider)
          .verifyPhoneWithFirebase(firebaseIdToken: idToken);
      ref.invalidate(phoneVerificationDetailsProvider);
      if (mounted) Navigator.of(context).pop(true);
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = e.businessCode ?? e.code;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final p = context.palette;
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.all(HatlySpacing.lg),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(l10n.verifyPhonePromptTitle, style: context.type.h2),
            const SizedBox(height: HatlySpacing.sm),
            Text(l10n.otpSubtitleWithPhone(maskPhoneForDisplay(widget.phone)),
                style: context.type.body.copyWith(color: p.textMuted)),
            const SizedBox(height: HatlySpacing.md),
            OtpCodeField(
              key: const Key('sms-verify-code'),
              hasError: _error != null,
              onChanged: (_) {},
              onCompleted: _confirm,
            ),
            if (_busy) ...[
              const SizedBox(height: HatlySpacing.sm),
              const LinearProgressIndicator(),
            ],
            if (_error != null) ...[
              const SizedBox(height: HatlySpacing.sm),
              Text(localizedErrorMessage(context, _error),
                  key: const Key('sms-verify-error'),
                  style: context.type.small.copyWith(color: p.urgent)),
            ],
            const SizedBox(height: HatlySpacing.sm),
            Center(
              child: _wait > 0
                  ? Text(l10n.otpResendIn(_wait),
                      style: context.type.small.copyWith(color: p.textMuted))
                  : TextButton(
                      key: const Key('sms-verify-resend'),
                      onPressed: _busy ? null : _send,
                      child: Text(l10n.otpResendAction)),
            ),
          ],
        ),
      ),
    );
  }
}

/// V3: "Verify now" under a message that needs a verified phone. Shows itself only while the SMS check can be used.
class VerifyPhoneNowButton extends ConsumerWidget {
  const VerifyPhoneNowButton({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (!ref.watch(smsPhoneVerifyAvailableProvider))
      return const SizedBox.shrink();
    final phone =
        ref.watch(phoneVerificationDetailsProvider).valueOrNull?.phone;
    if (phone == null) return const SizedBox.shrink();
    return Align(
      alignment: AlignmentDirectional.centerStart,
      child: OutlinedButton.icon(
        key: const Key('verify-phone-now'),
        icon: const Icon(Icons.sms_outlined, size: 18),
        label: Text(AppLocalizations.of(context).verifyPhoneNow),
        onPressed: () => showSmsVerifySheet(context, phone),
      ),
    );
  }
}

import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/localization/bilingual.dart';
import '../../../core/phone/phone_code_service.dart';
import '../../../core/utils/egypt_phone_number.dart';
import '../../overview/overview_api.dart';

/// "Forgot password?".
///
/// PD-034 (owner decisions 2026-12-11): while the Settings switch "Driver reset by SMS code" is on, the driver types the number, Google
/// Firebase texts a code (iPhone offers it above the keyboard; Android often reads it by itself), and Hatly then gives a reset pass
/// (10 minutes, once) to set a new password. The request form stays: it opens by itself when the switch is off, after 5 resets in a
/// day or when the SMS fails, and from "No access to this phone?".
///
/// Request-based "Forgot password?" (owner decision 2026-11-23). The driver sends a request; Hatly operations call and give a temporary
/// password (valid 60 minutes, 5 tries); the driver types it with a new password on this same screen. "Cancel" returns to sign-in — the
/// old password keeps working until the change succeeds.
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
  bool _show = false;
  String? _error;
  final _code = TextEditingController();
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
    final on = await ref.read(overviewApiProvider).smsDriverResetOn();
    if (!mounted || _touched || !on) return;
    setState(() => _step = _Step.smsPhone);
  }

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

  String _smsText(String code) {
    switch (code) {
      case 'SMS_CODE_WRONG':
        return context.t(
            'The code is not correct. Check the SMS and try again.',
            'الرمز غير صحيح. راجع الرسالة وحاول مرة أخرى.');
      case 'SMS_CODE_EXPIRED':
        return context.t('The code has expired. Send a new code.',
            'انتهت صلاحية الرمز. اطلب رمزًا جديدًا.');
      default:
        return context.t(
            'We could not confirm your number. Send a new code and try again.',
            'لم نتمكن من تأكيد رقمك. اطلب رمزًا جديدًا وحاول مرة أخرى.');
    }
  }

  String get _smsFailedUseForm => context.t(
      'We could not send the SMS code. Please use the request form below.',
      'لم نتمكن من إرسال رمز SMS. من فضلك استخدم نموذج الطلب بالأسفل.');

  Future<void> _sendCode() async {
    _touched = true;
    final phone = EgyptPhoneNumber.normalize(_phone.text);
    if (phone == null) {
      setState(() =>
          _error = context.t('Enter your phone number.', 'أدخل رقم هاتفك.'));
      return;
    }
    if (_busy || _wait > 0) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final start = await ref.read(phoneCodeServiceProvider).sendCode(phone,
          languageCode: context.isArabic ? 'ar' : 'en',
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
        _code.clear();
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
      if (e.useRequestForm) return _useRequestForm(_smsFailedUseForm);
      setState(() {
        _busy = false;
        _error = _smsText(e.code);
      });
    }
  }

  Future<void> _confirmCode(String code) async {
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
      if (e.useRequestForm) return _useRequestForm(_smsFailedUseForm);
      setState(() {
        _busy = false;
        _error = _smsText(e.code);
      });
    }
  }

  Future<void> _startReset(String idToken) async {
    try {
      final token = await ref.read(overviewApiProvider).smsResetStart(idToken);
      if (!mounted) return;
      _timer?.cancel();
      setState(() {
        _busy = false;
        _resetToken = token;
        _step = _Step.smsNew;
      });
    } on DioException catch (e) {
      if (!mounted) return;
      final code = _details(e)?['code'];
      if (code == 'USE_REQUEST_FORM' || code == 'NUMBER_ON_SEVERAL_ACCOUNTS') {
        return _useRequestForm(context.t(
            'Please use the request form below. Hatly operations will help you.',
            'من فضلك استخدم نموذج الطلب بالأسفل وسيساعدك فريق التشغيل.'));
      }
      setState(() {
        _busy = false;
        _step = _Step.smsPhone;
        _verificationId = null;
        _error = code == 'NO_ACCOUNT'
            ? context.t('There is no driver account with this number.',
                'لا يوجد حساب مندوب بهذا الرقم.')
            : _smsText('$code');
      });
    }
  }

  Future<void> _completeSms() async {
    final token = _resetToken;
    String? local;
    if (_next.text.length < 8) {
      local = context.t('The new password must be at least 8 characters.',
          'كلمة المرور الجديدة 8 أحرف على الأقل.');
    } else if (_next.text != _confirm.text) {
      local = context.t('The two new passwords do not match.',
          'كلمتا المرور الجديدتان غير متطابقتين.');
    }
    if (local != null || token == null) {
      setState(() => _error = local);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(overviewApiProvider).smsResetComplete(token, _next.text);
      if (!mounted) return;
      setState(() {
        _busy = false;
        _resetToken = null;
        _step = _Step.done;
      });
    } on DioException catch (e) {
      if (!mounted) return;
      final code = _details(e)?['code'];
      setState(() {
        _busy = false;
        if (code == 'RESET_PASS_INVALID') {
          _resetToken = null;
          _step = _Step.smsPhone;
          _error = context.t('This step has expired (10 minutes). Start again.',
              'انتهت مهلة هذه الخطوة (10 دقائق). ابدأ من جديد.');
        } else if (code == 'WEAK_PASSWORD') {
          _error = context.t('The new password must be at least 8 characters.',
              'كلمة المرور الجديدة 8 أحرف على الأقل.');
        } else {
          _error = context.t(
              'Could not change the password.', 'تعذّر تغيير كلمة المرور.');
        }
      });
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    _code.dispose();
    _websiteTrap.dispose();
    _phone.dispose();
    _temp.dispose();
    _next.dispose();
    _confirm.dispose();
    super.dispose();
  }

  static Map? _details(DioException e) {
    final body = e.response?.data;
    final error = body is Map ? body['error'] : null;
    final details = error is Map ? error['details'] : null;
    return details is Map ? details : null;
  }

  Future<void> _ask() async {
    _touched = true;
    if (_phone.text.trim().length < 6) {
      setState(() =>
          _error = context.t('Enter your phone number.', 'أدخل رقم هاتفك.'));
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(overviewApiProvider)
          .requestPasswordReset(_phone.text.trim(), website: _websiteTrap.text);
      if (!mounted) return;
      setState(() {
        _busy = false;
        _sent = true;
        _step = _Step.enter;
      });
    } on DioException catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _error = e.response?.statusCode == 429
            ? context.t('Too many attempts. Please wait a few minutes.',
                'محاولات كثيرة. انتظر بضع دقائق.')
            : context.t(
                'Could not send the request. Check your connection, or call your supervisor.',
                'تعذّر إرسال الطلب. تحقق من الاتصال، أو اتصل بمشرفك.');
      });
    }
  }

  Future<void> _complete() async {
    String? local;
    if (_temp.text.trim().isEmpty) {
      local = context.t(
          'Enter the temporary password.', 'أدخل كلمة المرور المؤقتة.');
    } else if (_next.text.length < 8) {
      local = context.t('The new password must be at least 8 characters.',
          'كلمة المرور الجديدة 8 أحرف على الأقل.');
    } else if (_next.text != _confirm.text) {
      local = context.t('The two new passwords do not match.',
          'كلمتا المرور الجديدتان غير متطابقتين.');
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
      await ref.read(overviewApiProvider).completePasswordReset(
          _phone.text.trim(), _temp.text.trim(), _next.text);
      if (!mounted) return;
      setState(() {
        _busy = false;
        _step = _Step.done;
      });
    } on DioException catch (e) {
      if (!mounted) return;
      final d = _details(e);
      final code = d?['code'];
      final left = d?['attemptsLeft'];
      setState(() {
        _busy = false;
        switch (code) {
          case 'TEMP_PASSWORD_INVALID':
            _error = context.t(
                'The temporary password is not correct (or not given yet).${left is num ? ' $left tries left.' : ''}',
                'كلمة المرور المؤقتة غير صحيحة (أو لم تُعطَ بعد).${left is num ? ' متبقٍ $left محاولات.' : ''}');
          case 'TEMP_PASSWORD_EXPIRED':
            _error = context.t(
                'The temporary password has expired. Send a new request.',
                'انتهت صلاحية كلمة المرور المؤقتة. أرسل طلبًا جديدًا.');
            _step = _Step.ask;
          case 'TEMP_PASSWORD_LOCKED':
            _error = context.t('Too many wrong tries. Send a new request.',
                'محاولات خاطئة كثيرة. أرسل طلبًا جديدًا.');
            _step = _Step.ask;
          case 'PASSWORD_UNCHANGED':
            _error = context.t(
                'Choose a password different from the temporary one.',
                'اختر كلمة مرور مختلفة عن المؤقتة.');
          case 'WEAK_PASSWORD':
            _error = context.t(
                'The new password must be at least 8 characters.',
                'كلمة المرور الجديدة 8 أحرف على الأقل.');
          default:
            _error = e.response == null
                ? context.t(
                    'Something went wrong. Please check your connection.',
                    'حدث خطأ. تحقق من اتصالك بالإنترنت.')
                : context.t('Could not change the password.',
                    'تعذّر تغيير كلمة المرور.');
        }
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    InputDecoration deco(String label, {bool secret = false}) =>
        InputDecoration(
          labelText: label,
          border: const OutlineInputBorder(),
          suffixIcon: secret
              ? IconButton(
                  icon: Icon(_show ? Icons.visibility_off : Icons.visibility),
                  onPressed: () => setState(() => _show = !_show))
              : null,
        );
    return Scaffold(
      appBar: AppBar(
          title: Text(context.t('Forgot your password?', 'نسيت كلمة المرور؟'))),
      body: SafeArea(
        child: ListView(padding: const EdgeInsets.all(24), children: [
          if (_step == _Step.done) ...[
            const Icon(Icons.check_circle_outline,
                size: 48, color: Color(0xFF1B7F3B)),
            const SizedBox(height: 12),
            Text(
                context.t('Your password was changed. Sign in with it now.',
                    'تم تغيير كلمة المرور. ادخل بها الآن.'),
                key: const Key('forgot-done'),
                textAlign: TextAlign.center),
            const SizedBox(height: 16),
            FilledButton(
                key: const Key('forgot-back'),
                onPressed: () => Navigator.of(context).pop(),
                child:
                    Text(context.t('Back to sign in', 'العودة لتسجيل الدخول'))),
          ] else if (_step == _Step.smsPhone ||
              _step == _Step.smsCode ||
              _step == _Step.smsNew) ...[
            Text(
                _step == _Step.smsNew
                    ? context.t(
                        'Your number is confirmed. Choose a new password (at least 8 characters). You will be signed out on all your devices.',
                        'تم التأكد من رقمك. اختر كلمة مرور جديدة (8 أحرف على الأقل). سيتم تسجيل خروجك من كل أجهزتك.')
                    : _step == _Step.smsCode
                        ? context.t(
                            'We sent a 6-digit code to \u2066${_phone.text.trim()}\u2069',
                            'أرسلنا رمزًا من 6 أرقام إلى \u2066${_phone.text.trim()}\u2069')
                        : context.t(
                            'Type your phone number. We will send you a code by SMS.',
                            'اكتب رقم هاتفك وسنرسل لك رمزًا برسالة SMS.'),
                key: const Key('forgot-sms-explain')),
            const SizedBox(height: 16),
            if (_step != _Step.smsNew) ...[
              TextField(
                  key: const Key('forgot-phone'),
                  controller: _phone,
                  textDirection: TextDirection.ltr,
                  enabled: _step == _Step.smsPhone,
                  keyboardType: TextInputType.phone,
                  decoration:
                      deco(context.t('Your phone number', 'رقم هاتفك'))),
              const SizedBox(height: 12),
            ],
            if (_step == _Step.smsPhone)
              FilledButton(
                  key: const Key('forgot-sms-send'),
                  onPressed: _busy ? null : _sendCode,
                  child: Text(context.t('Send code', 'إرسال الرمز'))),
            if (_step == _Step.smsCode) ...[
              TextField(
                key: const Key('forgot-sms-code'),
                controller: _code,
                autofocus: true,
                keyboardType: TextInputType.number,
                // iPhone shows the SMS code above the keyboard; Android offers it too.
                autofillHints: const [AutofillHints.oneTimeCode],
                inputFormatters: [
                  FilteringTextInputFormatter.digitsOnly,
                  LengthLimitingTextInputFormatter(6),
                ],
                textDirection: TextDirection.ltr,
                decoration: deco(context.t(
                    '6-digit code from the SMS', 'الرمز من الرسالة (6 أرقام)')),
                onChanged: (v) {
                  if (v.length == 6) _confirmCode(v);
                },
              ),
              if (_busy) ...[
                const SizedBox(height: 8),
                const LinearProgressIndicator(),
              ],
              Center(
                child: _wait > 0
                    ? Padding(
                        padding: const EdgeInsets.all(8),
                        child: Text(context.t('Resend code in ${_wait}s',
                            'يمكنك إعادة الإرسال بعد $_wait ثانية')))
                    : TextButton(
                        key: const Key('forgot-sms-resend'),
                        onPressed: _busy ? null : _sendCode,
                        child: Text(
                            context.t('Resend code', 'إعادة إرسال الرمز'))),
              ),
            ],
            if (_step == _Step.smsNew) ...[
              TextField(
                  key: const Key('forgot-new'),
                  controller: _next,
                  obscureText: !_show,
                  decoration: deco(
                      context.t('New password (8+ characters)',
                          'كلمة المرور الجديدة (8 أحرف أو أكثر)'),
                      secret: true)),
              const SizedBox(height: 12),
              TextField(
                  key: const Key('forgot-confirm'),
                  controller: _confirm,
                  obscureText: !_show,
                  decoration: deco(
                      context.t('Repeat the new password',
                          'أعد كتابة كلمة المرور الجديدة'),
                      secret: true)),
              const SizedBox(height: 12),
              FilledButton(
                  key: const Key('forgot-sms-complete'),
                  onPressed: _busy ? null : _completeSms,
                  child:
                      Text(context.t('Change password', 'تغيير كلمة المرور'))),
            ],
            if (_error != null)
              Padding(
                  padding: const EdgeInsets.only(top: 12),
                  child: Text(_error!,
                      key: const Key('forgot-error'),
                      style: const TextStyle(color: Colors.red))),
            if (_step != _Step.smsNew)
              TextButton(
                  key: const Key('forgot-no-access'),
                  onPressed: () => _useRequestForm(),
                  child: Text(context.t("Can't get the SMS on this number?",
                      'لا تصلك الرسالة على هذا الرقم؟'))),
            TextButton(
                key: const Key('forgot-cancel'),
                onPressed: () => Navigator.of(context).pop(),
                child: Text(context.t('Cancel — I remember my password',
                    'إلغاء — أتذكر كلمة المرور'))),
          ] else ...[
            Offstage(
                child: ExcludeSemantics(
                    child: TextField(
                        key: const Key('bot-trap-website'),
                        controller: _websiteTrap,
                        enabled: false))),
            Text(
                _sent
                    ? context.t(
                        'Request sent. When Hatly operations give you a temporary password, type it here with your new password.',
                        'تم إرسال الطلب. عندما يعطيك فريق التشغيل كلمة مرور مؤقتة، اكتبها هنا مع كلمة مرورك الجديدة.')
                    : context.t(
                        'Send a request to Hatly operations. They will call you to confirm it is you and give you a temporary password (valid 60 minutes).',
                        'أرسل طلبًا لفريق تشغيل هاتلي. سيتصلون بك للتأكد أنك أنت ويعطونك كلمة مرور مؤقتة (صالحة 60 دقيقة).'),
                key: const Key('forgot-explain')),
            const SizedBox(height: 16),
            TextField(
                key: const Key('forgot-phone'),
                controller: _phone,
                textDirection: TextDirection.ltr,
                keyboardType: TextInputType.phone,
                decoration: deco(context.t('Your phone number', 'رقم هاتفك'))),
            const SizedBox(height: 12),
            if (_step == _Step.ask) ...[
              FilledButton(
                  key: const Key('forgot-send'),
                  onPressed: _busy ? null : _ask,
                  child: Text(context.t('Send request', 'إرسال الطلب'))),
              TextButton(
                key: const Key('forgot-have-temp'),
                onPressed: () => setState(() {
                  _error = null;
                  _step = _Step.enter;
                }),
                child: Text(context.t('I already have a temporary password',
                    'لدي كلمة مرور مؤقتة')),
              ),
            ] else ...[
              TextField(
                  key: const Key('forgot-temp'),
                  controller: _temp,
                  decoration: deco(
                      context.t('Temporary password', 'كلمة المرور المؤقتة'))),
              const SizedBox(height: 12),
              TextField(
                  key: const Key('forgot-new'),
                  controller: _next,
                  obscureText: !_show,
                  decoration: deco(
                      context.t('New password (8+ characters)',
                          'كلمة المرور الجديدة (8 أحرف أو أكثر)'),
                      secret: true)),
              const SizedBox(height: 12),
              TextField(
                  key: const Key('forgot-confirm'),
                  controller: _confirm,
                  obscureText: !_show,
                  decoration: deco(
                      context.t('Repeat the new password',
                          'أعد كتابة كلمة المرور الجديدة'),
                      secret: true)),
              const SizedBox(height: 12),
              FilledButton(
                  key: const Key('forgot-complete'),
                  onPressed: _busy ? null : _complete,
                  child:
                      Text(context.t('Change password', 'تغيير كلمة المرور'))),
            ],
            if (_error != null)
              Padding(
                  padding: const EdgeInsets.only(top: 12),
                  child: Text(_error!,
                      key: const Key('forgot-error'),
                      style: const TextStyle(color: Colors.red))),
            TextButton(
                key: const Key('forgot-cancel'),
                onPressed: () => Navigator.of(context).pop(),
                child: Text(context.t('Cancel — I remember my password',
                    'إلغاء — أتذكر كلمة المرور'))),
          ],
        ]),
      ),
    );
  }
}

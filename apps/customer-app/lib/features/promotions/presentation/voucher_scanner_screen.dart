import 'package:flutter/material.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../../../core/localization/l10n/app_localizations.dart';
import '../../../core/theme/hatly_theme.dart';
import '../domain/voucher_qr.dart';

/// Scans a voucher QR inside the app (PD-022 C): closes with the code as soon as a Hatly voucher QR is seen. The camera permission is
/// asked only here. Anything else in front of the camera is ignored, with a short hint.
class VoucherScannerScreen extends StatefulWidget {
  const VoucherScannerScreen({super.key});

  @override
  State<VoucherScannerScreen> createState() => _VoucherScannerScreenState();
}

class _VoucherScannerScreenState extends State<VoucherScannerScreen> {
  final _controller = MobileScannerController(formats: const [BarcodeFormat.qrCode]);
  bool _done = false;
  bool _notOurs = false;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _onDetect(BarcodeCapture capture) {
    if (_done) return;
    for (final b in capture.barcodes) {
      final code = voucherCodeFromScan(b.rawValue);
      if (code != null) {
        _done = true;
        Navigator.of(context).pop(code);
        return;
      }
    }
    if (!_notOurs && mounted) setState(() => _notOurs = true);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(l10n.vouchersScanTitle)),
      body: Stack(children: [
        MobileScanner(
          controller: _controller,
          onDetect: _onDetect,
          errorBuilder: (context, error) => Center(
            child: Padding(
              padding: const EdgeInsets.all(HatlySpacing.lg),
              child: Text(
                error.errorCode == MobileScannerErrorCode.permissionDenied ? l10n.vouchersScanNoCamera : l10n.vouchersScanFailed,
                key: const Key('vouchers-scan-error'),
                textAlign: TextAlign.center,
                style: const TextStyle(color: Colors.white),
              ),
            ),
          ),
        ),
        Positioned(
          left: HatlySpacing.lg,
          right: HatlySpacing.lg,
          bottom: HatlySpacing.lg,
          child: Container(
            padding: const EdgeInsets.all(HatlySpacing.md),
            decoration: BoxDecoration(color: Colors.black54, borderRadius: BorderRadius.circular(12)),
            child: Text(
              _notOurs ? l10n.vouchersScanNotVoucher : l10n.vouchersScanHint,
              textAlign: TextAlign.center,
              style: const TextStyle(color: Colors.white),
            ),
          ),
        ),
      ]),
    );
  }
}

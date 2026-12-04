/// PD-022 C (owner 2026-12-05): what a scanned voucher QR holds. The Admin screen shows the plain code; older QRs held a link ending in
/// `/v/CODE`, and a `HATLY:CODE` form is accepted too. Returns the code in capitals, or null when the scan is not a Hatly voucher code.
String? voucherCodeFromScan(String? raw) {
  var s = (raw ?? '').trim();
  if (s.isEmpty) return null;
  if (s.toUpperCase().startsWith('HATLY:')) s = s.substring(6).trim();
  final uri = Uri.tryParse(s);
  if (uri != null && uri.hasScheme && uri.pathSegments.isNotEmpty) {
    final i = uri.pathSegments.lastIndexOf('v');
    if (i < 0 || i + 1 >= uri.pathSegments.length) return null;
    s = uri.pathSegments[i + 1];
  }
  s = s.toUpperCase();
  return RegExp(r'^[A-Z0-9_-]{3,40}$').hasMatch(s) ? s : null;
}

import 'dart:async';

import 'package:flutter/widgets.dart';

/// Revalidates an authenticated mobile session while the app is in use.
/// The backend remains the security boundary: every protected API call is
/// checked independently, even between checks. No background push required.
class SessionMonitor extends StatefulWidget {
  const SessionMonitor({
    super.key,
    required this.authenticated,
    required this.check,
    required this.child,
  });

  final bool authenticated;
  final Future<void> Function() check;
  final Widget child;

  @override
  State<SessionMonitor> createState() => _SessionMonitorState();
}

class _SessionMonitorState extends State<SessionMonitor>
    with WidgetsBindingObserver {
  Timer? _timer;
  bool _checking = false;
  bool _foreground = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    _foreground = lifecycle == null || lifecycle == AppLifecycleState.resumed;
    _update();
  }

  @override
  void didUpdateWidget(covariant SessionMonitor oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.authenticated != widget.authenticated) _update();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    _update();
  }

  void _update() {
    _timer?.cancel();
    _timer = null;
    if (!widget.authenticated || !_foreground) return;
    // Defer until after the current build. Check immediately on sign-in/resume.
    WidgetsBinding.instance.addPostFrameCallback((_) => _check());
    // Once a minute is enough: the server also refuses a blocked account on its very next request (owner pays for every call).
    _timer = Timer.periodic(const Duration(seconds: 60), (_) => _check());
  }

  Future<void> _check() async {
    if (!mounted || !widget.authenticated || !_foreground || _checking) return;
    _checking = true;
    try {
      await widget.check();
    } catch (_) {
      // The API client's centralized auth interceptor handles actual session
      // rejection. A failed network connection alone is not a block.
    } finally {
      _checking = false;
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;
}

import 'package:dio/dio.dart';

import 'device_id.dart';
import '../update/app_identity.dart';
import 'api_exception.dart';
import '../storage/token_storage.dart';

/// Central HTTP client for the customer app.
///
/// Responsibilities:
///  - attaches the access token to every request
///  - on a 401, refreshes the session ONCE and retries the original
///    request — callers never see token logic
///  - de-duplicates concurrent refreshes: if five requests all get a
///    401 at once, only one `/auth/refresh` call is made and the
///    other four wait on it, rather than each firing its own refresh.
///    This matters specifically because the backend rotates refresh
///    tokens (single-use) — firing several refresh calls concurrently
///    with the same stored refresh token would have the second one
///    fail outright, since the first already consumed it.
///  - never retries more than once per request (guards against an
///    infinite refresh loop if the backend keeps returning 401 even
///    after a "successful" refresh).
///  - calls [onSessionExpired] exactly when the app should treat the
///    user as logged out (the server REFUSED the refresh token — never
///    for a network problem or a server error, PD-032) — wired to the
///    session controller so routing reacts without every call site
///    needing to know about auth.
/// The result of one session renewal (PD-032).
enum RefreshOutcome {
  /// New tokens were saved.
  refreshed,

  /// The server refused the refresh token: the session is really over.
  expired,

  /// The server could not be reached or failed: the session is kept.
  unavailable,
}

class ApiClient {
  ApiClient(
      {required this.baseUrl,
      required this.tokenStorage,
      this.onSessionExpired,
      this.onPasswordChangeRequired,
      this.onAppBlocked}) {
    _dio = Dio(BaseOptions(
        baseUrl: baseUrl,
        connectTimeout: const Duration(seconds: 10),
        // Dio's receive timeout is IDLE time between pieces of the response, not the total duration. Without one, a connection that
        // opens and then stalls (a slow or filtered route from abroad, a half-dead mobile link) leaves a screen on its loading
        // spinner forever with no error and no retry; with it the failure surfaces as the normal NETWORK_ERROR + "Retry".
        receiveTimeout: const Duration(seconds: 30)));

    _dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) async {
          final token = await tokenStorage.accessToken;
          if (token != null) {
            options.headers['Authorization'] = 'Bearer $token';
          }
          final device = await DeviceId.value();
          if (device != null) options.headers['x-hatly-device'] = device;
          // Owner 2026-12-11: which app channel and build is calling (core/update/app_identity.dart).
          final app = await AppIdentity.header();
          if (app != null) options.headers['x-hatly-app'] = app;
          handler.next(options);
        },
        onError: (error, handler) async {
          final alreadyRetried =
              error.requestOptions.extra['retriedAfterRefresh'] == true;
          final path = error.requestOptions.path;
          final isAuthEndpoint = path.startsWith('/auth/') &&
              path != '/auth/customer/me' &&
              path != '/auth/customer/logout-all' &&
              path != '/auth/session';

          // Signed in with a temporary password set by Hatly (owner decision 2026-11-23): the server refuses everything except
          // the password change until the customer chooses a new one — send them to that screen.
          final body = error.response?.data;
          // Owner 2026-12-11: this app channel is under maintenance / must update / moved / switched off — show the full screen.
          // Never a sign-out: the session and the account stay as they are.
          final httpStatus = error.response?.statusCode;
          if ((httpStatus == 426 || httpStatus == 503) &&
              body is Map &&
              body['error'] is Map &&
              '${((body['error'] as Map)['details'] as Map?)?['code']}'
                  .startsWith('APP_')) {
            onAppBlocked?.call();
            return handler.next(error);
          }
          // Blocking is authoritative even for a still-unexpired access token.
          if (error.response?.statusCode == 401 &&
              body is Map &&
              body['error'] is Map &&
              ((body['error'] as Map)['details'] as Map?)?['code'] ==
                  'ACCOUNT_INACTIVE') {
            await _notifySessionExpiredOnce();
            return handler.next(error);
          }
          if (error.response?.statusCode == 403 &&
              body is Map &&
              body['error'] is Map &&
              ((body['error'] as Map)['details'] as Map?)?['code'] ==
                  'PASSWORD_CHANGE_REQUIRED') {
            onPasswordChangeRequired?.call();
          }

          if (error.response?.statusCode == 401 &&
              !alreadyRetried &&
              !isAuthEndpoint) {
            final outcome = await _refreshOnce();
            if (outcome == RefreshOutcome.refreshed) {
              try {
                final retryOptions = error.requestOptions
                  ..extra['retriedAfterRefresh'] = true;
                final retryResponse = await _dio.fetch(retryOptions);
                return handler.resolve(retryResponse);
              } on DioException catch (retryError) {
                // PD-032: only a 401 to a brand-new token means the session is over. Anything else (no signal, a time-out, a server
                // error, an ordinary business refusal) is that request's own failure: the customer stays signed in.
                if (retryError.response?.statusCode != 401) {
                  return handler.next(retryError);
                }
              }
            } else if (outcome == RefreshOutcome.unavailable) {
              // PD-032: the renewal could not reach the server (weak signal, time-out, server restarting during an update). The
              // session is NOT over — keep it, and surface the connection problem so the screen offers "Retry".
              return handler.next(_lastRefreshError ?? error);
            }
            await _notifySessionExpiredOnce();
          }

          handler.next(error);
        },
      ),
    );
  }

  final String baseUrl;
  final TokenStorage tokenStorage;
  final void Function()? onSessionExpired;

  /// Called when the server answers PASSWORD_CHANGE_REQUIRED (temporary password still in force).
  final void Function()? onPasswordChangeRequired;

  /// Called when the server refuses this app channel (APP_MAINTENANCE / APP_UPDATE_REQUIRED / APP_MIGRATION_REQUIRED / APP_REVOKED).
  final void Function()? onAppBlocked;
  late final Dio _dio;

  Dio get dio => _dio;

  // Ensures at most one /auth/refresh call is in flight at a time;
  // concurrent callers await the same Future instead of each starting
  // their own refresh.
  Future<RefreshOutcome>? _inFlightRefresh;

  /// The transport error of the last renewal that could not reach the server (shown to the caller instead of a "signed out").
  DioException? _lastRefreshError;

  Future<RefreshOutcome> _refreshOnce() {
    return _inFlightRefresh ??= _performRefresh().whenComplete(() {
      _inFlightRefresh = null;
    });
  }

  // Reliability & Adversarial Testing milestone fix (client-level): several requests can hit a 401
  // at once, and every one of them independently reaches this point when the shared refresh above
  // ultimately failed (or a fresh-token retry still failed) — WITHOUT this de-dup, each one would
  // separately call `tokenStorage.clear()`/`onSessionExpired()`, i.e. the same "you've been logged
  // out" side effect firing once per concurrent request instead of once per actual session-expiry
  // event (reproduced deterministically: 5 concurrent 401s → 5 clear()/onSessionExpired() calls).
  // Same in-flight-Future de-dup pattern as `_refreshOnce` above, and for the same reason: it merges
  // only genuinely CONCURRENT callers — once this completes and the field resets, a later, truly
  // separate session-expiry event (e.g. after a fresh login) still notifies normally.
  Future<void>? _inFlightSessionExpiry;

  Future<void> _notifySessionExpiredOnce() {
    return _inFlightSessionExpiry ??= (() async {
      await tokenStorage.clear();
      onSessionExpired?.call();
    })()
        .whenComplete(() => _inFlightSessionExpiry = null);
  }

  Future<RefreshOutcome> _performRefresh() async {
    final refreshToken = await tokenStorage.refreshToken;
    if (refreshToken == null) return RefreshOutcome.expired;

    try {
      final response = await _dio
          .post('/auth/refresh', data: {'refreshToken': refreshToken});
      final data = response.data['data'];
      await tokenStorage.saveTokens(
        accessToken: data['accessToken'],
        refreshToken: data['refreshToken'],
      );
      return RefreshOutcome.refreshed;
    } on DioException catch (e) {
      final status = e.response?.statusCode;
      // PD-032 (owner 2026-12-10): only the server's own refusal of the refresh token ends the session. No answer at all, a
      // time-out, "too many requests" or a server error (e.g. a restart during an update) keeps the customer signed in.
      if (status == 400 || status == 401 || status == 403) {
        return RefreshOutcome.expired;
      }
      _lastRefreshError = e;
      return RefreshOutcome.unavailable;
    } catch (_) {
      return RefreshOutcome.unavailable;
    }
  }

  /// Wraps a raw Dio call and converts any failure into [ApiException],
  /// so repositories never need to know about Dio/DioException directly.
  Future<T> request<T>(
    Future<Response> Function(Dio dio) call,
    T Function(dynamic data) parse,
  ) async {
    try {
      final response = await call(_dio);
      return parse(response.data);
    } on DioException catch (e) {
      throw ApiException.fromDioError(e);
    }
  }
}

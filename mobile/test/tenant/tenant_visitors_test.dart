import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:hodi/core/api/api_client.dart';
import 'package:hodi/core/auth/session.dart';
import 'package:hodi/core/auth/session_controller.dart';
import 'package:hodi/core/dates.dart';
import 'package:hodi/core/navigation.dart';
import 'package:hodi/core/notifications/push_service.dart';
import 'package:hodi/core/providers.dart';
import 'package:hodi/core/theme.dart';
import 'package:hodi/features/tenant/home_scope.dart';
import 'package:hodi/features/tenant/tenant_api.dart';
import 'package:hodi/features/tenant/tenant_more_screen.dart';
import 'package:hodi/features/tenant/tenant_routes.dart';
import 'package:hodi/features/tenant/tenant_visitors_screen.dart';
import 'package:intl/intl.dart';

import '../helpers/app_harness.dart';
import '../helpers/fake_http.dart';

/// Valid 1x1 transparent PNG bytes so `Image.memory` decodes cleanly in widget tests.
final _png1x1 = Uint8List.fromList(const [
  0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, //
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, //
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, //
  0x0A, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0x00, 0x01, 0x00, 0x00, //
  0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00, 0x00, 0x00, 0x00, 0x49, //
  0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
]);

class _VisitorsAdapter implements HttpClientAdapter {
  _VisitorsAdapter(this.respond);

  final (int, Object?) Function(Call call) respond;
  final calls = <Call>[];

  /// When set, a matching request waits for this before it answers.
  Future<void>? Function(Call call)? hold;

  @override
  Future<ResponseBody> fetch(
    RequestOptions o,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    final call = Call(o.method, o.path, o.queryParameters, o.headers, o.data);
    calls.add(call);
    final wait = hold?.call(call);
    if (wait != null) await wait;
    final (status, body) = respond(call);
    if (body is Uint8List) {
      return ResponseBody.fromBytes(
        body,
        status,
        headers: {
          Headers.contentTypeHeader: ['image/png'],
        },
      );
    }
    return ResponseBody.fromString(
      jsonEncode(body),
      status,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

ApiClient _client(_VisitorsAdapter adapter) {
  final dio = Dio(BaseOptions(baseUrl: 'http://api.test/api/v1'))
    ..httpClientAdapter = adapter;
  return ApiClient(baseUrl: 'http://api.test/api/v1', dio: dio);
}

Map<String, Object?> _tenantSession(List<Map<String, Object?>> tenantOf) {
  final raw = sessionJson(staff: false, tenant: false);
  raw['tenantOf'] = tenantOf;
  return raw;
}

Map<String, Object?> _account(
  String tenantId,
  String orgName,
  List<Map<String, Object?>> units,
) => {
  'tenantId': tenantId,
  'name': 'Tom Tenant',
  'organization': {'id': 'org-$tenantId', 'name': orgName},
  'units': units,
};

Map<String, Object?> _unit(
  String tenancyId,
  String unitId,
  String number,
  String propertyName, {
  bool enabled = true,
}) => {
  'tenancyId': tenancyId,
  'unitId': unitId,
  'propertyId': 'prop-$unitId',
  'kind': 'RENTAL',
  'unitNumber': number,
  'propertyName': propertyName,
  'visitorPassesEnabled': enabled,
};

Map<String, Object?> _passJson({
  String id = 'p1',
  String visitorName = 'Jane Wanjiku',
  String visitorPhone = '+254712345678',
  String state = 'VALID',
  String code = '123456',
  bool canResend = true,
  bool canCancel = true,
  bool? smsSent,
}) => {
  'id': id,
  'kind': 'ONE_OFF',
  'repeat': null,
  'property': {'id': 'prop-1', 'name': 'Acacia Heights'},
  'unit': {'id': 'u1', 'number': 'A1'},
  'visitorName': visitorName,
  'visitorPhone': visitorPhone,
  'validFrom': '2026-12-15',
  'validTo': '2026-12-15',
  'maxEntries': 2,
  'entriesUsed': 0,
  'entriesUsedToday': null,
  'entriesLeft': 2,
  'resendCount': 0,
  'status': state == 'CANCELLED' ? 'CANCELLED' : 'ACTIVE',
  'state': state,
  'code': code,
  'passUrl': 'https://kodihq.co.ke/p/tok',
  'canCancel': canCancel,
  'canResend': canResend,
  'cancelledAt': null,
  'createdAt': '2026-12-15T07:00:00.000Z',
  'smsSent': ?smsSent,
};

Map<String, Object?> _walkInJson({
  String id = 'w1',
  String visitorName = 'Peter Courier',
  String status = 'PENDING',
  bool closed = false,
  bool canAnswer = true,
  bool hasPhoto = false,
  String statusLabel = 'Pending',
  String? askedAt,
}) => {
  'id': id,
  'property': {'id': 'prop-1', 'name': 'Acacia Heights'},
  'unit': {'id': 'u1', 'number': 'A1'},
  'visitorName': visitorName,
  'visitorPhone': null,
  'plate': 'KDA 123A',
  'reason': 'Delivery',
  'status': status,
  'closed': closed,
  'canAnswer': canAnswer,
  'hasPhoto': hasPhoto,
  'statusLabel': statusLabel,
  'decidedAt': null,
  'askedAt': askedAt ?? DateTime.now().toUtc().toIso8601String(),
  'createdAt': askedAt ?? DateTime.now().toUtc().toIso8601String(),
};

Future<void> _pumpVisitors(
  WidgetTester tester, {
  required _VisitorsAdapter adapter,
  required Map<String, Object?> session,
  HomeScope scope = const AllHomes(),
}) async {
  await tester.pumpWidget(
    ProviderScope(
      key: UniqueKey(),
      overrides: [
        apiClientProvider.overrideWithValue(_client(adapter)),
        sessionProvider.overrideWith(
          () => FixedSession(Session.fromJson(session)),
        ),
        homeScopeProvider.overrideWithValue(scope),
      ],
      child: MaterialApp(
        theme: hodiTheme(Brightness.light),
        home: const TenantVisitorsScreen(),
      ),
    ),
  );
  await settle(tester, andSettle: false);
  await tester.pump(const Duration(milliseconds: 300));
}

void main() {
  testWidgets(
    '6. More tab shows Visitors only when a unit has passes enabled and opens the screen',
    (tester) async {
      final adapter = _VisitorsAdapter((call) {
        if (call.path.endsWith('/visitor-passes') ||
            call.path.endsWith('/walk-ins')) {
          return (
            200,
            {
              'data': <Object?>[],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        return (200, {'data': <String, Object?>{}});
      });

      // Disabled -> no Visitors item.
      final disabledSession = _tenantSession([
        _account('t1', 'Acacia Ltd', [
          _unit('tc1', 'u1', 'A1', 'Acacia', enabled: false),
        ]),
      ]);
      await tester.pumpWidget(
        ProviderScope(
          key: UniqueKey(),
          overrides: [
            apiClientProvider.overrideWithValue(_client(adapter)),
            sessionProvider.overrideWith(
              () => FixedSession(Session.fromJson(disabledSession)),
            ),
          ],
          child: MaterialApp(
            theme: hodiTheme(Brightness.light),
            home: const Scaffold(body: TenantMoreScreen()),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Visitors'), findsNothing);

      // Enabled -> Visitors item opens /tenant/visitors.
      final enabledSession = _tenantSession([
        _account('t1', 'Acacia Ltd', [
          _unit('tc1', 'u1', 'A1', 'Acacia', enabled: true),
        ]),
      ]);
      final router = GoRouter(
        initialLocation: '/tenant/more',
        routes: [
          GoRoute(
            path: '/tenant/more',
            builder: (_, _) => const Scaffold(body: TenantMoreScreen()),
          ),
          GoRoute(
            path: '/tenant/visitors',
            builder: (_, _) => const TenantVisitorsScreen(),
          ),
        ],
      );
      addTearDown(router.dispose);

      await tester.pumpWidget(
        ProviderScope(
          key: UniqueKey(),
          overrides: [
            apiClientProvider.overrideWithValue(_client(adapter)),
            sessionProvider.overrideWith(
              () => FixedSession(Session.fromJson(enabledSession)),
            ),
            homeScopeProvider.overrideWithValue(const AllHomes()),
          ],
          child: MaterialApp.router(
            theme: hodiTheme(Brightness.light),
            routerConfig: router,
          ),
        ),
      );
      await settle(tester, andSettle: false);
      expect(find.text('Visitors'), findsOneWidget);

      await tester.tap(find.text('Visitors'));
      await settle(tester, andSettle: false);
      await tester.pump(const Duration(milliseconds: 400));
      await settle(tester, andSettle: false);
      expect(find.text('No visitor passes yet'), findsOneWidget);
    },
  );

  testWidgets(
    '7. Empty states: disabled makes no requests; enabled with no passes shows empty state',
    (tester) async {
      final adapter = _VisitorsAdapter((call) {
        return (
          200,
          {
            'data': <Object?>[],
            'meta': {'page': 1, 'pages': 1},
          },
        );
      });

      await _pumpVisitors(
        tester,
        adapter: adapter,
        session: _tenantSession([
          _account('t1', 'Acacia Ltd', [
            _unit('tc1', 'u1', 'A1', 'Acacia', enabled: false),
          ]),
        ]),
      );
      expect(find.text('Visitor passes are not enabled'), findsOneWidget);
      expect(adapter.calls, isEmpty);

      await _pumpVisitors(
        tester,
        adapter: adapter,
        session: _tenantSession([
          _account('t1', 'Acacia Ltd', [
            _unit('tc1', 'u1', 'A1', 'Acacia', enabled: true),
          ]),
        ]),
      );
      expect(find.text('No visitor passes yet'), findsOneWidget);
    },
  );

  testWidgets(
    '8. Passes list: card copy, Resend SMS (true & false), Cancel dialog, and hidden actions',
    (tester) async {
      var resendResult = true;
      var cancelled = false;
      final adapter = _VisitorsAdapter((call) {
        if (call.method == 'GET' && call.path.endsWith('/walk-ins')) {
          return (
            200,
            {
              'data': <Object?>[],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        if (call.method == 'GET' && call.path.endsWith('/visitor-passes')) {
          return (
            200,
            {
              'data': [
                _passJson(
                  id: 'p1',
                  visitorName: 'Jane Wanjiku',
                  code: '123456',
                  state: cancelled ? 'CANCELLED' : 'VALID',
                  canResend: !cancelled,
                  canCancel: !cancelled,
                ),
                _passJson(
                  id: 'p2',
                  visitorName: 'Old Visitor',
                  code: '999999',
                  state: 'EXPIRED',
                  canResend: false,
                  canCancel: false,
                ),
              ],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        if (call.method == 'POST' && call.path.endsWith('/p1/resend')) {
          return (200, {'data': _passJson(id: 'p1', smsSent: resendResult)});
        }
        if (call.method == 'POST' && call.path.endsWith('/p1/cancel')) {
          cancelled = true;
          return (
            200,
            {
              'data': _passJson(
                id: 'p1',
                state: 'CANCELLED',
                canCancel: false,
                canResend: false,
              ),
            },
          );
        }
        return (404, errorBody('NOT_FOUND', 'Not found'));
      });

      await _pumpVisitors(
        tester,
        adapter: adapter,
        session: _tenantSession([
          _account('t1', 'Acacia Ltd', [_unit('tc1', 'u1', 'A1', 'Acacia')]),
        ]),
      );

      expect(find.text('Jane Wanjiku'), findsOneWidget);
      expect(find.text('Valid'), findsOneWidget);
      // One account in view: no organisation heading.
      expect(find.text('Acacia Ltd'), findsNothing);
      // The page sizes the brief sets.
      expect(
        adapter.calls
            .firstWhere((c) => c.path.endsWith('/visitor-passes'))
            .query['pageSize'],
        50,
      );
      expect(
        adapter.calls
            .firstWhere((c) => c.path.endsWith('/walk-ins'))
            .query['pageSize'],
        20,
      );
      expect(
        find.textContaining('15 Dec 2026 · Entries 0 / 2 · Code 123456'),
        findsOneWidget,
      );
      // Only p1 has Resend SMS / Cancel (p2 has canResend=false, canCancel=false).
      expect(find.text('Resend SMS'), findsOneWidget);
      expect(find.text('Cancel'), findsOneWidget);

      // Resend SMS -> smsSent: true.
      await tapAndWait(
        tester,
        find.text('Resend SMS'),
        () =>
            adapter.calls.where((c) => c.path.endsWith('/p1/resend')).length ==
            1,
      );
      expect(find.text('SMS resent to your visitor.'), findsOneWidget);

      // Resend SMS -> smsSent: false.
      resendResult = false;
      await tapAndWait(
        tester,
        find.text('Resend SMS'),
        () =>
            adapter.calls.where((c) => c.path.endsWith('/p1/resend')).length ==
            2,
      );
      expect(
        find.text('Could not send SMS; copy the code instead.'),
        findsOneWidget,
      );

      // Cancel -> Keep sends nothing.
      await tester.tap(find.text('Cancel'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      expect(find.text('Cancel this pass?'), findsOneWidget);
      expect(
        find.text("Jane Wanjiku won't be able to use code 123456."),
        findsOneWidget,
      );
      await tester.tap(find.text('Keep'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(
        adapter.calls.where((c) => c.path.endsWith('/p1/cancel')),
        isEmpty,
      );

      // Cancel -> Cancel pass posts once and reloads passes.
      await tester.tap(find.text('Cancel'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 100));
      await tester.tap(find.text('Cancel pass'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      await settle(tester, andSettle: false);
      expect(
        adapter.calls.where((c) => c.path.endsWith('/p1/cancel')),
        hasLength(1),
      );
      expect(find.text('Resend SMS'), findsNothing);
      expect(find.text('Cancel'), findsNothing);
    },
  );

  testWidgets(
    '9 & 10. At the gate now: photo fetched once across 10s reload, approve/reject/closed/error, and timer stops on close',
    (tester) async {
      var rejectShouldFail = false;
      final yesterday = DateTime.now()
          .toUtc()
          .subtract(const Duration(days: 2))
          .toIso8601String();
      final adapter = _VisitorsAdapter((call) {
        if (call.method == 'GET' && call.path.endsWith('/visitor-passes')) {
          return (
            200,
            {
              'data': <Object?>[],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        if (call.method == 'GET' && call.path.endsWith('/walk-ins')) {
          return (
            200,
            {
              'data': [
                _walkInJson(
                  id: 'w-open',
                  visitorName: 'Peter Courier',
                  hasPhoto: true,
                ),
                _walkInJson(
                  id: 'w-closed',
                  visitorName: 'Closed Guest',
                  status: 'PENDING',
                  closed: true,
                  canAnswer: false,
                  hasPhoto: true,
                ),
                _walkInJson(
                  id: 'w-old',
                  visitorName: 'Old Decided',
                  status: 'APPROVED',
                  closed: true,
                  canAnswer: false,
                  statusLabel: 'Approved by Tom',
                  askedAt: yesterday,
                ),
              ],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        if (call.method == 'GET' &&
            call.path.endsWith('/walk-ins/w-open/photo')) {
          return (200, _png1x1);
        }
        if (call.method == 'POST' && call.path.endsWith('/w-open/approve')) {
          return (200, {'data': <String, Object?>{}});
        }
        if (call.method == 'POST' && call.path.endsWith('/w-open/reject')) {
          if (rejectShouldFail) {
            return (
              409,
              errorBody('ALREADY_DECIDED', 'Someone else already answered.'),
            );
          }
          return (200, {'data': <String, Object?>{}});
        }
        return (404, errorBody('NOT_FOUND', 'Not found'));
      });

      await _pumpVisitors(
        tester,
        adapter: adapter,
        session: _tenantSession([
          _account('t1', 'Acacia Ltd', [_unit('tc1', 'u1', 'A1', 'Acacia')]),
        ]),
      );

      expect(find.text('At the gate now'), findsOneWidget);
      expect(find.text('Peter Courier'), findsOneWidget);
      expect(
        find.text('This visitor is waiting at the gate. Let them in?'),
        findsOneWidget,
      );
      expect(find.text('Closed Guest'), findsOneWidget);
      expect(find.text('This request has closed.'), findsOneWidget);
      // Yesterday's decided walk-in is hidden.
      expect(find.text('Old Decided'), findsNothing);
      // Photo fetched once for w-open, never for w-closed.
      expect(
        adapter.calls.where((c) => c.path.endsWith('/w-open/photo')),
        hasLength(1),
      );
      expect(
        adapter.calls.where((c) => c.path.endsWith('/w-closed/photo')),
        isEmpty,
      );

      // 10-second reload fetches walk-ins again, but does NOT re-fetch w-open's photo.
      final walkInCallsBefore = adapter.calls
          .where((c) => c.path.endsWith('/walk-ins'))
          .length;
      await tester.pump(const Duration(seconds: 10));
      await settle(tester, andSettle: false);
      expect(
        adapter.calls.where((c) => c.path.endsWith('/walk-ins')).length,
        greaterThan(walkInCallsBefore),
      );
      expect(
        adapter.calls.where((c) => c.path.endsWith('/w-open/photo')),
        hasLength(1),
      );

      // Let in posts approve once.
      await tapAndWait(
        tester,
        find.text('Let in'),
        () =>
            adapter.calls
                .where((c) => c.path.endsWith('/w-open/approve'))
                .length ==
            1,
      );
      expect(
        find.text('Approved — the guard has been notified.'),
        findsOneWidget,
      );

      // Turn away posts reject.
      await tapAndWait(
        tester,
        find.text('Turn away'),
        () =>
            adapter.calls
                .where((c) => c.path.endsWith('/w-open/reject'))
                .length ==
            1,
      );
      expect(
        find.text('Turned away — the guard has been notified.'),
        findsOneWidget,
      );

      // Failed answer shows server message and reloads walk-ins.
      rejectShouldFail = true;
      final walkInsBeforeFail = adapter.calls
          .where((c) => c.path.endsWith('/walk-ins'))
          .length;
      await tapAndWait(
        tester,
        find.text('Turn away'),
        () =>
            adapter.calls.where((c) => c.path.endsWith('/walk-ins')).length >
            walkInsBeforeFail,
      );
      expect(find.text('Someone else already answered.'), findsOneWidget);
      // tapAndWait gives up quietly, so check the reload really happened.
      expect(
        adapter.calls.where((c) => c.path.endsWith('/walk-ins')).length,
        greaterThan(walkInsBeforeFail),
      );

      // After the screen closes, 10-second timer stops and no more walk-in requests are sent.
      await tester.pumpWidget(const MaterialApp(home: SizedBox.shrink()));
      await tester.pump();
      final afterClose = adapter.calls
          .where((c) => c.path.endsWith('/walk-ins'))
          .length;
      await tester.pump(const Duration(seconds: 15));
      expect(
        adapter.calls.where((c) => c.path.endsWith('/walk-ins')).length,
        afterClose,
      );
    },
  );

  testWidgets(
    '11. Creating a pass: 1 unit, 2 units, 2 accounts Home picker, repeating 24:00, 409 error, and success',
    (tester) async {
      var failWith409 = false;
      final createdBodies = <Map<String, dynamic>>[];
      final adapter = _VisitorsAdapter((call) {
        if (call.method == 'GET' && call.path.endsWith('/walk-ins')) {
          return (
            200,
            {
              'data': <Object?>[],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        if (call.method == 'GET' && call.path.endsWith('/visitor-passes')) {
          return (
            200,
            {
              'data': <Object?>[],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        if (call.method == 'POST' && call.path.endsWith('/visitor-passes')) {
          if (failWith409) {
            return (
              409,
              errorBody(
                'ARREARS_PAUSED',
                'Visitor passes paused due to rent arrears.',
              ),
            );
          }
          createdBodies.add(Map<String, dynamic>.from(call.body as Map));
          return (
            201,
            {
              'data': _passJson(
                code: '555666',
                visitorName: 'Grace M.',
                smsSent: true,
              ),
            },
          );
        }
        return (404, errorBody('NOT_FOUND', 'Not found'));
      });

      // Case A: 2 accounts (account 1 has 2 eligible units, account 2 has 1 eligible unit).
      await _pumpVisitors(
        tester,
        adapter: adapter,
        session: _tenantSession([
          _account('t1', 'Acacia Estates', [
            _unit('tc1', 'u1', 'A1', 'Acacia'),
            _unit('tc2', 'u2', 'A2', 'Acacia'),
          ]),
          _account('t2', 'Savannah Homes', [
            _unit('tc3', 'u3', 'B1', 'Savannah'),
          ]),
        ]),
      );

      await tester.tap(find.text('Invite visitor'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 250));
      expect(find.text('Invite a visitor'), findsOneWidget);

      // Submitting without choosing Home shows the exact error and sends nothing.
      await tester.ensureVisible(find.text('Create & send SMS'));
      await tester.tap(find.text('Create & send SMS'));
      await tester.pump();
      expect(
        find.text('Choose which home this visitor is for.'),
        findsOneWidget,
      );
      expect(createdBodies, isEmpty);

      // Pick Acacia Estates (which has 2 units -> Unit picker appears and is required).
      await tester.ensureVisible(find.byKey(const Key('invite-home-field')));
      await tester.tap(find.byKey(const Key('invite-home-field')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      await tester.tap(find.text('Acacia Estates').last);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));

      expect(find.byKey(const Key('invite-unit-field')), findsOneWidget);
      await tester.ensureVisible(find.text('Create & send SMS'));
      await tester.tap(find.text('Create & send SMS'));
      await tester.pump();
      expect(
        find.text('Select which unit this visitor is visiting.'),
        findsOneWidget,
      );
      expect(createdBodies, isEmpty);

      // Switch to Savannah Homes (1 eligible unit -> no unit picker, unitId u3 sent automatically).
      await tester.ensureVisible(find.byKey(const Key('invite-home-field')));
      await tester.tap(find.byKey(const Key('invite-home-field')));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      await tester.tap(find.text('Savannah Homes').last);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));
      expect(find.byKey(const Key('invite-unit-field')), findsNothing);

      // Fill visitor name & phone, enable repeating with Midnight (24:00).
      await tester.enterText(
        find.byKey(const Key('invite-name-field')),
        '  Grace M. ',
      );
      await tester.enterText(
        find.byKey(const Key('invite-phone-field')),
        '712345678',
      );
      await tester.ensureVisible(find.text('Repeats on certain days'));
      await tester.tap(find.text('Repeats on certain days'));
      await tester.pump();
      await tester.ensureVisible(find.text('Midnight (24:00)'));
      await tester.tap(find.text('Midnight (24:00)'));
      await tester.pump();

      // Server 409 keeps sheet open and shows message.
      failWith409 = true;
      await tapAndWait(
        tester,
        find.text('Create & send SMS'),
        () =>
            adapter.calls
                .where(
                  (c) =>
                      c.method == 'POST' && c.path.endsWith('/visitor-passes'),
                )
                .length ==
            1,
      );
      expect(
        find.text('Visitor passes paused due to rent arrears.'),
        findsOneWidget,
      );
      expect(find.text('Invite a visitor'), findsOneWidget);

      // Success closes sheet, sends unitId + repeat.to == '24:00', reloads passes, shows snackbar.
      failWith409 = false;
      final passGetsBefore = adapter.calls
          .where(
            (c) => c.method == 'GET' && c.path.contains('/t2/visitor-passes'),
          )
          .length;
      await tapAndWait(
        tester,
        find.text('Create & send SMS'),
        () =>
            createdBodies.length == 1 &&
            adapter.calls
                    .where(
                      (c) =>
                          c.method == 'GET' &&
                          c.path.contains('/t2/visitor-passes'),
                    )
                    .length >
                passGetsBefore,
      );
      await settle(tester, andSettle: false);
      await tester.pump(const Duration(milliseconds: 400));

      expect(find.text('Invite a visitor'), findsNothing);
      expect(
        find.text('Pass created (code 555666) and texted to Grace M..'),
        findsOneWidget,
      );
      expect(
        adapter.calls
            .where(
              (c) => c.method == 'GET' && c.path.contains('/t2/visitor-passes'),
            )
            .length,
        greaterThan(passGetsBefore),
      );
      expect(createdBodies.single['visitorName'], 'Grace M.');
      expect(createdBodies.single['unitId'], 'u3');
      expect(createdBodies.single['repeat'], {
        'days': [1, 2, 3, 4, 5],
        'from': '07:00',
        'to': '24:00',
      });
    },
  );

  testWidgets(
    '12. Several accounts: AllHomes shows both org headings; OneHome shows only its account',
    (tester) async {
      final adapter = _VisitorsAdapter((call) {
        if (call.path.endsWith('/walk-ins')) {
          return (
            200,
            {
              'data': <Object?>[],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        if (call.path.contains('/t1/visitor-passes')) {
          return (
            200,
            {
              'data': [_passJson(id: 'p1', visitorName: 'Acacia Guest')],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        if (call.path.contains('/t2/visitor-passes')) {
          return (
            200,
            {
              'data': [_passJson(id: 'p2', visitorName: 'Savannah Guest')],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        return (
          200,
          {
            'data': <Object?>[],
            'meta': {'page': 1, 'pages': 1},
          },
        );
      });
      final session = _tenantSession([
        _account('t1', 'Acacia Estates', [_unit('tc1', 'u1', 'A1', 'Acacia')]),
        _account('t2', 'Savannah Homes', [
          _unit('tc2', 'u2', 'B1', 'Savannah'),
        ]),
      ]);

      await _pumpVisitors(
        tester,
        adapter: adapter,
        session: session,
        scope: const AllHomes(),
      );
      expect(find.text('Acacia Estates'), findsOneWidget);
      expect(find.text('Savannah Homes'), findsOneWidget);
      expect(find.text('Acacia Guest'), findsOneWidget);
      expect(find.text('Savannah Guest'), findsOneWidget);

      await _pumpVisitors(
        tester,
        adapter: adapter,
        session: session,
        scope: const OneHome('t2', 'tc2'),
      );
      expect(find.text('Acacia Estates'), findsNothing);
      expect(find.text('Savannah Guest'), findsOneWidget);
      expect(find.text('Acacia Guest'), findsNothing);
    },
  );

  testWidgets(
    '13. Push link /tenant/visitors lands on the Visitors screen, not tenant home',
    (tester) async {
      final resolved = mobileRouteForActionUrl('/tenant/visitors');
      expect(resolved, (route: '/tenant/visitors', mode: AppMode.tenant));

      final adapter = _VisitorsAdapter((call) {
        if (call.path.endsWith('/visitor-passes') ||
            call.path.endsWith('/walk-ins')) {
          return (
            200,
            {
              'data': <Object?>[],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        return (200, {'data': <String, Object?>{}});
      });
      final session = _tenantSession([
        _account('t1', 'Acacia Estates', [_unit('tc1', 'u1', 'A1', 'Acacia')]),
      ]);

      final router = GoRouter(
        navigatorKey: rootNavigatorKey,
        initialLocation: resolved!.route,
        routes: tenantRoutes(),
      );
      addTearDown(router.dispose);

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            apiClientProvider.overrideWithValue(_client(adapter)),
            sessionProvider.overrideWith(
              () => FixedSession(Session.fromJson(session)),
            ),
            homeScopeProvider.overrideWithValue(const AllHomes()),
          ],
          child: MaterialApp.router(
            theme: hodiTheme(Brightness.light),
            routerConfig: router,
          ),
        ),
      );
      await settle(tester, andSettle: false);
      await tester.pump(const Duration(milliseconds: 300));

      expect(find.byType(TenantVisitorsScreen), findsOneWidget);
      expect(find.text('Visitors'), findsOneWidget);
      expect(find.text('No visitor passes yet'), findsOneWidget);
    },
  );

  testWidgets(
    'Answer buttons are disabled while an answer is being sent, so it is sent once',
    (tester) async {
      final release = Completer<void>();
      final adapter = _VisitorsAdapter((call) {
        if (call.method == 'GET' && call.path.endsWith('/walk-ins')) {
          return (
            200,
            {
              'data': [_walkInJson(id: 'w-open')],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        if (call.method == 'POST' && call.path.endsWith('/w-open/approve')) {
          return (200, {'data': <String, Object?>{}});
        }
        return (
          200,
          {
            'data': <Object?>[],
            'meta': {'page': 1, 'pages': 1},
          },
        );
      });
      adapter.hold = (call) =>
          call.path.endsWith('/w-open/approve') ? release.future : null;

      await _pumpVisitors(
        tester,
        adapter: adapter,
        session: _tenantSession([
          _account('t1', 'Acacia Ltd', [_unit('tc1', 'u1', 'A1', 'Acacia')]),
        ]),
      );

      int approves() =>
          adapter.calls.where((c) => c.path.endsWith('/w-open/approve')).length;
      await tester.runAsync(() async {
        await tester.tap(find.text('Let in'));
        final end = DateTime.now().add(const Duration(seconds: 3));
        while (approves() == 0 && DateTime.now().isBefore(end)) {
          await Future<void>.delayed(const Duration(milliseconds: 20));
        }
      });
      await tester.pump();
      expect(approves(), 1);

      final letIn = tester.widget<FilledButton>(
        find.ancestor(
          of: find.text('Let in'),
          matching: find.byType(FilledButton),
        ),
      );
      final turnAway = tester.widget<OutlinedButton>(
        find.ancestor(
          of: find.text('Turn away'),
          matching: find.byType(OutlinedButton),
        ),
      );
      expect(letIn.onPressed, isNull);
      expect(turnAway.onPressed, isNull);

      await tester.tap(find.text('Let in'), warnIfMissed: false);
      await tester.pump();
      expect(approves(), 1);

      release.complete();
      await settle(tester, andSettle: false);
      expect(approves(), 1);
    },
  );

  testWidgets('Moving "Valid from" past "Valid to" moves "Valid to" with it', (
    tester,
  ) async {
    final createdBodies = <Map<String, dynamic>>[];
    final adapter = _VisitorsAdapter((call) {
      if (call.method == 'POST' && call.path.endsWith('/visitor-passes')) {
        createdBodies.add(Map<String, dynamic>.from(call.body as Map));
        return (201, {'data': _passJson(smsSent: true)});
      }
      return (
        200,
        {
          'data': <Object?>[],
          'meta': {'page': 1, 'pages': 1},
        },
      );
    });
    await _pumpVisitors(
      tester,
      adapter: adapter,
      session: _tenantSession([
        _account('t1', 'Acacia Ltd', [_unit('tc1', 'u1', 'A1', 'Acacia')]),
      ]),
    );

    await tester.tap(find.text('Invite visitor'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 250));

    final today = DateTime.parse(todayIso());
    final target = today.add(const Duration(days: 3));
    final targetIso = toDay(target);

    await tester.ensureVisible(find.textContaining('Valid from:'));
    await tester.tap(find.textContaining('Valid from:'));
    await tester.pumpAndSettle();
    await tester.tap(find.byIcon(Icons.edit_outlined));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byType(TextField).last,
      DateFormat('MM/dd/yyyy').format(target),
    );
    await tester.tap(find.text('OK'));
    await tester.pumpAndSettle();

    expect(find.text('Valid from: ${formatDay(targetIso)}'), findsOneWidget);
    expect(find.text('Valid to: ${formatDay(targetIso)}'), findsOneWidget);

    await tester.enterText(
      find.byKey(const Key('invite-name-field')),
      'Grace M.',
    );
    await tester.enterText(
      find.byKey(const Key('invite-phone-field')),
      '712345678',
    );
    await tapAndWait(
      tester,
      find.text('Create & send SMS'),
      () => createdBodies.length == 1,
    );
    expect(createdBodies.single['validFrom'], targetIso);
    expect(createdBodies.single['validTo'], targetIso);
    await settle(tester, andSettle: false);
    await tester.pump(const Duration(milliseconds: 400));
  });
}

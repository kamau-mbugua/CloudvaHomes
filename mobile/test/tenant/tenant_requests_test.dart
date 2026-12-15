import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hodi/core/api/api_client.dart';
import 'package:hodi/core/auth/session.dart';
import 'package:hodi/core/auth/session_controller.dart';
import 'package:hodi/core/providers.dart';
import 'package:hodi/core/theme.dart';
import 'package:hodi/features/tenant/home_scope.dart';
import 'package:hodi/features/tenant/tenant_api.dart';
import 'package:hodi/features/tenant/tenant_requests_screen.dart';

import '../helpers/fake_http.dart';

class _HoldableAdapter implements HttpClientAdapter {
  _HoldableAdapter(this.respond);

  final (int, Object?) Function(Call call) respond;
  final calls = <Call>[];
  final Map<String, Completer<void>> _holds = {};

  Completer<void> hold(String path) {
    final c = Completer<void>();
    _holds[path] = c;
    return c;
  }

  @override
  Future<ResponseBody> fetch(
    RequestOptions o,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    final call = Call(o.method, o.path, o.queryParameters, o.headers, o.data);
    calls.add(call);
    final gate = _holds.remove(o.path);
    if (gate != null) await gate.future;
    final (status, body) = respond(call);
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

ApiClient _client(_HoldableAdapter adapter) {
  final dio = Dio(BaseOptions(baseUrl: 'http://api.test/api/v1'))
    ..httpClientAdapter = adapter;
  return ApiClient(baseUrl: 'http://api.test/api/v1', dio: dio);
}

class _FixedSession extends SessionController {
  _FixedSession(this._session);
  final Session _session;

  @override
  Future<Session?> build() async => _session;
}

Session _tenantSession() {
  final raw = sessionJson(staff: false, tenant: true);
  raw['tenantOf'] = [
    {
      'tenantId': 't1',
      'name': 'Tom Tenant',
      'organization': {'id': 'o1', 'name': 'Acacia Estates'},
      'units': [
        {'tenancyId': 'tc1', 'unitNumber': 'A1', 'propertyName': 'Acacia'},
      ],
    },
  ];
  return Session.fromJson(raw);
}

Future<void> _flush(WidgetTester tester, {int rounds = 8}) async {
  for (var i = 0; i < rounds; i++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 20)),
    );
    await tester.pump(const Duration(milliseconds: 50));
  }
}

Future<void> _tapAndFlush(WidgetTester tester, Finder finder) async {
  await tester.ensureVisible(finder);
  await tester.pump();
  await tester.tap(finder);
  await _flush(tester);
}

Map<String, Object?> _reqJson({
  String id = 'r1',
  String number = 'MR-001',
  String title = 'Leaking pipe',
  String status = 'IN_PROGRESS',
  String stage = 'IN_PROGRESS',
  String? vendorName,
  String? targetAt,
  bool? late,
  Map<String, Object?>? rating,
  bool canRate = false,
}) => {
  'id': id,
  'number': number,
  'title': title,
  'description': 'Kitchen sink pipe dripping',
  'category': 'PLUMBING',
  'priority': 'HIGH',
  'status': status,
  'stage': stage,
  'vendorName': vendorName,
  'targetAt': targetAt,
  'late': late,
  'rating': rating,
  'canRate': canRate,
  'unit': {'id': 'u1', 'number': 'A1'},
  'property': {'id': 'p1', 'name': 'Acacia'},
  'createdAt': '2026-12-15T08:00:00.000Z',
};

Future<void> _pumpRequests(
  WidgetTester tester, {
  required _HoldableAdapter adapter,
}) async {
  tester.view.physicalSize = const Size(420, 900);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);

  await tester.pumpWidget(
    ProviderScope(
      key: UniqueKey(),
      overrides: [
        apiClientProvider.overrideWithValue(_client(adapter)),
        sessionProvider.overrideWith(() => _FixedSession(_tenantSession())),
        homeScopeProvider.overrideWithValue(const AllHomes()),
      ],
      child: MaterialApp(
        theme: hodiTheme(Brightness.light),
        home: const TenantRequestsScreen(),
      ),
    ),
  );
  await _flush(tester);
}

void main() {
  testWidgets(
    '6. Request card: stage chip, Late chip, progress line, repairer, and Nairobi target day',
    (tester) async {
      final rows = [
        _reqJson(
          id: 'r1',
          number: 'MR-001',
          title: 'Active repair',
          stage: 'IN_PROGRESS',
          vendorName: 'Kamau Plumbers',
          // 21:30 UTC on 18 Dec is 00:30 on 19 Dec in Nairobi!
          targetAt: '2026-12-18T21:30:00.000Z',
          late: true,
        ),
        _reqJson(
          id: 'r2',
          number: 'MR-002',
          title: 'Resolved repair',
          status: 'RESOLVED',
          stage: 'RESOLVED',
          targetAt: '2026-12-18T21:30:00.000Z',
          late: false,
        ),
        _reqJson(
          id: 'r3',
          number: 'MR-003',
          title: 'Cancelled repair',
          status: 'CANCELLED',
          stage: 'CANCELLED',
          late: null,
        ),
      ];
      final adapter = _HoldableAdapter((call) {
        if (call.path == '/tenant/accounts/t1/requests') {
          return (
            200,
            {
              'data': rows,
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        return (200, {'data': []});
      });

      await _pumpRequests(tester, adapter: adapter);

      expect(find.text('Under way'), findsOneWidget);
      expect(find.text('Late'), findsOneWidget);
      expect(find.text('Repairer: Kamau Plumbers'), findsOneWidget);
      expect(find.text('We aim to fix this by 19 Dec 2026'), findsOneWidget);

      // Progress line appears for active & resolved (2 cards), not for cancelled.
      expect(
        find.textContaining(
          'Reported → Arranged → Under way → Being checked → Resolved',
        ),
        findsNWidgets(2),
      );
      expect(find.text('Cancelled'), findsOneWidget);
    },
  );

  testWidgets(
    '7. Saved rating shows comment when present and omits dash when absent',
    (tester) async {
      final adapter = _HoldableAdapter((call) {
        if (call.path == '/tenant/accounts/t1/requests') {
          return (
            200,
            {
              'data': [
                _reqJson(
                  id: 'r1',
                  title: 'Rated with comment',
                  status: 'RESOLVED',
                  stage: 'RESOLVED',
                  canRate: true,
                  rating: {
                    'stars': 4,
                    'comment': 'Quick fix',
                    'ratedAt': '2026-12-15T10:00:00Z',
                  },
                ),
                _reqJson(
                  id: 'r2',
                  title: 'Rated without comment',
                  status: 'RESOLVED',
                  stage: 'RESOLVED',
                  rating: {
                    'stars': 3,
                    'comment': null,
                    'ratedAt': '2026-12-15T10:00:00Z',
                  },
                ),
              ],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        return (200, {'data': []});
      });

      await _pumpRequests(tester, adapter: adapter);

      expect(find.text('Your rating: 4/5 — Quick fix'), findsOneWidget);
      expect(find.text('Your rating: 3/5'), findsOneWidget);
      expect(find.text('Rate this repair'), findsNothing);
    },
  );

  testWidgets(
    '8. Rating with a comment: title, 5 default, sends trimmed comment, thank-you message, reloads and hides button',
    (tester) async {
      var rated = false;
      final adapter = _HoldableAdapter((call) {
        if (call.path == '/tenant/accounts/t1/requests') {
          return (
            200,
            {
              'data': [
                _reqJson(
                  id: 'r1',
                  number: 'MR-042',
                  status: 'RESOLVED',
                  stage: 'RESOLVED',
                  canRate: !rated,
                  rating: rated
                      ? {
                          'stars': 4,
                          'comment': 'trimmed',
                          'ratedAt': '2026-12-15T11:00:00Z',
                        }
                      : null,
                ),
              ],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        if (call.method == 'POST' &&
            call.path == '/tenant/accounts/t1/requests/r1/rating') {
          rated = true;
          return (
            200,
            {
              'data': {'ok': true},
            },
          );
        }
        return (200, {'data': []});
      });

      await _pumpRequests(tester, adapter: adapter);

      await _tapAndFlush(tester, find.text('Rate this repair'));
      expect(find.text('Rate repair — MR-042'), findsOneWidget);
      expect(
        tester
            .widget<ChoiceChip>(find.byKey(const Key('rate-repair-star-5')))
            .selected,
        isTrue,
      );

      await tester.tap(find.byKey(const Key('rate-repair-star-4')));
      await tester.pump();
      await tester.enterText(
        find.byKey(const Key('rate-repair-comment')),
        '  trimmed  ',
      );
      await tester.pump();

      await _tapAndFlush(tester, find.text('Submit rating'));

      final post = adapter.calls.firstWhere(
        (c) => c.path == '/tenant/accounts/t1/requests/r1/rating',
      );
      expect(post.body, {'stars': 4, 'comment': 'trimmed'});
      expect(find.text('Thank you for rating this repair.'), findsOneWidget);
      expect(find.text('Rate this repair'), findsNothing);
      expect(find.text('Your rating: 4/5 — trimmed'), findsOneWidget);
    },
  );

  testWidgets(
    '9. Rating without a comment sends {stars: 5} with no comment key',
    (tester) async {
      final adapter = _HoldableAdapter((call) {
        if (call.path == '/tenant/accounts/t1/requests') {
          return (
            200,
            {
              'data': [
                _reqJson(
                  id: 'r1',
                  status: 'RESOLVED',
                  stage: 'RESOLVED',
                  canRate: true,
                ),
              ],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        if (call.method == 'POST' &&
            call.path == '/tenant/accounts/t1/requests/r1/rating') {
          return (
            200,
            {
              'data': {'ok': true},
            },
          );
        }
        return (200, {'data': []});
      });

      await _pumpRequests(tester, adapter: adapter);

      await _tapAndFlush(tester, find.text('Rate this repair'));
      await _tapAndFlush(tester, find.text('Submit rating'));

      final post = adapter.calls.firstWhere(
        (c) => c.path == '/tenant/accounts/t1/requests/r1/rating',
      );
      expect(post.body, {'stars': 5});
      expect((post.body as Map).containsKey('comment'), isFalse);
    },
  );

  testWidgets(
    '10. Refused rating: 409 RATING_CLOSED keeps sheet open, shows message, and reloads list',
    (tester) async {
      var listCalls = 0;
      final adapter = _HoldableAdapter((call) {
        if (call.path == '/tenant/accounts/t1/requests') {
          listCalls++;
          return (
            200,
            {
              'data': [
                _reqJson(
                  id: 'r1',
                  status: 'RESOLVED',
                  stage: 'RESOLVED',
                  canRate: true,
                ),
              ],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        if (call.method == 'POST' &&
            call.path == '/tenant/accounts/t1/requests/r1/rating') {
          return (
            409,
            errorBody(
              'RATING_CLOSED',
              'Ratings close 30 days after a repair is resolved.',
            ),
          );
        }
        return (200, {'data': []});
      });

      await _pumpRequests(tester, adapter: adapter);
      expect(listCalls, 1);

      await _tapAndFlush(tester, find.text('Rate this repair'));
      await _tapAndFlush(tester, find.text('Submit rating'));

      expect(
        find.text('Ratings close 30 days after a repair is resolved.'),
        findsOneWidget,
      );
      expect(find.text('Submit rating'), findsOneWidget);
      expect(listCalls, 2);
    },
  );

  testWidgets(
    '11. Busy: while rating request is held open, Submit rating (Saving…) and Cancel are disabled',
    (tester) async {
      final adapter = _HoldableAdapter((call) {
        if (call.path == '/tenant/accounts/t1/requests') {
          return (
            200,
            {
              'data': [
                _reqJson(
                  id: 'r1',
                  status: 'RESOLVED',
                  stage: 'RESOLVED',
                  canRate: true,
                ),
              ],
              'meta': {'page': 1, 'pages': 1},
            },
          );
        }
        return (
          200,
          {
            'data': {'ok': true},
          },
        );
      });
      final hold = adapter.hold('/tenant/accounts/t1/requests/r1/rating');

      await _pumpRequests(tester, adapter: adapter);
      await _tapAndFlush(tester, find.text('Rate this repair'));

      await tester.tap(find.text('Submit rating'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      expect(find.text('Saving…'), findsOneWidget);
      expect(
        tester
            .widget<FilledButton>(find.widgetWithText(FilledButton, 'Saving…'))
            .onPressed,
        isNull,
      );
      expect(
        tester
            .widget<OutlinedButton>(
              find.widgetWithText(OutlinedButton, 'Cancel'),
            )
            .onPressed,
        isNull,
      );

      hold.complete();
      await _flush(tester);
    },
  );

  for (final refused in [false, true]) {
    testWidgets(
      'Sheet swiped away mid-request: list still reloads${refused ? ' after a 409, without errors' : ' and the thank-you shows'}',
      (tester) async {
        var listCalls = 0;
        final adapter = _HoldableAdapter((call) {
          if (call.path == '/tenant/accounts/t1/requests') {
            listCalls++;
            return (
              200,
              {
                'data': [
                  _reqJson(
                    id: 'r1',
                    status: 'RESOLVED',
                    stage: 'RESOLVED',
                    canRate: true,
                  ),
                ],
                'meta': {'page': 1, 'pages': 1},
              },
            );
          }
          return refused
              ? (
                  409,
                  errorBody(
                    'ALREADY_RATED',
                    'This repair has already been rated.',
                  ),
                )
              : (
                  200,
                  {
                    'data': {'ok': true},
                  },
                );
        });
        final hold = adapter.hold('/tenant/accounts/t1/requests/r1/rating');

        await _pumpRequests(tester, adapter: adapter);
        await _tapAndFlush(tester, find.text('Rate this repair'));
        await tester.tap(find.text('Submit rating'));
        await tester.pump();

        // Swipe the sheet away by tapping the barrier above it.
        await tester.tapAt(const Offset(20, 20));
        await _flush(tester);
        expect(find.text('Submit rating'), findsNothing);
        expect(find.text('Saving…'), findsNothing);
        final before = listCalls;

        hold.complete();
        await _flush(tester);
        expect(tester.takeException(), isNull);
        expect(listCalls, before + 1);
        if (!refused) {
          expect(
            find.text('Thank you for rating this repair.'),
            findsOneWidget,
          );
        }
      },
    );
  }

  testWidgets(
    'A resolved repair the tenant can no longer rate has no button; the comment limit is 500',
    (tester) async {
      final adapter = _HoldableAdapter(
        (call) => (
          200,
          {
            'data': [
              _reqJson(id: 'r1', status: 'RESOLVED', stage: 'RESOLVED'),
              _reqJson(
                id: 'r2',
                title: 'Broken socket',
                status: 'RESOLVED',
                stage: 'RESOLVED',
                canRate: true,
              ),
            ],
            'meta': {'page': 1, 'pages': 1},
          },
        ),
      );
      await _pumpRequests(tester, adapter: adapter);
      expect(find.text('Rate this repair'), findsOneWidget);

      await _tapAndFlush(tester, find.text('Rate this repair'));
      expect(find.text('Rate repair — MR-001'), findsOneWidget);
      expect(
        tester
            .widget<TextField>(find.byKey(const Key('rate-repair-comment')))
            .maxLength,
        500,
      );
    },
  );
}

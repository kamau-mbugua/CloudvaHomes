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
import 'package:hodi/core/dates.dart';
import 'package:hodi/core/providers.dart';
import 'package:hodi/core/theme.dart';
import 'package:hodi/features/owner/owner_screens.dart';

import '../helpers/fake_http.dart';

class _OwnerAdapter implements HttpClientAdapter {
  _OwnerAdapter(this.respond);

  final (int, Object?) Function(Call call) respond;
  final calls = <Call>[];
  final Map<String, Completer<void>> _holds = {};

  Completer<void> hold(String key) {
    final c = Completer<void>();
    _holds[key] = c;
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
    final statusParam = o.queryParameters['status'];
    final keyWithQuery = statusParam != null
        ? '${o.path}?status=$statusParam'
        : o.path;
    final gate = _holds.remove(keyWithQuery) ?? _holds.remove(o.path);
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

ApiClient _client(_OwnerAdapter adapter) {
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

Session _ownerSession(List<Map<String, Object?>> ownerOf) {
  final raw = sessionJson(staff: false, tenant: false);
  raw['ownerOf'] = ownerOf;
  return Session.fromJson(raw);
}

Map<String, Object?> _ownerAccount(
  String landlordId,
  String name,
  String orgName,
) => {
  'landlordId': landlordId,
  'name': name,
  'organization': {'id': 'org-$landlordId', 'name': orgName},
};

Map<String, Object?> _overviewJson({
  String landlordId = 'l1',
  String orgName = 'Apex Agency',
  List<Map<String, Object?>>? props,
}) => {
  'landlord': {'id': landlordId, 'code': 'OWN-1', 'name': 'Jane Owner'},
  'organization': {'name': orgName, 'phone': '+254700000001'},
  'balances': {'payable': 1500000, 'depositHeld': 500000},
  'occupancy': {
    'rows':
        props ??
        [
          {
            'property': {'id': 'prop-1', 'code': 'ACA', 'name': 'Acacia'},
            'units': 10,
            'occupied': 8,
            'notice': 0,
            'vacant': 2,
          },
        ],
  },
};

Map<String, Object?> _woJson({
  String id = 'wo1',
  String number = 'WO-001',
  String jobTitle = 'Roof leak',
  String jobDescription = 'Fix leaking iron sheet',
  String propertyId = 'prop-1',
  String propertyName = 'Acacia',
  String? unitNumber = '4',
  String vendorName = 'Kamau Plumbers',
  String agencyName = 'Apex Agency',
  int? amount = 450000,
  String? decision,
  String? requestedAt = '2026-12-15T08:00:00.000Z',
  String? decidedAt,
  String? decisionNote,
  List<Map<String, Object?>> quoteLines = const [],
}) => {
  'id': id,
  'number': number,
  'jobTitle': jobTitle,
  'jobDescription': jobDescription,
  'property': {'id': propertyId, 'name': propertyName},
  'unit': unitNumber == null
      ? null
      : {'id': 'u-$unitNumber', 'number': unitNumber},
  'vendor': {'name': vendorName},
  'agency': {'name': agencyName},
  'quoteLines': quoteLines,
  'amount': amount,
  'decision': decision,
  'requestedAt': requestedAt,
  'decidedAt': decidedAt,
  'decisionNote': decisionNote,
};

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

Future<WidgetRef> _pumpOverview(
  WidgetTester tester, {
  required _OwnerAdapter adapter,
  List<Map<String, Object?>>? ownerOf,
}) async {
  tester.view.physicalSize = const Size(480, 600);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);

  late WidgetRef capturedRef;
  await tester.pumpWidget(
    ProviderScope(
      key: UniqueKey(),
      overrides: [
        apiClientProvider.overrideWithValue(_client(adapter)),
        sessionProvider.overrideWith(
          () => _FixedSession(
            _ownerSession(
              ownerOf ?? [_ownerAccount('l1', 'Jane Owner', 'Apex Agency')],
            ),
          ),
        ),
      ],
      child: MaterialApp(
        theme: hodiTheme(Brightness.light),
        home: Scaffold(
          body: Consumer(
            builder: (_, ref, _) {
              capturedRef = ref;
              return const OwnerOverviewScreen();
            },
          ),
        ),
      ),
    ),
  );
  await _flush(tester);
  return capturedRef;
}

void main() {
  testWidgets(
    '17. Showing the card: hidden when both empty, title count, and only-decisions empty text',
    (tester) async {
      var pending = <Map<String, Object?>>[];
      var decided = <Map<String, Object?>>[];

      final adapter = _OwnerAdapter((call) {
        if (call.path == '/owner/landlords/l1') {
          return (200, {'data': _overviewJson()});
        }
        if (call.path == '/owner/landlords/l1/work-orders') {
          return (
            200,
            {'data': call.query['status'] == 'PENDING' ? pending : decided},
          );
        }
        return (200, {'data': []});
      });

      // Both empty -> card hidden.
      await _pumpOverview(tester, adapter: adapter);
      expect(find.textContaining('Repairs to approve'), findsNothing);

      // Only decisions -> title count 0 + "No repairs waiting for your approval."
      decided = [
        _woJson(
          id: 'wo-dec',
          number: 'WO-009',
          jobTitle: 'Paint gate',
          decision: 'APPROVED',
          decidedAt: '2026-12-14T10:00:00.000Z',
          decisionNote: 'Looks fair',
        ),
      ];
      await _pumpOverview(tester, adapter: adapter);
      expect(find.text('Repairs to approve (0)'), findsOneWidget);
      expect(
        find.text('No repairs waiting for your approval.'),
        findsOneWidget,
      );
      expect(find.text('Recent decisions'), findsOneWidget);
      expect(find.text('WO-009 · Paint gate'), findsOneWidget);
      expect(find.text('Approved'), findsOneWidget);
      expect(find.text('Looks fair'), findsOneWidget);

      // Waiting items -> title shows count.
      pending = [_woJson(id: 'wo1', number: 'WO-001', jobTitle: 'Roof leak')];
      await _pumpOverview(tester, adapter: adapter);
      expect(find.text('Repairs to approve (1)'), findsOneWidget);
      expect(find.text('WO-001 · Roof leak'), findsOneWidget);
    },
  );

  testWidgets(
    '18. Two landlord accounts: requests both PENDING & DECIDED, shows "For {landlord}" only with >1 account',
    (tester) async {
      final adapter = _OwnerAdapter((call) {
        if (call.path == '/owner/landlords/l1') {
          return (200, {'data': _overviewJson(landlordId: 'l1')});
        }
        if (call.path == '/owner/landlords/l2') {
          return (
            200,
            {
              'data': _overviewJson(
                landlordId: 'l2',
                orgName: 'Summit Estates',
              ),
            },
          );
        }
        if (call.path == '/owner/landlords/l1/work-orders') {
          return (
            200,
            {
              'data': call.query['status'] == 'PENDING'
                  ? [
                      _woJson(
                        id: 'wo1',
                        number: 'WO-001',
                        agencyName: 'Apex Agency',
                      ),
                    ]
                  : <Object?>[],
            },
          );
        }
        if (call.path == '/owner/landlords/l2/work-orders') {
          return (
            200,
            {
              'data': call.query['status'] == 'PENDING'
                  ? [
                      _woJson(
                        id: 'wo2',
                        number: 'WO-002',
                        jobTitle: 'Pump repair',
                        agencyName: 'Summit Estates',
                      ),
                    ]
                  : <Object?>[],
            },
          );
        }
        return (200, {'data': []});
      });

      // Single account -> no "For Jane Owner".
      await _pumpOverview(tester, adapter: adapter);
      expect(find.text('For Jane Owner'), findsNothing);

      // Two accounts -> requests PENDING & DECIDED for both, shows "For {landlord}".
      adapter.calls.clear();
      await _pumpOverview(
        tester,
        adapter: adapter,
        ownerOf: [
          _ownerAccount('l1', 'Jane Holdings', 'Apex Agency'),
          _ownerAccount('l2', 'Jane Trust', 'Summit Estates'),
        ],
      );
      expect(
        adapter.calls.where(
          (c) =>
              c.path == '/owner/landlords/l1/work-orders' &&
              c.query['status'] == 'PENDING',
        ),
        hasLength(1),
      );
      expect(
        adapter.calls.where(
          (c) =>
              c.path == '/owner/landlords/l1/work-orders' &&
              c.query['status'] == 'DECIDED',
        ),
        hasLength(1),
      );
      expect(
        adapter.calls.where(
          (c) =>
              c.path == '/owner/landlords/l2/work-orders' &&
              c.query['status'] == 'PENDING',
        ),
        hasLength(1),
      );
      expect(
        adapter.calls.where(
          (c) =>
              c.path == '/owner/landlords/l2/work-orders' &&
              c.query['status'] == 'DECIDED',
        ),
        hasLength(1),
      );
      expect(find.text('For Jane Holdings'), findsOneWidget);
      expect(find.text('For Jane Trust'), findsOneWidget);
      expect(
        find.text('The agency will tell the vendor once you approve.'),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    '19. Approve: empty note sends {}, padded note sends trimmed, message survives pop, card stays visible while reload is held open',
    (tester) async {
      var pending = [
        _woJson(
          id: 'wo1',
          number: 'WO-001',
          jobTitle: 'Roof leak',
          agencyName: 'Apex Agency',
          quoteLines: [
            {
              'description': 'Iron sheets',
              'quantity': '2',
              'unitAmount': 225000,
              'amount': 450000,
            },
          ],
        ),
      ];
      final adapter = _OwnerAdapter((call) {
        if (call.path == '/owner/landlords/l1') {
          return (200, {'data': _overviewJson()});
        }
        if (call.path == '/owner/landlords/l1/work-orders') {
          return (
            200,
            {'data': call.query['status'] == 'PENDING' ? pending : <Object?>[]},
          );
        }
        if (call.method == 'POST' &&
            call.path == '/owner/landlords/l1/work-orders/wo1/approve') {
          return (
            200,
            {
              'data': {'ok': true},
            },
          );
        }
        return (200, {'data': []});
      });

      await _pumpOverview(tester, adapter: adapter);

      // Hold the reload after approve to verify Plan review change 2: card stays visible!
      final reloadHold = adapter.hold(
        '/owner/landlords/l1/work-orders?status=PENDING',
      );
      await _tapAndFlush(tester, find.text('WO-001 · Roof leak'));
      expect(
        find.text('Iron sheets · 2 × KES 2,250.00 = KES 4,500.00'),
        findsOneWidget,
      );

      await _tapAndFlush(tester, find.text('Approve'));

      final approveCall1 = adapter.calls.firstWhere(
        (c) => c.path == '/owner/landlords/l1/work-orders/wo1/approve',
      );
      expect(approveCall1.body, const <String, Object?>{});
      expect(
        find.text('Approved WO-001. Apex Agency will tell the vendor.'),
        findsOneWidget,
      );
      // Plan review change 2: card with its title is STILL showing while reload is held open!
      expect(find.text('Repairs to approve (1)'), findsOneWidget);

      reloadHold.complete();
      await _flush(tester);

      // Second approve with padded note -> trimmed note sent.
      await tester.pump(const Duration(seconds: 5));
      await tester.pump(const Duration(milliseconds: 500));
      await _tapAndFlush(tester, find.text('WO-001 · Roof leak'));
      await tester.enterText(
        find.byKey(const Key('owner-repair-note')),
        '  Proceed tomorrow  ',
      );
      await tester.pump();
      await _tapAndFlush(tester, find.text('Approve'));
      final approveCall2 = adapter.calls.lastWhere(
        (c) => c.path == '/owner/landlords/l1/work-orders/wo1/approve',
      );
      expect(approveCall2.body, {'note': 'Proceed tomorrow'});
    },
  );

  testWidgets(
    '20. Decline: label changes, Confirm decline disabled until non-blank, Cancel keeps note, confirm sends trimmed note',
    (tester) async {
      final adapter = _OwnerAdapter((call) {
        if (call.path == '/owner/landlords/l1') {
          return (200, {'data': _overviewJson()});
        }
        if (call.path == '/owner/landlords/l1/work-orders') {
          return (
            200,
            {
              'data': call.query['status'] == 'PENDING'
                  ? [
                      _woJson(
                        id: 'wo1',
                        number: 'WO-001',
                        jobTitle: 'Roof leak',
                      ),
                    ]
                  : <Object?>[],
            },
          );
        }
        if (call.method == 'POST' &&
            call.path == '/owner/landlords/l1/work-orders/wo1/decline') {
          return (
            200,
            {
              'data': {'ok': true},
            },
          );
        }
        return (200, {'data': []});
      });

      await _pumpOverview(tester, adapter: adapter);
      await _tapAndFlush(tester, find.text('WO-001 · Roof leak'));

      // Tap Decline -> label changes, Confirm decline disabled until note non-blank.
      await tester.tap(find.text('Decline'));
      await tester.pump();
      expect(find.text('Reason for declining (required)'), findsOneWidget);
      expect(
        tester
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Confirm decline'),
            )
            .onPressed,
        isNull,
      );

      // Type a note, tap Cancel -> back to Approve/Decline and note is kept!
      await tester.enterText(
        find.byKey(const Key('owner-repair-note')),
        '  Too costly  ',
      );
      await tester.pump();
      await tester.tap(find.text('Cancel'));
      await tester.pump();
      expect(find.text('Approve'), findsOneWidget);
      expect(
        tester
            .widget<TextField>(find.byKey(const Key('owner-repair-note')))
            .controller!
            .text,
        '  Too costly  ',
      );

      // Tap Decline again -> Confirm decline enabled -> posts trimmed note.
      await tester.tap(find.text('Decline'));
      await tester.pump();
      await _tapAndFlush(tester, find.text('Confirm decline'));

      final declineCall = adapter.calls.firstWhere(
        (c) => c.path == '/owner/landlords/l1/work-orders/wo1/decline',
      );
      expect(declineCall.body, {'note': 'Too costly'});
      expect(
        find.text('Declined WO-001. Apex Agency has been notified.'),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    '21. Refused: 409 WORK_ORDER_STATE keeps sheet open, shows message, and reloads lists',
    (tester) async {
      var listCalls = 0;
      final adapter = _OwnerAdapter((call) {
        if (call.path == '/owner/landlords/l1') {
          return (200, {'data': _overviewJson()});
        }
        if (call.path == '/owner/landlords/l1/work-orders') {
          if (call.query['status'] == 'PENDING') listCalls++;
          return (
            200,
            {
              'data': call.query['status'] == 'PENDING'
                  ? [
                      _woJson(
                        id: 'wo1',
                        number: 'WO-001',
                        jobTitle: 'Roof leak',
                      ),
                    ]
                  : <Object?>[],
            },
          );
        }
        if (call.method == 'POST' &&
            call.path == '/owner/landlords/l1/work-orders/wo1/approve') {
          return (
            409,
            errorBody(
              'WORK_ORDER_STATE',
              'This work order has moved on. Refresh to see where it is.',
            ),
          );
        }
        return (200, {'data': []});
      });

      await _pumpOverview(tester, adapter: adapter);
      expect(listCalls, 1);

      await _tapAndFlush(tester, find.text('WO-001 · Roof leak'));
      await _tapAndFlush(tester, find.text('Approve'));

      expect(
        find.text('This work order has moved on. Refresh to see where it is.'),
        findsOneWidget,
      );
      expect(find.text('Approve'), findsOneWidget);
      expect(listCalls, 2);
    },
  );

  testWidgets(
    '22. Busy: while approve request is held open, every button in the sheet is disabled and Approving… shows',
    (tester) async {
      final adapter = _OwnerAdapter((call) {
        if (call.path == '/owner/landlords/l1') {
          return (200, {'data': _overviewJson()});
        }
        if (call.path == '/owner/landlords/l1/work-orders') {
          return (
            200,
            {
              'data': call.query['status'] == 'PENDING'
                  ? [
                      _woJson(
                        id: 'wo1',
                        number: 'WO-001',
                        jobTitle: 'Roof leak',
                      ),
                    ]
                  : <Object?>[],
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
      final hold = adapter.hold('/owner/landlords/l1/work-orders/wo1/approve');

      await _pumpOverview(tester, adapter: adapter);
      await _tapAndFlush(tester, find.text('WO-001 · Roof leak'));

      await tester.tap(find.text('Approve'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      expect(find.text('Approving…'), findsOneWidget);
      expect(
        tester
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Approving…'),
            )
            .onPressed,
        isNull,
      );
      expect(
        tester
            .widget<OutlinedButton>(
              find.widgetWithText(OutlinedButton, 'Decline'),
            )
            .onPressed,
        isNull,
      );

      hold.complete();
      await _flush(tester);
    },
  );

  testWidgets(
    '23. Load error & Try again, pull to refresh reloads lists, and property filter hides other properties',
    (tester) async {
      var failRepairs = true;
      var pendingCalls = 0;
      final adapter = _OwnerAdapter((call) {
        if (call.path == '/owner/landlords/l1') {
          return (
            200,
            {
              'data': _overviewJson(
                props: [
                  {
                    'property': {
                      'id': 'prop-1',
                      'code': 'ACA',
                      'name': 'Acacia',
                    },
                    'units': 5,
                    'occupied': 5,
                    'notice': 0,
                    'vacant': 0,
                  },
                  {
                    'property': {
                      'id': 'prop-2',
                      'code': 'BAO',
                      'name': 'Baobab',
                    },
                    'units': 5,
                    'occupied': 4,
                    'notice': 0,
                    'vacant': 1,
                  },
                ],
              ),
            },
          );
        }
        if (call.path == '/owner/landlords/l1/work-orders') {
          if (call.query['status'] == 'PENDING') pendingCalls++;
          if (failRepairs) {
            return (500, errorBody('SERVER_ERROR', 'Temporary error'));
          }
          return (
            200,
            {
              'data': call.query['status'] == 'PENDING'
                  ? [
                      _woJson(
                        id: 'wo1',
                        number: 'WO-001',
                        jobTitle: 'Acacia leak',
                        propertyId: 'prop-1',
                        propertyName: 'Acacia',
                      ),
                      _woJson(
                        id: 'wo2',
                        number: 'WO-002',
                        jobTitle: 'Baobab gate',
                        propertyId: 'prop-2',
                        propertyName: 'Baobab',
                      ),
                    ]
                  : <Object?>[],
            },
          );
        }
        return (200, {'data': []});
      });

      final ref = await _pumpOverview(tester, adapter: adapter);

      // Load error shows message and Try again reloads.
      expect(find.text("Couldn't load repairs to approve."), findsOneWidget);
      failRepairs = false;
      await _tapAndFlush(tester, find.text('Try again'));
      expect(find.text('Repairs to approve (2)'), findsOneWidget);
      expect(find.text('WO-001 · Acacia leak'), findsOneWidget);
      expect(find.text('WO-002 · Baobab gate'), findsOneWidget);

      // Pull to refresh reloads lists (scroll back to top first, then pull down).
      final callsBeforeRefresh = pendingCalls;
      await tester.drag(find.byType(ListView), const Offset(0, 600));
      await tester.pumpAndSettle();
      await tester.fling(find.byType(ListView), const Offset(0, 400), 1000);
      await _flush(tester);
      expect(pendingCalls, greaterThan(callsBeforeRefresh));

      // Choosing a property hides other properties' repairs.
      ref.read(selectedOwnerPropertyIdProvider.notifier).state = 'prop-1';
      await tester.pump();
      expect(find.text('Repairs to approve (1)'), findsOneWidget);
      expect(find.text('WO-001 · Acacia leak'), findsOneWidget);
      expect(find.text('WO-002 · Baobab gate'), findsNothing);
    },
  );

  for (final refused in [false, true]) {
    testWidgets(
      'Sheet swiped away mid-request: lists still reload${refused ? ' after a 409, without errors' : ' and the message shows'}',
      (tester) async {
        var listCalls = 0;
        final adapter = _OwnerAdapter((call) {
          if (call.path == '/owner/landlords/l1') {
            return (200, {'data': _overviewJson()});
          }
          if (call.path == '/owner/landlords/l1/work-orders') {
            if (call.query['status'] == 'PENDING') listCalls++;
            return (
              200,
              {
                'data': call.query['status'] == 'PENDING'
                    ? [
                        _woJson(
                          id: 'wo1',
                          number: 'WO-001',
                          jobTitle: 'Roof leak',
                        ),
                      ]
                    : <Object?>[],
              },
            );
          }
          return refused
              ? (
                  409,
                  errorBody(
                    'WORK_ORDER_STATE',
                    'This work order has moved on. Refresh to see where it is.',
                  ),
                )
              : (
                  200,
                  {
                    'data': {'ok': true},
                  },
                );
        });
        final hold = adapter.hold(
          '/owner/landlords/l1/work-orders/wo1/approve',
        );

        await _pumpOverview(tester, adapter: adapter);
        await _tapAndFlush(tester, find.text('WO-001 · Roof leak'));
        await tester.tap(find.text('Approve'));
        await tester.pump();

        // Swipe the sheet away by tapping the barrier above it.
        await tester.tapAt(const Offset(20, 20));
        await _flush(tester);
        expect(find.text('Approving…'), findsNothing);
        final before = listCalls;

        hold.complete();
        await _flush(tester);
        expect(tester.takeException(), isNull);
        expect(listCalls, before + 1);
        if (!refused) {
          expect(find.textContaining('Approved WO-001.'), findsOneWidget);
        }
      },
    );
  }

  testWidgets(
    'Rows show when it was asked, a declined decision with its amount, and the note limit',
    (tester) async {
      final adapter = _OwnerAdapter((call) {
        if (call.path == '/owner/landlords/l1') {
          return (200, {'data': _overviewJson()});
        }
        if (call.path == '/owner/landlords/l1/work-orders') {
          return (
            200,
            {
              'data': call.query['status'] == 'PENDING'
                  ? [
                      _woJson(
                        id: 'wo1',
                        number: 'WO-001',
                        jobTitle: 'Roof leak',
                      ),
                    ]
                  : [
                      _woJson(
                        id: 'wo9',
                        number: 'WO-009',
                        jobTitle: 'New gate',
                        amount: 1200000,
                        decision: 'DECLINED',
                        decidedAt: '2026-12-14T09:00:00.000Z',
                      ),
                    ],
            },
          );
        }
        return (200, {'data': []});
      });
      await _pumpOverview(tester, adapter: adapter);

      expect(
        find.textContaining(
          'Vendor: Kamau Plumbers · Asked ${formatTimestamp('2026-12-15T08:00:00.000Z')}',
        ),
        findsOneWidget,
      );
      await tester.ensureVisible(find.text('WO-009 · New gate'));
      expect(find.text('Declined'), findsOneWidget);
      expect(find.text('Approved'), findsNothing);
      expect(
        find.textContaining('Kamau Plumbers · KES 12,000.00 · '),
        findsOneWidget,
      );

      await tester.ensureVisible(find.text('WO-001 · Roof leak'));
      await _tapAndFlush(tester, find.text('WO-001 · Roof leak'));
      expect(
        tester
            .widget<TextField>(find.byKey(const Key('owner-repair-note')))
            .maxLength,
        2000,
      );
    },
  );

  testWidgets(
    'With two landlord accounts, approving goes to the repair\'s own landlord',
    (tester) async {
      final adapter = _OwnerAdapter((call) {
        if (call.path.endsWith('/work-orders')) {
          final l2 = call.path.contains('/l2/');
          return (
            200,
            {
              'data': call.query['status'] == 'PENDING'
                  ? [
                      _woJson(
                        id: l2 ? 'wo2' : 'wo1',
                        number: l2 ? 'WO-002' : 'WO-001',
                        jobTitle: l2 ? 'Pump repair' : 'Roof leak',
                      ),
                    ]
                  : <Object?>[],
            },
          );
        }
        if (call.path == '/owner/landlords/l1' ||
            call.path == '/owner/landlords/l2') {
          return (200, {'data': _overviewJson()});
        }
        return (
          200,
          {
            'data': {'ok': true},
          },
        );
      });
      await _pumpOverview(
        tester,
        adapter: adapter,
        ownerOf: [
          _ownerAccount('l1', 'Jane Holdings', 'Apex Agency'),
          _ownerAccount('l2', 'Jane Trust', 'Apex Agency'),
        ],
      );
      await tester.ensureVisible(find.text('WO-002 · Pump repair'));
      await _tapAndFlush(tester, find.text('WO-002 · Pump repair'));
      await _tapAndFlush(tester, find.text('Approve'));
      expect(
        adapter.calls.where((c) => c.method == 'POST').map((c) => c.path),
        ['/owner/landlords/l2/work-orders/wo2/approve'],
      );
    },
  );
}

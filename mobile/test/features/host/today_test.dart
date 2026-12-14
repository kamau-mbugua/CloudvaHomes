import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hodi/core/auth/session.dart';
import 'package:hodi/core/auth/session_controller.dart';
import 'package:hodi/core/providers.dart';
import 'package:hodi/features/host/host_dashboard.dart';
import 'package:hodi/features/host/today_screen.dart';

import '../../staff/helpers.dart';

Session _session({required Set<String> permissions}) => Session(
  accessToken: 'token',
  user: SessionUser(
    id: 'u1',
    firstName: 'Wanjiku',
    lastName: 'Host',
    email: 'host@example.invalid',
    phone: '+254700000001',
  ),
  organizations: [
    OrgMembership(
      id: 'o1',
      name: 'Cozy Stays',
      roleName: 'Owner',
      kind: 'HOST',
    ),
  ],
  activeOrganization: ActiveOrg(
    id: 'o1',
    name: 'Cozy Stays',
    kind: 'HOST',
    status: 'ACTIVE',
  ),
  properties: [SessionProperty(id: 'p1', code: 'P001', name: 'Ocean View')],
  permissions: permissions,
  tenantOf: const [],
  ownerOf: const [],
);

Map<String, Object?> _row({
  required String id,
  required String code,
  required String stage,
  required String status,
  required String guest,
  required String checkIn,
  required String checkOut,
  bool? unitReady,
  bool money = true,
  String owed = '0',
}) => {
  'id': id,
  'code': code,
  'status': status,
  'stage': stage,
  'guestName': guest,
  'guests': 2,
  'unit': {
    'id': 'u-$id',
    'number': 'A1',
    'title': 'Sea Breeze Studio',
    'propertyName': 'Ocean View',
  },
  'checkIn': checkIn,
  'checkOut': checkOut,
  'nights': 2,
  'unitReady': unitReady,
  'requestExpiresAt': null,
  if (money) ...{'total': '2000000', 'paid': '1000000', 'owed': owed},
};

Map<String, Object?> _dashboard({required bool money}) {
  final arriving = _row(
    id: 'b1',
    code: 'BK26120001',
    stage: 'ARRIVES_TODAY',
    status: 'CONFIRMED',
    guest: 'Jane Guest',
    checkIn: '2026-11-21',
    checkOut: '2026-11-23',
    unitReady: false,
    money: money,
    owed: '1000000',
  );
  final request = _row(
    id: 'b2',
    code: 'BK26120002',
    stage: 'REQUESTED',
    status: 'REQUESTED',
    guest: 'Peter Caller',
    checkIn: '2026-11-28',
    checkOut: '2026-12-02',
    money: money,
  );
  return {
    'today': '2026-11-21',
    'summary': {
      'units': 3,
      'properties': [
        {'id': 'p1', 'code': 'P001', 'name': 'Ocean View'},
      ],
      'occupiedTonight': 1,
      'occupancyTonight': 1 / 3,
      'occupancyMonth': 0.31,
      'toClean': money ? 1 : null,
      'toCleanBeforeArrival': money ? 1 : null,
      'money': money
          ? {
              'collectedThisMonth': '6890000',
              'collectedLastMonth': '5420000',
              'dailyThisMonth': ['0'],
              'owed': '1000000',
              'owedBookings': 1,
              'owedOldestSince': '2026-11-21',
            }
          : null,
    },
    'stays': {
      'arriving': [arriving],
      'leaving': <Object?>[],
      'staying': <Object?>[],
    },
    'needs': [
      if (money) {'kind': 'UNIT_NOT_READY', 'booking': arriving},
      {'kind': 'REQUEST', 'booking': request},
    ],
    'nights': [
      for (var i = 0; i < 14; i++)
        {
          'date': '2026-11-${21 + i <= 30 ? 21 + i : 21 + i - 30}',
          'booked': i == 6 ? 3 : 1,
        },
    ],
    'units': {
      'counts': {
        'OCCUPIED': 0,
        'LATE': 0,
        'ARRIVING': 0,
        'TO_CLEAN': 1,
        'READY': 2,
        'BLOCKED': 0,
      },
      'groups': <Object?>[],
    },
    'balances': money ? [arriving] : <Object?>[],
  };
}

Future<void> _pump(
  WidgetTester tester,
  Set<String> permissions, {
  required bool money,
}) async {
  phoneSize(tester);
  final adapter = FakeAdapter({
    'GET /host/dashboard': (_) => {'data': _dashboard(money: money)},
  });
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        apiClientProvider.overrideWithValue(fakeApi(adapter)),
        sessionProvider.overrideWith(
          () => FakeSession(_session(permissions: permissions)),
        ),
      ],
      child: const MaterialApp(home: TodayScreen()),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  group('wording', () {
    test('writes the date out and words the chips and pills', () {
      expect(longDate('2026-11-21'), 'Saturday, 21 November');
      expect(stayRange('2026-11-28', '2026-12-02'), '28 Nov → 2 Dec');
      final d = HostDashboard.fromJson(_dashboard(money: true));
      final r = d.arriving.single;
      expect(rowChip(r), (top: 'Today', bottom: 'check-in', tone: 'arrive'));
      expect(payPill(r), (label: 'KES 10,000.00 due', tone: 'due'));
      expect(readyPill(r), (label: 'Not cleaned', tone: 'warn'));
      expect(needView(d.needs.first).title, 'Clean A1 before arrival');
      expect(
        nightsSummary(d.nights.take(7).toList(), 3),
        'Units booked of 3. Fri is your busiest night.',
      );
    });

    test('reads a caretaker’s dashboard without money', () {
      final d = HostDashboard.fromJson(_dashboard(money: false));
      expect(d.money, isNull);
      expect(d.arriving.single.owedCents, isNull);
      expect(payPill(d.arriving.single), isNull);
    });
  });

  testWidgets(
    'shows the owner the summary, what needs them and today’s arrivals',
    (tester) async {
      await _pump(tester, const {
        'bookings:view',
        'bookings:update',
        'bookings:create',
        'stay-payments:view',
        'stay-payments:create',
        'cleaning:view',
      }, money: true);

      expect(find.textContaining('Wanjiku'), findsOneWidget);
      expect(find.text('Saturday, 21 November'), findsOneWidget);
      expect(find.text('1/3'), findsOneWidget);
      expect(find.text('KES 68,900.00'), findsOneWidget);
      expect(find.text('Clean A1 before arrival'), findsOneWidget);
      expect(find.text('New booking request'), findsOneWidget);
      expect(find.text('Record payment'), findsOneWidget);
      expect(find.text('Arriving 1'), findsOneWidget);
      expect(find.text('Jane Guest'), findsOneWidget);

      await tester.ensureVisible(find.text('Leaving 0'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Leaving 0'));
      await tester.pumpAndSettle();
      expect(find.text('No one leaves today.'), findsOneWidget);
    },
  );

  testWidgets('hides money from a caretaker', (tester) async {
    await _pump(tester, const {'bookings:view'}, money: false);

    expect(find.text('Jane Guest'), findsOneWidget);
    expect(find.textContaining('KES'), findsNothing);
    expect(find.text('Record payment'), findsNothing);
    expect(find.text('New booking'), findsNothing);
  });

  group(
    'Phase 20 slice 4: double bookings, unknown needs, and no-show confirmation',
    () {
      test(
        '4 & 5. needView and dashboard parser handle DOUBLE_BOOKING, NEVER_ARRIVED and unknown kinds',
        () {
          final raw = _dashboard(money: true);
          final stayRow = _row(
            id: 'b-db',
            code: 'BK26120009',
            stage: 'UPCOMING',
            status: 'CONFIRMED',
            guest: 'Amina Hassan',
            checkIn: '2026-11-24',
            checkOut: '2026-11-28',
          );
          raw['needs'] = [
            {
              'kind': 'DOUBLE_BOOKING',
              'booking': stayRow,
              'conflict': {
                'eventId': 'ev-1',
                'channel': 'AIRBNB',
                'checkIn': '2026-11-26',
                'checkOut': '2026-11-30',
              },
            },
            {'kind': 'DOUBLE_BOOKING', 'booking': stayRow},
            {'kind': 'NEVER_ARRIVED', 'booking': stayRow},
            {'kind': 'FUTURE_KIND', 'booking': stayRow},
          ];

          final parsed = HostDashboard.fromJson(raw);
          expect(parsed.needs, hasLength(4));
          expect(parsed.needs[0].conflict?.eventId, 'ev-1');
          expect(parsed.needs[0].conflict?.channel, 'AIRBNB');
          expect(parsed.needs[0].conflict?.checkIn, '2026-11-26');
          expect(parsed.needs[0].conflict?.checkOut, '2026-11-30');
          expect(parsed.needs[1].conflict, isNull);

          final withConflict = needView(parsed.needs[0]);
          expect(withConflict.tone, 'red');
          expect(withConflict.title, 'Possible double booking');
          expect(
            withConflict.detail,
            "Airbnb has Sea Breeze Studio booked 26 → 30 Nov, overlapping Amina Hassan's stay (BK26120009, 24 → 28 Nov).",
          );
          expect(withConflict.action, 'open-booking');
          expect(withConflict.label, 'Open booking');

          final withoutConflict = needView(parsed.needs[1]);
          expect(withoutConflict.tone, 'red');
          expect(
            withoutConflict.detail,
            contains('Another site has Sea Breeze Studio booked 24 → 28 Nov'),
          );
          expect(withoutConflict.action, 'open-booking');

          final neverArrived = needView(parsed.needs[2]);
          expect(neverArrived.tone, 'amber');
          expect(neverArrived.title, 'Guest never arrived');
          expect(neverArrived.action, 'no-show');
          expect(neverArrived.label, 'Mark no-show');

          final unknown = needView(parsed.needs[3]);
          expect(unknown.tone, 'amber');
          expect(unknown.title, 'Check this booking');
          expect(unknown.detail, 'BK26120009, Sea Breeze Studio, 24 → 28 Nov.');
          expect(unknown.action, 'open-booking');
          expect(unknown.label, 'Open booking');
        },
      );

      testWidgets(
        '7. Today card for DOUBLE_BOOKING shows Open booking and no Mark no-show',
        (tester) async {
          phoneSize(tester);
          final dash = _dashboard(money: true);
          final stayRow = _row(
            id: 'b-db',
            code: 'BK26120009',
            stage: 'UPCOMING',
            status: 'CONFIRMED',
            guest: 'Amina Hassan',
            checkIn: '2026-11-24',
            checkOut: '2026-11-28',
          );
          dash['needs'] = [
            {
              'kind': 'DOUBLE_BOOKING',
              'booking': stayRow,
              'conflict': {
                'eventId': 'ev-1',
                'channel': 'AIRBNB',
                'checkIn': '2026-11-26',
                'checkOut': '2026-11-30',
              },
            },
          ];
          final adapter = FakeAdapter({
            'GET /host/dashboard': (_) => {'data': dash},
          });
          await tester.pumpWidget(
            ProviderScope(
              overrides: [
                apiClientProvider.overrideWithValue(fakeApi(adapter)),
                sessionProvider.overrideWith(
                  () => FakeSession(
                    _session(
                      permissions: const {'bookings:view', 'bookings:update'},
                    ),
                  ),
                ),
              ],
              child: const MaterialApp(home: TodayScreen()),
            ),
          );
          await tester.pumpAndSettle();

          expect(find.text('Possible double booking'), findsOneWidget);
          expect(find.text('Open booking'), findsOneWidget);
          expect(find.text('Mark no-show'), findsNothing);
        },
      );

      testWidgets(
        '8. Today no-show dialog: Cancel sends nothing, Mark no-show sends once, fallback for no guest name',
        (tester) async {
          phoneSize(tester);
          final dash = _dashboard(money: true);
          final noShowRow = _row(
            id: 'b-ns',
            code: 'BK26120010',
            stage: 'NEVER_ARRIVED',
            status: 'CONFIRMED',
            guest: 'Jane Guest',
            checkIn: '2026-11-20',
            checkOut: '2026-11-23',
          );
          noShowRow['guestName'] = null;
          dash['needs'] = [
            {'kind': 'NEVER_ARRIVED', 'booking': noShowRow},
          ];
          final adapter = FakeAdapter({
            'GET /host/dashboard': (_) => {'data': dash},
            'POST /host/bookings/b-ns/no-show': (_) => {
              'data': <String, Object?>{},
            },
          });
          await tester.pumpWidget(
            ProviderScope(
              overrides: [
                apiClientProvider.overrideWithValue(fakeApi(adapter)),
                sessionProvider.overrideWith(
                  () => FakeSession(
                    _session(
                      permissions: const {'bookings:view', 'bookings:update'},
                    ),
                  ),
                ),
              ],
              child: const MaterialApp(home: TodayScreen()),
            ),
          );
          await tester.pumpAndSettle();

          await tester.ensureVisible(find.text('Mark no-show'));
          await tester.tap(find.text('Mark no-show'));
          await tester.pumpAndSettle();

          // Fallback name when guestName is null.
          expect(find.text('Mark this guest as a no-show?'), findsOneWidget);
          expect(
            find.text(
              "BK26120010 closes and its nights become free to book. This can't be undone.",
            ),
            findsOneWidget,
          );

          // Cancel sends nothing.
          await tester.tap(find.text('Cancel'));
          await tester.pumpAndSettle();
          expect(adapter.sent('POST', '/host/bookings/b-ns/no-show'), isEmpty);

          // Confirm sends no-show once.
          await tester.tap(find.text('Mark no-show'));
          await tester.pumpAndSettle();
          await tester.tap(
            find.descendant(
              of: find.byType(AlertDialog),
              matching: find.text('Mark no-show'),
            ),
          );
          await tester.pumpAndSettle();
          expect(
            adapter.sent('POST', '/host/bookings/b-ns/no-show'),
            hasLength(1),
          );
        },
      );
    },
  );
}

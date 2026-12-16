import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hodi/core/auth/session.dart';
import 'package:hodi/core/auth/session_controller.dart';
import 'package:hodi/core/router.dart';
import 'package:hodi/core/theme.dart';
import 'package:hodi/features/tenant/tenant_more_pages.dart';

import '../helpers/app_harness.dart';
import '../helpers/fake_http.dart';
import '../helpers/fake_printing.dart';
import 'home_switcher_test.dart' show tenancy;
import 'tenant_dashboard_test.dart' show session;

Map<String, Object?> _notice(
  String id,
  String kind,
  String title,
  String createdAt, {
  bool read = false,
  String? link = '/tenant',
}) => {
  'id': id,
  'kind': kind,
  'title': title,
  'body': 'Details for $title',
  'actionUrl': link,
  'readAt': read ? '2026-11-04T09:00:00.000Z' : null,
  'createdAt': createdAt,
  'tenantId': 't1',
  'orgName': 'Ivory Breeze',
};

void _bigPhone(WidgetTester tester) {
  tester.view.physicalSize = const Size(1080, 2400);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
}

void main() {
  group('notices', () {
    test('day labels', () {
      final now = DateTime(2026, 11, 23, 10);
      expect(noticeDayLabel(DateTime(2026, 11, 23, 8), now), 'Today');
      expect(noticeDayLabel(DateTime(2026, 11, 22, 23), now), 'Yesterday');
      expect(noticeDayLabel(DateTime(2026, 11, 19), now), 'Thu 19 Nov');
      expect(noticeDayLabel(DateTime(2026, 10, 2), now), '2 Oct');
      expect(noticeDayLabel(DateTime(2025, 10, 2), now), '2 Oct 2025');
    });

    test('kinds get their own look', () {
      expect(noticeLook('REMINDER_OVERDUE').icon, Icons.warning_amber_rounded);
      expect(noticeLook('PAYMENT_RECEIVED').icon, Icons.check_circle_outline);
      expect(noticeLook('INVOICE_ISSUED').icon, Icons.receipt_long_outlined);
      expect(noticeLook('BROADCAST').icon, Icons.campaign_outlined);
    });

    testWidgets(
      'grouped by day, with who sent them; tapping one marks it read',
      (tester) async {
        _bigPhone(tester);
        final adapter = FakeAdapter(
          (c) => switch (c.path) {
            '/tenant/notices' => (
              200,
              {
                'data': [
                  _notice(
                    'n1',
                    'BROADCAST',
                    'Water off Saturday',
                    '2026-11-04T08:00:00.000Z',
                    link: null,
                  ),
                  _notice(
                    'n2',
                    'INVOICE_ISSUED',
                    'New invoice INV-2026-000011',
                    '2026-11-03T08:00:00.000Z',
                    read: true,
                  ),
                ],
                'meta': {'page': 1, 'totalPages': 1},
              },
            ),
            '/notifications/n1/read' => (200, {'data': {}}),
            _ => (
              200,
              {
                'data': {
                  'balance': 0,
                  'credit': 0,
                  'depositHeld': 0,
                  'homes': 0,
                  'tenancies': [],
                  'openInvoices': [],
                  'accounts': [],
                },
              },
            ),
          },
        );
        await pumpWithApi(
          tester,
          const TenantNoticesScreen(),
          adapter: adapter,
          session: session(),
        );
        expect(find.text('Water off Saturday'), findsOneWidget);
        expect(find.text('New invoice INV-2026-000011'), findsOneWidget);
        expect(find.text('Ivory Breeze'), findsNWidgets(2));
        expect(find.text('4 NOV'), findsOneWidget);
        expect(find.text('3 NOV'), findsOneWidget);
        expect(find.byKey(const Key('unread-n1')), findsOneWidget);
        expect(find.byKey(const Key('unread-n2')), findsNothing);
        expect(find.text('Mark all read'), findsOneWidget);
        expect(
          adapter.calls.any(
            (c) => c.path == '/tenant/notices' && c.query['tenantId'] == null,
          ),
          isTrue,
        );

        await tester.tap(find.byKey(const Key('notice-n1')));
        await settle(tester);
        expect(
          adapter.calls.where((c) => c.path == '/notifications/n1/read'),
          hasLength(1),
        );
        expect(find.byKey(const Key('unread-n1')), findsNothing);
        expect(find.text('Mark all read'), findsNothing);
      },
    );
  });

  group('profile', () {
    testWidgets('a summary: contact details read-only, changes in sheets', (
      tester,
    ) async {
      _bigPhone(tester);
      await pumpWithApi(
        tester,
        const TenantProfileScreen(),
        adapter: FakeAdapter((_) => (200, {'data': {}})),
        session: session(),
      );
      expect(find.text('+254700000001'), findsOneWidget);
      expect(
        find.textContaining('ask your landlord or agency'),
        findsOneWidget,
      );
      expect(find.text('Ivory Breeze'), findsOneWidget);
      expect(find.text('Ruaka Estates'), findsOneWidget);
      // No password fields on the page itself any more.
      expect(find.widgetWithText(TextField, 'Current password'), findsNothing);
      expect(find.text('Change password'), findsOneWidget);
      await tester.scrollUntilVisible(find.text('Delete my account'), 200);
      expect(find.text('Delete my account'), findsOneWidget);
      await tester.scrollUntilVisible(
        find.byKey(const Key('profile-name')),
        -200,
      );

      await tester.tap(find.byKey(const Key('profile-name')));
      await tester.pumpAndSettle();
      expect(find.text('Your name'), findsOneWidget);
      expect(find.widgetWithText(TextField, 'First name'), findsOneWidget);
    });

    testWidgets('code-only sign-ins are offered a first password', (
      tester,
    ) async {
      _bigPhone(tester);
      final s = session();
      (s['user'] as Map<String, Object?>)['hasPassword'] = false;
      await pumpWithApi(
        tester,
        const TenantProfileScreen(),
        adapter: FakeAdapter((_) => (200, {'data': {}})),
        session: s,
      );
      expect(find.text('Set a password'), findsOneWidget);
      await tester.tap(find.byKey(const Key('profile-password')));
      await tester.pumpAndSettle();
      expect(find.widgetWithText(TextField, 'Current password'), findsNothing);
      expect(find.text('Send me a code to confirm'), findsOneWidget);
    });
  });

  group('moving out', () {
    testWidgets(
      'a home offers "I’m moving out"; the sheet shows short-notice rent, then gives notice',
      (tester) async {
        _bigPhone(tester);
        final adapter = FakeAdapter(
          (c) => switch (c.path) {
            '/tenant/accounts/overview' => (
              200,
              {
                'data': {
                  'balance': 0,
                  'credit': 0,
                  'depositHeld': 0,
                  'homes': 1,
                  'tenancies': [tenancy('ty1', 't1', 'A1', 'Ivory Breeze')],
                  'openInvoices': [],
                  'accounts': [],
                },
              },
            ),
            '/tenant/accounts/t1/tenancies/ty1/notice' when c.method == 'GET' =>
              (
                200,
                {
                  'data': {
                    'noticeDays': 60,
                    'earliestMoveOut': '2027-01-23',
                    'shortNotice': true,
                    'noticeEndsOn': '2027-01-23',
                    'rentInLieu': 2500000,
                  },
                },
              ),
            '/tenant/accounts/t1/tenancies/ty1/notice' => (200, {'data': {}}),
            _ => (200, {'data': {}}),
          },
        );
        await pumpWithApi(
          tester,
          const TenantProfileScreen(),
          adapter: adapter,
          session: session(),
        );
        await tester.scrollUntilVisible(
          find.byKey(const Key('move-out-ty1')),
          200,
        );
        await tester.tap(find.byKey(const Key('move-out-ty1')));
        await tester.pumpAndSettle();
        expect(find.byKey(const Key('move-out-terms')), findsOneWidget);
        expect(find.textContaining('60 days'), findsOneWidget);
        expect(find.textContaining('25,000'), findsOneWidget);

        await tester.ensureVisible(find.byKey(const Key('move-out-submit')));
        await tester.tap(find.byKey(const Key('move-out-submit')));
        await tester.pumpAndSettle();
        final sent = adapter.calls.where(
          (c) => c.method == 'POST' && c.path.endsWith('/notice'),
        );
        expect(sent, hasLength(1));
      },
    );
  });

  group('documents', () {
    testWidgets('each home lists its documents as tiles that open a preview', (
      tester,
    ) async {
      _bigPhone(tester);
      fakePrinting();
      final adapter = FakeAdapter(
        (c) => switch (c.path) {
          '/tenant/accounts/overview' => (
            200,
            {
              'data': {
                'balance': 0,
                'credit': 0,
                'depositHeld': 0,
                'homes': 1,
                'tenancies': [
                  {
                    ...tenancy('ty1', 't1', 'A1', 'Ivory Breeze'),
                    'hasSignedLease': true,
                  },
                ],
                'openInvoices': [],
                'accounts': [],
              },
            },
          ),
          final p when p.endsWith('/inspections') => (
            200,
            {
              'data': [
                {
                  'kind': 'MOVE_IN',
                  'inspectedOn': '2026-01-02',
                  'tenantAcknowledgedAt': null,
                },
              ],
            },
          ),
          // Not a real PDF: the thumbnail falls back to an icon.
          _ => (200, 'not-a-pdf'),
        },
      );
      await pumpWithApi(
        tester,
        const TenantDocumentsScreen(),
        adapter: adapter,
        session: session(),
      );
      expect(find.text('A1, Acacia Heights'), findsOneWidget);
      expect(find.text('Lease agreement'), findsOneWidget);
      expect(find.text('Signed lease'), findsOneWidget);
      expect(find.text('Move-in inspection'), findsOneWidget);
      expect(find.text('Please check'), findsOneWidget);
      expect(find.text('Payment history certificate'), findsOneWidget);

      await tester.tap(find.text('Move-in inspection'));
      await settle(tester, andSettle: false);
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.byType(DocumentPreviewScreen), findsOneWidget);
      expect(find.byKey(const Key('doc-checked')), findsOneWidget);
      // Let the thumbnail renderer's 8 s timeout run out (the tile falls back to an icon).
      await tester.pump(const Duration(seconds: 9));
    });

    testWidgets(
      'phase 14 slice 4 #12: an ended home shows "Moved out {date} · read only" and lists its documents',
      (tester) async {
        _bigPhone(tester);
        fakePrinting();
        final adapter = FakeAdapter(
          (c) => switch (c.path) {
            '/tenant/accounts/overview' => (
              200,
              {
                'data': {
                  'balance': 0,
                  'credit': 0,
                  'depositHeld': 0,
                  'homes': 0,
                  'tenancies': [
                    {
                      ...tenancy('ty1', 't1', 'A1', 'Ivory Breeze'),
                      'status': 'ENDED',
                      'endDate': '2026-08-31',
                    },
                  ],
                  'openInvoices': [],
                  'accounts': [],
                },
              },
            ),
            final p when p.endsWith('/inspections') => (200, {'data': []}),
            _ => (200, 'not-a-pdf'),
          },
        );
        await pumpWithApi(
          tester,
          const TenantDocumentsScreen(),
          adapter: adapter,
          session: session(),
        );
        expect(find.text('A1, Acacia Heights'), findsOneWidget);
        expect(
          find.text('Ivory Breeze · Moved out 31 Aug 2026 · read only'),
          findsOneWidget,
        );
        expect(find.text('Lease agreement'), findsOneWidget);
        // Let the thumbnail renderer's 8 s timeout run out (the tile falls back to an icon).
        await tester.pump(const Duration(seconds: 9));
      },
    );

    testWidgets(
      'phase 14 slice 4: a person whose tenant accounts are all archived sees the clear empty state',
      (tester) async {
        _bigPhone(tester);
        final s = Map<String, Object?>.from(session());
        s['tenantOf'] = const <Object?>[];
        s['hasArchivedTenancies'] = true;

        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              sessionProvider.overrideWith(
                () => FixedSession(Session.fromJson(s)),
              ),
            ],
            child: Consumer(
              builder: (_, ref, _) => MaterialApp.router(
                theme: hodiTheme(Brightness.light),
                routerConfig: ref.watch(routerProvider),
              ),
            ),
          ),
        );
        await settle(tester);

        expect(
          find.text('You have no current homes on KodiHQ'),
          findsOneWidget,
        );
        expect(find.text('Sign out'), findsOneWidget);
      },
    );
  });
}

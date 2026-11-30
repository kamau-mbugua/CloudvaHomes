import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hodi/features/tenant/tenant_dashboard_screen.dart';

import '../helpers/app_harness.dart';
import '../helpers/fake_http.dart';
import 'home_switcher_test.dart' show tenancy;
import 'tenant_dashboard_test.dart' show account, session;

const _base = '/tenant/accounts/t1/tenancies/ty1/deposit-settlement';

Map<String, Object?> statement({
  String status = 'SENT_TO_TENANT',
  String sentAt = '2026-11-28T10:00:00.000Z',
  String? respondedAt,
  int damage = 500000,
  String? refundPaidAt,
  String? refundReference,
}) => {
  'id': 'ds1',
  'tenancyId': 'ty1',
  'status': status,
  'note': null,
  'sentAt': sentAt,
  'respondedAt': respondedAt,
  'disputeReason': null,
  'updatedAt': sentAt,
  'deductions': [
    {
      'id': 'd1',
      'kind': 'DAMAGE',
      'reason': 'Cracked kitchen tile',
      'amount': damage,
      'invoiceId': null,
      'invoiceNumber': null,
      'inspectionArea': 'Kitchen',
      'photoUploadId': null,
    },
  ],
  'held': 4000000,
  'deductionsTotal': damage,
  'refundDue': 4000000 - damage,
  'stillOwed': 0,
  'refundPaidAt': refundPaidAt,
  'refundReference': refundReference,
};

/// One ended home with Ivory Breeze; `onStatement` answers the deposit-settlement calls.
FakeAdapter adapterWith((int, Object?) Function(Call c) onStatement) {
  final ended = {
    ...tenancy('ty1', 't1', 'G1', 'Ivory Breeze'),
    'status': 'ENDED',
  };
  return FakeAdapter(
    (c) => switch (c.path) {
      '/tenant/accounts/overview' => (
        200,
        {
          'data': {
            'balance': 0,
            'credit': 0,
            'depositHeld': 4000000,
            'homes': 0,
            'tenancies': [ended],
            'openInvoices': [],
            'accounts': [account('t1', 'Ivory Breeze', 0)],
          },
        },
      ),
      '/tenant/accounts/overview/monthly' => (200, {'data': []}),
      '/tenant/accounts/overview/activity' => (200, {'data': []}),
      _ when c.path.startsWith(_base) => onStatement(c),
      _ when c.path.endsWith('/requests') => (
        200,
        {
          'data': [],
          'meta': {'page': 1, 'totalPages': 1},
        },
      ),
      _ when c.path.endsWith('/inspections') => (200, {'data': []}),
      _ => (404, errorBody('NOT_FOUND', 'nope')),
    },
  );
}

Future<void> pumpDashboard(WidgetTester tester, FakeAdapter adapter) async {
  await pumpWithApi(
    tester,
    const TenantDashboardScreen(),
    adapter: adapter,
    session: session(),
  );
  await tester.pumpAndSettle();
}

Future<void> scrollTo(WidgetTester tester, Finder f, {double by = 200}) async {
  await tester.scrollUntilVisible(
    f,
    by,
    scrollable: find.byType(Scrollable).first,
  );
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('15. shows the lines and the refund; I agree sends sentAt', (
    tester,
  ) async {
    var current = statement();
    final adapter = adapterWith((c) {
      if (c.method == 'POST' && c.path == '$_base/agree') {
        current = statement(
          status: 'AGREED',
          respondedAt: '2026-11-28T10:05:00.000Z',
        );
        return (200, {'data': current});
      }
      return (200, {'data': current});
    });
    await pumpDashboard(tester, adapter);

    // The to-do list (further down) asks the tenant to review it.
    await scrollTo(
      tester,
      find.textContaining('Review your deposit statement'),
    );
    await scrollTo(
      tester,
      find.byKey(const Key('deposit-statement-agree')),
      by: -200,
    );
    expect(find.text('Cracked kitchen tile'), findsOneWidget);
    expect(find.text('Refund due: KES 35,000.00'), findsOneWidget);

    await tester.tap(find.byKey(const Key('deposit-statement-agree')));
    await tester.pumpAndSettle();
    final agree = adapter.calls.singleWhere((c) => c.path == '$_base/agree');
    expect(agree.body, {'sentAt': '2026-11-28T10:00:00.000Z'});
    expect(find.text('You agreed on 28 Nov 2026.'), findsOneWidget);
    expect(find.byKey(const Key('deposit-statement-agree')), findsNothing);
  });

  testWidgets(
    '16. a short concern shows the field error; a valid one is sent as a dispute',
    (tester) async {
      var current = statement();
      final adapter = adapterWith((c) {
        if (c.method == 'POST' && c.path == '$_base/dispute') {
          current = statement(
            status: 'DISPUTED',
            respondedAt: '2026-11-28T11:00:00.000Z',
          );
          return (200, {'data': current});
        }
        return (200, {'data': current});
      });
      await pumpDashboard(tester, adapter);
      await scrollTo(tester, find.byKey(const Key('deposit-statement-raise')));
      await tester.tap(find.byKey(const Key('deposit-statement-raise')));
      await tester.pumpAndSettle();

      await tester.enterText(
        find.byKey(const Key('deposit-statement-concern')),
        'Too short',
      );
      await tester.tap(find.byKey(const Key('deposit-statement-send-concern')));
      await tester.pumpAndSettle();
      expect(
        find.text('Tell us what you disagree with (10 to 1000 characters).'),
        findsOneWidget,
      );
      expect(adapter.calls.where((c) => c.path == '$_base/dispute'), isEmpty);

      const reason = 'The tile was already cracked when I moved in.';
      await tester.enterText(
        find.byKey(const Key('deposit-statement-concern')),
        reason,
      );
      await tester.tap(find.byKey(const Key('deposit-statement-send-concern')));
      await tester.pumpAndSettle();
      final dispute = adapter.calls.singleWhere(
        (c) => c.path == '$_base/dispute',
      );
      expect(dispute.body, {
        'sentAt': '2026-11-28T10:00:00.000Z',
        'reason': reason,
      });
      expect(
        find.text(
          'You raised a concern on 28 Nov 2026. Ivory Breeze will be in touch.',
        ),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    '17. a changed statement reloads and asks the tenant to review it again',
    (tester) async {
      var current = statement();
      final adapter = adapterWith((c) {
        if (c.method == 'POST' && c.path == '$_base/agree') {
          // Staff edited and resent it while the page was open.
          current = statement(
            sentAt: '2026-11-29T09:00:00.000Z',
            damage: 800000,
          );
          return (
            409,
            errorBody(
              'DEPOSIT_SETTLEMENT_CHANGED',
              'The statement was updated. Please review it again.',
            ),
          );
        }
        return (200, {'data': current});
      });
      await pumpDashboard(tester, adapter);
      await scrollTo(tester, find.byKey(const Key('deposit-statement-agree')));
      await tester.tap(find.byKey(const Key('deposit-statement-agree')));
      await tester.pumpAndSettle();

      expect(
        find.text('The statement was updated. Please review it again.'),
        findsOneWidget,
      );
      expect(find.text('Refund due: KES 32,000.00'), findsOneWidget);
      expect(find.byKey(const Key('deposit-statement-agree')), findsOneWidget);
    },
  );

  testWidgets('18. no card when there is no statement', (tester) async {
    final adapter = adapterWith((_) => (200, {'data': null}));
    await pumpDashboard(tester, adapter);
    expect(find.text('Deposit statement'), findsNothing);
    expect(find.textContaining('Review your deposit statement'), findsNothing);
    expect(adapter.calls.where((c) => c.path == _base), hasLength(1));
  });

  testWidgets(
    'slice 2 #15. PAID card shows the refund amount, date and reference',
    (tester) async {
      final paid = statement(
        status: 'PAID',
        respondedAt: '2026-11-28T10:05:00.000Z',
        refundPaidAt: '2026-11-30T00:00:00.000Z',
        refundReference: 'QWE998877',
      );
      final adapter = adapterWith((_) => (200, {'data': paid}));
      await pumpDashboard(tester, adapter);

      await scrollTo(tester, find.byKey(const Key('deposit-statement-status')));
      expect(
        find.text(
          'Your refund of KES 35,000.00 was paid on 30 Nov 2026 (QWE998877).',
        ),
        findsOneWidget,
      );
      expect(find.byKey(const Key('deposit-statement-agree')), findsNothing);
    },
  );

  testWidgets(
    'slice 3 #13. APPROVED and PAID cards show Download move-out statement and call the PDF path',
    (tester) async {
      var current = statement(
        status: 'APPROVED',
        respondedAt: '2026-11-28T10:05:00.000Z',
      );
      final adapter = adapterWith((c) {
        if (c.path == '$_base/pdf') {
          return (200, Uint8List.fromList('%PDF-1.4\n%%EOF'.codeUnits));
        }
        return (200, {'data': current});
      });

      await pumpDashboard(tester, adapter);
      await scrollTo(tester, find.byKey(const Key('deposit-statement-pdf')));
      expect(find.text('Download move-out statement'), findsOneWidget);

      await tester.tap(find.byKey(const Key('deposit-statement-pdf')));
      await tester.pumpAndSettle();
      expect(adapter.calls.where((c) => c.path == '$_base/pdf'), hasLength(1));

      // Also shown on PAID, and calls the PDF path again.
      current = statement(
        status: 'PAID',
        respondedAt: '2026-11-28T10:05:00.000Z',
        refundPaidAt: '2026-11-30T00:00:00.000Z',
        refundReference: 'SJR4XK2L9P',
      );
      await pumpDashboard(tester, adapter);
      await scrollTo(tester, find.byKey(const Key('deposit-statement-pdf')));
      expect(find.text('Download move-out statement'), findsOneWidget);
      await tester.tap(find.byKey(const Key('deposit-statement-pdf')));
      await tester.pumpAndSettle();
      expect(adapter.calls.where((c) => c.path == '$_base/pdf'), hasLength(2));
    },
  );
}

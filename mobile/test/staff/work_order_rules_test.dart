import 'package:flutter_test/flutter_test.dart';
import 'package:hodi/features/staff/work_orders/work_order_rules.dart';

void main() {
  group('1. workOrderStatusMeta', () {
    test('every known status has the right label, tone and summary', () {
      final cases = <String, (String, String, String)>{
        'DRAFT': ('Draft', 'neutral', 'Not sent to the vendor yet.'),
        'SENT': ('Sent', 'warn', 'Waiting for your response.'),
        'QUOTED': ('Quoted', 'warn', 'Quote sent — waiting for approval.'),
        'APPROVED': ('Approved', 'ok', 'Quote approved — ready to start work.'),
        'IN_PROGRESS': ('In progress', 'warn', 'Work is underway.'),
        'DONE': (
          'Done',
          'ok',
          'Marked done — waiting for the property manager to verify.',
        ),
        'VERIFIED': ('Verified', 'ok', 'Work verified complete.'),
        'PAID': ('Paid', 'ok', 'Paid.'),
        'CANCELLED': (
          'Cancelled',
          'neutral',
          'This work order has been cancelled.',
        ),
      };
      for (final e in cases.entries) {
        final m = workOrderStatusMeta(e.key);
        expect(m.label, e.value.$1, reason: e.key);
        expect(m.tone, e.value.$2, reason: e.key);
        expect(m.summary, e.value.$3, reason: e.key);
      }
    });

    test('unknown status falls back cleanly', () {
      final m = workOrderStatusMeta('FUTURE_STATE');
      expect(m.label, 'FUTURE_STATE');
      expect(m.tone, 'neutral');
      expect(m.summary, '');
    });
  });

  group('2. workOrderDisplayAmount', () {
    test(
      'approved wins over quoted, quoted wins over agreed, all null -> null',
      () {
        expect(
          workOrderDisplayAmount(
            approvedAmount: 300000,
            quoteTotal: 250000,
            agreedAmount: 200000,
          ),
          300000,
        );
        expect(
          workOrderDisplayAmount(quoteTotal: 250000, agreedAmount: 200000),
          250000,
        );
        expect(workOrderDisplayAmount(agreedAmount: 200000), 200000);
        expect(workOrderDisplayAmount(), isNull);
      },
    );
  });

  group('3. isNewWorkOrderFormValid', () {
    test('rejects missing vendor', () {
      final r = isNewWorkOrderFormValid(
        vendorId: '   ',
        quoteRequired: true,
        agreedAmountShillings: '',
        instructions: '',
      );
      expect(r.valid, isFalse);
      expect(r.error, 'Choose a vendor.');
    });

    test('rejects instructions over 2,000 characters', () {
      final r = isNewWorkOrderFormValid(
        vendorId: 'v1',
        quoteRequired: true,
        agreedAmountShillings: '',
        instructions: 'a' * 2001,
      );
      expect(r.valid, isFalse);
      expect(r.error, 'Keep instructions to 2,000 characters or fewer.');
    });

    test('a quote needs no price', () {
      final r = isNewWorkOrderFormValid(
        vendorId: 'v1',
        quoteRequired: true,
        agreedAmountShillings: '',
        instructions: 'Fix pipe',
      );
      expect(r.valid, isTrue);
      expect(r.agreedAmountMinor, isNull);
    });

    test('fixed price rejects missing or non-amount', () {
      final missing = isNewWorkOrderFormValid(
        vendorId: 'v1',
        quoteRequired: false,
        agreedAmountShillings: '  ',
        instructions: '',
      );
      expect(missing.valid, isFalse);
      expect(missing.error, 'Enter an amount.');

      final bad = isNewWorkOrderFormValid(
        vendorId: 'v1',
        quoteRequired: false,
        agreedAmountShillings: 'abc',
        instructions: '',
      );
      expect(bad.valid, isFalse);
      expect(bad.error, isNotNull);
    });

    test('valid fixed price returns cents', () {
      final r = isNewWorkOrderFormValid(
        vendorId: 'v1',
        quoteRequired: false,
        agreedAmountShillings: '2,500.50',
        instructions: '',
      );
      expect(r.valid, isTrue);
      expect(r.agreedAmountMinor, 250050);
    });
  });

  group('4. workOrderLimitUi', () {
    test('quoted order caller can approve -> APPROVE_QUOTE', () {
      final ui = workOrderLimitUi(
        status: 'QUOTED',
        quoteRequired: true,
        quoteTotal: 4000000,
        canSend: false,
        canApproveQuote: true,
      );
      expect(ui.primaryAction, WorkOrderPrimaryAction.approveQuote);
      expect(ui.landlordBadge, isNull);
      expect(ui.showRecordLandlordAnswer, isFalse);
    });

    test('quoted order needing manager -> NEEDS_MANAGER', () {
      final ui = workOrderLimitUi(
        status: 'QUOTED',
        quoteRequired: true,
        quoteTotal: 4000000,
        canSend: false,
        canApproveQuote: true,
        needsApprover: true,
      );
      expect(ui.primaryAction, WorkOrderPrimaryAction.needsManager);
    });

    test(
      'quoted order waiting for landlord -> NONE + WAITING badge + record answer',
      () {
        final ui = workOrderLimitUi(
          status: 'QUOTED',
          quoteRequired: true,
          quoteTotal: 4000000,
          canSend: false,
          canApproveQuote: false,
          canRecordLandlordApproval: true,
          landlordApprovalStatus: 'PENDING',
          landlordRequestedAt: '2026-12-04T10:00:00.000Z',
        );
        expect(ui.primaryAction, WorkOrderPrimaryAction.none);
        expect(ui.landlordBadge?.kind, WorkOrderLandlordBadgeKind.waiting);
        expect(ui.landlordBadge?.requestedAt, '2026-12-04T10:00:00.000Z');
        expect(ui.showRecordLandlordAnswer, isTrue);
      },
    );

    test(
      'quoted order waiting for landlord offers no action, even to an approver',
      () {
        final ui = workOrderLimitUi(
          status: 'QUOTED',
          quoteRequired: true,
          quoteTotal: 4000000,
          canSend: false,
          canApproveQuote: true,
          landlordApprovalStatus: 'PENDING',
        );
        expect(ui.primaryAction, WorkOrderPrimaryAction.none);
      },
    );

    test(
      'quoted order declined by landlord -> APPROVE_QUOTE + DECLINED badge with note',
      () {
        final ui = workOrderLimitUi(
          status: 'QUOTED',
          quoteRequired: true,
          quoteTotal: 4000000,
          canSend: false,
          canApproveQuote: true,
          canRecordLandlordApproval: true,
          landlordApprovalStatus: 'DECLINED',
          landlordDecisionNote: 'Too expensive',
        );
        expect(ui.primaryAction, WorkOrderPrimaryAction.approveQuote);
        expect(ui.landlordBadge?.kind, WorkOrderLandlordBadgeKind.declined);
        expect(ui.landlordBadge?.note, 'Too expensive');
        expect(ui.showRecordLandlordAnswer, isTrue);
      },
    );

    test('draft needing manager -> NEEDS_MANAGER', () {
      final ui = workOrderLimitUi(
        status: 'DRAFT',
        quoteRequired: false,
        canSend: true,
        canApproveQuote: false,
        needsApprover: true,
      );
      expect(ui.primaryAction, WorkOrderPrimaryAction.needsManager);
    });

    test(
      'draft needing landlord -> ASK_LANDLORD without pending, NONE with pending, SEND once approved',
      () {
        final ask = workOrderLimitUi(
          status: 'DRAFT',
          quoteRequired: false,
          canSend: true,
          canApproveQuote: false,
          needsLandlordApproval: true,
        );
        expect(ask.primaryAction, WorkOrderPrimaryAction.askLandlord);
        expect(ask.landlordBadge, isNull);

        final pending = workOrderLimitUi(
          status: 'DRAFT',
          quoteRequired: false,
          canSend: true,
          canApproveQuote: false,
          needsLandlordApproval: true,
          landlordApprovalStatus: 'PENDING',
          landlordRequestedAt: '2026-12-04T10:00:00.000Z',
        );
        expect(pending.primaryAction, WorkOrderPrimaryAction.none);
        expect(pending.landlordBadge?.kind, WorkOrderLandlordBadgeKind.waiting);

        final approved = workOrderLimitUi(
          status: 'DRAFT',
          quoteRequired: false,
          canSend: true,
          canApproveQuote: false,
          needsLandlordApproval: false,
          landlordApprovalStatus: 'APPROVED',
          landlordDecidedAt: '2026-12-04T11:00:00.000Z',
        );
        expect(approved.primaryAction, WorkOrderPrimaryAction.send);
        expect(
          approved.landlordBadge?.kind,
          WorkOrderLandlordBadgeKind.approved,
        );
        expect(approved.landlordBadge?.decidedAt, '2026-12-04T11:00:00.000Z');
      },
    );
  });

  group('4b. workOrderLimitUi: no primary action', () {
    test('a draft the user cannot send', () {
      final ui = workOrderLimitUi(
        status: 'DRAFT',
        quoteRequired: false,
        canSend: false,
        canApproveQuote: true,
      );
      expect(ui.primaryAction, WorkOrderPrimaryAction.none);
    });

    test('a quoted order without a total', () {
      final ui = workOrderLimitUi(
        status: 'QUOTED',
        quoteRequired: true,
        canSend: false,
        canApproveQuote: true,
      );
      expect(ui.primaryAction, WorkOrderPrimaryAction.none);
    });

    test('a quoted order the user cannot approve', () {
      final ui = workOrderLimitUi(
        status: 'QUOTED',
        quoteRequired: true,
        quoteTotal: 450000,
        canSend: false,
        canApproveQuote: false,
      );
      expect(ui.primaryAction, WorkOrderPrimaryAction.none);
    });
  });

  group('verifyOwnerPaysLine', () {
    test('the approved amount wins over the agreed price', () {
      expect(
        verifyOwnerPaysLine(approvedAmount: 450000, agreedAmount: 300000),
        'The owner pays KES 4,500.00. To bill the tenant or an estate fund, or to change the amount, verify on the web.',
      );
    });

    test('the agreed price when nothing is approved, and no amount at all', () {
      expect(
        verifyOwnerPaysLine(agreedAmount: 300000),
        startsWith('The owner pays KES 3,000.00.'),
      );
      expect(
        verifyOwnerPaysLine(),
        'To bill the tenant or an estate fund, or to change the amount, verify on the web.',
      );
    });
  });

  group('5. hasOpenWorkOrder', () {
    test(
      'each final status is closed; an open status is open; falls back to row count',
      () {
        expect(
          hasOpenWorkOrder(
            loadedStatuses: const ['VERIFIED', 'PAID', 'CANCELLED'],
            rowOpenCount: 2,
          ),
          isFalse,
        );
        for (final openStatus in const [
          'DRAFT',
          'SENT',
          'QUOTED',
          'APPROVED',
          'IN_PROGRESS',
          'DONE',
        ]) {
          expect(
            hasOpenWorkOrder(loadedStatuses: [openStatus], rowOpenCount: 0),
            isTrue,
            reason: openStatus,
          );
        }
        expect(hasOpenWorkOrder(loadedStatuses: null, rowOpenCount: 1), isTrue);
        expect(
          hasOpenWorkOrder(loadedStatuses: null, rowOpenCount: 0),
          isFalse,
        );
        expect(
          hasOpenWorkOrder(loadedStatuses: null, rowOpenCount: null),
          isFalse,
        );
      },
    );
  });
}

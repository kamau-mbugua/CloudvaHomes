import { describe, expect, it } from 'vitest';
import {
  NO_PAYOUT_ACCOUNT_HINT,
  SECOND_APPROVER_BLOCK_TEXT,
  UNCERTAIN_PAYOUT_WARNING,
  WHOLE_SHILLINGS_ONLY_HINT,
  approvePreviewLines,
  blocksOneStepSettle,
  canDownloadSettlementPdf,
  checkDeductions,
  checkDisputeReason,
  checkRefundForm,
  checkResolutionNote,
  checkResolveRefundPayout,
  destinationReasonText,
  draftTotals,
  isEditable,
  isOpenWithTenant,
  mpesaRefundAvailability,
  needsAnotherRefundRecorder,
  refundPayoutStatusText,
  settlementOutcome,
  staffStatusText,
  tenantStatusText,
} from './settlement';

// 2026-11-26T21:30Z is already 27 Nov in Nairobi (UTC+3).
const LATE = '2026-11-26T21:30:00.000Z';

describe('settlementOutcome', () => {
  it('shows the refund, or what is still owed when deductions exceed the deposit', () => {
    expect(settlementOutcome({ refundDue: 3_000_000, stillOwed: 0 })).toBe('Refund due: KES 30,000.00');
    expect(settlementOutcome({ refundDue: 0, stillOwed: 25_000 })).toBe('Still owed: KES 250.00');
    expect(settlementOutcome({ refundDue: 0, stillOwed: 0 })).toBe('Refund due: KES 0.00');
  });
});

describe('status texts (slice 1 & slice 2 #14)', () => {
  it('describes each status for staff, including approved and paid texts, using the Nairobi day', () => {
    expect(staffStatusText({ status: 'DRAFT', sentAt: null, respondedAt: null, refundDue: 0 })).toMatch(/^Draft/);
    expect(staffStatusText({ status: 'SENT_TO_TENANT', sentAt: LATE, respondedAt: null, refundDue: 0 })).toBe(
      'Sent to the tenant on 27 Nov 2026. Waiting for their answer.',
    );
    expect(staffStatusText({ status: 'AGREED', sentAt: LATE, respondedAt: LATE, refundDue: 0 })).toBe(
      'Agreed by the tenant on 27 Nov 2026.',
    );
    expect(staffStatusText({ status: 'DISPUTED', sentAt: LATE, respondedAt: LATE, refundDue: 0 })).toBe(
      'The tenant raised a concern on 27 Nov 2026.',
    );
    expect(
      staffStatusText({
        status: 'APPROVED',
        sentAt: LATE,
        respondedAt: LATE,
        approvedByName: 'Jane Owner',
        approvedAt: LATE,
        refundDue: 3_000_000,
      }),
    ).toBe('Approved by Jane Owner on 27 Nov 2026.');
    expect(
      staffStatusText({
        status: 'PAID',
        sentAt: LATE,
        respondedAt: LATE,
        approvedByName: 'Jane Owner',
        approvedAt: LATE,
        refundDue: 3_000_000,
        refundPaidAt: '2026-11-30T00:00:00.000Z',
        refundMethod: 'MPESA',
        refundReference: 'QWE998877',
      }),
    ).toBe('Refund of KES 30,000.00 paid on 30 Nov 2026 (M-Pesa QWE998877).');
  });

  it('asks the tenant to answer only while it is with them, and includes reference & date when paid', () => {
    expect(tenantStatusText({ status: 'SENT_TO_TENANT', respondedAt: null, refundDue: 0 }, 'Acme')).toBeNull();
    expect(tenantStatusText({ status: 'AGREED', respondedAt: LATE, refundDue: 3_000_000 }, 'Acme')).toBe(
      'You agreed on 27 Nov 2026.',
    );
    expect(tenantStatusText({ status: 'DISPUTED', respondedAt: LATE, refundDue: 3_000_000 }, 'Acme')).toBe(
      'You raised a concern on 27 Nov 2026. Acme will be in touch.',
    );
    expect(
      tenantStatusText(
        {
          status: 'PAID',
          respondedAt: LATE,
          refundDue: 3_000_000,
          refundPaidAt: '2026-11-30T00:00:00.000Z',
          refundReference: 'QWE998877',
        },
        'Acme',
      ),
    ).toBe('Your refund of KES 30,000.00 was paid on 30 Nov 2026 (QWE998877).');
  });

  it('knows when the one-step settle waits (including APPROVED) and when it can still be edited', () => {
    expect(isOpenWithTenant(null)).toBe(false);
    expect(isOpenWithTenant({ status: 'DRAFT' })).toBe(false);
    expect(['SENT_TO_TENANT', 'AGREED', 'DISPUTED'].map((status) => isOpenWithTenant({ status } as never))).toEqual([
      true,
      true,
      true,
    ]);
    expect(blocksOneStepSettle({ status: 'APPROVED' })).toBe(true);
    expect(blocksOneStepSettle({ status: 'PAID' })).toBe(false);
    expect(isEditable(null)).toBe(true);
    expect(isEditable({ status: 'DISPUTED' })).toBe(true);
    expect(isEditable({ status: 'APPROVED' })).toBe(false);
  });
});

describe('14. approve preview lines and second-approver rule', () => {
  it('lists move-out charges invoice, deposit allocation targets, and refund due', () => {
    expect(
      approvePreviewLines({
        held: 4_000_000,
        deductionsTotal: 1_000_000,
        refundDue: 3_000_000,
        stillOwed: 0,
        deductions: [
          {
            id: 'd1',
            kind: 'DAMAGE',
            reason: 'Tile',
            amount: 500_000,
            invoiceId: null,
            invoiceNumber: null,
            inspectionArea: 'Kitchen',
            photoUploadId: null,
          },
          {
            id: 'd2',
            kind: 'CLEANING',
            reason: 'Clean',
            amount: 200_000,
            invoiceId: null,
            invoiceNumber: null,
            inspectionArea: null,
            photoUploadId: null,
          },
          {
            id: 'd3',
            kind: 'UNPAID_INVOICE',
            reason: 'Water',
            amount: 300_000,
            invoiceId: 'inv-1',
            invoiceNumber: 'INV-2026-000012',
            inspectionArea: null,
            photoUploadId: null,
          },
        ],
      }),
    ).toEqual([
      'Invoice the move-out charges (KES 7,000.00)',
      'Use KES 10,000.00 of the deposit to pay INV-2026-000012 and the move-out charges invoice',
      'Refund due: KES 30,000.00',
    ]);
  });

  it('shows still owed when deductions exceed the deposit', () => {
    expect(
      approvePreviewLines({
        held: 200_000,
        deductionsTotal: 500_000,
        refundDue: 0,
        stillOwed: 300_000,
        deductions: [
          {
            id: 'd1',
            kind: 'DAMAGE',
            reason: 'Broken door',
            amount: 500_000,
            invoiceId: null,
            invoiceNumber: null,
            inspectionArea: null,
            photoUploadId: null,
          },
        ],
      }),
    ).toEqual([
      'Invoice the move-out charges (KES 5,000.00)',
      'Use KES 2,000.00 of the deposit to pay the move-out charges invoice',
      'Still owed: KES 3,000.00',
    ]);
  });

  it('blocks recording the refund when the second-approver setting is on and the viewer approved it', () => {
    expect(SECOND_APPROVER_BLOCK_TEXT).toBe('Someone else must record this refund.');
    expect(
      needsAnotherRefundRecorder(
        { approvedById: 'user-1' },
        { depositRefundSecondApprover: true, viewerUserId: 'user-1' },
      ),
    ).toBe(true);
    expect(
      needsAnotherRefundRecorder(
        { approvedById: 'user-1' },
        { depositRefundSecondApprover: true, viewerUserId: 'user-2' },
      ),
    ).toBe(false);
    expect(
      needsAnotherRefundRecorder(
        { approvedById: 'user-1' },
        { depositRefundSecondApprover: false, viewerUserId: 'user-1' },
      ),
    ).toBe(false);
  });

  it('validates resolution notes and refund form dates/references', () => {
    expect(checkResolutionNote('too short')).toBeTruthy();
    expect(checkResolutionNote('Agreed by phone with the tenant.')).toBeNull();

    expect(
      checkRefundForm(
        { method: 'MPESA', reference: ' ', paidOn: '2026-11-30' },
        '2026-11-28T10:00:00.000Z',
      ),
    ).toEqual({ ok: false, errors: { reference: 'Enter a reference (1 to 60 characters).' } });
    expect(
      checkRefundForm(
        { method: 'MPESA', reference: 'QWE123', paidOn: '2026-11-27' },
        '2026-11-28T10:00:00.000Z',
      ),
    ).toEqual({
      ok: false,
      errors: { paidOn: 'The payment date can’t be before it was approved (28 Nov 2026).' },
    });
  });
});

describe('checkDeductions', () => {
  it('parses good lines and keeps their links', () => {
    expect(
      checkDeductions([
        { kind: 'DAMAGE', reason: ' Tile ', amount: '5,000', inspectionArea: 'Kitchen', photoUploadId: 'up-1' },
        { kind: 'UNPAID_INVOICE', reason: 'Water', amount: '300.50', invoiceId: 'inv-1' },
      ]),
    ).toEqual({
      ok: true,
      deductions: [
        { kind: 'DAMAGE', reason: 'Tile', amount: 500_000, inspectionArea: 'Kitchen', photoUploadId: 'up-1' },
        { kind: 'UNPAID_INVOICE', reason: 'Water', amount: 30_050, invoiceId: 'inv-1' },
      ],
    });
  });

  it('flags a missing reason and a zero or unreadable amount, per line', () => {
    const r = checkDeductions([
      { kind: 'CLEANING', reason: '', amount: '100' },
      { kind: 'OTHER', reason: 'x', amount: '0' },
      { kind: 'OTHER', reason: 'y', amount: 'abc' },
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors[0]).toEqual({ reason: 'Give a reason.' });
      expect(r.errors[1]?.amount).toBe('Enter an amount above zero.');
      expect(r.errors[2]?.amount).toBeTruthy();
    }
  });

  it('refuses more than 50 lines', () => {
    const many = Array.from({ length: 51 }, () => ({ kind: 'OTHER' as const, reason: 'x', amount: '1' }));
    expect(checkDeductions(many)).toEqual({ ok: false, errors: {}, general: 'At most 50 lines.' });
  });
});

describe('draftTotals and checkDisputeReason', () => {
  it('totals the lines being typed against the deposit', () => {
    expect(draftTotals([{ kind: 'OTHER', reason: 'x', amount: '1,000' }, { kind: 'OTHER', reason: 'y', amount: '' }], 400_000)).toEqual({
      deductionsTotal: 100_000, refundDue: 300_000, stillOwed: 0,
    });
    expect(draftTotals([{ kind: 'OTHER', reason: 'x', amount: '5,000' }], 400_000).stillOwed).toBe(100_000);
  });

  it('needs 10 to 1000 characters for a concern', () => {
    expect(checkDisputeReason('Too short')).toBeTruthy();
    expect(checkDisputeReason('The tile was cracked before.')).toBeNull();
    expect(checkDisputeReason('x'.repeat(1001))).toBeTruthy();
  });
});

describe('slice 3 #12. M-Pesa refund payout states, destination reasons, and button visibility', () => {
  it('describes sending, unconfirmed, and failed payout states', () => {
    expect(
      refundPayoutStatusText({
        state: 'PENDING',
        amount: 3_000_000,
        phoneMasked: '07•••123',
        resultDesc: null,
      }),
    ).toBe('Sending KES 30,000.00 to 07•••123…');
    expect(
      refundPayoutStatusText({
        state: 'UNCERTAIN',
        amount: 3_000_000,
        phoneMasked: '07•••123',
        resultDesc: 'Lost contact',
      }),
    ).toBe(UNCERTAIN_PAYOUT_WARNING);
    expect(
      refundPayoutStatusText({
        state: 'FAILED',
        amount: 3_000_000,
        phoneMasked: '07•••123',
        resultDesc: 'The balance is insufficient for the transaction.',
      }),
    ).toBe('The balance is insufficient for the transaction.');
    expect(
      refundPayoutStatusText({
        state: 'SUCCESS',
        amount: 3_000_000,
        phoneMasked: '07•••123',
        resultDesc: null,
      }),
    ).toBeNull();
  });

  it('formats destination reasons for disallowed choices and null for allowed ones', () => {
    expect(destinationReasonText({ allowed: true, reason: null })).toBeNull();
    expect(
      destinationReasonText({
        allowed: false,
        reason: 'Changed by staff on 2026-11-28; available from 2026-12-05',
      }),
    ).toBe('Changed by staff on 2026-11-28; available from 2026-12-05');
    expect(
      destinationReasonText({
        allowed: false,
        reason: 'Entered by staff, not by the tenant',
      }),
    ).toBe('Entered by staff, not by the tenant');
  });

  it('shows Send refund by M-Pesa only when approved, whole shillings, B2C configured, not open, and allowed by second-approver', () => {
    const approved = { status: 'APPROVED' as const, refundDue: 3_000_000, approvedById: 'u1' };
    expect(
      mpesaRefundAvailability({ settlement: approved, payoutAccount: true }, 'u2'),
    ).toEqual({ canSend: true, reason: null });

    // Cents -> hidden with whole-shillings hint.
    expect(
      mpesaRefundAvailability(
        { settlement: { ...approved, refundDue: 3_000_050 }, payoutAccount: true },
        'u2',
      ),
    ).toEqual({ canSend: false, reason: WHOLE_SHILLINGS_ONLY_HINT });

    // No B2C account -> hidden with setup hint.
    expect(
      mpesaRefundAvailability({ settlement: approved, payoutAccount: false }, 'u2'),
    ).toEqual({ canSend: false, reason: NO_PAYOUT_ACCOUNT_HINT });

    // Second-approver on and viewer is approver -> hidden (top-level block text replaces buttons).
    expect(
      mpesaRefundAvailability(
        { settlement: approved, payoutAccount: true, depositRefundSecondApprover: true },
        'u1',
      ),
    ).toEqual({ canSend: false, reason: null });

    // Open payout (PENDING / UNCERTAIN) -> hidden while in flight; FAILED -> shown again!
    expect(
      mpesaRefundAvailability(
        { settlement: approved, payoutAccount: true, refundPayout: { state: 'PENDING' } },
        'u2',
      ),
    ).toEqual({ canSend: false, reason: null });
    expect(
      mpesaRefundAvailability(
        { settlement: approved, payoutAccount: true, refundPayout: { state: 'FAILED' } },
        'u2',
      ),
    ).toEqual({ canSend: true, reason: null });

    expect(canDownloadSettlementPdf({ status: 'AGREED' })).toBe(false);
    expect(canDownloadSettlementPdf({ status: 'APPROVED' })).toBe(true);
    expect(canDownloadSettlementPdf({ status: 'PAID' })).toBe(true);

    expect(
      checkResolveRefundPayout({ outcome: 'PAID', receipt: 'bad', note: 'ok note' }),
    ).toEqual({ ok: false, errors: { receipt: 'Enter the M-Pesa receipt, e.g. SJR4XK2L9P.' } });
    expect(
      checkResolveRefundPayout({ outcome: 'PAID', receipt: 'sjr4xk2l9p', note: 'Confirmed' }),
    ).toEqual({ ok: true, body: { outcome: 'PAID', receipt: 'SJR4XK2L9P', note: 'Confirmed' } });
  });
});

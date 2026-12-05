import { describe, expect, it } from 'vitest';
import { workOrderLimitUi } from './workOrderLimitRules';

function baseWo(overrides: Partial<Parameters<typeof workOrderLimitUi>[0]> = {}) {
  return {
    status: 'QUOTED' as const,
    quoteRequired: true,
    quoteTotal: 4_000_000,
    canSend: false,
    canApproveQuote: true,
    needsApprover: false,
    needsLandlordApproval: false,
    canRecordLandlordApproval: false,
    landlordApproval: null,
    ...overrides,
  };
}

describe('workOrderLimitUi', () => {
  it('shows Approve quote when caller can approve and nothing is waiting on the landlord', () => {
    expect(workOrderLimitUi(baseWo())).toEqual({
      primaryAction: { kind: 'APPROVE_QUOTE' },
      landlordBadge: null,
      showRecordLandlordAnswer: false,
    });
  });

  it('replaces Approve with Needs a manager when needsApprover is true', () => {
    expect(workOrderLimitUi(baseWo({ needsApprover: true }))).toEqual({
      primaryAction: { kind: 'NEEDS_MANAGER' },
      landlordBadge: null,
      showRecordLandlordAnswer: false,
    });
  });

  it('shows Waiting for the landlord badge and Record answer for approvers when PENDING', () => {
    expect(
      workOrderLimitUi(
        baseWo({
          canApproveQuote: false,
          canRecordLandlordApproval: true,
          landlordApproval: {
            status: 'PENDING',
            amount: 4_000_000,
            requestedAt: '2026-12-04T10:00:00.000Z',
            requestedBy: { id: 'u-1', name: 'Amina' },
            decidedAt: null,
            decisionNote: null,
            decidedBy: null,
            recordedBy: null,
          },
        }),
      ),
    ).toEqual({
      primaryAction: { kind: 'NONE' },
      landlordBadge: { kind: 'WAITING', requestedAt: '2026-12-04T10:00:00.000Z' },
      showRecordLandlordAnswer: true,
    });
  });

  it('shows Landlord declined badge with note and lets staff ask again or record answer', () => {
    expect(
      workOrderLimitUi(
        baseWo({
          canApproveQuote: true,
          canRecordLandlordApproval: true,
          landlordApproval: {
            status: 'DECLINED',
            amount: 4_000_000,
            requestedAt: '2026-12-04T10:00:00.000Z',
            requestedBy: null,
            decidedAt: '2026-12-04T11:00:00.000Z',
            decisionNote: 'Too expensive',
            decidedBy: { id: 'l-1', name: 'John' },
            recordedBy: null,
          },
        }),
      ),
    ).toEqual({
      primaryAction: { kind: 'APPROVE_QUOTE' },
      landlordBadge: { kind: 'DECLINED', note: 'Too expensive' },
      showRecordLandlordAnswer: true,
    });
  });

  it('shows Ask the landlord instead of Send for agreed-amount drafts needing landlord approval', () => {
    expect(
      workOrderLimitUi(
        baseWo({
          status: 'DRAFT',
          quoteRequired: false,
          quoteTotal: null,
          canSend: true,
          canApproveQuote: false,
          needsLandlordApproval: true,
        }),
      ),
    ).toEqual({
      primaryAction: { kind: 'ASK_LANDLORD' },
      landlordBadge: null,
      showRecordLandlordAnswer: false,
    });

    // Once approved by the landlord (needsLandlordApproval = false), Send is shown.
    expect(
      workOrderLimitUi(
        baseWo({
          status: 'DRAFT',
          quoteRequired: false,
          quoteTotal: null,
          canSend: true,
          canApproveQuote: false,
          needsLandlordApproval: false,
          landlordApproval: {
            status: 'APPROVED',
            amount: 4_000_000,
            requestedAt: '2026-12-04T10:00:00.000Z',
            requestedBy: null,
            decidedAt: '2026-12-04T11:00:00.000Z',
            decisionNote: 'Go ahead',
            decidedBy: { id: 'l-1', name: 'John' },
            recordedBy: null,
          },
        }),
      ),
    ).toEqual({
      primaryAction: { kind: 'SEND' },
      landlordBadge: { kind: 'APPROVED', decidedAt: '2026-12-04T11:00:00.000Z' },
      showRecordLandlordAnswer: false,
    });
  });
});

import type { WorkOrderItem } from './types';

export type WorkOrderActionControl =
  | { kind: 'SEND' }
  | { kind: 'ASK_LANDLORD' }
  | { kind: 'APPROVE_QUOTE' }
  | { kind: 'NEEDS_MANAGER' }
  | { kind: 'NONE' };

export type WorkOrderLandlordBadge =
  | { kind: 'WAITING'; requestedAt: string | null }
  | { kind: 'DECLINED'; note: string | null }
  | { kind: 'APPROVED'; decidedAt: string | null }
  | null;

export interface WorkOrderLimitUiState {
  primaryAction: WorkOrderActionControl;
  landlordBadge: WorkOrderLandlordBadge;
  showRecordLandlordAnswer: boolean;
}

/**
 * Pure UI decision helper for work-order approval limits (phase 18, slice 3).
 * Decides which primary action button/message and landlord-approval badge appear on a work order.
 */
export function workOrderLimitUi(
  wo: Pick<
    WorkOrderItem,
    | 'status'
    | 'quoteRequired'
    | 'quoteTotal'
    | 'canSend'
    | 'canApproveQuote'
    | 'needsApprover'
    | 'needsLandlordApproval'
    | 'canRecordLandlordApproval'
    | 'landlordApproval'
  >,
): WorkOrderLimitUiState {
  const la = wo.landlordApproval ?? null;

  let landlordBadge: WorkOrderLandlordBadge = null;
  if (la?.status === 'PENDING') {
    landlordBadge = { kind: 'WAITING', requestedAt: la.requestedAt };
  } else if (la?.status === 'DECLINED') {
    landlordBadge = { kind: 'DECLINED', note: la.decisionNote };
  } else if (la?.status === 'APPROVED') {
    landlordBadge = { kind: 'APPROVED', decidedAt: la.decidedAt };
  }

  let primaryAction: WorkOrderActionControl = { kind: 'NONE' };
  if (wo.status === 'DRAFT' && wo.canSend) {
    if (wo.needsApprover) {
      primaryAction = { kind: 'NEEDS_MANAGER' };
    } else if (wo.needsLandlordApproval) {
      primaryAction = la?.status === 'PENDING' ? { kind: 'NONE' } : { kind: 'ASK_LANDLORD' };
    } else {
      primaryAction = { kind: 'SEND' };
    }
  } else if (wo.status === 'QUOTED' && wo.quoteTotal !== null) {
    if (la?.status === 'PENDING') {
      primaryAction = { kind: 'NONE' };
    } else if (wo.needsApprover) {
      primaryAction = { kind: 'NEEDS_MANAGER' };
    } else if (wo.canApproveQuote) {
      primaryAction = { kind: 'APPROVE_QUOTE' };
    }
  }

  return {
    primaryAction,
    landlordBadge,
    showRecordLandlordAnswer: Boolean(wo.canRecordLandlordApproval),
  };
}

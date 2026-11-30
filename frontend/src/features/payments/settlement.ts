/**
 * Phase 14: the move-out deposit statement (`/tenancies/:id/deposit-settlement`, and the tenant
 * portal's copy). Types, labels, approval previews, M-Pesa refund payout state helpers, and
 * validation shared across web views. Amounts are integer minor units.
 */
import { formatDay, todayInNairobi } from '../../lib/dates';
import { formatKES, parseAmount } from '../../lib/money';

export type SettlementStatus = 'DRAFT' | 'SENT_TO_TENANT' | 'AGREED' | 'DISPUTED' | 'APPROVED' | 'PAID';
export type DeductionKind = 'DAMAGE' | 'CLEANING' | 'UNPAID_INVOICE' | 'OTHER';
export type RefundMethod = 'MPESA' | 'BANK' | 'CASH' | 'CHEQUE';
export type RefundPayoutState = 'PENDING' | 'SUCCESS' | 'FAILED' | 'UNCERTAIN';
export type RefundDestinationKind = 'TENANT_PHONE' | 'FORWARDING_PHONE';

export interface Deduction {
  id: string;
  kind: DeductionKind;
  reason: string;
  amount: number;
  invoiceId: string | null;
  invoiceNumber: string | null;
  inspectionArea: string | null;
  photoUploadId: string | null;
}

export interface DepositSettlement {
  id: string;
  tenancyId: string;
  status: SettlementStatus;
  note: string | null;
  sentAt: string | null;
  respondedAt: string | null;
  disputeReason: string | null;
  updatedAt: string;
  deductions: Deduction[];
  held: number;
  deductionsTotal: number;
  refundDue: number;
  stillOwed: number;
  approvedById?: string | null;
  approvedByName?: string | null;
  approvedAt?: string | null;
  resolutionNote?: string | null;
  chargesInvoiceId?: string | null;
  chargesInvoiceNumber?: string | null;
  appliedPaymentId?: string | null;
  appliedPaymentNumber?: string | null;
  refundAmount?: number | null;
  refundPaidAt?: string | null;
  refundPaidById?: string | null;
  refundMethod?: RefundMethod | null;
  refundReference?: string | null;
}

export interface RefundPayout {
  state: RefundPayoutState;
  amount: number;
  phoneMasked: string;
  receipt: string | null;
  resultDesc: string | null;
  createdAt: string;
}

export interface RefundDestination {
  to: RefundDestinationKind;
  phoneMasked: string | null;
  allowed: boolean;
  reason: string | null;
}

export interface DamageSuggestion {
  area: string;
  moveInCondition: string | null;
  moveOutCondition: string | null;
  note: string | null;
  photoUploadIds: string[];
}

export interface UnpaidInvoiceSuggestion {
  id: string;
  number: string;
  dueDate: string;
  balance: number;
}

export interface SettlementEnvelope {
  settlement: DepositSettlement | null;
  depositHeld: number;
  depositRefundSecondApprover?: boolean;
  payoutAccount?: boolean;
  needsFinalBill?: boolean;
  refundPayout?: RefundPayout | null;
  refundDestinations?: RefundDestination[];
  suggestions: { damage: DamageSuggestion[]; unpaidInvoices: UnpaidInvoiceSuggestion[] };
}

export const MAX_DEDUCTIONS = 50;
export const NOTICE_APPROVE_HINT = 'Approve after the tenant moves out.';
export const SECOND_APPROVER_BLOCK_TEXT = 'Someone else must record this refund.';
export const UNCERTAIN_PAYOUT_WARNING =
  'M-Pesa didn’t confirm. Check the B2C statement before doing anything.';
export const WHOLE_SHILLINGS_ONLY_HINT = 'M-Pesa sends whole shillings only.';
export const NO_PAYOUT_ACCOUNT_HINT = 'Set up M-Pesa payouts in Settings to send refunds.';
export const NEEDS_FINAL_BILL_HINT =
  'Issue the final bill first, so its charges can be deducted.';

/** An ISO timestamp as the Nairobi calendar day, e.g. "26 Nov 2026". */
export function nairobiDay(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : formatDay(todayInNairobi(d));
}

export const DEDUCTION_KIND: Record<DeductionKind, string> = {
  DAMAGE: 'Damage',
  CLEANING: 'Cleaning',
  UNPAID_INVOICE: 'Unpaid invoice',
  OTHER: 'Other',
};

export const SETTLEMENT_STATUS: Record<SettlementStatus, string> = {
  DRAFT: 'Draft',
  SENT_TO_TENANT: 'With the tenant',
  AGREED: 'Agreed',
  DISPUTED: 'Disputed',
  APPROVED: 'Approved',
  PAID: 'Paid',
};

export const REFUND_METHOD: Record<RefundMethod, string> = {
  MPESA: 'M-Pesa',
  BANK: 'Bank',
  CASH: 'Cash',
  CHEQUE: 'Cheque',
};

export const REFUND_DESTINATION_LABEL: Record<RefundDestinationKind, string> = {
  TENANT_PHONE: 'Tenant’s phone on file',
  FORWARDING_PHONE: 'Forwarding phone from move-out notice',
};

/** Statuses in which the statement is with the tenant (awaiting agreement or under review). */
export function isOpenWithTenant(s: Pick<DepositSettlement, 'status'> | null | undefined): boolean {
  return !!s && (s.status === 'SENT_TO_TENANT' || s.status === 'AGREED' || s.status === 'DISPUTED');
}

/** While a statement is with the tenant or approved, the one-step "Settle deposit" waits (server 409). */
export function blocksOneStepSettle(s: Pick<DepositSettlement, 'status'> | null | undefined): boolean {
  return isOpenWithTenant(s) || s?.status === 'APPROVED';
}

/** Staff can still change it (approved and paid ones are final). */
export function isEditable(s: Pick<DepositSettlement, 'status'> | null | undefined): boolean {
  return !s || s.status === 'DRAFT' || isOpenWithTenant(s);
}

/** Move-out statement PDF is available once approved or paid. */
export function canDownloadSettlementPdf(
  s: Pick<DepositSettlement, 'status'> | null | undefined,
): boolean {
  return s?.status === 'APPROVED' || s?.status === 'PAID';
}

/** True while an M-Pesa refund payout is in flight (`PENDING`) or unconfirmed (`UNCERTAIN`). */
export function isRefundPayoutOpen(
  p: Pick<RefundPayout, 'state'> | null | undefined,
): boolean {
  return p?.state === 'PENDING' || p?.state === 'UNCERTAIN';
}

/** Status line for an M-Pesa refund payout (`PENDING`, `UNCERTAIN`, `FAILED`). */
export function refundPayoutStatusText(
  p: Pick<RefundPayout, 'state' | 'amount' | 'phoneMasked' | 'resultDesc'> | null | undefined,
): string | null {
  if (!p) return null;
  switch (p.state) {
    case 'PENDING':
      return `Sending ${formatKES(p.amount)} to ${p.phoneMasked}…`;
    case 'UNCERTAIN':
      return UNCERTAIN_PAYOUT_WARNING;
    case 'FAILED':
      return p.resultDesc || 'M-Pesa didn’t send the refund.';
    case 'SUCCESS':
      return null;
  }
}

/** Reason why a destination choice is disabled, or null when allowed. */
export function destinationReasonText(d: Pick<RefundDestination, 'allowed' | 'reason'>): string | null {
  return d.allowed ? null : d.reason || 'Not available for M-Pesa refunds.';
}

/**
 * Decides whether **Send refund by M-Pesa** is shown on an approved settlement, and if hidden
 * because of whole-shilling or missing-B2C-account rules, returns the explanation line to show.
 */
export function mpesaRefundAvailability(
  env: {
    settlement: Pick<DepositSettlement, 'status' | 'refundDue' | 'approvedById'> | null;
    payoutAccount?: boolean;
    depositRefundSecondApprover?: boolean;
    refundPayout?: Pick<RefundPayout, 'state'> | null;
  },
  viewerUserId: string | null | undefined,
): { canSend: boolean; reason: string | null } {
  const s = env.settlement;
  if (!s || s.status !== 'APPROVED' || s.refundDue <= 0) {
    return { canSend: false, reason: null };
  }
  if (isRefundPayoutOpen(env.refundPayout)) {
    return { canSend: false, reason: null };
  }
  if (
    needsAnotherRefundRecorder(s, {
      depositRefundSecondApprover: Boolean(env.depositRefundSecondApprover),
      viewerUserId,
    })
  ) {
    return { canSend: false, reason: null };
  }
  if (s.refundDue % 100 !== 0) {
    return { canSend: false, reason: WHOLE_SHILLINGS_ONLY_HINT };
  }
  if (!env.payoutAccount) {
    return { canSend: false, reason: NO_PAYOUT_ACCOUNT_HINT };
  }
  return { canSend: true, reason: null };
}

/** The bottom line, as staff and the tenant read it. */
export function settlementOutcome(a: { refundDue: number; stillOwed: number }): string {
  return a.stillOwed > 0 ? `Still owed: ${formatKES(a.stillOwed)}` : `Refund due: ${formatKES(a.refundDue)}`;
}

/** Plain-English list of invoice targets ("INV-001 and the move-out charges invoice"). */
function joinTargets(items: string[]): string {
  if (items.length <= 1) return items[0] ?? 'the invoices';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * Confirmation lines shown before approving a deposit settlement:
 * - "Invoice the move-out charges (KES …)"
 * - "Use KES … of the deposit to pay {invoice numbers}"
 * - "Refund due: KES …" or "Still owed: KES …"
 */
export function approvePreviewLines(
  s: Pick<DepositSettlement, 'held' | 'deductionsTotal' | 'refundDue' | 'stillOwed' | 'deductions'>,
): string[] {
  const lines: string[] = [];
  const chargesTotal = s.deductions
    .filter((d) => d.kind !== 'UNPAID_INVOICE')
    .reduce((sum, d) => sum + d.amount, 0);
  if (chargesTotal > 0) {
    lines.push(`Invoice the move-out charges (${formatKES(chargesTotal)})`);
  }

  let remaining = Math.max(0, s.held);
  const targets: string[] = [];
  for (const d of s.deductions) {
    if (d.kind !== 'UNPAID_INVOICE') continue;
    const used = Math.min(remaining, d.amount);
    if (used > 0) {
      targets.push(d.invoiceNumber ?? 'unpaid invoice');
      remaining -= used;
    }
  }
  if (chargesTotal > 0 && remaining > 0) {
    targets.push('the move-out charges invoice');
    remaining -= Math.min(remaining, chargesTotal);
  }
  const toApply = Math.min(Math.max(0, s.held), s.deductionsTotal);
  if (toApply > 0) {
    lines.push(`Use ${formatKES(toApply)} of the deposit to pay ${joinTargets(targets)}`);
  }

  lines.push(settlementOutcome(s));
  return lines;
}

/** True when the org requires a second person for refunds and the viewer approved this settlement. */
export function needsAnotherRefundRecorder(
  s: Pick<DepositSettlement, 'approvedById'>,
  opts: { depositRefundSecondApprover: boolean; viewerUserId: string | null | undefined },
): boolean {
  return Boolean(
    opts.depositRefundSecondApprover &&
      s.approvedById &&
      opts.viewerUserId &&
      s.approvedById === opts.viewerUserId,
  );
}

/** Where the statement stands, for staff. */
export function staffStatusText(s: {
  status: SettlementStatus;
  sentAt: string | null;
  respondedAt: string | null;
  approvedByName?: string | null;
  approvedAt?: string | null;
  refundDue?: number;
  refundPaidAt?: string | null;
  refundMethod?: RefundMethod | null;
  refundReference?: string | null;
}): string {
  const on = nairobiDay;
  switch (s.status) {
    case 'DRAFT':
      return 'Draft. The tenant can’t see it until you send it.';
    case 'SENT_TO_TENANT':
      return `Sent to the tenant on ${on(s.sentAt)}. Waiting for their answer.`;
    case 'AGREED':
      return `Agreed by the tenant on ${on(s.respondedAt)}.`;
    case 'DISPUTED':
      return `The tenant raised a concern on ${on(s.respondedAt)}.`;
    case 'APPROVED': {
      const day = on(s.approvedAt);
      if (s.approvedByName && day) return `Approved by ${s.approvedByName} on ${day}.`;
      if (day) return `Approved on ${day}.`;
      return 'Approved.';
    }
    case 'PAID': {
      const refundDue = s.refundDue ?? 0;
      if (refundDue > 0 && s.refundPaidAt && s.refundReference) {
        const method = s.refundMethod ? `${REFUND_METHOD[s.refundMethod] ?? s.refundMethod} ` : '';
        return `Refund of ${formatKES(refundDue)} paid on ${on(s.refundPaidAt)} (${method}${s.refundReference}).`;
      }
      if (s.refundDue === 0 && s.approvedAt) {
        const day = on(s.approvedAt);
        return s.approvedByName
          ? `Approved by ${s.approvedByName} on ${day}. No refund due.`
          : `Approved on ${day}. No refund due.`;
      }
      return 'Refund paid.';
    }
  }
}

/** Where the statement stands, for the tenant. Null when they still need to answer. */
export function tenantStatusText(
  s: {
    status: SettlementStatus;
    respondedAt: string | null;
    disputeReason?: string | null;
    refundDue?: number;
    refundPaidAt?: string | null;
    refundReference?: string | null;
  },
  orgName: string,
): string | null {
  const on = nairobiDay(s.respondedAt);
  switch (s.status) {
    case 'SENT_TO_TENANT':
      return null;
    case 'AGREED':
      return `You agreed on ${on}.`;
    case 'DISPUTED':
      return `You raised a concern on ${on}. ${orgName} will be in touch.`;
    case 'APPROVED':
      return on && !s.disputeReason
        ? `You agreed on ${on}. Your refund is being prepared.`
        : 'Your deposit settlement is approved. Your refund is being prepared.';
    case 'PAID':
      if ((s.refundDue ?? 0) > 0 && s.refundPaidAt && s.refundReference) {
        return `Your refund of ${formatKES(s.refundDue ?? 0)} was paid on ${nairobiDay(s.refundPaidAt)} (${s.refundReference}).`;
      }
      if (s.refundDue === 0) return 'Your deposit settlement is complete.';
      return 'Your refund has been paid.';
    default:
      return null;
  }
}

/** A dispute reason, as the server checks it. */
export function checkDisputeReason(text: string): string | null {
  const n = text.trim().length;
  return n < 10 || n > 1000 ? 'Tell us what you disagree with (10 to 1000 characters).' : null;
}

/** Resolution note required when approving without the tenant's agreement (10–1000 chars). */
export function checkResolutionNote(text: string): string | null {
  const n = text.trim().length;
  return n < 10 || n > 1000
    ? 'Explain why you are approving without the tenant’s agreement (10 to 1000 characters).'
    : null;
}

/** Manual refund recording form check. */
export function checkRefundForm(
  draft: { method: RefundMethod; reference: string; paidOn: string },
  approvedAt?: string | null,
): { ok: true; body: { method: RefundMethod; reference: string; paidOn: string } } | { ok: false; errors: { reference?: string; paidOn?: string } } {
  const errors: { reference?: string; paidOn?: string } = {};
  const reference = draft.reference.trim();
  if (reference.length < 1 || reference.length > 60) {
    errors.reference = 'Enter a reference (1 to 60 characters).';
  }
  const today = todayInNairobi();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.paidOn)) {
    errors.paidOn = 'Choose the date the refund was paid.';
  } else if (draft.paidOn > today) {
    errors.paidOn = 'The payment date can’t be in the future.';
  } else if (approvedAt) {
    const approvedDay = todayInNairobi(new Date(approvedAt));
    if (draft.paidOn < approvedDay) {
      errors.paidOn = `The payment date can’t be before it was approved (${formatDay(approvedDay)}).`;
    }
  }
  if (errors.reference || errors.paidOn) return { ok: false, errors };
  return { ok: true, body: { method: draft.method, reference, paidOn: draft.paidOn } };
}

/** Resolve form check for an `UNCERTAIN` M-Pesa refund payout. */
export function checkResolveRefundPayout(draft: {
  outcome: '' | 'PAID' | 'NOT_PAID';
  receipt: string;
  note: string;
}):
  | { ok: true; body: { outcome: 'PAID' | 'NOT_PAID'; receipt?: string; note: string } }
  | { ok: false; errors: { outcome?: string; receipt?: string; note?: string } } {
  const errors: { outcome?: string; receipt?: string; note?: string } = {};
  if (!draft.outcome) {
    errors.outcome = 'Choose whether the money was sent.';
  }
  const receipt = draft.receipt.trim().toUpperCase();
  if (draft.outcome === 'PAID' && !/^[A-Z0-9]{8,12}$/.test(receipt)) {
    errors.receipt = 'Enter the M-Pesa receipt, e.g. SJR4XK2L9P.';
  }
  const note = draft.note.trim();
  if (note.length < 3 || note.length > 300) {
    errors.note = 'Add a short note (3 to 300 characters).';
  }
  if (errors.outcome || errors.receipt || errors.note) return { ok: false, errors };
  return {
    ok: true,
    body: {
      outcome: draft.outcome as 'PAID' | 'NOT_PAID',
      ...(draft.outcome === 'PAID' ? { receipt } : {}),
      note,
    },
  };
}

/** A line being edited: the amount is still text. */
export interface DeductionDraft {
  kind: DeductionKind;
  reason: string;
  amount: string;
  invoiceId?: string | null;
  inspectionArea?: string | null;
  photoUploadId?: string | null;
}

export type DraftCheck =
  | { ok: true; deductions: { kind: DeductionKind; reason: string; amount: number; invoiceId?: string; inspectionArea?: string; photoUploadId?: string }[] }
  | { ok: false; errors: Record<number, { reason?: string; amount?: string }>; general?: string };

/** Checks the editor's lines the way the server does (reason, amount above zero, the limit). */
export function checkDeductions(lines: DeductionDraft[]): DraftCheck {
  if (lines.length > MAX_DEDUCTIONS) return { ok: false, errors: {}, general: `At most ${MAX_DEDUCTIONS} lines.` };
  const errors: Record<number, { reason?: string; amount?: string }> = {};
  const out: Extract<DraftCheck, { ok: true }>['deductions'] = [];
  lines.forEach((l, i) => {
    const e: { reason?: string; amount?: string } = {};
    if (!l.reason.trim()) e.reason = 'Give a reason.';
    const parsed = parseAmount(l.amount);
    if (!parsed.ok) e.amount = parsed.error;
    else if (parsed.minor <= 0) e.amount = 'Enter an amount above zero.';
    if (e.reason || e.amount) {
      errors[i] = e;
      return;
    }
    out.push({
      kind: l.kind,
      reason: l.reason.trim(),
      amount: parsed.ok ? parsed.minor : 0,
      ...(l.invoiceId ? { invoiceId: l.invoiceId } : {}),
      ...(l.inspectionArea ? { inspectionArea: l.inspectionArea } : {}),
      ...(l.photoUploadId ? { photoUploadId: l.photoUploadId } : {}),
    });
  });
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, deductions: out };
}

/** Running totals while editing (unreadable amounts count as zero). */
export function draftTotals(lines: DeductionDraft[], held: number) {
  const total = lines.reduce((sum, l) => {
    const p = l.amount.trim() ? parseAmount(l.amount) : null;
    return sum + (p?.ok ? p.minor : 0);
  }, 0);
  return { deductionsTotal: total, refundDue: Math.max(0, held - total), stillOwed: Math.max(0, total - held) };
}

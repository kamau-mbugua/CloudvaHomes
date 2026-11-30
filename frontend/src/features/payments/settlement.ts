/**
 * Phase 14: the move-out deposit statement (`/tenancies/:id/deposit-settlement`, and the tenant
 * portal's copy). Types, labels and the arithmetic the staff editor and the tenant card share.
 * Amounts are integer minor units.
 */
import { formatDay, todayInNairobi } from '../../lib/dates';
import { formatKES, parseAmount } from '../../lib/money';

export type SettlementStatus = 'DRAFT' | 'SENT_TO_TENANT' | 'AGREED' | 'DISPUTED' | 'APPROVED' | 'PAID';
export type DeductionKind = 'DAMAGE' | 'CLEANING' | 'UNPAID_INVOICE' | 'OTHER';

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
  suggestions: { damage: DamageSuggestion[]; unpaidInvoices: UnpaidInvoiceSuggestion[] };
}

export const MAX_DEDUCTIONS = 50;

/** An ISO timestamp as the Nairobi calendar day, e.g. "26 Nov 2026". */
function nairobiDay(iso: string | null): string {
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

/** While the statement is with the tenant, the one-step "Settle deposit" waits (server 409). */
export function isOpenWithTenant(s: Pick<DepositSettlement, 'status'> | null | undefined): boolean {
  return !!s && (s.status === 'SENT_TO_TENANT' || s.status === 'AGREED' || s.status === 'DISPUTED');
}

/** Staff can still change it (approved and paid ones are final). */
export function isEditable(s: Pick<DepositSettlement, 'status'> | null | undefined): boolean {
  return !s || s.status === 'DRAFT' || isOpenWithTenant(s);
}

/** The bottom line, as staff and the tenant read it. */
export function settlementOutcome(a: { refundDue: number; stillOwed: number }): string {
  return a.stillOwed > 0 ? `Still owed: ${formatKES(a.stillOwed)}` : `Refund due: ${formatKES(a.refundDue)}`;
}

/** Where the statement stands, for staff. */
export function staffStatusText(s: Pick<DepositSettlement, 'status' | 'sentAt' | 'respondedAt'>): string {
  const on = nairobiDay;
  switch (s.status) {
    case 'DRAFT': return 'Draft. The tenant can’t see it until you send it.';
    case 'SENT_TO_TENANT': return `Sent to the tenant on ${on(s.sentAt)}. Waiting for their answer.`;
    case 'AGREED': return `Agreed by the tenant on ${on(s.respondedAt)}.`;
    case 'DISPUTED': return `The tenant raised a concern on ${on(s.respondedAt)}.`;
    case 'APPROVED': return 'Approved.';
    case 'PAID': return 'Refund paid.';
  }
}

/** Where the statement stands, for the tenant. Null when they still need to answer. */
export function tenantStatusText(
  s: Pick<DepositSettlement, 'status' | 'respondedAt'>,
  orgName: string,
): string | null {
  const on = nairobiDay(s.respondedAt);
  switch (s.status) {
    case 'SENT_TO_TENANT': return null;
    case 'AGREED': return `You agreed on ${on}.`;
    case 'DISPUTED': return `You raised a concern on ${on}. ${orgName} will be in touch.`;
    case 'APPROVED': return `You agreed on ${on}. Your refund is being prepared.`;
    case 'PAID': return 'Your refund has been paid.';
    default: return null;
  }
}

/** A dispute reason, as the server checks it. */
export function checkDisputeReason(text: string): string | null {
  const n = text.trim().length;
  return n < 10 || n > 1000 ? 'Tell us what you disagree with (10 to 1000 characters).' : null;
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

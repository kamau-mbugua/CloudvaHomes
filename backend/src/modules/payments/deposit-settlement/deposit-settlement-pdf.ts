import { a4, footer } from '../../../common/pdf/pdf.js';

const DEDUCTION_KIND_TEXT: Record<string, string> = {
  DAMAGE: 'Damage',
  CLEANING: 'Cleaning',
  UNPAID_INVOICE: 'Unpaid invoice',
  OTHER: 'Other',
};

const REFUND_METHOD_TEXT: Record<string, string> = {
  MPESA: 'M-Pesa',
  BANK: 'Bank',
  CASH: 'Cash',
  CHEQUE: 'Cheque',
};

/** Keeps user-supplied strings within Windows-1252 (WinAnsiEncoding) for built-in Helvetica. */
function winAnsi(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0x3f;
    if (
      (code >= 0x20 && code <= 0x7e) ||
      code === 0x0a ||
      code === 0x09 ||
      (code >= 0xa0 && code <= 0xff) ||
      code === 0x2022 ||
      code === 0x2013 ||
      code === 0x2014 ||
      code === 0x2018 ||
      code === 0x2019 ||
      code === 0x201c ||
      code === 0x201d
    ) {
      out += ch;
    } else {
      out += '?';
    }
  }
  return out;
}

/** Minor units -> "KES 30,000.00". */
function kes(minor: bigint): string {
  const neg = minor < 0n;
  const abs = neg ? -minor : minor;
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const cents = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}KES ${whole}.${cents}`;
}

export interface DepositSettlementPdfDeduction {
  kind: string;
  reason: string;
  amount: bigint;
  invoiceNumber: string | null;
  inspectionArea: string | null;
}

export interface DepositSettlementPdfAllocation {
  invoiceNumber: string;
  amount: bigint;
}

export interface DepositSettlementPdfInput {
  organization: string;
  property: string;
  unit: string;
  tenantName: string;
  startDate: string;
  endDate: string | null;
  status: 'APPROVED' | 'PAID';
  heldAtSend: bigint;
  deductions: DepositSettlementPdfDeduction[];
  deductionsTotal: bigint;
  note: string | null;
  appliedPaymentNumber: string | null;
  appliedAmount: bigint;
  allocations: DepositSettlementPdfAllocation[];
  refundAmount: bigint;
  stillOwed: bigint;
  refundPaidOn: string | null;
  refundMethod: string | null;
  refundReference: string | null;
  approvedOn: string | null;
  approvedByName: string | null;
  withoutAgreement: boolean;
  resolutionNote: string | null;
  respondedOn: string | null;
  disputeReason: string | null;
}

/** Server-rendered A4 move-out deposit settlement statement (PDFKit Helvetica, WinAnsi-safe). */
export async function renderDepositSettlementPdf(i: DepositSettlementPdfInput): Promise<Buffer> {
  const title = 'Move-out deposit statement';
  const { doc, bytes, left, right } = a4(title, winAnsi(i.organization));
  const width = right - left;
  const bottomLimit = doc.page.height - 95;

  const ensureSpace = (needed: number) => {
    if (doc.y + needed > bottomLimit) {
      footer(doc, title);
      doc.addPage();
      doc.y = 54;
    }
  };

  doc.moveDown(2);
  doc.font('Helvetica-Bold').fontSize(16).text(title, left);
  doc.font('Helvetica').fontSize(10).moveDown(0.4);
  doc.text(winAnsi(i.organization));
  doc.text(winAnsi(`${i.property}, unit ${i.unit} - tenant ${i.tenantName}`));
  doc.text(winAnsi(`Tenancy: ${i.startDate} to ${i.endDate ?? 'present'}`));
  doc.moveDown();

  // ── Deductions table ──
  doc.font('Helvetica-Bold').fontSize(11).text('Deposit & deductions', left);
  doc.moveDown(0.3);
  doc.font('Helvetica').fontSize(10);
  doc.text(`Deposit held when sent: ${kes(i.heldAtSend)}`, left);
  doc.moveDown(0.4);

  const colKind = left;
  const colDetail = left + 125;
  const colAmt = right - 110;
  const wKind = 120;
  const wDetail = colAmt - colDetail - 10;
  const wAmt = 110;

  doc.font('Helvetica-Bold').fontSize(9.5);
  const headY = doc.y;
  doc.text('Kept for', colKind, headY, { width: wKind });
  doc.text('Reason & reference', colDetail, headY, { width: wDetail });
  doc.text('Amount', colAmt, headY, { width: wAmt, align: 'right' });
  doc.y = headY + 14;
  doc.moveTo(left, doc.y).lineTo(right, doc.y).stroke();
  doc.y += 5;

  doc.font('Helvetica').fontSize(9.5);
  if (i.deductions.length === 0) {
    doc.text('Nothing kept from the deposit.', left, doc.y, { width });
    doc.moveDown(0.4);
  } else {
    for (const d of i.deductions) {
      const kindLabel = DEDUCTION_KIND_TEXT[d.kind] ?? d.kind;
      const refPart = [d.invoiceNumber, d.inspectionArea].filter(Boolean).join(' - ');
      const detail = winAnsi(refPart ? `${d.reason} (${refPart})` : d.reason);
      const rowHeight =
        Math.max(
          doc.heightOfString(kindLabel, { width: wKind }),
          doc.heightOfString(detail, { width: wDetail }),
        ) + 6;
      ensureSpace(rowHeight + 10);
      const y = doc.y;
      doc.text(winAnsi(kindLabel), colKind, y, { width: wKind });
      doc.text(detail, colDetail, y, { width: wDetail });
      doc.text(kes(d.amount), colAmt, y, { width: wAmt, align: 'right' });
      doc.y = y + rowHeight;
    }
  }

  doc.moveTo(left, doc.y).lineTo(right, doc.y).stroke();
  doc.y += 6;
  doc.font('Helvetica-Bold').fontSize(10);
  const totalY = doc.y;
  doc.text('Total deductions', left, totalY, { width: wKind + wDetail });
  doc.text(kes(i.deductionsTotal), colAmt, totalY, { width: wAmt, align: 'right' });
  doc.y = totalY + 18;

  if (i.note) {
    ensureSpace(36);
    doc
      .font('Helvetica')
      .fontSize(9.5)
      .text(winAnsi(`Note to tenant: ${i.note}`), left, doc.y, {
        width,
      });
    doc.moveDown(0.5);
  }

  // ── Application & refund summary ──
  ensureSpace(90);
  doc.moveDown(0.4);
  doc.font('Helvetica-Bold').fontSize(11).text('Settlement & refund', left);
  doc.font('Helvetica').fontSize(9.5).moveDown(0.3);

  if (i.appliedAmount > 0n) {
    const paidTargets = i.allocations.length
      ? i.allocations.map((a) => `${a.invoiceNumber} (${kes(a.amount)})`).join(', ')
      : 'open charges';
    const receiptPart = i.appliedPaymentNumber ? `, receipt ${i.appliedPaymentNumber}` : '';
    doc.text(
      winAnsi(`Applied from deposit: ${kes(i.appliedAmount)} paid ${paidTargets}${receiptPart}.`),
      left,
      doc.y,
      { width },
    );
  } else {
    doc.text('Applied from deposit: KES 0.00.', left, doc.y, { width });
  }
  doc.moveDown(0.3);

  doc.font('Helvetica-Bold').fontSize(10);
  if (i.status === 'PAID' && i.refundAmount > 0n) {
    const methodText = i.refundMethod
      ? `${REFUND_METHOD_TEXT[i.refundMethod] ?? i.refundMethod} `
      : '';
    const refText = i.refundReference ? ` (${methodText}${i.refundReference})` : '';
    const paidDate = i.refundPaidOn ? ` on ${i.refundPaidOn}` : '';
    doc.text(winAnsi(`Refund paid: ${kes(i.refundAmount)}${paidDate}${refText}.`), left, doc.y, {
      width,
    });
  } else if (i.refundAmount > 0n) {
    doc.text(`Refund due, not yet paid: ${kes(i.refundAmount)}.`, left, doc.y, { width });
  } else if (i.stillOwed > 0n) {
    doc.text(`Still owed: ${kes(i.stillOwed)}.`, left, doc.y, { width });
  } else {
    doc.text('Refund due: KES 0.00 (nothing left to refund or pay).', left, doc.y, { width });
  }

  // ── Tenant response & approval record ──
  ensureSpace(90);
  doc.moveDown(0.8);
  doc.font('Helvetica-Bold').fontSize(11).text('Agreement & approval', left);
  doc.font('Helvetica').fontSize(9.5).moveDown(0.3);

  if (i.disputeReason) {
    doc.text(
      winAnsi(
        `Tenant raised a concern${i.respondedOn ? ` on ${i.respondedOn}` : ''}: ${i.disputeReason}`,
      ),
      left,
      doc.y,
      { width },
    );
  } else if (i.respondedOn) {
    doc.text(`Tenant agreed on ${i.respondedOn}.`, left, doc.y, { width });
  } else {
    doc.text('No reply recorded from the tenant before approval.', left, doc.y, { width });
  }

  if (i.approvedOn || i.approvedByName) {
    const byPart = i.approvedByName ? ` by ${i.approvedByName}` : '';
    const onPart = i.approvedOn ? ` on ${i.approvedOn}` : '';
    doc.text(winAnsi(`Approved${onPart}${byPart}.`), left, doc.y, { width });
  }
  if (i.withoutAgreement) {
    doc.font('Helvetica-Bold').text("Approved without the tenant's agreement.", left, doc.y, {
      width,
    });
    doc.font('Helvetica');
    if (i.resolutionNote) {
      doc.text(winAnsi(`Resolution note: ${i.resolutionNote}`), left, doc.y, { width });
    }
  }

  footer(doc, title);
  doc.end();
  return bytes;
}

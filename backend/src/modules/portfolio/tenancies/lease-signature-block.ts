import type PDFDocument from 'pdfkit';
import { PDF_BRAND } from '../../../common/pdf/pdf.js';

export const PAPER_SIGNATURE_BLOCK_HEIGHT = 68;

/**
 * Draws the two-column paper execution & signatures block used at the end of paper leases
 * and paper lease addenda.
 */
export function drawPaperSignatureBlock(
  doc: InstanceType<typeof PDFDocument>,
  opts: {
    left: number;
    top: number;
    width: number;
    orgName: string;
    tenantFullName: string;
  },
): void {
  const { left, top, width, orgName, tenantFullName } = opts;
  const halfWidth = width / 2;
  const padX = 12;
  const colW = halfWidth - padX * 2;
  const rightBoxX = left + halfWidth + padX;

  doc.save();
  doc
    .rect(left, top, width, PAPER_SIGNATURE_BLOCK_HEIGHT)
    .lineWidth(0.75)
    .fillAndStroke('#FFFFFF', PDF_BRAND.borderStrong);
  doc
    .moveTo(left + halfWidth, top)
    .lineTo(left + halfWidth, top + PAPER_SIGNATURE_BLOCK_HEIGHT)
    .lineWidth(0.6)
    .strokeColor(PDF_BRAND.border)
    .stroke();
  doc.restore();

  doc
    .font('Helvetica-Bold')
    .fontSize(7)
    .fillColor(PDF_BRAND.muted)
    .text('SIGNED FOR LANDLORD / MANAGING AGENT', left + padX, top + 8, { width: colW });
  doc
    .font('Helvetica-Bold')
    .fontSize(8.5)
    .fillColor(PDF_BRAND.ink)
    .text(orgName, left + padX, top + 20, { width: colW, lineBreak: false });
  doc
    .font('Helvetica')
    .fontSize(7.5)
    .fillColor(PDF_BRAND.inkSecondary)
    .text('Signature: ___________________________   Date: ____________', left + padX, top + 44, {
      width: colW,
      lineBreak: false,
    });

  doc
    .font('Helvetica-Bold')
    .fontSize(7)
    .fillColor(PDF_BRAND.muted)
    .text('SIGNED BY TENANT (LESSEE)', rightBoxX, top + 8, { width: colW });
  doc
    .font('Helvetica-Bold')
    .fontSize(8.5)
    .fillColor(PDF_BRAND.ink)
    .text(tenantFullName, rightBoxX, top + 20, {
      width: colW,
      lineBreak: false,
    });
  doc
    .font('Helvetica')
    .fontSize(7.5)
    .fillColor(PDF_BRAND.inkSecondary)
    .text('Signature: ___________________________   Date: ____________', rightBoxX, top + 44, {
      width: colW,
      lineBreak: false,
    });
}

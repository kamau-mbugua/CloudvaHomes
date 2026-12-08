import { a4, footer, header, PDF_BRAND } from '../../../common/pdf/pdf.js';
import { drawPaperSignatureBlock, PAPER_SIGNATURE_BLOCK_HEIGHT } from './lease-signature-block.js';

export interface AddendumPdfInput {
  org: {
    name: string;
    phone: string;
    email: string;
    kraPin: string | null;
  };
  tenancy: {
    startDate: string;
    leaseEndDate: string | null;
    unit: {
      number: string;
      floor: number;
      unitType: string | null;
      property: {
        code: string;
        name: string;
        county: string | null;
        area: string | null;
        landlordName: string | null;
      };
    };
    tenant: {
      code: string;
      firstName: string;
      lastName: string;
      phone: string;
      email: string | null;
      kraPin: string | null;
      idNumberHint: string | null;
    };
  };
  /** Sent or preview date (YYYY-MM-DD in Nairobi) used in the reference number. */
  sentDay: string;
  title: string;
  /** Numbered, merged clause strings (from `renderTemplateClauses`). */
  clauses: string[];
  effectiveDate: string | null;
  /** When true (paper addenda), appends the two-column paper signature block. */
  paperSignatures?: boolean;
}

/**
 * Renders an A4 Lease Addendum PDF using the same building blocks as `lease-pdf.ts`.
 * No payment channels and no paper signature boxes (the final PDF adds the signature page).
 */
export function renderAddendumPdf(input: AddendumPdfInput): Promise<Buffer> {
  const { org, tenancy: t, sentDay, title, clauses, effectiveDate, paperSignatures } = input;
  const ref = `ADD-${t.unit.property.code}-${t.unit.number}-${sentDay.replace(/-/g, '')}`;
  const { doc, bytes, left, right } = a4(ref, org.name);
  const width = right - left;

  const yAfterHeader = header(
    doc,
    org,
    'Lease Addendum',
    [
      ['ADDENDUM REF.', ref],
      ['COMMENCEMENT', t.startDate],
      ['LEASE END', t.leaseEndDate ?? 'Month-to-Month'],
      ['TENANT CODE', t.tenant.code],
      ['TAKES EFFECT', effectiveDate ?? 'When signed by both sides'],
    ],
    { label: 'Lease addendum', tone: 'neutral' },
  );

  // 1. Parties & Premises box (same two-column layout as lease-pdf.ts)
  const gridTop = yAfterHeader + 4;
  const gridHeight = 76;
  const halfWidth = width / 2;

  doc.save();
  doc
    .rect(left, gridTop, width, gridHeight)
    .lineWidth(0.75)
    .fillAndStroke('#FFFFFF', PDF_BRAND.borderStrong);
  doc
    .moveTo(left + halfWidth, gridTop)
    .lineTo(left + halfWidth, gridTop + gridHeight)
    .lineWidth(0.6)
    .strokeColor(PDF_BRAND.border)
    .stroke();
  doc.restore();

  const padX = 12;
  const colW = halfWidth - padX * 2;
  const tenantFullName = `${t.tenant.firstName} ${t.tenant.lastName}`.trim();
  const landlordLabel = t.unit.property.landlordName?.trim() || org.name;

  // Left: Tenant
  doc
    .font('Helvetica-Bold')
    .fontSize(7)
    .fillColor(PDF_BRAND.muted)
    .text('TENANT (LESSEE)', left + padX, gridTop + 10, { width: colW });
  doc
    .font('Helvetica-Bold')
    .fontSize(10.5)
    .fillColor(PDF_BRAND.ink)
    .text(`${tenantFullName} (${t.tenant.code})`, left + padX, gridTop + 22, { width: colW });
  doc
    .font('Helvetica')
    .fontSize(8.5)
    .fillColor(PDF_BRAND.inkSecondary)
    .text(
      `Tel: ${t.tenant.phone}${t.tenant.email ? `  |  ${t.tenant.email}` : ''}`,
      left + padX,
      doc.y + 2,
      { width: colW },
    );
  const idParts = [
    t.tenant.idNumberHint ? `ID: ${t.tenant.idNumberHint}` : null,
    t.tenant.kraPin ? `KRA PIN: ${t.tenant.kraPin}` : null,
  ].filter(Boolean);
  doc
    .font('Helvetica')
    .fontSize(8)
    .fillColor(PDF_BRAND.inkSecondary)
    .text(
      idParts.length ? idParts.join('  |  ') : `Payment Account Ref: ${t.tenant.code}`,
      left + padX,
      doc.y + 2,
      { width: colW },
    );

  // Right: Premises & Landlord
  const rightBoxX = left + halfWidth + padX;
  doc
    .font('Helvetica-Bold')
    .fontSize(7)
    .fillColor(PDF_BRAND.muted)
    .text('PREMISES & LANDLORD / AGENT', rightBoxX, gridTop + 10, { width: colW });
  doc
    .font('Helvetica-Bold')
    .fontSize(10.5)
    .fillColor(PDF_BRAND.ink)
    .text(`Unit ${t.unit.number}, ${t.unit.property.name}`, rightBoxX, gridTop + 22, {
      width: colW,
    });
  const locParts = [
    t.unit.unitType,
    `Floor ${t.unit.floor}`,
    t.unit.property.area,
    t.unit.property.county,
  ].filter(Boolean);
  doc
    .font('Helvetica')
    .fontSize(8.5)
    .fillColor(PDF_BRAND.inkSecondary)
    .text(locParts.join(' · '), rightBoxX, doc.y + 2, { width: colW });
  doc
    .font('Helvetica')
    .fontSize(8)
    .fillColor(PDF_BRAND.inkSecondary)
    .text(
      t.unit.property.landlordName
        ? `Landlord: ${t.unit.property.landlordName} (Managed by ${org.name})`
        : `Landlord / Agent: ${org.name}`,
      rightBoxX,
      doc.y + 2,
      { width: colW },
    );

  // 2. Intro paragraph
  let y = gridTop + gridHeight + 16;
  const effectPhrase = effectiveDate ? `on ${effectiveDate}` : 'when both sides have signed';
  const intro =
    `This addendum adds to the lease for Unit ${t.unit.number}, ${t.unit.property.name}, ` +
    `between ${landlordLabel} and ${tenantFullName}. ` +
    `It takes effect ${effectPhrase}. Everything else in the lease stays the same.`;

  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor(PDF_BRAND.ink)
    .text(intro, left, y, { width, lineGap: 1.5 });
  y = doc.y + 14;

  // 3. Title & numbered, merged clauses
  doc.font('Helvetica-Bold').fontSize(11).fillColor(PDF_BRAND.ink).text(title, left, y, { width });
  y = doc.y + 8;

  for (const clause of clauses) {
    if (y > doc.page.height - 70) {
      doc.addPage();
      y = 44;
    }
    doc
      .font('Helvetica')
      .fontSize(8.5)
      .fillColor(PDF_BRAND.inkSecondary)
      .text(clause, left, y, { width, lineGap: 1.4 });
    y = doc.y + 5.5;
  }

  if (paperSignatures) {
    let sigTop = y + 14;
    if (sigTop + PAPER_SIGNATURE_BLOCK_HEIGHT > doc.page.height - 50) {
      doc.addPage();
      sigTop = 44;
    }
    drawPaperSignatureBlock(doc, {
      left,
      top: sigTop,
      width,
      orgName: org.name,
      tenantFullName,
    });
  }

  footer(doc, `Lease Addendum · Ref ${ref}`, ref);
  doc.end();
  return bytes;
}

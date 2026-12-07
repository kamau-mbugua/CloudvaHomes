import { createHash } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { a4, footer } from '../../../common/pdf/pdf.js';
import { formatNairobiDateTime } from '../inspections/inspection-pdf.js';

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
      code === 0x2022 || // •
      code === 0x2013 || // –
      code === 0x2014 || // —
      code === 0x2018 || // ‘
      code === 0x2019 || // ’
      code === 0x201c || // “
      code === 0x201d // ”
    ) {
      out += ch;
    } else {
      out += '?';
    }
  }
  return out;
}

export class FrozenLeaseHashMismatchError extends Error {
  constructor(
    public readonly expectedSha256: string,
    public readonly actualSha256: string,
  ) {
    super(`Frozen lease PDF SHA-256 mismatch (expected ${expectedSha256}, actual ${actualSha256})`);
    this.name = 'FrozenLeaseHashMismatchError';
  }
}

export type AuditTrailEventKind = 'sent' | 'resent' | 'opened' | 'tenant_signed' | 'countersigned';

export interface AuditTrailEvent {
  kind: AuditTrailEventKind;
  at: Date;
  actor?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}

const EVENT_TIE_ORDER: Record<AuditTrailEventKind, number> = {
  sent: 0,
  resent: 1,
  opened: 2,
  tenant_signed: 3,
  countersigned: 4,
};

/** Sorts lease signing audit-trail events chronologically with deterministic tie-breaking. */
export function sortAuditTrailEvents(events: readonly AuditTrailEvent[]): AuditTrailEvent[] {
  return [...events].sort((a, b) => {
    const diff = a.at.getTime() - b.at.getTime();
    if (diff !== 0) return diff;
    return EVENT_TIE_ORDER[a.kind] - EVENT_TIE_ORDER[b.kind];
  });
}

export interface LeaseFinalPdfInput {
  requestId: string;
  frozenPdfBytes: Uint8Array | Buffer;
  documentSha256: string;
  /** Document label for the three appended page titles (defaults to 'Lease'). */
  documentLabel?: 'Lease' | 'Lease Addendum';
  /** Addendum title shown on the audit-trail page when `documentLabel` is 'Lease Addendum'. */
  addendumTitle?: string | null;
  organizationName: string;
  landlordName: string | null;
  propertyName: string;
  unitNumber: string;
  sentAt: Date;
  sentByName: string;
  viewedAt: Date | null;
  resends: ReadonlyArray<{ at: Date; byName?: string | null }>;
  consentText: string;
  tenantSignature: {
    typedName: string;
    sentTo: string;
    signedAt: Date;
    phoneOnFileSince: Date | null;
    ip: string | null;
    userAgent: string | null;
    drawnSignaturePng: Buffer | null;
  };
  countersign: {
    typedName: string;
    staffFullName: string;
    signedAt: Date;
    ip: string | null;
    userAgent: string | null;
    drawnSignaturePng: Buffer | null;
  };
}

function phoneOnFileLine(phoneOnFileSince: Date | null, signedAt: Date): string | null {
  if (!phoneOnFileSince) return null;
  const days = Math.max(
    0,
    Math.floor((signedAt.getTime() - phoneOnFileSince.getTime()) / 86_400_000),
  );
  const sinceDay = formatNairobiDateTime(phoneOnFileSince).slice(0, 10);
  const dayLabel = days === 1 ? '1 day' : `${days} days`;
  return `Number on file since ${sinceDay} (${dayLabel} before signing)`;
}

function eventLabel(e: AuditTrailEvent): string {
  switch (e.kind) {
    case 'sent':
      return e.actor ? `Sent for signing by ${e.actor}` : 'Sent for signing';
    case 'resent':
      return e.actor ? `Signing link resent by ${e.actor}` : 'Signing link resent';
    case 'opened':
      return 'First opened by tenant';
    case 'tenant_signed':
      return e.actor ? `Signed by tenant (${e.actor})` : 'Signed by tenant';
    case 'countersigned':
      return e.actor ? `Counter-signed by ${e.actor}` : 'Counter-signed';
  }
}

async function renderAppendixPages(input: LeaseFinalPdfInput): Promise<Buffer> {
  const label = input.documentLabel ?? 'Lease';
  const { doc, bytes, left, right } = a4(
    `Signed ${label} — Unit ${input.unitNumber}`,
    input.organizationName,
  );
  const width = right - left;

  // ── Page 1: Signature page ──
  doc.font('Helvetica-Bold').fontSize(15).fillColor('#0A2540');
  doc.text(`${label} Signatures`, left, 50, { width });
  doc.font('Helvetica').fontSize(9.5).fillColor('#5B6B82');
  doc.text(
    winAnsi(`${input.organizationName} · ${input.propertyName} · Unit ${input.unitNumber}`),
    left,
    doc.y + 3,
    { width },
  );
  doc.moveDown(0.7);
  doc.strokeColor('#B7C4D6').moveTo(left, doc.y).lineTo(right, doc.y).stroke();
  doc.moveDown(0.8);

  // Tenant block
  const tSig = input.tenantSignature;
  doc
    .font('Helvetica-Bold')
    .fontSize(11)
    .fillColor('#0A2540')
    .text('Tenant', left, doc.y, { width });
  doc.font('Helvetica').fontSize(9.5).fillColor('#0A2540').moveDown(0.35);
  doc.text(winAnsi(`Typed name: ${tSig.typedName}`), left, doc.y, { width });
  if (tSig.drawnSignaturePng) {
    doc.moveDown(0.35);
    const imgY = doc.y;
    doc.image(tSig.drawnSignaturePng, left, imgY, { fit: [180, 54] });
    doc.y = imgY + 60;
  }
  doc.text(
    winAnsi(
      `Confirmed with a code sent by SMS to ${tSig.sentTo} on ${formatNairobiDateTime(tSig.signedAt)} (Nairobi)`,
    ),
    left,
    doc.y,
    { width },
  );
  const onFile = phoneOnFileLine(tSig.phoneOnFileSince, tSig.signedAt);
  if (onFile) {
    doc.text(winAnsi(onFile), left, doc.y, { width });
  }
  doc.text(winAnsi(`Device IP: ${tSig.ip ?? 'unknown'}`), left, doc.y, { width });

  doc.moveDown(1);
  doc.strokeColor('#DCE3ED').moveTo(left, doc.y).lineTo(right, doc.y).stroke();
  doc.moveDown(0.9);

  // Landlord / agency block
  const cSig = input.countersign;
  const behalfOf = input.landlordName?.trim() || input.organizationName;
  doc
    .font('Helvetica-Bold')
    .fontSize(11)
    .fillColor('#0A2540')
    .text('For the landlord or agency', left, doc.y, { width });
  doc.font('Helvetica').fontSize(9.5).fillColor('#0A2540').moveDown(0.35);
  doc.text(winAnsi(`Typed name: ${cSig.typedName}`), left, doc.y, { width });
  if (cSig.drawnSignaturePng) {
    doc.moveDown(0.35);
    const imgY = doc.y;
    doc.image(cSig.drawnSignaturePng, left, imgY, { fit: [180, 54] });
    doc.y = imgY + 60;
  }
  doc.text(
    winAnsi(
      `Signed for ${behalfOf} by ${cSig.staffFullName} on ${formatNairobiDateTime(cSig.signedAt)} (Nairobi)`,
    ),
    left,
    doc.y,
    { width },
  );
  doc.text('Confirmed with a one-time code', left, doc.y, { width });

  footer(doc, 'Electronically signed via KodiHQ', `Ref ${input.requestId.slice(0, 8)}`);

  // ── Page 2: Audit-trail page ──
  doc.addPage();
  doc.font('Helvetica-Bold').fontSize(15).fillColor('#0A2540');
  doc.text(`${label} Signing Audit Trail`, left, 50, { width });
  doc.font('Helvetica').fontSize(9.5).fillColor('#5B6B82');
  doc.text(
    winAnsi(`${input.organizationName} · ${input.propertyName} · Unit ${input.unitNumber}`),
    left,
    doc.y + 3,
    { width },
  );
  doc.moveDown(0.7);
  doc.strokeColor('#B7C4D6').moveTo(left, doc.y).lineTo(right, doc.y).stroke();
  doc.moveDown(0.7);

  doc.font('Helvetica').fontSize(9).fillColor('#0A2540');
  doc.text(winAnsi(`Request ID: ${input.requestId}`), left, doc.y, { width });
  if (input.addendumTitle) {
    doc.text(winAnsi(`Addendum: ${input.addendumTitle}`), left, doc.y + 2, { width });
  }
  doc.text(winAnsi(`Document signed: SHA-256 ${input.documentSha256}`), left, doc.y + 2, { width });
  doc.moveDown(0.8);

  const rawEvents: AuditTrailEvent[] = [
    { kind: 'sent', at: input.sentAt, actor: input.sentByName },
    ...input.resends.map((r) => ({
      kind: 'resent' as const,
      at: r.at,
      actor: r.byName ?? null,
    })),
    ...(input.viewedAt ? [{ kind: 'opened' as const, at: input.viewedAt }] : []),
    {
      kind: 'tenant_signed',
      at: tSig.signedAt,
      actor: tSig.typedName,
      ip: tSig.ip,
      userAgent: tSig.userAgent,
    },
    {
      kind: 'countersigned',
      at: cSig.signedAt,
      actor: cSig.staffFullName,
      ip: cSig.ip,
      userAgent: cSig.userAgent,
    },
  ];
  const events = sortAuditTrailEvents(rawEvents);

  doc.font('Helvetica-Bold').fontSize(10.5).text('Events', left, doc.y, { width });
  doc.moveDown(0.35);

  for (const ev of events) {
    const timeStr = `${formatNairobiDateTime(ev.at)} (Nairobi)`;
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#0A2540');
    doc.text(winAnsi(`${timeStr} — ${eventLabel(ev)}`), left, doc.y, { width });
    if (ev.kind === 'tenant_signed' || ev.kind === 'countersigned') {
      doc.font('Helvetica').fontSize(8.5).fillColor('#5B6B82');
      doc.text(winAnsi(`IP: ${ev.ip ?? 'unknown'}`), left + 12, doc.y, { width: width - 12 });
      doc.text(winAnsi(`User agent: ${ev.userAgent?.trim() || 'unknown'}`), left + 12, doc.y, {
        width: width - 12,
      });
    }
    doc.moveDown(0.35);
  }

  doc.moveDown(0.5);
  doc.strokeColor('#DCE3ED').moveTo(left, doc.y).lineTo(right, doc.y).stroke();
  doc.moveDown(0.6);

  doc.font('Helvetica-Bold').fontSize(10).fillColor('#0A2540').text('Tenant consent', left, doc.y, {
    width,
  });
  doc.font('Helvetica').fontSize(8.5).fillColor('#1F3A5C').moveDown(0.25);
  doc.text(winAnsi(input.consentText), left, doc.y, { width });

  footer(doc, 'Electronically signed via KodiHQ', `Ref ${input.requestId.slice(0, 8)}`);

  doc.end();
  return bytes;
}

/**
 * Joins the frozen lease PDF bytes (verified against `documentSha256`) with two appended pages:
 * a signature page and an audit-trail page. Never re-renders the frozen pages.
 */
export async function buildFinalLeasePdf(input: LeaseFinalPdfInput): Promise<Buffer> {
  const actualSha256 = createHash('sha256').update(input.frozenPdfBytes).digest('hex');
  if (actualSha256 !== input.documentSha256) {
    throw new FrozenLeaseHashMismatchError(input.documentSha256, actualSha256);
  }

  const label = input.documentLabel ?? 'Lease';
  const appendixBytes = await renderAppendixPages(input);
  const frozenDoc = await PDFDocument.load(input.frozenPdfBytes);
  const appendixDoc = await PDFDocument.load(appendixBytes);

  const appendedPages = await frozenDoc.copyPages(appendixDoc, appendixDoc.getPageIndices());
  for (const page of appendedPages) {
    frozenDoc.addPage(page);
  }
  frozenDoc.setTitle(`Signed ${label} — Unit ${input.unitNumber}`);

  const merged = await frozenDoc.save({ useObjectStreams: false });
  return Buffer.from(merged);
}

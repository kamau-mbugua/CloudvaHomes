import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { renderLeasePdf } from './lease-pdf.js';
import {
  buildFinalLeasePdf,
  FrozenLeaseHashMismatchError,
  sortAuditTrailEvents,
  type AuditTrailEvent,
  type LeaseFinalPdfInput,
} from './lease-final-pdf.js';
import { LEASE_SIGN_CONSENT_TEXT } from './lease-signing.rules.js';

/** Extracts decoded PDF text/stream content (handles both raw and FlateDecode streams). */
function extractPdfStreams(pdf: Buffer): string[] {
  const raw = pdf.toString('latin1');
  const streams: string[] = [];
  let idx = 0;
  while (true) {
    const start = raw.indexOf('stream', idx);
    if (start === -1) break;
    let bodyStart = start + 6;
    if (raw[bodyStart] === '\r' && raw[bodyStart + 1] === '\n') bodyStart += 2;
    else if (raw[bodyStart] === '\n') bodyStart += 1;
    const end = raw.indexOf('endstream', bodyStart);
    if (end === -1) break;
    const chunk = pdf.subarray(bodyStart, end);
    let text = chunk.toString('latin1');
    try {
      text = inflateSync(chunk).toString('latin1');
    } catch {
      // Not FlateDecode — keep raw stream text
    }
    streams.push(text);
    idx = end + 9;
  }
  return streams;
}

/** Counts pages in a PDF buffer using `/Type /Page` (excluding `/Type /Pages`). */
function countPdfPages(pdf: Buffer): number {
  const raw = pdf.toString('latin1');
  const matches = raw.match(/\/Type\s*\/Page\b(?!s)/g);
  return matches ? matches.length : 0;
}

/** Decodes PDF hex/string text tokens from content streams (preserving TJ kerning without extra spaces). */
function extractTextFromStreams(streams: string[]): string {
  const parts: string[] = [];
  for (const s of streams) {
    let streamText = '';
    for (const m of s.matchAll(/\(([^()]*)\)|<([0-9A-Fa-f]{2,})>/g)) {
      if (m[1] !== undefined) {
        streamText += m[1].replace(/\\([()\\])/g, '$1');
      } else if (m[2] !== undefined) {
        streamText += Buffer.from(m[2], 'hex').toString('latin1');
      }
    }
    parts.push(streamText);
  }
  return parts.join('\n');
}

async function makeValidPng(): Promise<Buffer> {
  return sharp({
    create: {
      width: 40,
      height: 16,
      channels: 4,
      background: { r: 255, g: 255, b: 255, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

async function makeFrozenLease(): Promise<{ bytes: Buffer; sha256: string }> {
  const bytes = await renderLeasePdf({
    org: {
      name: 'Kilimani Estates Ltd',
      phone: '+254700000001',
      email: 'office@kilimani.test',
      kraPin: 'P051234567A',
    },
    noticeDays: 30,
    tenancy: {
      id: '01950000-0000-7000-8000-000000000001',
      status: 'ACTIVE',
      rentAmount: 45_000_00n,
      billingDay: 1,
      depositHeld: 45_000_00n,
      startDate: '2026-09-01',
      endDate: '2027-08-31',
      unit: {
        id: '01950000-0000-7000-8000-000000000002',
        number: 'A-101',
        floor: 1,
        unitType: '1 Bedroom',
        property: {
          id: '01950000-0000-7000-8000-000000000003',
          code: 'KIL',
          name: 'Kilimani Court',
          county: 'Nairobi',
          area: 'Kilimani',
          landlordName: 'Grace Wanjiku',
        },
      },
      tenant: {
        id: '01950000-0000-7000-8000-000000000004',
        code: 'T001',
        firstName: 'Amina',
        lastName: 'Ochieng',
        phone: '+254712345678',
        email: 'amina@example.test',
        kraPin: null,
        idNumberHint: '1234',
      },
    },
    channels: [],
    orgInstructions: null,
  });
  return {
    bytes,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

function makeInput(
  frozen: { bytes: Buffer; sha256: string },
  png: Buffer | null,
  overrides: Partial<LeaseFinalPdfInput> = {},
): LeaseFinalPdfInput {
  return {
    requestId: '01950000-0000-7000-8000-000000000099',
    frozenPdfBytes: frozen.bytes,
    documentSha256: frozen.sha256,
    organizationName: 'Kilimani Estates Ltd',
    landlordName: 'Grace Wanjiku',
    propertyName: 'Kilimani Court',
    unitNumber: 'A-101',
    sentAt: new Date('2026-12-07T08:00:00.000Z'),
    sentByName: 'Peter Kamau',
    viewedAt: new Date('2026-12-07T08:15:00.000Z'),
    resends: [{ at: new Date('2026-12-07T08:10:00.000Z'), byName: 'Peter Kamau' }],
    consentText: LEASE_SIGN_CONSENT_TEXT,
    tenantSignature: {
      typedName: 'Amina Ochieng',
      sentTo: '+2547•••••678',
      signedAt: new Date('2026-12-07T08:30:00.000Z'),
      phoneOnFileSince: new Date('2026-01-01T00:00:00.000Z'),
      ip: '197.232.10.20',
      userAgent: 'Mozilla/5.0 (iPhone)',
      drawnSignaturePng: png,
    },
    countersign: {
      typedName: 'Peter Kamau',
      staffFullName: 'Peter Kamau',
      signedAt: new Date('2026-12-07T09:00:00.000Z'),
      ip: '41.90.10.5',
      userAgent: 'Mozilla/5.0 (Macintosh)',
      drawnSignaturePng: png,
    },
    ...overrides,
  };
}

describe('buildFinalLeasePdf (unit test 1 + tampered bytes)', () => {
  it('appends 2 pages without altering frozen page streams, includes evidence, and never leaks full phone', async () => {
    const [frozen, png] = await Promise.all([makeFrozenLease(), makeValidPng()]);
    const frozenPages = countPdfPages(frozen.bytes);
    const frozenStreams = extractPdfStreams(frozen.bytes);
    expect(frozenPages).toBeGreaterThanOrEqual(1);

    const finalPdf = await buildFinalLeasePdf(makeInput(frozen, png));
    const finalPages = countPdfPages(finalPdf);
    expect(finalPages).toBe(frozenPages + 2);

    // Every frozen content stream is preserved unchanged in the final PDF
    const finalStreams = extractPdfStreams(finalPdf);
    for (const s of frozenStreams) {
      expect(finalStreams).toContain(s);
    }

    // Signature and audit pages contain both typed names, masked phone, document SHA-256, and never full phone
    const appendixStreams = finalStreams.filter((s) => !frozenStreams.includes(s));
    const appendixText = extractTextFromStreams(appendixStreams);
    expect(appendixText).toContain('Amina Ochieng');
    expect(appendixText).toContain('Peter Kamau');
    expect(appendixText).toContain('+2547');
    expect(appendixText).toContain('678');
    expect(appendixText).toContain(frozen.sha256);
    expect(appendixText).not.toContain('+254712345678');
    expect(appendixText).not.toContain('0712345678');
  });

  it('still builds cleanly with no drawn signatures', async () => {
    const frozen = await makeFrozenLease();
    const frozenPages = countPdfPages(frozen.bytes);
    const input = makeInput(frozen, null, {
      tenantSignature: {
        typedName: 'Amina Ochieng',
        sentTo: '+2547•••••678',
        signedAt: new Date('2026-12-07T08:30:00.000Z'),
        phoneOnFileSince: null,
        ip: null,
        userAgent: null,
        drawnSignaturePng: null,
      },
      countersign: {
        typedName: 'Peter Kamau',
        staffFullName: 'Peter Kamau',
        signedAt: new Date('2026-12-07T09:00:00.000Z'),
        ip: null,
        userAgent: null,
        drawnSignaturePng: null,
      },
    });

    const finalPdf = await buildFinalLeasePdf(input);
    expect(countPdfPages(finalPdf)).toBe(frozenPages + 2);
  });

  it('throws FrozenLeaseHashMismatchError when frozen bytes do not match documentSha256', async () => {
    const frozen = await makeFrozenLease();
    const tampered = Buffer.from(frozen.bytes);
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;

    await expect(
      buildFinalLeasePdf(makeInput(frozen, null, { frozenPdfBytes: tampered })),
    ).rejects.toThrow(FrozenLeaseHashMismatchError);
  });

  it('uses addendum titles and shows addendum title when documentLabel is Lease Addendum, keeping Lease default unchanged (unit test 4)', async () => {
    const frozen = await makeFrozenLease();
    const frozenStreams = extractPdfStreams(frozen.bytes);

    const leaseFinal = await buildFinalLeasePdf(makeInput(frozen, null));
    const leaseAppendix = extractTextFromStreams(
      extractPdfStreams(leaseFinal).filter((s) => !frozenStreams.includes(s)),
    );
    expect(leaseAppendix).toContain('Lease Signatures');
    expect(leaseAppendix).toContain('Lease Signing Audit Trail');
    expect(leaseAppendix).not.toContain('Lease Addendum Signatures');

    const addendumFinal = await buildFinalLeasePdf(
      makeInput(frozen, null, {
        documentLabel: 'Lease Addendum',
        addendumTitle: 'Pet Clause',
      }),
    );
    const addendumAppendix = extractTextFromStreams(
      extractPdfStreams(addendumFinal).filter((s) => !frozenStreams.includes(s)),
    );
    expect(addendumAppendix).toContain('Lease Addendum Signatures');
    expect(addendumAppendix).toContain('Lease Addendum Signing Audit Trail');
    expect(addendumAppendix).toContain('Addendum: Pet Clause');

    // Decode UTF-16BE /Title from the PDF Info dictionary
    const titleMatch = addendumFinal.toString('latin1').match(/\/Title\s*<FEFF([0-9A-Fa-f]+)>/);
    expect(titleMatch).not.toBeNull();
    const decodedTitle = Buffer.from(titleMatch![1]!, 'hex').swap16().toString('utf16le');
    expect(decodedTitle).toContain('Signed Lease Addendum');
  });
});

describe('sortAuditTrailEvents (unit test 2)', () => {
  it('orders sent, resends, opened, tenant signed, then counter-signed given out-of-order input', () => {
    const outOfOrder: AuditTrailEvent[] = [
      { kind: 'countersigned', at: new Date('2026-12-07T09:00:00.000Z'), actor: 'Staff' },
      { kind: 'opened', at: new Date('2026-12-07T08:20:00.000Z') },
      { kind: 'resent', at: new Date('2026-12-07T08:15:00.000Z'), actor: 'Staff' },
      { kind: 'tenant_signed', at: new Date('2026-12-07T08:30:00.000Z'), actor: 'Tenant' },
      { kind: 'sent', at: new Date('2026-12-07T08:00:00.000Z'), actor: 'Staff' },
      { kind: 'resent', at: new Date('2026-12-07T08:05:00.000Z'), actor: 'Staff' },
    ];

    const sorted = sortAuditTrailEvents(outOfOrder);
    expect(sorted.map((e) => e.kind)).toEqual([
      'sent',
      'resent',
      'resent',
      'opened',
      'tenant_signed',
      'countersigned',
    ]);
    expect(sorted[1]!.at.toISOString()).toBe('2026-12-07T08:05:00.000Z');
    expect(sorted[2]!.at.toISOString()).toBe('2026-12-07T08:15:00.000Z');
  });
});

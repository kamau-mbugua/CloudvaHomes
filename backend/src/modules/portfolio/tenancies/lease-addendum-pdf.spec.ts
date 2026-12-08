import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { renderAddendumPdf, type AddendumPdfInput } from './lease-addendum-pdf.js';
import { buildLeaseMergeValues, renderTemplateClauses } from './lease-templates.rules.js';

function extractPdfText(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  const parts: string[] = [];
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
    let streamText = chunk.toString('latin1');
    try {
      streamText = inflateSync(chunk).toString('latin1');
    } catch {
      // keep raw
    }
    let decoded = '';
    for (const m of streamText.matchAll(/\(([^()]*)\)|<([0-9A-Fa-f]{2,})>/g)) {
      if (m[1] !== undefined) decoded += m[1].replace(/\\([()\\])/g, '$1');
      else if (m[2] !== undefined) decoded += Buffer.from(m[2], 'hex').toString('latin1');
    }
    parts.push(decoded);
    idx = end + 9;
  }
  return parts.join('\n');
}

function makeBaseInput(effectiveDate: string | null): AddendumPdfInput {
  const mergeValues = buildLeaseMergeValues({
    orgName: 'Kilimani Estates Ltd',
    noticeDays: 30,
    landlordName: 'Grace Wanjiku',
    propertyName: 'Kilimani Court',
    unitNumber: 'A-101',
    tenantFirstName: 'Amina',
    tenantLastName: 'Ochieng',
    tenantCode: 'T001',
    rentAmount: 45_000_00n,
    depositHeld: 45_000_00n,
    billingDay: 1,
    startDate: '2026-09-01',
    leaseEndDate: '2027-08-31',
  });
  return {
    org: {
      name: 'Kilimani Estates Ltd',
      phone: '+254700000001',
      email: 'office@kilimani.test',
      kraPin: 'P051234567A',
    },
    tenancy: {
      startDate: '2026-09-01',
      leaseEndDate: '2027-08-31',
      unit: {
        number: 'A-101',
        floor: 1,
        unitType: '1 Bedroom',
        property: {
          code: 'KIL',
          name: 'Kilimani Court',
          county: 'Nairobi',
          area: 'Kilimani',
          landlordName: 'Grace Wanjiku',
        },
      },
      tenant: {
        code: 'T001',
        firstName: 'Amina',
        lastName: 'Ochieng',
        phone: '+254712345678',
        email: 'amina@example.test',
        kraPin: null,
        idNumberHint: '1234',
      },
    },
    sentDay: '2026-12-07',
    title: 'Parking Bay Assignment',
    clauses: renderTemplateClauses(
      ['Parking bay P12 is assigned to {{tenant.name}} for Unit {{unit.number}}.'],
      mergeValues,
    ),
    effectiveDate,
  };
}

describe('renderAddendumPdf (unit test 3)', () => {
  it('includes the title, merged tenant name, unchanged-lease line, and effective date wording', async () => {
    const withDate = await renderAddendumPdf(makeBaseInput('2027-01-01'));
    const textWithDate = extractPdfText(withDate);
    expect(textWithDate).toContain('Parking Bay Assignment');
    expect(textWithDate).toContain('Amina Ochieng');
    expect(textWithDate).toContain('Everything else in the lease stays the same');
    expect(textWithDate).toContain('takes effect on 2027-01-01');
    expect(textWithDate).toContain('ADD-KIL-A-101-20261207');

    const withoutDate = await renderAddendumPdf(makeBaseInput(null));
    const textWithoutDate = extractPdfText(withoutDate);
    expect(textWithoutDate).toContain('takes effect when both sides have signed');
    expect(textWithoutDate).toContain('When signed by both sides');
  });

  it('includes paper signature headings only when paperSignatures is true (slice 6 unit test 1)', async () => {
    const eSignedText = extractPdfText(await renderAddendumPdf(makeBaseInput('2027-01-01')));
    expect(eSignedText).not.toContain('SIGNED FOR LANDLORD / MANAGING AGENT');
    expect(eSignedText).not.toContain('SIGNED BY TENANT (LESSEE)');

    const paperText = extractPdfText(
      await renderAddendumPdf({ ...makeBaseInput('2027-01-01'), paperSignatures: true }),
    );
    expect(paperText).toContain('SIGNED FOR LANDLORD / MANAGING AGENT');
    expect(paperText).toContain('SIGNED BY TENANT (LESSEE)');
  });
});

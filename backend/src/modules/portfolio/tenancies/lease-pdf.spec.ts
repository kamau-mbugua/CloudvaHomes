import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { renderLeasePdf } from './lease-pdf.js';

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

describe('renderLeasePdf (slice 6 unit test 2)', () => {
  it('still includes both paper signature headings after extracting the shared signature block', async () => {
    const pdf = await renderLeasePdf({
      org: {
        name: 'Kilimani Estates Ltd',
        phone: '+254700000001',
        email: 'office@kilimani.test',
        kraPin: 'P051234567A',
      },
      noticeDays: 30,
      tenancy: {
        id: '00000000-0000-0000-0000-000000000001',
        status: 'ACTIVE',
        rentAmount: 45_000_00n,
        billingDay: 1,
        depositHeld: 45_000_00n,
        startDate: '2026-09-01',
        endDate: '2027-08-31',
        unit: {
          id: '00000000-0000-0000-0000-000000000002',
          number: 'A-101',
          floor: 1,
          unitType: '1 Bedroom',
          property: {
            id: '00000000-0000-0000-0000-000000000003',
            code: 'KIL',
            name: 'Kilimani Court',
            county: 'Nairobi',
            area: 'Kilimani',
            landlordName: 'Grace Wanjiku',
          },
        },
        tenant: {
          id: '00000000-0000-0000-0000-000000000004',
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
    });

    const text = extractPdfText(pdf);
    expect(text).toContain('SIGNED FOR LANDLORD / MANAGING AGENT');
    expect(text).toContain('SIGNED BY TENANT (LESSEE)');
    expect(text).toContain('Kilimani Estates Ltd');
    expect(text).toContain('Amina Ochieng');
  });
});

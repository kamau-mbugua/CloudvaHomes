import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_LEASE_CLAUSES,
  buildLeaseMergeValues,
  builtInLeaseClauses,
  fillMergeFields,
  LEASE_MERGE_FIELDS,
  renderTemplateClauses,
  validateLeaseTemplateInput,
} from './lease-templates.rules.js';

describe('lease templates rules (phase 17, slice 1 unit tests 1–3)', () => {
  const sampleValues = buildLeaseMergeValues({
    orgName: 'Kilimani Homes Ltd',
    noticeDays: 30,
    landlordName: 'Grace Wanjiku',
    propertyName: 'Kilimani Court',
    unitNumber: 'A1',
    tenantFirstName: 'Peter',
    tenantLastName: 'Mwangi',
    tenantCode: 'T00042',
    rentAmount: 3_000_000n, // KES 30,000.00
    depositHeld: 6_000_000n, // KES 60,000.00
    billingDay: 5,
    startDate: '2026-01-01',
    leaseEndDate: '2026-12-31',
  });

  // ── Unit test 1: Merge fields ──

  describe('merge fields (test 1)', () => {
    it('fills every fixed field with and without spaces inside braces', () => {
      const expected: Record<string, string> = {
        'tenant.name': 'Peter Mwangi',
        'tenant.code': 'T00042',
        'unit.number': 'A1',
        'property.name': 'Kilimani Court',
        'landlord.name': 'Grace Wanjiku',
        'org.name': 'Kilimani Homes Ltd',
        rent: 'KES 30,000.00',
        deposit: 'KES 60,000.00',
        billingDay: '5',
        startDate: '2026-01-01',
        leaseEndDate: '2026-12-31',
        noticeDays: '30',
      };

      for (const field of LEASE_MERGE_FIELDS) {
        expect(fillMergeFields(`Value: {{${field}}}`, sampleValues)).toBe(
          `Value: ${expected[field]}`,
        );
        expect(fillMergeFields(`Value: {{  ${field}  }}`, sampleValues)).toBe(
          `Value: ${expected[field]}`,
        );
      }
    });

    it('uses "no fixed end date" when leaseEndDate is null, and falls back landlord.name to org.name', () => {
      const periodic = buildLeaseMergeValues({
        orgName: 'Sunrise Estates',
        noticeDays: 45,
        landlordName: null,
        propertyName: 'Sunrise Flats',
        unitNumber: 'B2',
        tenantFirstName: 'Amina',
        tenantLastName: 'Ochieng',
        tenantCode: 'T00007',
        rentAmount: 1_500_000n,
        depositHeld: 1_500_000n,
        billingDay: 1,
        startDate: '2026-02-01',
        leaseEndDate: null,
      });

      expect(fillMergeFields('Ends: {{leaseEndDate}}', periodic)).toBe('Ends: no fixed end date');
      expect(fillMergeFields('Landlord: {{landlord.name}}', periodic)).toBe(
        'Landlord: Sunrise Estates',
      );
      expect(fillMergeFields('Notice: {{noticeDays}} days', periodic)).toBe('Notice: 45 days');
    });

    it('never re-expands a filled-in value that looks like a merge field', () => {
      const trickyValues = buildLeaseMergeValues({
        orgName: 'Kilimani Homes Ltd',
        noticeDays: 30,
        landlordName: null,
        propertyName: 'Kilimani Court',
        unitNumber: 'A1',
        tenantFirstName: '{{rent}}',
        tenantLastName: '{{deposit}}',
        tenantCode: 'T00099',
        rentAmount: 3_000_000n,
        depositHeld: 6_000_000n,
        billingDay: 5,
        startDate: '2026-01-01',
        leaseEndDate: null,
      });

      expect(fillMergeFields('Tenant {{tenant.name}} pays {{rent}}.', trickyValues)).toBe(
        'Tenant {{rent}} {{deposit}} pays KES 30,000.00.',
      );
      // The same through renderTemplateClauses, the path the lease PDF uses (fixed after review).
      expect(
        renderTemplateClauses(['Tenant {{tenant.name}} pays {{rent}}.'], trickyValues),
      ).toEqual(['1. Tenant {{rent}} {{deposit}} pays KES 30,000.00.']);
    });

    it('rejects unknown fields, unclosed {{, and empty braces naming the clause', () => {
      const res = validateLeaseTemplateInput({
        name: 'Custom Lease',
        clauses: [
          'Valid clause for {{tenant.name}}.',
          'Unknown {{tenant.age}} here.',
          'Broken {{rent without close.',
          'Empty {{   }} braces.',
          'Pay {{rent and {{deposit}} on time.',
        ],
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errors).toEqual([
          { field: 'clauses[1]', message: 'Unknown merge field "{{tenant.age}}"' },
          { field: 'clauses[2]', message: 'Unclosed merge field "{{" — close it with "}}"' },
          { field: 'clauses[3]', message: 'Empty merge field "{{}}" — choose a field name' },
          { field: 'clauses[4]', message: 'Unclosed merge field "{{" — close it with "}}"' },
        ]);
      }
    });
  });

  // ── Unit test 2: Built-in clauses word for word (copied from lease-pdf.ts before editing it) ──

  describe('built-in clauses (test 2)', () => {
    const TODAYS_FIVE_CLAUSES = [
      '1. RENT & UTILITIES: The Tenant shall pay the monthly rent of KES 30,000.00 together with any applicable metered or fixed utility charges on or before the due date specified on each monthly invoice, quoting account reference T00042.',
      "2. DEPOSIT: The security deposit of KES 60,000.00 is held as security for the performance of the Tenant's obligations and shall not be applied by the Tenant towards rent without written consent. It is refundable upon vacant possession less any lawful deductions for damages or unpaid balances.",
      '3. USE & MAINTENANCE: The Premises shall be used strictly for residential purposes. The Tenant shall keep the interior of the unit in clean and tenantable repair (fair wear and tear excepted) and promptly report any structural, plumbing, or electrical faults through the Tenant Portal or to Management.',
      '4. SUBLETTING & ALTERATIONS: The Tenant shall not assign, sublet, or part with possession of the Premises, nor make structural alterations or fixtures without the prior written consent of the Landlord or Managing Agent.',
      "5. NOTICE & TERMINATION: Either party may terminate a periodic tenancy by giving at least one (1) calendar month's written notice, or by surrendering vacant possession on the agreed end date with all keys and utility clearances settled.",
    ];

    it('matches today’s five clauses word for word when there are no invoice instructions', () => {
      expect(builtInLeaseClauses(sampleValues, null)).toEqual(TODAYS_FIVE_CLAUSES);
      expect(builtInLeaseClauses(sampleValues, '   ')).toEqual(TODAYS_FIVE_CLAUSES);
    });

    it('appends clause 6 word for word when invoice instructions exist', () => {
      expect(builtInLeaseClauses(sampleValues, '  Pay via M-Pesa Paybill 123456.  ')).toEqual([
        ...TODAYS_FIVE_CLAUSES,
        '6. SPECIAL CONDITIONS: Pay via M-Pesa Paybill 123456.',
      ]);
    });

    it('stores built-in starter clauses without leading numbers so rendering numbers them once', () => {
      const rendered = renderTemplateClauses(BUILT_IN_LEASE_CLAUSES, sampleValues);
      expect(rendered[0]).toMatch(/^1\. RENT & UTILITIES:/);
      expect(rendered[0]).not.toContain('1. 1.');
    });
  });

  // ── Unit test 3: Template checks ──

  describe('template validation checks (test 3)', () => {
    it('checks name length, clause count, clause length, total length, and empty clauses', () => {
      // Too short / too long name
      expect(validateLeaseTemplateInput({ name: 'A', clauses: ['Clause 1'] }).ok).toBe(false);
      expect(validateLeaseTemplateInput({ name: 'a'.repeat(81), clauses: ['Clause 1'] }).ok).toBe(
        false,
      );

      // 0 clauses or 31 clauses
      expect(validateLeaseTemplateInput({ name: 'Valid', clauses: [] }).ok).toBe(false);
      expect(
        validateLeaseTemplateInput({
          name: 'Valid',
          clauses: Array.from({ length: 31 }, (_, i) => `Clause ${i + 1}`),
        }).ok,
      ).toBe(false);

      // Empty clause
      const emptyRes = validateLeaseTemplateInput({
        name: 'Valid',
        clauses: ['First clause', '   '],
      });
      expect(emptyRes.ok).toBe(false);
      if (!emptyRes.ok) {
        expect(emptyRes.errors[0]?.field).toBe('clauses[1]');
      }

      // 2,001-char clause
      const longClauseRes = validateLeaseTemplateInput({
        name: 'Valid',
        clauses: ['x'.repeat(2001)],
      });
      expect(longClauseRes.ok).toBe(false);
      if (!longClauseRes.ok) {
        expect(longClauseRes.errors[0]?.field).toBe('clauses[0]');
      }

      // Total length > 20,000 chars (11 clauses * 1,900 = 20,900)
      const totalRes = validateLeaseTemplateInput({
        name: 'Valid',
        clauses: Array.from({ length: 11 }, () => 'x'.repeat(1900)),
      });
      expect(totalRes.ok).toBe(false);
      if (!totalRes.ok) {
        expect(totalRes.errors.some((e) => e.field === 'clauses')).toBe(true);
      }

      // Valid boundary: 20,000 total chars (10 * 2,000)
      expect(
        validateLeaseTemplateInput({
          name: '  Standard Lease  ',
          clauses: Array.from({ length: 10 }, () => 'x'.repeat(2000)),
        }),
      ).toMatchObject({
        ok: true,
        value: { name: 'Standard Lease' },
      });
    });
  });
});

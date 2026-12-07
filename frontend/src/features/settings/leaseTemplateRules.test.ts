import { describe, expect, it } from 'vitest';
import {
  insertMergeFieldAtCursor,
  LEASE_MERGE_FIELD_OPTIONS,
  validateLeaseTemplateForm,
} from './leaseTemplateRules';

describe('leaseTemplateRules (phase 17 slice 1 frontend unit test 4)', () => {
  it('validates template limits and unknown/broken merge fields with matching messages', () => {
    expect(LEASE_MERGE_FIELD_OPTIONS).toHaveLength(12);

    // Valid
    expect(
      validateLeaseTemplateForm({
        name: '  Standard Lease  ',
        clauses: ['Tenant {{tenant.name}} pays {{ rent }} on day {{billingDay}}.'],
      }),
    ).toEqual({
      ok: true,
      value: {
        name: 'Standard Lease',
        clauses: ['Tenant {{tenant.name}} pays {{ rent }} on day {{billingDay}}.'],
      },
    });

    // Name too short / too long
    expect(validateLeaseTemplateForm({ name: 'A', clauses: ['Ok'] }).ok).toBe(false);
    expect(validateLeaseTemplateForm({ name: 'a'.repeat(81), clauses: ['Ok'] }).ok).toBe(false);

    // Clause count & length & total length
    expect(validateLeaseTemplateForm({ name: 'Valid', clauses: [] }).ok).toBe(false);
    expect(
      validateLeaseTemplateForm({
        name: 'Valid',
        clauses: Array.from({ length: 31 }, (_, i) => `C${i + 1}`),
      }).ok,
    ).toBe(false);
    expect(
      validateLeaseTemplateForm({ name: 'Valid', clauses: ['x'.repeat(2001)] }).ok,
    ).toBe(false);
    expect(
      validateLeaseTemplateForm({
        name: 'Valid',
        clauses: Array.from({ length: 11 }, () => 'x'.repeat(1900)),
      }).ok,
    ).toBe(false);

    // Unknown field, unclosed {{, empty {{}}
    const bad = validateLeaseTemplateForm({
      name: 'Valid',
      clauses: ['Bad {{foo}}', 'Open {{rent', 'Empty {{ }}'],
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors).toEqual([
        { field: 'clauses[0]', message: 'Unknown merge field "{{foo}}"' },
        { field: 'clauses[1]', message: 'Unclosed merge field "{{" — close it with "}}"' },
        { field: 'clauses[2]', message: 'Empty merge field "{{}}" — choose a field name' },
      ]);
    }
  });

  it('inserts a merge field at the cursor or replaces selected text', () => {
    expect(insertMergeFieldAtCursor('Rent is  per month.', 'rent', 8, 8)).toEqual({
      text: 'Rent is {{rent}} per month.',
      cursor: 16,
    });

    expect(insertMergeFieldAtCursor('Hello NAME!', 'tenant.name', 6, 10)).toEqual({
      text: 'Hello {{tenant.name}}!',
      cursor: 21,
    });
  });
});

import { validateLeaseTemplateForm } from '../settings/leaseTemplateRules';

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function validateAddendumForm(input: {
  title: string;
  clauses: string[];
  effectiveDate: string;
  today: string;
  leaseEndDate: string | null;
}):
  | { ok: true; value: { title: string; clauses: string[]; effectiveDate: string | null } }
  | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const base = validateLeaseTemplateForm({ name: input.title, clauses: input.clauses });
  if (!base.ok) {
    for (const e of base.errors) {
      const field = e.field === 'name' ? 'title' : e.field;
      if (!errors[field]) {
        errors[field] =
          e.field === 'name' ? e.message.replace(/^Template name/i, 'Title') : e.message;
      }
    }
  }

  let effectiveDate: string | null = null;
  const rawDate = input.effectiveDate.trim();
  if (rawDate !== '') {
    if (!DATE_ONLY_RE.test(rawDate)) {
      errors.effectiveDate = 'Enter a valid date (YYYY-MM-DD).';
    } else if (rawDate < input.today) {
      errors.effectiveDate = `Effective date must be today (${input.today}) or later.`;
    } else if (input.leaseEndDate && rawDate > input.leaseEndDate) {
      errors.effectiveDate = `Effective date must be on or before the lease end date (${input.leaseEndDate}).`;
    } else {
      effectiveDate = rawDate;
    }
  }

  if (Object.keys(errors).length > 0 || !base.ok) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      title: base.value.name,
      clauses: base.value.clauses,
      effectiveDate,
    },
  };
}

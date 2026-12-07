import {
  type LeaseTemplateFieldError,
  validateLeaseTemplateInput,
} from './lease-templates.rules.js';

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Decision 7: validates addendum title & clauses using `validateLeaseTemplateInput`,
 * remapping `name` errors to `title`.
 */
export function validateAddendumInput(input: {
  title: unknown;
  clauses: unknown;
}):
  | { ok: true; title: string; clauses: string[] }
  | { ok: false; errors: LeaseTemplateFieldError[] } {
  const checked = validateLeaseTemplateInput({
    name: input.title,
    clauses: input.clauses,
  });
  if (!checked.ok) {
    return {
      ok: false,
      errors: checked.errors.map((e) =>
        e.field === 'name'
          ? { field: 'title', message: e.message.replace(/^Template name/i, 'Title') }
          : e,
      ),
    };
  }
  return { ok: true, title: checked.value.name, clauses: checked.value.clauses };
}

/**
 * Decision 8: effectiveDate is optional. When given (YYYY-MM-DD):
 * - must be today or later in Nairobi;
 * - when the tenancy has a `leaseEndDate`, must be on or before `leaseEndDate`.
 */
export function validateAddendumEffectiveDate(input: {
  effectiveDate: string | null | undefined;
  today: string;
  leaseEndDate: string | null;
}): { ok: true; effectiveDate: string | null } | { ok: false; error: LeaseTemplateFieldError } {
  if (
    input.effectiveDate === undefined ||
    input.effectiveDate === null ||
    input.effectiveDate === ''
  ) {
    return { ok: true, effectiveDate: null };
  }
  const clean = input.effectiveDate.trim();
  if (!DATE_ONLY_RE.test(clean)) {
    return {
      ok: false,
      error: { field: 'effectiveDate', message: 'Enter a valid date (YYYY-MM-DD).' },
    };
  }
  if (clean < input.today) {
    return {
      ok: false,
      error: {
        field: 'effectiveDate',
        message: `Effective date must be today (${input.today}) or later.`,
      },
    };
  }
  if (input.leaseEndDate && clean > input.leaseEndDate) {
    return {
      ok: false,
      error: {
        field: 'effectiveDate',
        message: `Effective date must be on or before the lease end date (${input.leaseEndDate}).`,
      },
    };
  }
  return { ok: true, effectiveDate: clean };
}

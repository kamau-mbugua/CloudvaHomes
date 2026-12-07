export const LEASE_TEMPLATE_NAME_MIN = 2;
export const LEASE_TEMPLATE_NAME_MAX = 80;
export const LEASE_TEMPLATE_MAX_CLAUSES = 30;
export const LEASE_TEMPLATE_CLAUSE_MAX_CHARS = 2000;
export const LEASE_TEMPLATE_TOTAL_MAX_CHARS = 20000;

export const LEASE_MERGE_FIELD_OPTIONS: readonly { field: string; label: string }[] = [
  { field: 'tenant.name', label: 'Tenant name' },
  { field: 'tenant.code', label: 'Tenant code' },
  { field: 'unit.number', label: 'Unit number' },
  { field: 'property.name', label: 'Property name' },
  { field: 'landlord.name', label: 'Landlord name' },
  { field: 'org.name', label: 'Organisation name' },
  { field: 'rent', label: 'Monthly rent (KES)' },
  { field: 'deposit', label: 'Deposit held (KES)' },
  { field: 'billingDay', label: 'Billing day (1–28)' },
  { field: 'startDate', label: 'Start date' },
  { field: 'leaseEndDate', label: 'Lease end date' },
  { field: 'noticeDays', label: 'Notice period (days)' },
];

const MERGE_FIELD_SET: ReadonlySet<string> = new Set(
  LEASE_MERGE_FIELD_OPTIONS.map((f) => f.field),
);

export interface LeaseTemplate {
  id: string;
  name: string;
  clauses: string[];
  clauseCount: number;
  isDefault: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LeaseTemplateValidationError {
  field: string;
  message: string;
}

export function validateClauseMergeFields(
  clause: string,
  clauseIndex: number,
): LeaseTemplateValidationError[] {
  const errors: LeaseTemplateValidationError[] = [];
  const fieldPath = `clauses[${clauseIndex}]`;
  let cursor = 0;

  while (cursor < clause.length) {
    const open = clause.indexOf('{{', cursor);
    if (open === -1) break;

    const close = clause.indexOf('}}', open + 2);
    const nextOpen = clause.indexOf('{{', open + 2);

    if (close === -1 || (nextOpen !== -1 && nextOpen < close)) {
      errors.push({
        field: fieldPath,
        message: 'Unclosed merge field "{{" — close it with "}}"',
      });
      cursor = nextOpen !== -1 && nextOpen < close ? nextOpen : open + 2;
      continue;
    }

    const rawName = clause.slice(open + 2, close).trim();
    if (!rawName) {
      errors.push({
        field: fieldPath,
        message: 'Empty merge field "{{}}" — choose a field name',
      });
    } else if (!MERGE_FIELD_SET.has(rawName)) {
      errors.push({
        field: fieldPath,
        message: `Unknown merge field "{{${rawName}}}"`,
      });
    }

    cursor = close + 2;
  }

  return errors;
}

export function validateLeaseTemplateForm(input: {
  name: string;
  clauses: string[];
}):
  | { ok: true; value: { name: string; clauses: string[] } }
  | { ok: false; errors: LeaseTemplateValidationError[] } {
  const errors: LeaseTemplateValidationError[] = [];
  const trimmedName = input.name.trim();
  if (
    trimmedName.length < LEASE_TEMPLATE_NAME_MIN ||
    trimmedName.length > LEASE_TEMPLATE_NAME_MAX
  ) {
    errors.push({
      field: 'name',
      message: `Name must be ${LEASE_TEMPLATE_NAME_MIN}–${LEASE_TEMPLATE_NAME_MAX} characters`,
    });
  }

  const trimmedClauses: string[] = [];
  if (input.clauses.length === 0) {
    errors.push({ field: 'clauses', message: 'Add at least 1 clause' });
  } else if (input.clauses.length > LEASE_TEMPLATE_MAX_CLAUSES) {
    errors.push({
      field: 'clauses',
      message: `At most ${LEASE_TEMPLATE_MAX_CLAUSES} clauses are allowed`,
    });
  } else {
    let totalChars = 0;
    for (let i = 0; i < input.clauses.length; i++) {
      const trimmed = (input.clauses[i] ?? '').trim();
      if (trimmed.length === 0) {
        errors.push({ field: `clauses[${i}]`, message: 'Clause cannot be empty' });
        continue;
      }
      if (trimmed.length > LEASE_TEMPLATE_CLAUSE_MAX_CHARS) {
        errors.push({
          field: `clauses[${i}]`,
          message: `Clause must be at most ${LEASE_TEMPLATE_CLAUSE_MAX_CHARS} characters`,
        });
        continue;
      }
      totalChars += trimmed.length;
      errors.push(...validateClauseMergeFields(trimmed, i));
      trimmedClauses.push(trimmed);
    }

    if (totalChars > LEASE_TEMPLATE_TOTAL_MAX_CHARS) {
      errors.push({
        field: 'clauses',
        message: `All clauses together must be at most ${LEASE_TEMPLATE_TOTAL_MAX_CHARS} characters`,
      });
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { name: trimmedName, clauses: trimmedClauses } };
}

/** Inserts `{{field}}` into `text` at the given selection range and returns the new text and caret position. */
export function insertMergeFieldAtCursor(
  text: string,
  field: string,
  selectionStart: number,
  selectionEnd: number,
): { text: string; cursor: number } {
  const start = Math.max(0, Math.min(selectionStart, text.length));
  const end = Math.max(start, Math.min(selectionEnd, text.length));
  const token = `{{${field}}}`;
  const next = text.slice(0, start) + token + text.slice(end);
  return { text: next, cursor: start + token.length };
}

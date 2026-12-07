import { money } from '../../../common/pdf/pdf.js';

export const LEASE_TEMPLATE_NAME_MIN = 2;
export const LEASE_TEMPLATE_NAME_MAX = 80;
export const LEASE_TEMPLATE_MAX_CLAUSES = 30;
export const LEASE_TEMPLATE_CLAUSE_MAX_CHARS = 2000;
export const LEASE_TEMPLATE_TOTAL_MAX_CHARS = 20000;
export const LEASE_TEMPLATE_MAX_ACTIVE_PER_ORG = 20;

export const LEASE_MERGE_FIELDS = [
  'tenant.name',
  'tenant.code',
  'unit.number',
  'property.name',
  'landlord.name',
  'org.name',
  'rent',
  'deposit',
  'billingDay',
  'startDate',
  'leaseEndDate',
  'noticeDays',
] as const;

export type LeaseMergeField = (typeof LEASE_MERGE_FIELDS)[number];

const MERGE_FIELD_SET: ReadonlySet<string> = new Set(LEASE_MERGE_FIELDS);

export type LeaseMergeValues = Record<LeaseMergeField, string>;

export interface LeaseMergeValueSource {
  orgName: string;
  noticeDays: number;
  landlordName: string | null;
  propertyName: string;
  unitNumber: string;
  tenantFirstName: string;
  tenantLastName: string;
  tenantCode: string;
  rentAmount: bigint;
  depositHeld: bigint;
  billingDay: number;
  startDate: string;
  leaseEndDate: string | null;
}

/**
 * Single source of truth for KodiHQ's built-in lease clauses, written with merge fields and
 * WITHOUT leading numbers. Used both to render the default built-in lease PDF (via
 * `builtInLeaseClauses`) and to serve `GET /lease-templates/built-in`.
 */
export const BUILT_IN_LEASE_CLAUSES: readonly string[] = [
  'RENT & UTILITIES: The Tenant shall pay the monthly rent of {{rent}} together with any applicable metered or fixed utility charges on or before the due date specified on each monthly invoice, quoting account reference {{tenant.code}}.',
  "DEPOSIT: The security deposit of {{deposit}} is held as security for the performance of the Tenant's obligations and shall not be applied by the Tenant towards rent without written consent. It is refundable upon vacant possession less any lawful deductions for damages or unpaid balances.",
  'USE & MAINTENANCE: The Premises shall be used strictly for residential purposes. The Tenant shall keep the interior of the unit in clean and tenantable repair (fair wear and tear excepted) and promptly report any structural, plumbing, or electrical faults through the Tenant Portal or to Management.',
  'SUBLETTING & ALTERATIONS: The Tenant shall not assign, sublet, or part with possession of the Premises, nor make structural alterations or fixtures without the prior written consent of the Landlord or Managing Agent.',
  "NOTICE & TERMINATION: Either party may terminate a periodic tenancy by giving at least one (1) calendar month's written notice, or by surrendering vacant possession on the agreed end date with all keys and utility clearances settled.",
];

export function buildLeaseMergeValues(src: LeaseMergeValueSource): LeaseMergeValues {
  return {
    'tenant.name': `${src.tenantFirstName} ${src.tenantLastName}`.trim(),
    'tenant.code': src.tenantCode,
    'unit.number': src.unitNumber,
    'property.name': src.propertyName,
    'landlord.name': src.landlordName?.trim() || src.orgName,
    'org.name': src.orgName,
    rent: `KES ${money(src.rentAmount)}`,
    deposit: `KES ${money(src.depositHeld)}`,
    billingDay: String(src.billingDay),
    startDate: src.startDate,
    leaseEndDate: src.leaseEndDate ?? 'no fixed end date',
    noticeDays: String(src.noticeDays),
  };
}

export interface LeaseTemplateFieldError {
  field: string;
  message: string;
}

/**
 * Validates merge fields inside a single clause string.
 * Rejects unclosed `{{`, empty `{{}}`, and any field not in `LEASE_MERGE_FIELDS`.
 */
export function validateClauseMergeFields(
  clause: string,
  clauseIndex: number,
): LeaseTemplateFieldError[] {
  const errors: LeaseTemplateFieldError[] = [];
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

/**
 * Validates and trims a lease template's name and clauses.
 */
export function validateLeaseTemplateInput(input: {
  name: unknown;
  clauses: unknown;
}):
  | { ok: true; value: { name: string; clauses: string[] } }
  | { ok: false; errors: LeaseTemplateFieldError[] } {
  const errors: LeaseTemplateFieldError[] = [];

  let trimmedName = '';
  if (typeof input.name !== 'string') {
    errors.push({ field: 'name', message: 'Name is required' });
  } else {
    trimmedName = input.name.trim();
    if (
      trimmedName.length < LEASE_TEMPLATE_NAME_MIN ||
      trimmedName.length > LEASE_TEMPLATE_NAME_MAX
    ) {
      errors.push({
        field: 'name',
        message: `Name must be ${LEASE_TEMPLATE_NAME_MIN}–${LEASE_TEMPLATE_NAME_MAX} characters`,
      });
    }
  }

  const trimmedClauses: string[] = [];
  if (!Array.isArray(input.clauses)) {
    errors.push({ field: 'clauses', message: 'Provide a list of clauses' });
  } else if (input.clauses.length === 0) {
    errors.push({ field: 'clauses', message: 'Add at least 1 clause' });
  } else if (input.clauses.length > LEASE_TEMPLATE_MAX_CLAUSES) {
    errors.push({
      field: 'clauses',
      message: `At most ${LEASE_TEMPLATE_MAX_CLAUSES} clauses are allowed`,
    });
  } else {
    let totalChars = 0;
    for (let i = 0; i < input.clauses.length; i++) {
      const raw = input.clauses[i];
      if (typeof raw !== 'string') {
        errors.push({ field: `clauses[${i}]`, message: 'Clause must be text' });
        continue;
      }
      const trimmed = raw.trim();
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
      const mergeErrors = validateClauseMergeFields(trimmed, i);
      errors.push(...mergeErrors);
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

/**
 * Fills merge fields in a single left-to-right pass over `clause`.
 * Replacement values are copied verbatim and are never re-scanned or expanded again.
 */
export function fillMergeFields(clause: string, values: LeaseMergeValues): string {
  return clause.replace(/\{\{([^}]*)\}\}/g, (match, rawName: string) => {
    const key = rawName.trim();
    if (MERGE_FIELD_SET.has(key)) {
      return values[key as LeaseMergeField];
    }
    return match;
  });
}

/**
 * Renders a list of template clauses with merge fields filled and numbered `1. `, `2. `, …
 */
export function renderTemplateClauses(
  clauses: readonly string[],
  values: LeaseMergeValues,
): string[] {
  return clauses.map((c, idx) => `${idx + 1}. ${fillMergeFields(c, values)}`);
}

/**
 * Renders KodiHQ's built-in clauses (numbered 1–5, plus clause 6 from invoice instructions when set).
 */
export function builtInLeaseClauses(
  values: LeaseMergeValues,
  orgInstructions?: string | null,
): string[] {
  const rendered = renderTemplateClauses(BUILT_IN_LEASE_CLAUSES, values);
  if (orgInstructions?.trim()) {
    rendered.push(`6. SPECIAL CONDITIONS: ${orgInstructions.trim()}`);
  }
  return rendered;
}

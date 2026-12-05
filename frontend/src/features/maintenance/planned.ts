import { parseAmount } from '../../lib/money';

export interface PlaceUnit {
  number: string;
  floor?: number;
}

/**
 * Formats a maintenance request's property and optional unit across tables, detail sheets,
 * and public vendor pages so whole-property jobs never print "undefined".
 */
export function formatMaintenancePlace(
  propertyName: string,
  unit: PlaceUnit | null | undefined,
  options?: { style?: 'table' | 'detail' | 'public'; includeFloor?: boolean },
): string {
  const style = options?.style ?? 'detail';
  if (!unit) {
    return style === 'public'
      ? `${propertyName} (whole property)`
      : `${propertyName} · Whole property`;
  }
  if (style === 'table') {
    return `${propertyName} · ${unit.number}`;
  }
  if (style === 'public' && options?.includeFloor && unit.floor !== undefined) {
    return `${propertyName} · Unit ${unit.number} (Floor ${unit.floor})`;
  }
  return `${propertyName} · Unit ${unit.number}`;
}

/** Human-readable cadence for a planned maintenance schedule. */
export function formatCadence(everyMonths: number): string {
  if (everyMonths === 1) return 'Every month';
  return `Every ${everyMonths} months`;
}

export interface PlannedJobFormInput {
  mode: 'create' | 'edit';
  propertyId: string;
  title: string;
  description: string;
  everyMonths: number;
  startDate: string;
  endDate: string;
  quoteRequired: boolean;
  agreedAmountShillings: string;
}

export function validatePlannedJobForm(
  form: PlannedJobFormInput,
): { ok: true; agreedAmountMinor: number | null } | { ok: false; error: string } {
  if (!form.propertyId) {
    return { ok: false, error: 'Select a property.' };
  }
  if (form.title.trim().length < 3) {
    return { ok: false, error: 'Enter a title (at least 3 characters).' };
  }
  if (form.description.trim().length < 3) {
    return { ok: false, error: 'Enter details (at least 3 characters).' };
  }
  if (!Number.isInteger(form.everyMonths) || form.everyMonths < 1 || form.everyMonths > 12) {
    return { ok: false, error: 'Cadence must be between 1 and 12 months.' };
  }
  if (form.mode === 'create' && !form.startDate) {
    return { ok: false, error: 'Choose a start date.' };
  }
  if (form.endDate && form.startDate && form.endDate < form.startDate) {
    return { ok: false, error: 'End date must be on or after the start date.' };
  }
  if (form.quoteRequired) {
    return { ok: true, agreedAmountMinor: null };
  }
  const parsed = parseAmount(form.agreedAmountShillings);
  if (!parsed.ok || parsed.minor <= 0) {
    return { ok: false, error: 'Enter an agreed amount above KES 0, or ask for a quote.' };
  }
  return { ok: true, agreedAmountMinor: parsed.minor };
}

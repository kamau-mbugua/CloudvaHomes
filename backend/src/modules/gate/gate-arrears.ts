import { type ArrearsInvoiceInput, unitArrears } from '../portfolio/units/unit-arrears.js';

export interface PauseNewPassesInput {
  arrearsPausesNewPasses: boolean;
  restrictAmenitiesAfterDays: number | null;
  invoices: readonly ArrearsInvoiceInput[];
  today: string;
}

/**
 * Pure decision: should a resident be paused from creating new visitor passes on a unit?
 *
 * Paused only when:
 *  - the organisation switch (`arrearsPausesNewPasses`) is on,
 *  - the property has an arrears threshold (`restrictAmenitiesAfterDays` is set), and
 *  - the resident's oldest overdue unpaid invoice on that unit is strictly older than
 *    `restrictAmenitiesAfterDays` days (delegated to `unitArrears`).
 */
export function shouldPauseNewPasses(input: PauseNewPassesInput): boolean {
  if (!input.arrearsPausesNewPasses || input.restrictAmenitiesAfterDays === null) {
    return false;
  }
  return unitArrears(input.invoices, input.today, input.restrictAmenitiesAfterDays).restricted;
}

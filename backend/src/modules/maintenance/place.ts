/**
 * Shared place formatting for maintenance requests across SMS, notifications, and labels.
 * Requests with a unit keep their existing wording; whole-property jobs read
 * "<Property> (whole property)" so no template ever prints `undefined`.
 */

function cleanUnit(unitNumber: string | null | undefined): string | null {
  const trimmed = unitNumber?.trim();
  return trimmed ? trimmed : null;
}

/** SMS & landlord-approval format: "A4, Sunrise Court" or "Sunrise Court (whole property)". */
export function maintenancePlace(
  propertyName: string,
  unitNumber: string | null | undefined,
): string {
  const unit = cleanUnit(unitNumber);
  return unit ? `${unit}, ${propertyName}` : `${propertyName} (whole property)`;
}

/** In-app notification format: "Sunrise Court · Unit A4" or "Sunrise Court (whole property)". */
export function maintenancePlaceLabel(
  propertyName: string,
  unitNumber: string | null | undefined,
): string {
  const unit = cleanUnit(unitNumber);
  return unit ? `${propertyName} · Unit ${unit}` : `${propertyName} (whole property)`;
}

/** Late-job push format: "Sunrise Court Unit A4" or "Sunrise Court (whole property)". */
export function maintenanceLatePlace(
  propertyName: string,
  unitNumber: string | null | undefined,
): string {
  const unit = cleanUnit(unitNumber);
  return unit ? `${propertyName} Unit ${unit}` : `${propertyName} (whole property)`;
}

/** Expense conversion default suffix: "(Unit A4)" or "(whole property)". */
export function maintenanceExpenseSuffix(unitNumber: string | null | undefined): string {
  const unit = cleanUnit(unitNumber);
  return unit ? `(Unit ${unit})` : '(whole property)';
}

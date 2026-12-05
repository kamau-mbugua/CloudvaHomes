export interface PickerVendor {
  id: string;
  name: string;
  trades: string[];
  propertyIds?: string[];
}

export interface OrderedVendorOption<V extends PickerVendor> {
  vendor: V;
  servesProperty: boolean;
  matchesTrade: boolean;
  label: string;
}

/**
 * Orders vendors for a maintenance request's property and trade:
 * 1. Serves the property (empty propertyIds = all properties) & matches trade
 * 2. Serves the property only
 * 3. Outside service area, matches trade
 * 4. Outside service area & other trade
 * Ties break alphabetically by vendor name.
 */
export function orderVendorsForRequest<V extends PickerVendor>(
  vendors: readonly V[],
  propertyId: string,
  category: string,
): OrderedVendorOption<V>[] {
  const mapped = vendors.map((vendor) => {
    const areas = vendor.propertyIds ?? [];
    const servesProperty = areas.length === 0 || areas.includes(propertyId);
    const matchesTrade = vendor.trades.includes(category);
    const tags: string[] = [];
    if (!servesProperty) tags.push('outside service area');
    if (!matchesTrade) tags.push('other trade');
    const label = tags.length > 0 ? `${vendor.name} (${tags.join(', ')})` : vendor.name;
    return { vendor, servesProperty, matchesTrade, label };
  });

  return mapped.sort((a, b) => {
    const areaDiff = Number(b.servesProperty) - Number(a.servesProperty);
    if (areaDiff !== 0) return areaDiff;
    const tradeDiff = Number(b.matchesTrade) - Number(a.matchesTrade);
    if (tradeDiff !== 0) return tradeDiff;
    return a.vendor.name.localeCompare(b.vendor.name);
  });
}
